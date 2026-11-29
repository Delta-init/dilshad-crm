import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { Types } from "mongoose";
import { Lead } from "../../models/Lead.js";
import { Team } from "../../models/Team.js";
import { User } from "../../models/User.js";
import { WhatsAppMessage } from "../../models/WhatsAppMessage.js";
import {
  WhatsAppCampaign, WhatsAppCampaignSend, WhatsAppOptOut,
  type CampaignCurrency, type ICampaignFile, type ICampaignMessage, type IWhatsAppCampaign,
} from "../../models/WhatsAppCampaign.js";
import { getAppSettings, isWithinWorkingHours } from "../settingsService.js";
import { isStudentKey } from "./chatExtras.js";
import { phoneKey } from "./leads.js";
import { connectedOwnerIds, intlNumbers, isConnected, mediaPath, sendFile, sendText, status, whatsappEnabled } from "./service.js";

/*
 * WhatsApp campaigns (2026-11-29) — see models/WhatsAppCampaign.ts for what one is.
 *
 * How it sends, and why that slowly: two people, then a wait of about two minutes, then the next two — never more
 * than the day's limit, any day of the week but only inside the working hours' times, only while the sender's WhatsApp is linked. A linked personal
 * number that sends a lot at once is the one WhatsApp bans, and a ban costs that person their chats. The pace lowers
 * that risk; it does not remove it.
 *
 * Who gets it: the team's leads that are still open (not closed, lost, a repeat or a wrong number), one message per
 * number, priced by the number's country — the Gulf in dirhams, India in rupees, anywhere else none. Not a student,
 * not anybody who answered "stop", and — unless the campaign says otherwise — only somebody who already has a chat
 * with the sender.
 */

export class CampaignError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const MIN = 60_000;
/** Two at a time. */
const BATCH = 2;
/** Between the two of a batch: a few seconds, as a person would. */
const within = () => 6_000 + Math.floor(Math.random() * 6_000);
/** Between batches: about two minutes, never the same twice. */
const between = () => 110_000 + Math.floor(Math.random() * 30_000);
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

/** A lead in one of these is not written to. */
export const NOT_OPEN = ["closed", "lost", "repeated", "wrong_number"];

/**
 * When a campaign may send: every day of the week (the user, 2026-11-29: "enable Sunday also"), between the hours the
 * CRM's working day starts and ends, in its timezone. The working *days* are for the staff's clocks, not for this.
 */
const inSendingHours = (settings: Awaited<ReturnType<typeof getAppSettings>>, at: Date) =>
  isWithinWorkingHours({ workingHours: { ...settings.workingHours, days: [0, 1, 2, 3, 4, 5, 6] } }, at);
const GULF = ["971", "966", "974", "965", "968", "973"];

/** Which price a number gets, by its country code: the Gulf dirhams, India rupees, anywhere else none. */
export function currencyOf(intl: string): CampaignCurrency | null {
  if (GULF.some((code) => intl.startsWith(code))) return "AED";
  if (intl.startsWith("91") && intl.length === 12) return "INR";
  return null;
}

/** "stop", "unsubscribe" and the like, as the whole of what they wrote — not a sentence that happens to have the word. */
export const isStop = (text: string) => /^\s*(stop|unsubscribe|opt ?out|no more|remove me)\s*[.!]*\s*$/i.test(text);

const startOfDubaiDay = (now: Date) => {
  const local = new Date(now.getTime() + 4 * 60 * MIN);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - 4 * 60 * MIN);
};

const oid = (id: string, what: string) => {
  if (!/^[a-f0-9]{24}$/.test(id)) throw new CampaignError(`No such ${what}`, 404);
  return new Types.ObjectId(id);
};

function parseMessage(raw: unknown, currency: CampaignCurrency): ICampaignMessage {
  const r = (raw ?? {}) as Record<string, unknown>;
  const f = r.file as Record<string, unknown> | null | undefined;
  const file: ICampaignFile | null = f && typeof f.file === "string" && /^followups\/[\w-]+\.\w{1,10}$/.test(f.file)
    ? { file: f.file, name: String(f.name ?? "").slice(0, 200), mime: String(f.mime ?? "").slice(0, 100), size: Number(f.size) || 0 }
    : null;
  const text = String(r.text ?? "").trim();
  if (text.length > 1000) throw new CampaignError(`The ${currency} message is at most 1,000 characters`);
  return { text, file };
}

/** What a campaign is made of, checked: a name, a sender, a team, a limit of 1 to 300 a day, and the two messages. */
async function parse(input: Record<string, unknown>) {
  const name = String(input.name ?? "").trim().slice(0, 120);
  if (!name) throw new CampaignError("Give the campaign a name");
  const sender = oid(String(input.sender ?? ""), "sender");
  const team = oid(String(input.team ?? ""), "team");
  if (!(await User.exists({ _id: sender }))) throw new CampaignError("No such sender", 404);
  if (!(await Team.exists({ _id: team }))) throw new CampaignError("No such team", 404);
  const dailyLimit = Math.round(Number(input.dailyLimit ?? 80));
  if (!Number.isFinite(dailyLimit) || dailyLimit < 1 || dailyLimit > 300) throw new CampaignError("The daily limit is 1 to 300 messages");
  const m = (input.messages ?? {}) as Record<string, unknown>;
  const messages = { AED: parseMessage(m.AED, "AED"), INR: parseMessage(m.INR, "INR") };
  if (!messages.AED.text && !messages.AED.file && !messages.INR.text && !messages.INR.file) throw new CampaignError("Add what it sends: words or a poster, for AED, INR or both");
  return { name, sender, team, dailyLimit, messages, onlyChatted: input.onlyChatted !== false };
}

const has = (m: ICampaignMessage | undefined) => !!m && (!!m.text || !!m.file);

export async function createCampaign(input: Record<string, unknown>, byName: string) {
  return WhatsAppCampaign.create({ ...(await parse(input)), createdByName: byName });
}

/**
 * Changed while it is a draft, or paused. A paused one nobody has been sent yet goes back to a draft — its list is
 * thrown away and made again at the next Start, so the sender, the team and who it goes to can all change. Once
 * somebody has been sent it, the list stands: only the name, the words and posters (for those still waiting) and the
 * daily limit change.
 */
export async function updateCampaign(id: string, input: Record<string, unknown>) {
  const c = await WhatsAppCampaign.findById(oid(id, "campaign"));
  if (!c) throw new CampaignError("No such campaign", 404);
  if (c.status === "running") throw new CampaignError("Pause the campaign first, then change it.", 409);
  if (c.status === "done") throw new CampaignError("This campaign has finished. Make a new one.", 409);
  const next = await parse(input);
  if (c.status === "paused") {
    const gone = await WhatsAppCampaignSend.countDocuments({ campaign: c._id, status: { $in: ["sent", "failed", "sending"] } });
    if (gone) {
      if (String(next.sender) !== String(c.sender) || String(next.team) !== String(c.team) || next.onlyChatted !== c.onlyChatted) {
        throw new CampaignError("Some have already been sent this campaign, so its sender, team and who it goes to stay as they are. Make a new campaign for that.", 409);
      }
    } else {
      await WhatsAppCampaignSend.deleteMany({ campaign: c._id });
      c.status = "draft";
      c.startedAt = null;
      c.nextBatchAt = null;
    }
  }
  Object.assign(c, next);
  await c.save();
  return c;
}

type Row = { lead: Types.ObjectId; leadName: string; key: string; chat: string; currency: CampaignCurrency };

/**
 * Who a campaign would write to, and who it leaves out and why — worked out fresh, nothing saved. One row per number:
 * a number on two leads is written to once.
 */
export async function audience(c: Pick<IWhatsAppCampaign, "sender" | "team" | "onlyChatted" | "messages">) {
  const [optedOut, chatted] = await Promise.all([
    WhatsAppOptOut.distinct("key") as Promise<string[]>,
    c.onlyChatted ? (WhatsAppMessage.distinct("key", { owner: c.sender }) as Promise<string[]>) : Promise.resolve([] as string[]),
  ]);
  const out = new Set(optedOut), known = new Set(chatted);
  const rows: Row[] = [];
  const seen = new Set<string>();
  const left = { notOpen: 0, noNumber: 0, otherCountry: 0, noMessageForCurrency: 0, optedOut: 0, neverChatted: 0, sameNumber: 0 };
  const cursor = Lead.find({ team: c.team }).select("name phone status").lean<{ _id: Types.ObjectId; name?: string; phone?: string; status?: string }>().cursor();
  for await (const lead of cursor) {
    if (NOT_OPEN.includes(String(lead.status))) { left.notOpen++; continue; }
    const chat = intlNumbers(lead.phone)[0];
    const key = chat ? phoneKey(chat) : "";
    if (!chat || !key) { left.noNumber++; continue; }
    const currency = currencyOf(chat);
    if (!currency) { left.otherCountry++; continue; }
    if (!has(c.messages[currency])) { left.noMessageForCurrency++; continue; }
    if (out.has(key)) { left.optedOut++; continue; }
    if (c.onlyChatted && !known.has(key)) { left.neverChatted++; continue; }
    if (seen.has(key)) { left.sameNumber++; continue; }
    seen.add(key);
    rows.push({ lead: lead._id, leadName: String(lead.name ?? ""), key, chat, currency });
  }
  return { rows, left, byCurrency: { AED: rows.filter((r) => r.currency === "AED").length, INR: rows.filter((r) => r.currency === "INR").length } };
}

/** A campaign with where it has got to. */
export async function describe(c: IWhatsAppCampaign) {
  const counts = await WhatsAppCampaignSend.aggregate<{ _id: string; n: number }>([{ $match: { campaign: c._id } }, { $group: { _id: "$status", n: { $sum: 1 } } }]);
  const by = Object.fromEntries(counts.map((x) => [x._id, x.n])) as Record<string, number>;
  const [sender, team, sentToday] = await Promise.all([
    User.findById(c.sender).select("name").lean<{ name?: string } | null>(),
    Team.findById(c.team).select("name").lean<{ name?: string } | null>(),
    WhatsAppCampaignSend.countDocuments({ campaign: c._id, status: "sent", sentAt: { $gte: startOfDubaiDay(new Date()) } }),
  ]);
  // Sending, yet nothing going: why, in words.
  let waitingFor = "";
  if (c.status === "running") {
    const settings = await getAppSettings();
    const wh = settings.workingHours;
    if (!isConnected(String(c.sender))) waitingFor = `${sender?.name || "The sender"}'s WhatsApp is not linked — it carries on when it is linked again`;
    else if (!inSendingHours(settings, new Date())) waitingFor = `Outside sending hours (every day, ${wh.start}–${wh.end}, ${wh.timezone}) — it sends when they begin`;
    else if (sentToday >= c.dailyLimit) waitingFor = `Today's limit of ${c.dailyLimit} is reached — it carries on tomorrow`;
  }
  return {
    waitingFor,
    id: String(c._id), name: c.name, status: c.status, onlyChatted: c.onlyChatted, dailyLimit: c.dailyLimit, messages: c.messages,
    sender: { id: String(c.sender), name: sender?.name ?? "", linked: isConnected(String(c.sender)) },
    team: { id: String(c.team), name: team?.name ?? "" },
    startedAt: c.startedAt, nextBatchAt: c.nextBatchAt, createdByName: c.createdByName, createdAt: c.createdAt,
    progress: { waiting: (by.waiting ?? 0) + (by.sending ?? 0), sent: by.sent ?? 0, failed: by.failed ?? 0, skipped: by.skipped ?? 0, sentToday },
  };
}

export const listCampaigns = async () => Promise.all((await WhatsAppCampaign.find().sort({ createdAt: -1 }).limit(50)).map(describe));

export async function campaignById(id: string) {
  const c = await WhatsAppCampaign.findById(oid(id, "campaign"));
  if (!c) throw new CampaignError("No such campaign", 404);
  return c;
}

/** When each of these numbers first wrote to the sender on WhatsApp. A number that never wrote is not in the answer. */
async function firstMessages(sender: Types.ObjectId, keys: string[]): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  for (let i = 0; i < keys.length; i += 500) {
    const found = await WhatsAppMessage.aggregate<{ _id: string; at: Date }>([
      { $match: { owner: sender, direction: "in", key: { $in: keys.slice(i, i + 500) } } },
      { $group: { _id: "$key", at: { $min: "$at" } } },
    ]);
    for (const f of found) out.set(f._id, f.at);
  }
  return out;
}

/** Rows made before the list kept the first-message date: filled now, once. */
async function fillFirstMessages(c: IWhatsAppCampaign): Promise<void> {
  const rows = await WhatsAppCampaignSend.find({ campaign: c._id, firstMessageAt: { $exists: false } }).select("key").limit(5000).lean<{ _id: Types.ObjectId; key: string }[]>();
  if (!rows.length) return;
  const first = await firstMessages(c.sender, rows.map((r) => r.key));
  await WhatsAppCampaignSend.bulkWrite(rows.map((r) => ({ updateOne: { filter: { _id: r._id }, update: { $set: { firstMessageAt: first.get(r.key) ?? null } } } })), { ordered: false });
}

export const SEND_PAGE_SIZES = [25, 50, 100, 200];
/** The country codes a campaign writes to, longest first. */
export const COUNTRY_CODES = [...GULF, "91"];
const dubaiDay = (v: string, end: boolean) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T${end ? "23:59:59.999" : "00:00:00.000"}+04:00`) : null);

/**
 * A campaign's list, a page at a time: by status, a search in the name or the number, the number's country code, and
 * the days (Dubai) between which the person first wrote to the sender.
 */
export async function listSends(id: string, f: { status?: string; q?: string; code?: string; from?: string; to?: string; page?: number; limit?: number }) {
  const c = await campaignById(id);
  await fillFirstMessages(c);
  const and: Record<string, unknown>[] = [{ campaign: c._id }];
  if (f.status && ["waiting", "sent", "failed", "skipped"].includes(f.status)) and.push({ status: f.status === "waiting" ? { $in: ["waiting", "sending"] } : f.status });
  if (f.code && COUNTRY_CODES.includes(f.code)) and.push({ chat: { $regex: `^${f.code}` } });
  const q = String(f.q ?? "").trim().slice(0, 60);
  if (q) {
    const digits = q.replace(/\D/g, "");
    const or: Record<string, unknown>[] = [{ leadName: { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } }];
    if (digits.length >= 3) or.push({ chat: { $regex: digits } });
    and.push({ $or: or });
  }
  const from = dubaiDay(String(f.from ?? ""), false), to = dubaiDay(String(f.to ?? ""), true);
  if (from || to) and.push({ firstMessageAt: { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) } });
  const limit = SEND_PAGE_SIZES.includes(Number(f.limit)) ? Number(f.limit) : 50;
  const page = Math.max(1, Math.floor(Number(f.page)) || 1);
  const [rows, total] = await Promise.all([
    WhatsAppCampaignSend.find({ $and: and }).sort({ sentAt: -1, _id: 1 }).skip((page - 1) * limit).limit(limit).lean(),
    WhatsAppCampaignSend.countDocuments({ $and: and }),
  ]);
  return {
    total, page, limit,
    rows: rows.map((r) => ({ id: String(r._id), lead: String(r.lead), name: r.leadName, chat: r.chat, currency: r.currency, status: r.status, reason: r.reason, sentAt: r.sentAt, firstMessageAt: r.firstMessageAt ?? null })),
  };
}

/**
 * Started: the list is made now — who it goes to is settled at this moment — and the sending begins on the next
 * turn of the clock. Started again after a pause: carries on down the same list.
 */
export async function startCampaign(id: string) {
  const c = await campaignById(id);
  if (c.status === "done") throw new CampaignError("This campaign has finished", 409);
  if (c.status === "running") return c;
  if (!isConnected(String(c.sender))) throw new CampaignError("The sender's WhatsApp is not linked. Link it first.", 409);
  if (c.status === "draft") {
    const { rows } = await audience(c);
    if (!rows.length) throw new CampaignError("Nobody to send to: no open lead of this team matches");
    const first = await firstMessages(c.sender, rows.map((r) => r.key));
    await WhatsAppCampaignSend.insertMany(rows.map((r) => ({ ...r, campaign: c._id, status: "waiting", firstMessageAt: first.get(r.key) ?? null })), { ordered: false }).catch((err: { code?: number }) => {
      // A number already on the list (a second press of Start): the list stands as it is.
      if (err?.code !== 11000) throw err;
    });
    c.startedAt = new Date();
    c.optOutReadAt = c.startedAt;
  }
  c.status = "running";
  c.nextBatchAt = new Date();
  await c.save();
  return c;
}

export async function pauseCampaign(id: string) {
  const c = await campaignById(id);
  if (c.status === "running") { c.status = "paused"; await c.save(); }
  return c;
}

/** One message of a campaign to one number: the poster with the words under it, or the words alone. */
async function deliver(sender: string, chat: string, message: ICampaignMessage, name: string): Promise<void> {
  const text = message.text.replace(/\{name\}/gi, name.trim().split(/\s+/)[0] ?? "").replace(/ +([,.!?])/g, "$1").replace(/[ \t]{2,}/g, " ").trim();
  if (message.file && existsSync(mediaPath(message.file.file))) {
    const buffer = await readFile(mediaPath(message.file.file));
    await sendFile(sender, chat, buffer, message.file.mime || "application/octet-stream", message.file.name || "file", text, false, { storedFile: message.file.file });
  } else if (text) {
    await sendText(sender, chat, text);
  } else {
    throw new CampaignError("The poster's file is gone and there are no words to send");
  }
}

/** The campaign's message for a number, to one number of your choosing — to see it on a phone before it goes to anybody. */
export async function sendTest(id: string, phone: string) {
  const c = await campaignById(id);
  const chat = intlNumbers(phone)[0];
  if (!chat) throw new CampaignError("That is not a phone number");
  const currency = currencyOf(chat);
  if (!currency) throw new CampaignError("That number is from neither the Gulf nor India, so the campaign has no message for it");
  if (!has(c.messages[currency])) throw new CampaignError(`The campaign has no ${currency} message yet`);
  if (!isConnected(String(c.sender))) throw new CampaignError("The sender's WhatsApp is not linked. Link it first.", 409);
  await deliver(String(c.sender), chat, c.messages[currency], "there");
  return { chat, currency };
}

const lastByHand = new Map<string, number>();
/** Between two sent by hand in one campaign: a few seconds, so a row of presses is not a burst from the number. */
const BY_HAND_GAP_MS = 5_000;

/**
 * One person on a campaign's list, sent now by hand (the user, 2026-11-29: "a button to send manually to a lead") —
 * not waiting for the pace, the hours or the day's limit, since a person chose it; it counts in the day all the same.
 * Only somebody still waiting or not sent, of a campaign that is sending or paused; never twice, never a closed lead,
 * a student or somebody who asked to stop. `send` is the real thing unless a check passes its own.
 */
export async function sendOneNow(id: string, sendId: string, send: typeof deliver = deliver) {
  const c = await campaignById(id);
  if (c.status !== "running" && c.status !== "paused") throw new CampaignError(c.status === "draft" ? "Start the campaign first" : "This campaign has finished", 409);
  if (!isConnected(String(c.sender))) throw new CampaignError("The sender's WhatsApp is not linked. Link it first.", 409);
  const wait = BY_HAND_GAP_MS - (Date.now() - (lastByHand.get(String(c._id)) ?? 0));
  if (wait > 0) throw new CampaignError(`Wait ${Math.ceil(wait / 1000)} seconds between two sent by hand`, 429);
  // Taken first, so the automatic sender and a second press never send the same one.
  const row = await WhatsAppCampaignSend.findOneAndUpdate({ _id: oid(sendId, "person on the list"), campaign: c._id, status: { $in: ["waiting", "failed"] } }, { $set: { status: "sending" } }, { new: true });
  if (!row) {
    const now = await WhatsAppCampaignSend.findOne({ _id: oid(sendId, "person on the list"), campaign: c._id }).select("status").lean<{ status: string } | null>();
    if (!now) throw new CampaignError("No such person on this campaign's list", 404);
    throw new CampaignError(now.status === "sent" ? "Already sent to them" : now.status === "sending" ? "It is being sent to them right now" : "They were skipped, so nothing is sent to them", 409);
  }
  const skip = async (reason: string): Promise<never> => {
    await WhatsAppCampaignSend.updateOne({ _id: row._id }, { $set: { status: "skipped", reason } });
    throw new CampaignError(`Not sent: ${reason.toLowerCase()}`, 409);
  };
  const lead = await Lead.findById(row.lead).select("status name").lean<{ status?: string; name?: string } | null>();
  if (!lead) await skip("The lead is gone");
  if (NOT_OPEN.includes(String(lead!.status))) await skip(`The lead is now ${lead!.status}`);
  if (await WhatsAppOptOut.exists({ key: row.key })) await skip("Asked to stop");
  if (await isStudentKey(row.key)) await skip("A student");
  lastByHand.set(String(c._id), Date.now());
  try {
    await send(String(c.sender), row.chat, c.messages[row.currency], lead!.name ?? row.leadName);
  } catch (err) {
    const reason = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    await WhatsAppCampaignSend.updateOne({ _id: row._id }, { $set: { status: "failed", reason } });
    throw new CampaignError(`Not sent: ${reason}`, 502);
  }
  await WhatsAppCampaignSend.updateOne({ _id: row._id }, { $set: { status: "sent", sentAt: new Date(), reason: "Sent by hand" } });
  if (!(await WhatsAppCampaignSend.exists({ campaign: c._id, status: { $in: ["waiting", "sending"] } }))) {
    await WhatsAppCampaign.updateOne({ _id: c._id }, { $set: { status: "done", nextBatchAt: null } });
  }
  return { chat: row.chat, name: row.leadName, currency: row.currency };
}

/** Anybody who answered the sender "stop" since the campaign began: off this campaign's list, and every later one. */
async function readOptOuts(c: IWhatsAppCampaign, now: Date): Promise<number> {
  const since = c.optOutReadAt ?? c.startedAt ?? now;
  const wrote = await WhatsAppMessage.find({ owner: c.sender, direction: "in", at: { $gt: since, $lte: now } }).select("key chat body").limit(2000).lean<{ key?: string; chat?: string; body?: string }[]>();
  let n = 0;
  for (const m of wrote) {
    if (!m.key || !isStop(m.body ?? "")) continue;
    await WhatsAppOptOut.updateOne({ key: m.key }, { $setOnInsert: { key: m.key, chat: m.chat ?? "", said: String(m.body ?? "").slice(0, 100), at: now } }, { upsert: true });
    await WhatsAppCampaignSend.updateMany({ key: m.key, status: "waiting" }, { $set: { status: "skipped", reason: "Asked to stop" } });
    n++;
  }
  await WhatsAppCampaign.updateOne({ _id: c._id }, { $set: { optOutReadAt: now } });
  return n;
}

let running = false;

/**
 * One turn: for each running campaign whose wait is over — and only between the working day's hours (any day of the week), with the sender linked and
 * under the day's limit — the next two on its list. Each is looked at again just before it goes: still an open lead,
 * not a student, not opted out. `send` is the real thing unless a check passes its own.
 */
export async function runCampaigns(now = new Date(), send: typeof deliver = deliver, pause = within): Promise<{ sent: number; skipped: number; failed: number }> {
  const out = { sent: 0, skipped: 0, failed: 0 };
  if (running) return out;
  running = true;
  // One clock for the whole turn: `now` as given, moved on by what the turn itself takes.
  const began = Date.now();
  const clock = () => new Date(now.getTime() + (Date.now() - began));
  try {
    const due = await WhatsAppCampaign.find({ status: "running", $or: [{ nextBatchAt: null }, { nextBatchAt: { $lte: now } }] });
    if (!due.length) return out;
    if (!inSendingHours(await getAppSettings(), now)) return out;
    for (const c of due) {
      const sender = String(c.sender);
      await readOptOuts(c, now);
      if (!isConnected(sender)) continue;   // unlinked: waits, and carries on when it is linked again
      const today = await WhatsAppCampaignSend.countDocuments({ campaign: c._id, status: "sent", sentAt: { $gte: startOfDubaiDay(now) } });
      const room = Math.min(BATCH, c.dailyLimit - today);
      if (room <= 0) continue;              // the day's limit: tomorrow
      let went = 0;
      for (let i = 0; i < room; i++) {
        // Taken first, so a second process never sends the same one.
        const row = await WhatsAppCampaignSend.findOneAndUpdate({ campaign: c._id, status: "waiting" }, { $set: { status: "sending" } }, { sort: { _id: 1 }, new: true });
        if (!row) break;
        const skip = async (reason: string) => { await WhatsAppCampaignSend.updateOne({ _id: row._id }, { $set: { status: "skipped", reason } }); out.skipped++; };
        const lead = await Lead.findById(row.lead).select("status name").lean<{ status?: string; name?: string } | null>();
        if (!lead) { await skip("The lead is gone"); i--; continue; }
        if (NOT_OPEN.includes(String(lead.status))) { await skip(`The lead is now ${lead.status}`); i--; continue; }
        if (await WhatsAppOptOut.exists({ key: row.key })) { await skip("Asked to stop"); i--; continue; }
        if (await isStudentKey(row.key)) { await skip("A student"); i--; continue; }
        if (went > 0) await sleep(pause());
        try {
          await send(sender, row.chat, c.messages[row.currency], lead.name ?? row.leadName);
          await WhatsAppCampaignSend.updateOne({ _id: row._id }, { $set: { status: "sent", sentAt: clock(), reason: "" } });
          out.sent++; went++;
        } catch (err) {
          await WhatsAppCampaignSend.updateOne({ _id: row._id }, { $set: { status: "failed", reason: (err instanceof Error ? err.message : String(err)).slice(0, 300) } });
          out.failed++; went++;
          console.warn(`[whatsapp campaign] ${c.name}: to ${row.chat} not sent`, err instanceof Error ? err.message : err);
        }
      }
      const leftOver = await WhatsAppCampaignSend.countDocuments({ campaign: c._id, status: { $in: ["waiting", "sending"] } });
      await WhatsAppCampaign.updateOne({ _id: c._id }, leftOver ? { $set: { nextBatchAt: new Date(clock().getTime() + between()) } } : { $set: { status: "done", nextBatchAt: null } });
    }
    return out;
  } finally {
    running = false;
  }
}

/** Every 20 seconds, in the process that holds the WhatsApp links — does nothing until a campaign is started. */
export function startWhatsAppCampaigns(): void {
  if (!whatsappEnabled()) return;
  // Caught mid-send by a restart: whether it went is not known, and nobody is to get it twice — so it is not tried again.
  void WhatsAppCampaignSend.updateMany({ status: "sending" }, { $set: { status: "skipped", reason: "The server restarted while this was being sent — check the chat" } })
    .catch((err) => console.error("[whatsapp campaign] interrupted sends not cleared", err));
  setInterval(() => {
    void runCampaigns().then((r) => { if (r.sent || r.failed) console.log(`[whatsapp campaign] ${r.sent} sent${r.failed ? `, ${r.failed} not sent` : ""}`); })
      .catch((err) => console.error("[whatsapp campaign] not run", err));
  }, 20_000);
}

/**
 * Who can send and to which team: people whose WhatsApp is linked now, then those who linked before (they have chats)
 * and would need to link again — and the teams.
 */
export async function campaignOptions() {
  const [owners, teams] = await Promise.all([
    WhatsAppMessage.distinct("owner") as Promise<Types.ObjectId[]>,
    Team.find({ status: "active" }).select("name").sort({ name: 1 }).lean<{ _id: Types.ObjectId; name: string }[]>(),
  ]);
  const ids = [...new Set([...connectedOwnerIds(), ...owners.map(String)])].filter((x) => Types.ObjectId.isValid(x));
  const users = await User.find({ _id: { $in: ids }, status: { $ne: "inactive" } }).select("name email").lean<{ _id: Types.ObjectId; name?: string; email?: string }[]>();
  return {
    senders: users.map((u) => { const st = status(String(u._id)); return { id: String(u._id), name: String(u.name || u.email || ""), phone: st.phone, linked: st.status === "connected" }; })
      .filter((x) => x.name).sort((a, b) => Number(b.linked) - Number(a.linked) || a.name.localeCompare(b.name)),
    teams: teams.map((t) => ({ id: String(t._id), name: t.name })),
  };
}
