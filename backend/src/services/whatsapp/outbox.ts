import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { Types } from "mongoose";
import { WhatsAppOutbox, type IWhatsAppOutbox } from "../../models/WhatsAppOutbox.js";
import { WhatsAppMessage } from "../../models/WhatsAppMessage.js";
import { emitToUser } from "../../socket.js";
import { isConnected, LABEL, mediaPath, saveMedia, sendFile, sendText, toIntl, WhatsAppError, type Owner, type SendOpts } from "./service.js";

/*
 * The send queue (2026-12-07). A person's send is written to whatsapp_outbox and answered at once; one worker per
 * WhatsApp sends what waits, in order, a saved group's parts a few seconds apart. Sent, the row goes (the message is
 * then in whatsapp_messages, kept by sendText / sendFile as before). One that didn't go stays, failed with why — and
 * the parts after it in the same batch with it, so half a group never goes out of order.
 *
 * The automatic messages (follow-ups, first replies, keyword replies, campaigns) do not come through here: they have
 * their own pace and send directly.
 *
 * A restart: a row caught mid-send is marked failed, not sent again — it may have gone, and twice is worse than a
 * person checking. Rows still waiting go once their WhatsApp is back up, unless they waited over ten minutes.
 */

export const STALE_MS = 10 * 60_000;
const SEND_TIMEOUT_MS = 90_000;
const FILE_TIMEOUT_MS = 5 * 60_000;

type Senders = { text: typeof sendText; file: typeof sendFile };
let senders: Senders = { text: sendText, file: sendFile };
let sleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));
/** For the check only: stand-ins for the real sending and the pauses. */
export function setOutboxForCheck(s: Partial<Senders> | null, pause?: (ms: number) => Promise<void>): void {
  senders = { text: s?.text ?? sendText, file: s?.file ?? sendFile };
  if (pause) sleep = pause;
}

let counter = 0;
const nextSeq = () => Date.now() * 1000 + (counter = (counter + 1) % 1000);

const tell = (row: Pick<IWhatsAppOutbox, "owner" | "chat" | "by">) => {
  for (const to of new Set([String(row.owner), row.by?.id ?? ""])) if (to) emitToUser(to, "whatsapp_update", { chat: row.chat });
};

/** The chat as it is kept: a number in full, or the chat's own address. */
export function chatOf(chat: string): string {
  if (chat.includes("@")) return chat;
  const phone = toIntl(chat);
  if (phone.length < 9) throw new WhatsAppError("That is not a phone number");
  return phone;
}

/** `replyTo`: the message here (its id) this one replies to (2026-12-13). */
export type QueueOpts = Pick<SendOpts, "forwarded" | "saved" | "by"> & { gapMs?: number; batch?: string; replyTo?: string };

function notLinked(ownerId: string) {
  if (!isConnected(ownerId)) throw new WhatsAppError("Your WhatsApp is not linked — link it on the WhatsApp page", 409);
}

async function add(ownerId: string, chat: string, row: Partial<IWhatsAppOutbox>, opts: QueueOpts): Promise<{ id: string; chat: string }> {
  const doc = await WhatsAppOutbox.create({
    owner: new Types.ObjectId(ownerId), chat, by: opts.by && opts.by.id !== ownerId ? { id: opts.by.id, name: opts.by.name } : null,
    forwarded: opts.forwarded === true, replyTo: opts.replyTo ?? "", saved: opts.saved ?? null, gapMs: Math.max(0, opts.gapMs ?? 0), batch: opts.batch ?? "",
    state: "queued", seq: nextSeq(), ...row,
  });
  tell(doc);
  kick(ownerId);
  return { id: String(doc._id), chat };
}

/** Words, queued to go from this person's WhatsApp. Answers at once. */
export async function queueText(ownerId: string, chat: string, text: string, opts: QueueOpts = {}) {
  notLinked(ownerId);
  if (!text.trim()) throw new WhatsAppError("There is nothing to send");
  return add(ownerId, chatOf(chat), { text }, opts);
}

/**
 * A file, queued. `storedFile`: one already kept here that belongs to something else (a saved message's, a forwarded
 * message's) — pointed at, never copied or removed. Otherwise the upload is written to disk now and sent from there.
 */
export async function queueFile(ownerId: string, chat: string, buffer: Buffer, mime: string, name: string, caption: string, voice: boolean,
  opts: QueueOpts & { storedFile?: string } = {}) {
  notLinked(ownerId);
  if (buffer.length > 25 * 1024 * 1024) throw new WhatsAppError("Files up to 25 MB");
  const to = chatOf(chat);
  const kept = opts.storedFile ? { file: opts.storedFile, size: buffer.length } : await saveMedia(ownerId, buffer, mime, name);
  return add(ownerId, to, { text: voice ? "" : caption, voice, file: { file: kept.file, mime, name, size: kept.size, keep: !!opts.storedFile } }, opts);
}

/* ── The worker ─────────────────────────────────────────────────────────── */

const running = new Set<string>();

/** Starts this WhatsApp's worker unless it is already going. */
export function kick(ownerId: string): void {
  if (running.has(ownerId)) return;
  running.add(ownerId);
  void work(ownerId).catch((err) => console.error("[whatsapp queue]", err instanceof Error ? err.message : err)).finally(() => {
    running.delete(ownerId);
    // One queued while the worker was on its way out.
    void WhatsAppOutbox.exists({ owner: new Types.ObjectId(ownerId), state: "queued" }).then((more) => { if (more && isConnected(ownerId)) kick(ownerId); }).catch(() => undefined);
  });
}

const within = <T>(p: Promise<T>, ms: number): Promise<T> => new Promise<T>((ok, no) => {
  const t = setTimeout(() => no(new WhatsAppError("WhatsApp didn't answer — look at the chat on the phone before sending it again")), ms);
  p.then((v) => { clearTimeout(t); ok(v); }, (e) => { clearTimeout(t); no(e); });
});

async function sendRow(row: IWhatsAppOutbox): Promise<void> {
  const ownerId = String(row.owner);
  const by: Owner | undefined = row.by ? { id: row.by.id, name: row.by.name } : undefined;
  const opts: SendOpts = { by, ...(row.forwarded ? { forwarded: true } : {}), ...(row.saved ? { saved: row.saved } : {}) };
  // A reply: quoted when the message it answers is still here and on WhatsApp — otherwise it goes as a plain message.
  if (row.replyTo && Types.ObjectId.isValid(row.replyTo)) {
    const q = await WhatsAppMessage.findOne({ _id: row.replyTo, owner: row.owner, revoked: null }).select("messageId jid direction body").lean<{ messageId?: string; jid?: string; direction: string; body?: string } | null>();
    if (q?.messageId) opts.replyTo = { id: q.messageId, jid: q.jid ?? "", fromMe: q.direction === "out", body: q.body ?? "" };
  }
  if (!row.file) { await within(senders.text(ownerId, row.chat, row.text, opts), SEND_TIMEOUT_MS); return; }
  if (!existsSync(mediaPath(row.file.file))) throw new WhatsAppError("That file is no longer kept here");
  const buffer = await readFile(mediaPath(row.file.file));
  // A voice note is re-made and kept by the send itself; anything else is sent from, and stays, the file kept here.
  await within(senders.file(ownerId, row.chat, buffer, row.file.mime || "application/octet-stream", row.file.name || "file", row.text, row.voice,
    { ...opts, ...(row.voice ? {} : { storedFile: row.file.file }) }), FILE_TIMEOUT_MS);
  if (row.voice && !row.file.keep) await rm(mediaPath(row.file.file), { force: true }).catch(() => undefined);
}

async function work(ownerId: string): Promise<void> {
  const owner = new Types.ObjectId(ownerId);
  for (;;) {
    const row = await WhatsAppOutbox.findOneAndUpdate({ owner, state: "queued" }, { $set: { state: "sending", error: "" } }, { sort: { seq: 1 }, new: true }).lean<IWhatsAppOutbox | null>();
    if (!row) return;
    tell(row);
    try {
      if (row.gapMs > 0) await sleep(row.gapMs);
      await sendRow(row);
      await WhatsAppOutbox.deleteOne({ _id: row._id });
    } catch (err) {
      const why = err instanceof WhatsAppError ? err.message : "It couldn't be sent";
      if (!(err instanceof WhatsAppError)) console.error("[whatsapp queue] not sent", err instanceof Error ? err.message : err);
      await WhatsAppOutbox.updateOne({ _id: row._id }, { $set: { state: "failed", error: why.slice(0, 300) } });
      // The rest of its group waits with it: never part 3 without part 2.
      if (row.batch) await WhatsAppOutbox.updateMany({ owner, batch: row.batch, state: "queued" }, { $set: { state: "failed", error: "An earlier part wasn't sent" } });
    }
    tell(row);
  }
}

/* ── For the page ───────────────────────────────────────────────────────── */

const labelOf = (r: IWhatsAppOutbox) => r.voice ? LABEL.ptt! : r.file ? (r.text || `📎 ${r.file.name || "File"}`) : r.text;

/** What waits (or didn't go) in this chat, shaped as messages for the thread — after the ones that went. */
export async function pendingIn(ownerId: string, chat: string) {
  if (!Types.ObjectId.isValid(ownerId)) return [];
  const rows = await WhatsAppOutbox.find({ owner: new Types.ObjectId(ownerId), chat }).sort({ seq: 1 }).limit(100).lean<IWhatsAppOutbox[]>();
  return rows.map((r) => ({
    id: `outbox-${String(r._id)}`, outboxId: String(r._id), direction: "out" as const, body: labelOf(r), at: r.createdAt,
    senderName: r.by?.name ?? "", sentByName: r.by?.name ?? "", media: null, auto: null, forwarded: r.forwarded === true,
    saved: r.saved ? { kind: r.saved.kind, step: r.saved.step, title: r.saved.title ?? "" } : null,
    pending: r.state === "failed" ? "failed" as const : r.state === "sending" ? "sending" as const : "queued" as const,
    failedReason: r.error || "",
  }));
}

async function ownRow(id: string, ownerId: string) {
  if (!Types.ObjectId.isValid(id)) throw new WhatsAppError("That message is not in the queue any more", 404);
  const row = await WhatsAppOutbox.findOne({ _id: id, owner: new Types.ObjectId(ownerId) }).lean<IWhatsAppOutbox | null>();
  if (!row) throw new WhatsAppError("That message is not in the queue any more", 404);
  return row;
}

/** One that didn't go, queued again — at the end of the line. */
export async function retryQueued(id: string, ownerId: string): Promise<{ chat: string }> {
  const row = await ownRow(id, ownerId);
  notLinked(ownerId);
  const done = await WhatsAppOutbox.updateOne({ _id: row._id, state: "failed" }, { $set: { state: "queued", error: "", seq: nextSeq(), gapMs: 0, batch: "" } });
  if (!done.modifiedCount) throw new WhatsAppError("It is already on its way", 409);
  tell(row);
  kick(ownerId);
  return { chat: row.chat };
}

/** One that waits or didn't go, taken out. Not one being sent this moment. */
export async function removeQueued(id: string, ownerId: string): Promise<{ chat: string }> {
  const row = await ownRow(id, ownerId);
  const done = await WhatsAppOutbox.deleteOne({ _id: row._id, state: { $in: ["queued", "failed"] } });
  if (!done.deletedCount) throw new WhatsAppError("It is being sent right now", 409);
  if (row.file && !row.file.keep) await rm(mediaPath(row.file.file), { force: true }).catch(() => undefined);
  tell(row);
  return { chat: row.chat };
}

/** A batch id for the parts of one saved group or first reply. */
export const newBatch = () => randomUUID();

/** At start: what was mid-send or waited too long is marked, never sent blind. */
export async function startWhatsAppOutbox(): Promise<void> {
  await WhatsAppOutbox.updateMany({ state: "sending" }, { $set: { state: "failed", error: "The server restarted while it was going — look at the chat on the phone before sending it again" } });
  await WhatsAppOutbox.updateMany({ state: "queued", createdAt: { $lt: new Date(Date.now() - STALE_MS) } }, { $set: { state: "failed", error: "It waited too long — send it again" } });
}
