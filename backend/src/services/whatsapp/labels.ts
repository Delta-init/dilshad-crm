import { Types } from "mongoose";
import { WhatsAppChatLabel, WhatsAppLabel } from "../../models/WhatsAppLabel.js";
import { WhatsAppMessage } from "../../models/WhatsAppMessage.js";
import { emitToUser } from "../../socket.js";
import { phoneKey } from "./leads.js";
import { socketOf, WhatsAppError } from "./service.js";

/* ────────────────────────────────────────────────────────────────────────────
   WhatsApp Business labels (2026-12-07) — models/WhatsAppLabel.ts.

   WhatsApp tells a linked device its labels and the chats they are on as they
   change ("labels.edit", "labels.association"); the ones made before the link
   come with the account's settings when it is linked, or when they are asked
   for again (syncLabels). Ordinary WhatsApp has no labels.
──────────────────────────────────────────────────────────────────────────── */

const oid = (id: string) => new Types.ObjectId(id);
const digits = (v: string) => v.replace(/\D/g, "");
/** The CRM's chat of a WhatsApp chat id, where it is a number's; "" for a private (@lid) one or a group. */
const chatOfJid = (jid: string) => (/@s\.whatsapp\.net$/.test(jid) ? digits(jid.split("@")[0]!.split(":")[0]!) : "");

export type LabelIn = { id?: string | null; name?: string | null; color?: number | null; deleted?: boolean | null };

/** A label as WhatsApp just told it: made, renamed, recoloured or deleted (its chats let go of it then). */
export async function keepLabel(ownerId: string, label: LabelIn): Promise<boolean> {
  const labelId = String(label.id ?? "").trim();
  if (!labelId || !Types.ObjectId.isValid(ownerId)) return false;
  const deleted = label.deleted === true;
  const set: Record<string, unknown> = { deleted };
  if (typeof label.name === "string") set.name = label.name.trim().slice(0, 100);
  if (typeof label.color === "number" && Number.isFinite(label.color)) set.color = Math.max(0, Math.min(19, Math.round(label.color)));
  await WhatsAppLabel.updateOne({ owner: oid(ownerId), labelId }, { $set: set }, { upsert: true });
  if (deleted) await WhatsAppChatLabel.deleteMany({ owner: oid(ownerId), labelId });
  emitToUser(ownerId, "whatsapp_update", { chat: "" });
  return true;
}

/** A label put on a chat, or taken off it, as WhatsApp just told it. Labels on single messages are not kept. */
export async function keepChatLabel(ownerId: string, a: { type?: string; chatId?: string; labelId?: string }, how: "add" | "remove"): Promise<boolean> {
  const jid = String(a.chatId ?? ""); const labelId = String(a.labelId ?? "").trim();
  if (a.type !== "label_jid" || !jid || !labelId || /@g\.us$|@broadcast$|@newsletter$/.test(jid) || !Types.ObjectId.isValid(ownerId)) return false;
  const owner = oid(ownerId);
  if (how === "remove") {
    await WhatsAppChatLabel.deleteMany({ owner, jid, labelId });
  } else {
    // The CRM's chat: the number's own, else the one a kept message of that private id is in.
    const chat = chatOfJid(jid) || (await WhatsAppMessage.findOne({ owner, jid }).select("chat").lean<{ chat?: string } | null>())?.chat || "";
    const put = await WhatsAppChatLabel.updateOne({ owner, jid, labelId }, { $set: { chat }, $setOnInsert: { at: new Date() } }, { upsert: true });
    // Just put on (not one told again, and not the phone's old ones being loaded): its lead takes the label's status.
    if (put.upsertedCount && chat && !syncing.has(ownerId)) {
      await labelStatusToLead(ownerId, chat, labelId).catch((err) => console.warn("[whatsapp label] status not set", err instanceof Error ? err.message : err));
    }
    // A label first heard of through a chat: there, nameless, until WhatsApp names it.
    await WhatsAppLabel.updateOne({ owner, labelId }, { $setOnInsert: { name: "", color: 0, deleted: false } }, { upsert: true });
  }
  emitToUser(ownerId, "whatsapp_update", { chat: chatOfJid(jid) });
  return true;
}

/**
 * A label just put on a chat: when the label is tied to a lead status (setLabelStatus), the lead of that number — one
 * still being worked, not a student — is put in it (the user, 2026-12-07: "labels map with the lead's status — when the
 * label changes it changes the lead's status"). One way: a status changed in the CRM touches no label.
 */
export async function labelStatusToLead(ownerId: string, chat: string, labelId: string): Promise<{ lead: string; status: string } | null> {
  const label = await WhatsAppLabel.findOne({ owner: oid(ownerId), labelId, deleted: { $ne: true } }).lean();
  if (!label?.status || !/^\d{9,15}$/.test(chat)) return null;
  const { movableLead, moveLeadAuto } = await import("./followups.js");
  const lead = await movableLead(ownerId, phoneKey(chat), label.status);
  if (!lead) return null;
  await moveLeadAuto(lead, label.status, label.lostReason ?? "", `the WhatsApp label "${label.name || labelId}" was put on their chat`);
  return { lead: String(lead.id), status: label.status };
}

/** A label tied to a lead status ("" unties it; Lost with its reason). Nothing moves until the label is next put on a chat. */
export async function setLabelStatus(ownerId: string, labelId: string, status: string, lostReason: string): Promise<void> {
  const { LABEL_STATUSES, isLostReason } = await import("./followups.js");
  if (status && !(LABEL_STATUSES as readonly string[]).includes(status)) throw new WhatsAppError("A label can't set that status", 400);
  if (status === "lost" && !isLostReason(lostReason)) throw new WhatsAppError("Pick why the lead is lost", 400);
  const done = await WhatsAppLabel.updateOne({ owner: oid(ownerId), labelId, deleted: { $ne: true } }, { $set: { status, lostReason: status === "lost" ? lostReason : "" } });
  if (!done.matchedCount) throw new WhatsAppError("No such label on this WhatsApp", 404);
  emitToUser(ownerId, "whatsapp_update", { chat: "" });
}

/** WhatsApp's own chat lists, which it tells a linked device as labels — not ones to put on a chat. */
const BUILT_IN_LIST = /^(unread|favou?rites|groups|communities|drafts)$/i;
const isHidden = (d: { name?: string; hidden?: boolean }) => (typeof d.hidden === "boolean" ? d.hidden : BUILT_IN_LIST.test(String(d.name ?? "").trim()));

export type LabelView = { id: string; name: string; color: number; status: string; lostReason: string; hidden: boolean };
/** The account's labels (not the deleted ones), by name — the hidden ones too when `all`. */
export async function labelsOf(ownerId: string, all = false): Promise<LabelView[]> {
  if (!Types.ObjectId.isValid(ownerId)) return [];
  const docs = await WhatsAppLabel.find({ owner: oid(ownerId), deleted: { $ne: true } }).lean();
  return docs.map((d) => ({ id: d.labelId, name: d.name || `Label ${d.labelId}`, color: d.color ?? 0, status: d.status ?? "", lostReason: d.lostReason ?? "", hidden: isHidden(d) }))
    .filter((l) => all || !l.hidden)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** A label kept out of the CRM's lists, or brought back (the Labels setup). Nothing changes on WhatsApp. */
export async function setLabelHidden(ownerId: string, labelId: string, hidden: boolean): Promise<void> {
  const done = await WhatsAppLabel.updateOne({ owner: oid(ownerId), labelId, deleted: { $ne: true } }, { $set: { hidden } });
  if (!done.matchedCount) throw new WhatsAppError("No such label on this WhatsApp", 404);
  emitToUser(ownerId, "whatsapp_update", { chat: "" });
}

/** Which labels each chat carries: asked by the CRM's chat, or by WhatsApp's own id of it (a private-id chat). */
export async function chatLabelsOf(ownerId: string): Promise<(chat: string, jid?: string) => string[]> {
  if (!Types.ObjectId.isValid(ownerId)) return () => [];
  const live = new Set((await labelsOf(ownerId)).map((l) => l.id));
  const by = new Map<string, Set<string>>();
  for (const a of await WhatsAppChatLabel.find({ owner: oid(ownerId) }).select("jid chat labelId").lean()) {
    if (!live.has(a.labelId)) continue;
    for (const k of [a.chat && `c:${a.chat}`, `j:${a.jid}`]) if (k) (by.get(k) ?? by.set(k, new Set()).get(k)!).add(a.labelId);
  }
  return (chat, jid) => [...new Set([...(by.get(`c:${chat}`) ?? []), ...(jid ? by.get(`j:${jid}`) ?? [] : [])])];
}

/** The chats a label was put on since a moment (the chat list's "Label changed today"). */
export async function chatsLabelledSince(ownerId: string, since: Date): Promise<(chat: string, jid?: string) => boolean> {
  if (!Types.ObjectId.isValid(ownerId)) return () => false;
  const keys = new Set<string>();
  for (const a of await WhatsAppChatLabel.find({ owner: oid(ownerId), at: { $gte: since } }).select("jid chat").lean()) {
    if (a.chat) keys.add(`c:${a.chat}`);
    keys.add(`j:${a.jid}`);
  }
  return (chat, jid) => keys.has(`c:${chat}`) || (!!jid && keys.has(`j:${jid}`));
}

type Mapping = { getLIDForPN?: (pn: string) => Promise<string | null>; getPNForLID?: (lid: string) => Promise<string | null> };

/**
 * Every address WhatsApp may know a chat by: its number's, and its private id (LID). The phone files a chat under one
 * of the two, and a label sent under the other lands on no chat there (2026-12-07: labels put on from the CRM did not
 * show in the WhatsApp app).
 */
async function addressesOf(sock: NonNullable<ReturnType<typeof socketOf>>, chat: string, lastJid: string): Promise<string[]> {
  const map = (sock as unknown as { signalRepository?: { lidMapping?: Mapping } }).signalRepository?.lidMapping;
  const plain = (jid: string | null | undefined) => (jid ? jid.replace(/:\d+@/, "@") : "");   // no device part
  const out = new Set<string>();
  if (lastJid) out.add(lastJid);
  let pn = /^\d{9,15}$/.test(chat) ? `${chat}@s.whatsapp.net` : /@s\.whatsapp\.net$/.test(lastJid) ? lastJid : "";
  let lid = /@lid$/.test(lastJid) ? lastJid : "";
  if (!pn && lid) pn = plain(await map?.getPNForLID?.(lid).catch(() => null));
  if (!lid && pn) lid = plain(await map?.getLIDForPN?.(pn).catch(() => null));
  if (pn) out.add(pn);
  if (lid) out.add(lid);
  return [...out];
}

type Sock = NonNullable<ReturnType<typeof socketOf>>;
type Node = { tag?: string; attrs?: Record<string, string>; content?: unknown };
const kids = (n: Node | undefined, tag: string): Node[] => (Array.isArray(n?.content) ? (n!.content as Node[]).filter((c) => c?.tag === tag) : []);

/**
 * WhatsApp's answers to changes of the account's settings, watched while something is sent (2026-12-08). It answers a
 * refused change inside an otherwise fine reply (`<collection type="error">`), which the library never reads — so a
 * refused label looked added here, and left the link's copy of the settings one step out of line, which then lost the
 * next change made on the phone. `stop()` gives what was refused, in WhatsApp's own words.
 */
function watchRefusals(sock: Sock): { stop: () => string[] } {
  const ws = (sock as unknown as { ws?: { on?: (e: string, f: (n: Node) => void) => void; off?: (e: string, f: (n: Node) => void) => void } }).ws;
  const found: string[] = [];
  const on = (frame: Node) => {
    if (frame?.tag !== "iq") return;
    for (const sync of kids(frame, "sync")) for (const c of kids(sync, "collection")) {
      if (c.attrs?.type !== "error") continue;
      const e = kids(c, "error")[0]?.attrs ?? {};
      found.push(`${c.attrs?.name ?? "settings"}${e.code ? ` ${e.code}` : ""}${e.text ? ` ${e.text}` : ""}`);
    }
  };
  ws?.on?.("frame", on);
  return { stop: () => { ws?.off?.("frame", on); return found; } };
}

const syncing = new Set<string>();
type Collection = "regular" | "regular_high" | "regular_low";
/**
 * The account's settings read from WhatsApp again from the start — every label and the chats it is on, as when a phone
 * is first linked. While it runs the labels told are old ones: they move no lead. Gives what WhatsApp refused.
 */
async function rereadSettings(ownerId: string, sock: Sock, names: readonly Collection[]): Promise<string[]> {
  if (syncing.has(ownerId)) throw new WhatsAppError("Already loading the labels — a moment", 409);
  syncing.add(ownerId);
  const watch = watchRefusals(sock);
  try {
    await sock.authState.keys.set({ "app-state-sync-version": Object.fromEntries(names.map((n) => [n, null])) } as never);
    await sock.resyncAppState(names, true);
    // The events land a moment after the read.
    await new Promise((r) => setTimeout(r, SETTLE_MS));
    return watch.stop();
  } catch (err) {
    watch.stop();
    throw new WhatsAppError(`WhatsApp didn't send the labels: ${err instanceof Error ? err.message : String(err)}`, 502);
  } finally { syncing.delete(ownerId); }
}
let SETTLE_MS = 1500;
/** For the checks: no waiting. */
export const setSettleForCheck = (ms: number) => { SETTLE_MS = ms; };

/** The kind of address ("lid" / "pn") WhatsApp refused a label under, per account: not tried again while the server runs. */
const refusedForms = new Map<string, Set<string>>();
const formOf = (jid: string) => (/@lid$/.test(jid) ? "lid" : "pn");

/**
 * A label put on a chat (or taken off) from the CRM: done on WhatsApp itself — so on the phone too — then kept here.
 * It goes under every address of the chat (addressesOf); enough that WhatsApp takes one. WhatsApp's answer is read
 * (watchRefusals): a refused change is tried once more after the settings are read afresh, and said plainly if it is
 * refused again — never shown as done.
 */
export async function setChatLabel(ownerId: string, chat: string, labelId: string, on: boolean): Promise<void> {
  const sock = socketOf(ownerId);
  if (!sock) throw new WhatsAppError("Your WhatsApp isn't linked right now — link it and try again", 409);
  const label = await WhatsAppLabel.findOne({ owner: oid(ownerId), labelId, deleted: { $ne: true } }).lean();
  if (!label) throw new WhatsAppError("No such label on this WhatsApp", 404);
  const last = await WhatsAppMessage.findOne({ owner: oid(ownerId), chat }).sort({ at: -1, _id: -1 }).select("jid").lean<{ jid?: string } | null>();
  const all = await addressesOf(sock, chat, last?.jid ?? "");
  if (!all.length) throw new WhatsAppError("No such chat", 404);
  const skip = refusedForms.get(ownerId);
  const jids = skip?.size && all.some((j) => !skip.has(formOf(j))) ? all.filter((j) => !skip.has(formOf(j))) : all;

  const send = async (jid: string): Promise<{ ok: boolean; refused?: boolean; why?: string }> => {
    const watch = watchRefusals(sock);
    try {
      if (on) await sock.addChatLabel(jid, labelId); else await sock.removeChatLabel(jid, labelId);
    } catch (err) { watch.stop(); return { ok: false, why: err instanceof Error ? err.message : String(err) }; }
    const refused = watch.stop();
    return refused.length ? { ok: false, refused: true, why: refused.join("; ") } : { ok: true };
  };
  // A refusal leaves the link's copy of the settings out of line: read afresh before anything else is sent.
  const heal = () => rereadSettings(ownerId, sock, ["regular"]).catch((err) => { console.warn("[whatsapp label] settings not re-read", err instanceof Error ? err.message : err); return []; });

  const taken: string[] = [], refusedJids: string[] = []; let why = "", retried = false;
  for (const jid of jids) {
    let r = await send(jid);
    if (r.refused) {
      console.warn(`[whatsapp label] WhatsApp refused ${on ? "adding" : "removing"} label ${labelId} (${formOf(jid)} address): ${r.why}`);
      await heal();
      if (!retried) {
        retried = true;
        r = await send(jid);
        if (r.refused) { console.warn(`[whatsapp label] refused again after re-reading the settings: ${r.why}`); await heal(); }
      }
    }
    if (r.ok) taken.push(jid); else { why = r.why ?? why; if (r.refused) refusedJids.push(jid); }
  }
  // What the library took for done but WhatsApp refused is not kept here.
  if (on && refusedJids.length) await WhatsAppChatLabel.deleteMany({ owner: oid(ownerId), labelId, jid: { $in: refusedJids } });
  if (!taken.length) {
    emitToUser(ownerId, "whatsapp_update", { chat });
    throw new WhatsAppError(refusedJids.length ? `WhatsApp refused the label (${why}). Recheck the labels in Labels setup and try again.` : `WhatsApp didn't take the label: ${why}`, 502);
  }
  // An address WhatsApp refuses while it takes the other is not tried again.
  if (refusedJids.length) refusedForms.set(ownerId, new Set([...(skip ?? []), ...refusedJids.map(formOf)]));
  if (!on) {
    // Off under every address it may have been kept by.
    await WhatsAppChatLabel.deleteMany({ owner: oid(ownerId), labelId, $or: [{ jid: { $in: all } }, { chat }] });
    emitToUser(ownerId, "whatsapp_update", { chat });
    return;
  }
  // Kept once, under the first address WhatsApp took (the lead's status moves once).
  await keepChatLabel(ownerId, { type: "label_jid", chatId: taken[0]!, labelId }, "add");
  await WhatsAppChatLabel.updateOne({ owner: oid(ownerId), jid: taken[0]!, labelId }, { $set: { chat } });
}

export type LabelReport = { labels: number; chats: number; newLabels: number; newChats: number; hidden: number; problems: string[] };
/**
 * Recheck (2026-12-08; was "Load labels from the phone"): every label and the chats it is on, asked of WhatsApp again
 * from the start — the ones made before the link, and any a refused change made the link miss. Says what it found.
 */
export async function syncLabels(ownerId: string): Promise<LabelReport> {
  const sock = socketOf(ownerId);
  if (!sock) throw new WhatsAppError("Your WhatsApp isn't linked right now — link it and try again", 409);
  const owner = oid(ownerId);
  const count = async () => ({ labels: await WhatsAppLabel.countDocuments({ owner, deleted: { $ne: true } }), chats: (await WhatsAppChatLabel.distinct("jid", { owner })).length });
  const before = await count();
  const problems = await rereadSettings(ownerId, sock, ["regular", "regular_high", "regular_low"]);
  if (problems.length) console.warn(`[whatsapp label] recheck: WhatsApp refused ${problems.join("; ")}`);
  refusedForms.delete(ownerId);
  const after = await count();
  const all = await labelsOf(ownerId, true);
  return { labels: all.filter((l) => !l.hidden).length, chats: after.chats, newLabels: Math.max(0, after.labels - before.labels), newChats: Math.max(0, after.chats - before.chats), hidden: all.filter((l) => l.hidden).length, problems };
}
