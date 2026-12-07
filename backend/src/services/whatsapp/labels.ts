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

export type LabelView = { id: string; name: string; color: number; status: string; lostReason: string };
/** The account's labels (not the deleted ones), by name. */
export async function labelsOf(ownerId: string): Promise<LabelView[]> {
  if (!Types.ObjectId.isValid(ownerId)) return [];
  const docs = await WhatsAppLabel.find({ owner: oid(ownerId), deleted: { $ne: true } }).lean();
  return docs.map((d) => ({ id: d.labelId, name: d.name || `Label ${d.labelId}`, color: d.color ?? 0, status: d.status ?? "", lostReason: d.lostReason ?? "" }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** Which labels each chat carries: asked by the CRM's chat, or by WhatsApp's own id of it (a private-id chat). */
export async function chatLabelsOf(ownerId: string): Promise<(chat: string, jid?: string) => string[]> {
  if (!Types.ObjectId.isValid(ownerId)) return () => [];
  const live = new Set((await WhatsAppLabel.find({ owner: oid(ownerId), deleted: { $ne: true } }).select("labelId").lean()).map((l) => l.labelId));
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

/**
 * A label put on a chat (or taken off) from the CRM: done on WhatsApp itself — so on the phone too — then kept here.
 * It goes under every address of the chat (addressesOf); enough that WhatsApp takes one.
 */
export async function setChatLabel(ownerId: string, chat: string, labelId: string, on: boolean): Promise<void> {
  const sock = socketOf(ownerId);
  if (!sock) throw new WhatsAppError("Your WhatsApp isn't linked right now — link it and try again", 409);
  const label = await WhatsAppLabel.findOne({ owner: oid(ownerId), labelId, deleted: { $ne: true } }).lean();
  if (!label) throw new WhatsAppError("No such label on this WhatsApp", 404);
  const last = await WhatsAppMessage.findOne({ owner: oid(ownerId), chat }).sort({ at: -1, _id: -1 }).select("jid").lean<{ jid?: string } | null>();
  const jids = await addressesOf(sock, chat, last?.jid ?? "");
  if (!jids.length) throw new WhatsAppError("No such chat", 404);
  const taken: string[] = []; let why = "";
  for (const jid of jids) {
    try {
      if (on) await sock.addChatLabel(jid, labelId); else await sock.removeChatLabel(jid, labelId);
      taken.push(jid);
    } catch (err) { why = err instanceof Error ? err.message : String(err); }
  }
  if (!taken.length) throw new WhatsAppError(`WhatsApp didn't take the label: ${why}`, 502);
  if (!on) {
    // Off under every address it may have been kept by.
    await WhatsAppChatLabel.deleteMany({ owner: oid(ownerId), labelId, $or: [{ jid: { $in: jids } }, { chat }] });
    emitToUser(ownerId, "whatsapp_update", { chat });
    return;
  }
  // Kept once, under the first address WhatsApp took (the lead's status moves once).
  await keepChatLabel(ownerId, { type: "label_jid", chatId: taken[0]!, labelId }, "add");
  await WhatsAppChatLabel.updateOne({ owner: oid(ownerId), jid: taken[0]!, labelId }, { $set: { chat } });
}

const syncing = new Set<string>();
/**
 * The labels made before this was built (or before the link): the account's settings are asked of WhatsApp again from
 * the start, which tells every label and the chats it is on — as it does when a phone is first linked. On request only.
 */
export async function syncLabels(ownerId: string): Promise<{ labels: number; chats: number }> {
  const sock = socketOf(ownerId);
  if (!sock) throw new WhatsAppError("Your WhatsApp isn't linked right now — link it and try again", 409);
  if (syncing.has(ownerId)) throw new WhatsAppError("Already loading the labels — a moment", 409);
  syncing.add(ownerId);
  try {
    const names = ["regular", "regular_high", "regular_low"] as const;
    // Read from the beginning, not from where the link has got to.
    await sock.authState.keys.set({ "app-state-sync-version": Object.fromEntries(names.map((n) => [n, null])) } as never);
    await sock.resyncAppState(names, true);
  } catch (err) {
    syncing.delete(ownerId);
    throw new WhatsAppError(`WhatsApp didn't send the labels: ${err instanceof Error ? err.message : String(err)}`, 502);
  }
  // The events land a moment after the read — still the phone's old labels, which move no lead.
  await new Promise((r) => setTimeout(r, 1500));
  syncing.delete(ownerId);
  const owner = oid(ownerId);
  return { labels: await WhatsAppLabel.countDocuments({ owner, deleted: { $ne: true } }), chats: (await WhatsAppChatLabel.distinct("jid", { owner })).length };
}
