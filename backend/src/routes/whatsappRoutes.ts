import { createHmac, timingSafeEqual } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import { Router, type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { Types } from "mongoose";
import { env } from "../config/env.js";
import { authenticate } from "../middleware/auth.js";
import { checkPermission } from "../middleware/permissions.js";
import { Lead } from "../models/Lead.js";
import { Team } from "../models/Team.js";
import { User } from "../models/User.js";
import { WhatsAppLink, WhatsAppMessage } from "../models/WhatsAppMessage.js";
import { LeadService } from "../services/leadService.js";
import { phoneKey, phoneKeys } from "../services/whatsapp/leads.js";
import { countryOfChat } from "../services/whatsapp/audience.js";
import { canWhatsApp, isSuperAdmin, leadScope, readableOwners, visibleHolders, type Viewer } from "../services/whatsapp/access.js";
import { chatExists, holdChat, holdersOf, nameOf } from "../services/whatsapp/holders.js";
import { phoneOwnerOf, setSharers, sharedFrom, sharersOf, SharingError, tellees } from "../services/whatsapp/sharing.js";
import { chatCalls, logCall, setStudent, studentKeys, studentMark } from "../services/whatsapp/chatExtras.js";
import { CallLog } from "../models/CallLog.js";
import {
  allTeamWa, FollowupError, leadFollowup, listSavedMessages, saveTeamWa, sendSavedMessage, setLeadFollowupStopped, teamWa, teamWaOfPerson,
} from "../services/whatsapp/followups.js";
import {
  connect, contactNames, disconnect, fetchOlder, fetchOlderForAll, forwardMessage, LABEL, rememberLead, intlNumbers, leadsByKey, mediaPath, realMime, revokeMessage, sendFile, sendReaction, sendText, status, toIntl, whatsappEnabled, WhatsAppError,
} from "../services/whatsapp/service.js";
import { newBatch, pendingIn, queueFile, queueText, removeQueued, retryQueued } from "../services/whatsapp/outbox.js";
import { chatLabelsOf, chatsLabelledSince, labelsOf, setChatLabel, setLabelHidden, setLabelStatus, syncLabels } from "../services/whatsapp/labels.js";
import { emitToUser } from "../socket.js";
import type { AuthenticatedRequest } from "../types/index.js";
import { sendError, sendSuccess } from "../utils/response.js";

/* ────────────────────────────────────────────────────────────────────────────
   The WhatsApp page and the lead page's WhatsApp card (2026-10-27, as in CS
   Portal; services/whatsapp/service.ts does the WhatsApp side).

   Each person links their own WhatsApp and is the only one who sends from it —
   with whoever a Super Admin shared it with (services/whatsapp/sharing.ts,
   2026-10-31), who use it as their own: "your WhatsApp" below is that one.
   Who reads it (services/whatsapp/access.ts): its owner; their team leader; the
   Sales Manager and a Super Admin — everyone's.
──────────────────────────────────────────────────────────────────────────── */

const router = Router();
const leadService = new LeadService();
const viewer = (req: AuthenticatedRequest): Viewer => ({ userId: req.user!.userId, role: req.user!.role ?? null });
const str = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);
const isId = (v: string) => /^[a-f0-9]{24}$/.test(v);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

/** A WhatsApp failure as the answer; anything else on to the error handler. */
function fail(res: Response, next: NextFunction, err: unknown) {
  if (err instanceof WhatsAppError || err instanceof SharingError) { sendError(res, err.message, err.statusCode); return; }
  next(err);
}

/** The WhatsApp this person uses — their own, or the one shared with them. */
const phoneOf = (req: AuthenticatedRequest) => phoneOwnerOf(req.user!.userId);
/**
 * The WhatsApp a send goes from: your own (or the one shared with you) — or, for a Super Admin, anyone's linked one,
 * named as `ownerId` (2026-12-07: "a Super Admin sends from any WhatsApp"). Null: refused, and answered.
 */
async function sendPhone(req: AuthenticatedRequest, res: Response): Promise<string | null> {
  const own = await phoneOf(req);
  const asked = str(req.body?.ownerId ?? req.query?.ownerId, 40);
  if (!asked || asked === own) return own;
  if (!isSuperAdmin(req.user!.role ?? null)) { sendError(res, "Only a Super Admin sends from someone else's WhatsApp", 403); return null; }
  if (!isId(asked) || !(await User.exists({ _id: asked }))) { sendError(res, "No such WhatsApp", 404); return null; }
  return asked;
}
/** Who sends, when it isn't the phone's owner (someone it is shared with): named on the message. */
async function senderOn(req: AuthenticatedRequest, phone: string) {
  if (phone === req.user!.userId) return undefined;
  const u = await User.findById(req.user!.userId).select("name email").lean<{ name?: string; email?: string } | null>();
  return { id: req.user!.userId, name: String(u?.name || u?.email || "") };
}

/* ── Photos and files, on short-lived signed links (an <img> carries no token) ── */

const MEDIA_TTL_S = 60 * 60;
const sign = (payload: string) => createHmac("sha256", `${env.JWT_SECRET}|whatsapp-media`).update(payload).digest("base64url");
/**
 * A file's link — the same for an hour (2026-10-28): the chat asks again every few seconds, and a link that changed
 * each time made the page reload an audio or video mid-play. Good for one to two hours from when it is given.
 */
function mediaUrl(messageId: string, userId: string): string {
  const e = (Math.floor(Date.now() / 1000 / MEDIA_TTL_S) + 2) * MEDIA_TTL_S;
  const q = new URLSearchParams({ m: messageId, e: String(e), u: userId, s: sign(`${messageId}.${e}.${userId}`) });
  return `/api/v1/whatsapp/media?${q}`;
}

/** GET /whatsapp/media?m=&e=&u=&s= — a photo or file from a chat, for whoever was given the link. */
router.get("/media", async (req, res, next) => {
  try {
    const m = str(req.query.m, 40), e = str(req.query.e, 20), u = str(req.query.u, 40), s = str(req.query.s, 100);
    if (!isId(m) || !/^\d{9,11}$/.test(e) || !isId(u) || !s) { sendError(res, "Not found", 404); return; }
    if (Number(e) < Date.now() / 1000) { sendError(res, "This link has expired — reopen the chat", 410); return; }
    const want = Buffer.from(sign(`${m}.${e}.${u}`)), got = Buffer.from(s);
    if (want.length !== got.length || !timingSafeEqual(want, got)) { sendError(res, "Not found", 404); return; }
    const doc = await WhatsAppMessage.findById(m).select("media revoked").lean();
    // A file deleted for everyone: only a Super Admin still opens it (a link given before the delete stops working).
    if (doc?.revoked) {
      const who = await User.findById(u).select("role").populate("role", "roleName isSystemRole").lean<{ role?: { roleName?: string; isSystemRole?: boolean } | null } | null>();
      if (!(who?.role?.isSystemRole && who.role.roleName === "Super Admin")) { sendError(res, "Not found", 404); return; }
    }
    const path = doc?.media?.file ? mediaPath(doc.media.file) : "";
    if (!path || !existsSync(path)) { sendError(res, "Not found", 404); return; }
    serveFile(req, res, next, path, doc!.media!.mime, doc!.media!.fileName || doc!.media!.file.split("/").pop() || "file");
  } catch (err) { next(err); }
});

/**
 * A kept file, inline, with its length and parts of it on request: an audio or video plays through, shows its length
 * and can be skipped in (Safari plays none without).
 */
function serveFile(req: Request, res: Response, next: NextFunction, path: string, mime: string, fileName: string) {
    const name = String(fileName || "file").replace(/[^\w.\- ]+/g, "_");
    res.setHeader("Content-Type", mime || "application/octet-stream");
    res.setHeader("Content-Disposition", `inline; filename="${name}"`);
    res.setHeader("Cache-Control", "private, max-age=3600");
    const size = statSync(path).size;
    res.setHeader("Accept-Ranges", "bytes");
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? "").trim());
    if (req.headers.range && range && (range[1] || range[2])) {
      let start = range[1] ? Number(range[1]) : size - Number(range[2]);
      let end = range[1] && range[2] ? Number(range[2]) : size - 1;
      start = Math.max(0, start);
      end = Math.min(end, size - 1);
      if (start > end || start >= size) {
        res.status(416).setHeader("Content-Range", `bytes */${size}`);
        res.end();
        return;
      }
      res.status(206);
      res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
      res.setHeader("Content-Length", String(end - start + 1));
      createReadStream(path, { start, end }).on("error", next).pipe(res);
      return;
    }
    res.setHeader("Content-Length", String(size));
    createReadStream(path).on("error", next).pipe(res);
}

/**
 * A follow-up's or the first reply's file, to look at or listen to in Settings (2026-10-29) — on a short-lived signed
 * link like a chat's, for the Super Admin it was given to.
 */
function followupFileUrl(file: string, userId: string): string {
  const e = (Math.floor(Date.now() / 1000 / MEDIA_TTL_S) + 2) * MEDIA_TTL_S;
  const q = new URLSearchParams({ f: file, e: String(e), u: userId, s: sign(`followup.${file}.${e}.${userId}`) });
  return `/api/v1/whatsapp/followups/file-view?${q}`;
}

/** GET /whatsapp/followups/file-view?f=&e=&u=&s= — that file, for whoever was given the link. */
router.get("/followups/file-view", async (req, res, next) => {
  try {
    const f = str(req.query.f, 80), e = str(req.query.e, 20), u = str(req.query.u, 40), s = str(req.query.s, 100);
    if (!/^followups\/[\w-]+\.\w{1,10}$/.test(f) || !/^\d{9,11}$/.test(e) || !isId(u) || !s) { sendError(res, "Not found", 404); return; }
    if (Number(e) < Date.now() / 1000) { sendError(res, "This link has expired — reopen Settings", 410); return; }
    const want = Buffer.from(sign(`followup.${f}.${e}.${u}`)), got = Buffer.from(s);
    if (want.length !== got.length || !timingSafeEqual(want, got)) { sendError(res, "Not found", 404); return; }
    const path = mediaPath(f);
    if (!existsSync(path)) { sendError(res, "Not found", 404); return; }
    const meta = [...(await allTeamWa()).values()].flatMap((t) => [...t.steps.map((x) => x.file), ...t.firstReply.items.map((x) => x.file), ...t.savedGroups.flatMap((g) => g.items.map((x) => x.file))]).find((x) => x?.file === f);
    serveFile(req, res, next, path, meta?.mime || "application/octet-stream", meta?.name || f.split("/").pop() || "file");
  } catch (err) { next(err); }
});

type MessageDoc = { _id: Types.ObjectId; direction: string; body?: string; at: Date; senderName?: string; sentByName?: string;
  media?: { type: string; mime: string; fileName: string; size: number; file: string } | null; auto?: { kind?: string; step: number; of: number } | null;
  forwarded?: boolean; saved?: { kind?: string; step: number; title?: string } | null;
  quote?: { id?: string; body?: string; fromMe?: boolean } | null;
  ack?: number; reactions?: { from: string; emoji: string }[]; call?: { video?: boolean; status: string } | null;
  deleted?: { byName?: string; at: Date } | null; revoked?: { byName?: string; at: Date } | null;
  ackAt?: { delivered?: Date | null; read?: Date | null } | null; history?: boolean };
/** What everyone but a Super Admin is shown of a message deleted for everyone. */
const REVOKED_BODY = "🚫 This message was deleted";
const admin = (req: AuthenticatedRequest) => isSuperAdmin(req.user!.role ?? null);
/**
 * Messages deleted from the CRM's chat (2026-12-07) are hidden from everyone but a Super Admin, who sees them marked.
 * `{ deleted: null }` matches a message with no such mark.
 */
const notDeleted = (req: AuthenticatedRequest): Record<string, unknown> => (isSuperAdmin(req.user!.role ?? null) ? {} : { deleted: null });
const shape = (m: MessageDoc, viewerId: string, superAdmin = false) => {
 // Deleted for everyone: its words and file only for a Super Admin.
 const gone = !!m.revoked && !superAdmin;
 return {
  id: String(m._id),
  direction: m.direction,
  body: gone ? REVOKED_BODY : m.body ?? "",
  at: m.at,
  senderName: m.senderName ?? "",
  sentByName: m.sentByName ?? "",
  media: m.media && !gone ? { type: m.media.type, mime: m.media.mime, fileName: m.media.fileName, size: m.media.size, url: m.media.file ? mediaUrl(String(m._id), viewerId) : "" } : null,
  // Sent by the CRM on its own: an automatic follow-up, its step.
  auto: m.auto ? { kind: m.auto.kind ?? "followup", step: m.auto.step, of: m.auto.of } : null,
  // By a person: forwarded from another chat, or one of the saved messages (which).
  forwarded: m.forwarded === true,
  // A reply: the words of the message it quotes, and whether that one was ours (2026-12-13).
  quote: m.quote && !gone ? { body: m.quote.body ?? "", fromMe: m.quote.fromMe === true } : null,
  saved: m.saved ? { kind: m.saved.kind ?? "followup", step: m.saved.step, title: m.saved.title ?? "" } : null,
  // One of ours: how far it got — 2 sent, 3 delivered, 4 read, 5 played. Null where WhatsApp never said.
  ack: m.direction === "out" && m.ack ? m.ack : null,
  reactions: (m.reactions ?? []).map((r) => ({ from: r.from, emoji: r.emoji })),
  // A WhatsApp call, as a line in the chat.
  call: m.call ? { video: m.call.video === true, status: m.call.status } : null,
  // Deleted from the CRM's chat — only a Super Admin is ever given one of these.
  deleted: m.deleted ? { byName: m.deleted.byName ?? "", at: m.deleted.at } : null,
  // Deleted for everyone on WhatsApp: by whom and when.
  revoked: m.revoked ? { byName: m.revoked.byName ?? "", at: m.revoked.at } : null,
  // For the message's info: when it was delivered and read (ours, from 2026-12-07), and whether it came with the past chats.
  ackAt: m.direction === "out" && m.ackAt ? { delivered: m.ackAt.delivered ?? null, read: m.ackAt.read ?? null } : null,
  history: m.history === true,
 };
};

async function leadsBrief(ids: unknown[]) {
  const oids = [...new Set(ids.filter(Boolean).map(String))].filter(isId).map((i) => new Types.ObjectId(i));
  if (!oids.length) return new Map<string, { id: string; name: string; status: string; owner: string }>();
  const docs = await Lead.find({ _id: { $in: oids } }).select("name status assignedTo").populate("assignedTo", "name")
    .lean<{ _id: Types.ObjectId; name?: string; status?: string; assignedTo?: { name?: string } | null }[]>();
  return new Map(docs.map((d) => [String(d._id), { id: String(d._id), name: String(d.name ?? "").trim(), status: d.status ?? "", owner: d.assignedTo?.name ?? "" }]));
}

/** The owner asked about (yours by default) — one the viewer may read, or the refusal. */
async function ownerFor(req: AuthenticatedRequest, res: Response, raw: unknown): Promise<string | null> {
  const owner = str(raw, 40) || await phoneOf(req);
  if (!isId(owner)) { sendError(res, "Bad ownerId", 400); return null; }
  const owners = await readableOwners(viewer(req));
  if (owners && !owners.has(owner)) { sendError(res, "Only its owner, their team leader, the Sales Manager and a Super Admin read these chats", 403); return null; }
  return owner;
}

/* ── One WhatsApp, more than one person: each chat is one person's (services/whatsapp/holders.ts) ── */

/** The lead a chat is of: by its number (its latest message's, else the chat's own), else the one it was matched to. */
async function leadOfChat(owner: string, chat: string): Promise<Types.ObjectId | null> {
  const last = await WhatsAppMessage.findOne({ owner: new Types.ObjectId(owner), chat }).sort({ at: -1, _id: -1 }).select("key lead").lean<{ key?: string; lead?: Types.ObjectId | null } | null>();
  const key = last?.key || (chat.includes("@") ? "" : phoneKey(chat));
  return (await leadsByKey()).get(key || chat) ?? last?.lead ?? null;
}

/**
 * Why this viewer may not read or send in this chat on `owner`'s WhatsApp — null: they may. Only on a WhatsApp more
 * than one person uses: each their own chats (a team leader also their people's; the Sales Manager and a Super Admin
 * all). `start`: a number with nothing here yet, and whose lead is nobody's on this WhatsApp, is theirs to start.
 */
async function chatRefusal(req: AuthenticatedRequest, owner: string, chat: string, start = false): Promise<string | null> {
  if ((await tellees(owner)).length < 2) return null;   // nobody else uses it: every chat its owner's, as before
  const see = await visibleHolders(viewer(req));
  if (!see) return null;
  const holders = await holdersOf(owner, [{ chat, lead: await leadOfChat(owner, chat) }]);
  if (!holders) return null;
  const holder = holders.get(chat) ?? owner;
  if (see.has(holder)) return null;
  // Nobody's yet: the owner only by default (no lead held here, nobody started it, nothing on it).
  if (start && holder === owner && !(await chatExists(owner, chat))) return null;
  return `This chat is ${await nameOf(holder)}'s — on a shared WhatsApp each person sees and messages their own chats`;
}

/** The chat on `owner`'s WhatsApp, if the viewer may use it; else refused (403) and false. */
async function mayUseChat(req: AuthenticatedRequest, res: Response, owner: string, chat: string, start = false): Promise<boolean> {
  const why = await chatRefusal(req, owner, chat, start);
  if (why) { sendError(res, why, 403); return false; }
  return true;
}

/** A chat started from the CRM (nothing on it before): kept as the sender's — theirs on a shared WhatsApp. */
async function startedBy(req: AuthenticatedRequest, owner: string, chat: string, existed: boolean) {
  // A Super Admin writing from someone else's WhatsApp starts the chat for its owner, not for themselves.
  const user = owner === await phoneOf(req) ? req.user!.userId : owner;
  if (!existed) await holdChat(owner, chat, user).catch(() => undefined);
}

/** On a WhatsApp more than one person uses, which of these chats the viewer sees — null: all of them. */
async function chatsSeen(req: AuthenticatedRequest, owner: string, refs: { chat: string; lead?: Types.ObjectId | null }[]): Promise<((chat: string) => boolean) | null> {
  if ((await tellees(owner)).length < 2) return null;
  const see = await visibleHolders(viewer(req));
  if (!see) return null;
  const holders = await holdersOf(owner, refs);
  if (!holders) return null;
  return (chat: string) => see.has(holders.get(chat) ?? owner);
}

router.use(authenticate);

/* ── Linking a WhatsApp ─────────────────────────────────────────────────── */

/**
 * GET /whatsapp/status — your own link (status, number, the QR while linking) and, for a team leader, the Sales
 * Manager or a Super Admin, the people whose chats you can read, with whether each has linked.
 */
router.get("/status", checkPermission("whatsapp", "view"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const v = viewer(req);
    const owners = await readableOwners(v);
    let list: unknown[] = [];
    if (!owners || owners.size > 1) {
      const filter: Record<string, unknown> = { status: { $ne: "inactive" } };
      if (owners) filter._id = { $in: [...owners].map((i) => new Types.ObjectId(i)) };
      const [users, teams, counts] = await Promise.all([
        User.find(filter).select("name email whatsappOf").lean<{ _id: Types.ObjectId; name?: string; email?: string; whatsappOf?: Types.ObjectId | null }[]>(),
        Team.find({ status: "active" }).select("name members leaders").lean<{ name?: string; members?: unknown[]; leaders?: unknown[] }[]>(),
        // Each person's total from the index, not by reading every message there is (2026-10-29: the page sat on Loading).
        User.find(filter).select("_id").lean<{ _id: Types.ObjectId }[]>()
          .then((us) => Promise.all(us.map(async (u) => ({ _id: u._id, n: await WhatsAppMessage.countDocuments({ owner: u._id }) })))),
      ]);
      const teamOf = new Map<string, string>();
      for (const t of teams) for (const u of [...(t.leaders ?? []), ...(t.members ?? [])]) if (!teamOf.has(String(u))) teamOf.set(String(u), t.name ?? "");
      const n = new Map(counts.map((c) => [String(c._id), c.n]));
      list = users
        .map((u) => { const st = status(String(u._id)); return { id: String(u._id), name: String(u.name || u.email || ""), team: teamOf.get(String(u._id)) ?? "", status: st.status, phone: st.phone, messages: n.get(String(u._id)) ?? 0, usesWhatsAppOf: u.whatsappOf ? String(u.whatsappOf) : null }; })
        // Those with chats or a link first; then by name.
        .sort((a, b) => Number(b.status === "connected") - Number(a.status === "connected") || Number(b.messages > 0) - Number(a.messages > 0) || a.name.localeCompare(b.name));
    }
    const me = await User.findById(v.userId).select("name email").lean<{ name?: string; email?: string } | null>();
    // Someone using another's WhatsApp sees that one as theirs: its link, and whose it is.
    const from = await sharedFrom(v.userId);
    const phone = from?.id ?? v.userId;
    sendSuccess(res, "WhatsApp", {
      enabled: whatsappEnabled(), canLink: canWhatsApp(v, "create"),
      me: { id: v.userId, name: String(me?.name || me?.email || ""), ...status(phone), phoneOwnerId: phone, sharedFrom: from, alsoUsedBy: await sharersOf(phone) },
      canShare: isSuperAdmin(v.role),
      owners: list,
    });
  } catch (err) { next(err); }
});

/** POST /whatsapp/connect — you start linking your WhatsApp; the QR follows in /status. */
router.post("/connect", checkPermission("whatsapp", "create"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const from = await sharedFrom(req.user!.userId);
    if (from) { sendError(res, `You use ${from.name}'s WhatsApp — a Super Admin can give you your own`, 409); return; }
    await connect(req.user!.userId); sendSuccess(res, "Linking", status(req.user!.userId)); } catch (err) { fail(res, next, err); }
});

/** POST /whatsapp/disconnect — unlinks your WhatsApp from the CRM. Your chats so far stay. */
router.post("/disconnect", checkPermission("whatsapp", "view"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const from = await sharedFrom(req.user!.userId);
    if (from) { sendError(res, `This is ${from.name}'s WhatsApp — only they (or a Super Admin) unlink it`, 409); return; }
    await disconnect(req.user!.userId); sendSuccess(res, "Unlinked", status(req.user!.userId)); } catch (err) { fail(res, next, err); }
});

/* ── Chats ──────────────────────────────────────────────────────────────── */

/**
 * GET /whatsapp/chats?ownerId= — one person's chats (yours by default), newest first: who (the lead, else their
 * WhatsApp name), the last message and how many are unread.
 */
router.get("/chats", checkPermission("whatsapp", "view"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const owner = await ownerFor(req, res, req.query.ownerId);
    if (!owner) return;
    // A WhatsApp more than one person uses: more chats read, then only the viewer's kept (holders.ts).
    const shared = (await tellees(owner)).length > 1;
    // What went in the chat, for the list's filters (2026-12-07): the first reply, and which follow-up steps — sent by
    // hand from the saved messages (`saved`) or by themselves (`auto`; an old automatic one has no kind: a follow-up).
    const out = (cond: unknown) => ({ $and: [{ $eq: ["$direction", "out"] }, cond] });
    const all = await WhatsAppMessage.aggregate<{ _id: string; last: MessageDoc & { phone?: string; key?: string; lead?: Types.ObjectId | null }; count: number; unread: number; name: string; firstReply: number; followups: (number | null)[] }>([
      { $match: { owner: new Types.ObjectId(owner), ...notDeleted(req) } },
      // Newest first; two in one second by the order they came in.
      { $sort: { at: -1, _id: -1 } },
      { $group: {
        _id: "$chat", last: { $first: "$$ROOT" }, count: { $sum: 1 },
        unread: { $sum: { $cond: [{ $and: [{ $eq: ["$direction", "in"] }, { $eq: ["$read", false] }] }, 1, 0] } },
        name: { $max: { $cond: [{ $eq: ["$direction", "in"] }, "$senderName", ""] } },
        firstReply: { $max: { $cond: [out({ $or: [{ $eq: ["$auto.kind", "first_reply"] }, { $eq: ["$saved.kind", "first_reply"] }] }), 1, 0] } },
        followups: { $addToSet: { $cond: [out({ $eq: ["$saved.kind", "followup"] }), "$saved.step",
          { $cond: [out({ $and: [{ $gt: ["$auto.step", 0] }, { $not: [{ $in: ["$auto.kind", ["first_reply", "keyword"]] }] }] }), "$auto.step", null] }] } },
      } },
      { $sort: { "last.at": -1 } },
      { $limit: shared ? 1500 : 300 },
    ]);
    const byKey = await leadsByKey();
    const leadOf = (r: (typeof all)[number]) => byKey.get(r.last.key || r._id) ?? r.last.lead ?? null;
    const seen = shared ? await chatsSeen(req, owner, all.map((r) => ({ chat: r._id, lead: leadOf(r) }))) : null;
    const rows = (seen ? all.filter((r) => seen(r._id)) : all).slice(0, 300);
    const leads = await leadsBrief(rows.map(leadOf));
    // Their name as saved in the owner's phone, else their own on WhatsApp (whatsapp_contacts).
    const names = await contactNames(owner, rows.map((r) => r.last.key ?? ""));
    const students = await studentKeys(rows.map((r) => r.last.key ?? ""));
    // WhatsApp Business labels (2026-12-07): the account's own, and which each chat carries.
    const labelsOn = await chatLabelsOf(owner);
    const allLabels = await labelsOf(owner, true);
    const dayStart = new Date(`${new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Dubai" })}T00:00:00+04:00`);
    const labelledToday = await chatsLabelledSince(owner, dayStart);
    const leadIds = [...leads.values()].map((l) => new Types.ObjectId(l.id));
    const idsOf = async (filter: Record<string, unknown>) => new Set(leadIds.length ? (await Lead.find({ _id: { $in: leadIds }, ...filter }).select("_id").lean()).map((l) => String(l._id)) : []);
    const statusToday = await idsOf({ activityLogs: { $elemMatch: { action: "status_changed", createdAt: { $gte: dayStart } } } });
    const leadToday = await idsOf({ createdAt: { $gte: dayStart } });
    sendSuccess(res, "Chats", {
      ownerId: owner,
      labels: allLabels.filter((l) => !l.hidden),
      // Kept out of the lists (WhatsApp's own chat lists, or hidden by hand) — for the Labels setup only.
      hiddenLabels: allLabels.filter((l) => l.hidden),
      canSend: (owner === await phoneOf(req) || isSuperAdmin(req.user!.role ?? null)) && canWhatsApp(viewer(req), "create") && status(owner).status === "connected",
      chats: rows.map((r) => {
        const lead = leads.get(String(leadOf(r) ?? "")) ?? null;
        return {
          chat: r._id, phone: r.last.phone ?? "",
          name: lead?.name || names.get(r.last.key ?? "") || r.name || (r.last.phone ? `+${r.last.phone}` : "Unknown"),
          whatsappName: names.get(r.last.key ?? "") || r.name || "",
          lead,
          last: r.last.revoked && !admin(req) ? { body: REVOKED_BODY, at: r.last.at, direction: r.last.direction, media: null }
            : { body: r.last.body ?? "", at: r.last.at, direction: r.last.direction, media: r.last.media?.type ?? null },
          // For the filters (2026-12-07), in Dubai days: a label put on today, the lead's status changed today, the lead made today.
          labelToday: labelledToday(r._id, (r.last as { jid?: string }).jid),
          statusToday: !!lead && statusToday.has(lead.id),
          leadToday: !!lead && leadToday.has(lead.id),
          unread: r.unread, count: r.count,
          // For the filters: did the first reply go, and which follow-up steps.
          labels: labelsOn(r._id, (r.last as { jid?: string }).jid),
          firstReply: r.firstReply > 0,
          followups: r.followups.filter((s): s is number => typeof s === "number" && s > 0).sort((a, b) => a - b),
          // A student — marked so, or enrolled: no automatic messages (2026-10-30).
          student: students.get(r.last.key ?? "") ?? null,
        };
      }),
    });
  } catch (err) { next(err); }
});

/** GET /whatsapp/messages?ownerId=&chat= — one chat, oldest first (the last 300). */
router.get("/messages", checkPermission("whatsapp", "view"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const owner = await ownerFor(req, res, req.query.ownerId);
    if (!owner) return;
    const chat = str(req.query.chat, 120);
    if (!chat) { sendError(res, "chat is required", 400); return; }
    if (!(await mayUseChat(req, res, owner, chat))) return;
    const docs = (await WhatsAppMessage.find({ owner: new Types.ObjectId(owner), chat, ...notDeleted(req) }).sort({ at: -1, _id: -1 }).limit(300).lean<MessageDoc[]>()).reverse();
    sendSuccess(res, "Messages", {
      ownerId: owner, chat,
      canSend: (owner === await phoneOf(req) || isSuperAdmin(req.user!.role ?? null)) && canWhatsApp(viewer(req), "create") && status(owner).status === "connected",
      // What went, then what still waits in the send queue (or didn't go) — theirs to see where they may send.
      messages: [...docs.map((m) => shape(m, req.user!.userId, admin(req))), ...(await pendingIn(owner, chat))],
    });
  } catch (err) { next(err); }
});

/**
 * GET /whatsapp/unread?since= — your own unread WhatsApp: how many, and the messages that came in after `since` (the
 * `now` of your last call), newest first — the menu's count and the pop-ups.
 */
router.get("/unread", checkPermission("whatsapp", "view"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const now = new Date();
    const since = typeof req.query.since === "string" && /^\d{4}-\d{2}-\d{2}T/.test(req.query.since) ? new Date(req.query.since) : null;
    const phone = await phoneOf(req);
    const base = { owner: new Types.ObjectId(phone), direction: "in", read: false, deleted: null };
    // A WhatsApp more than one person uses: only the viewer's chats count, and only theirs pop up (holders.ts).
    let unread: number, seen: ((chat: string) => boolean) | null = null;
    if ((await tellees(phone)).length > 1) {
      const per = await WhatsAppMessage.aggregate<{ _id: string; n: number; key?: string; lead?: Types.ObjectId | null }>([
        { $match: base }, { $sort: { at: -1, _id: -1 } }, { $group: { _id: "$chat", n: { $sum: 1 }, key: { $first: "$key" }, lead: { $first: "$lead" } } },
      ]);
      const keys = await leadsByKey();
      seen = await chatsSeen(req, phone, per.map((r) => ({ chat: r._id, lead: keys.get(r.key || r._id) ?? r.lead ?? null })));
      unread = per.filter((r) => !seen || seen(r._id)).reduce((a, r) => a + r.n, 0);
    } else unread = await WhatsAppMessage.countDocuments(base);
    // By when the CRM got them (a message can carry an older WhatsApp time).
    const fresh = (since ? await WhatsAppMessage.find({ ...base, createdAt: { $gt: since } }).sort({ createdAt: -1 }).limit(seen ? 50 : 5)
      .lean<(MessageDoc & { chat: string; phone?: string; key?: string; lead?: Types.ObjectId | null })[]>() : [])
      .filter((m) => !seen || seen(m.chat)).slice(0, 5);
    // The leads only when there is something new to name (most calls have nothing).
    const byKey = fresh.length ? await leadsByKey() : new Map<string, Types.ObjectId>();
    const leads = fresh.length ? await leadsBrief(fresh.map((m) => byKey.get(m.key || m.chat) ?? m.lead)) : new Map();
    sendSuccess(res, "Unread", {
      unread, now,
      messages: fresh.map((m) => ({
        id: String(m._id), chat: m.chat, at: m.at, body: m.body ?? "",
        name: leads.get(String(byKey.get(m.key || m.chat) ?? m.lead ?? ""))?.name || m.senderName || (m.phone ? `+${m.phone}` : "WhatsApp"),
      })),
    });
  } catch (err) { next(err); }
});

/** POST /whatsapp/read { chat } — your own chat only (someone else reading it leaves it unread for you). */
router.post("/read", checkPermission("whatsapp", "view"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const chat = str(req.body?.chat, 120);
    if (!chat) { sendError(res, "chat is required", 400); return; }
    const phone = await phoneOf(req);
    if (!(await mayUseChat(req, res, phone, chat))) return;
    const r = await WhatsAppMessage.updateMany({ owner: new Types.ObjectId(phone), chat, direction: "in", read: false }, { $set: { read: true } });
    sendSuccess(res, "Read", { marked: r.modifiedCount });
  } catch (err) { next(err); }
});

/**
 * POST /whatsapp/history { chat } — "Load older messages": asks your phone for the 50 messages before the oldest kept in
 * this chat of yours. They come a few seconds later (the open chat shows them as they land).
 */
router.post("/history", checkPermission("whatsapp", "view"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const chat = str(req.body?.chat, 120);
    if (!chat) { sendError(res, "chat is required", 400); return; }
    const phone = await phoneOf(req);
    if (!(await mayUseChat(req, res, phone, chat))) return;
    const r = await fetchOlder(phone, chat);
    sendSuccess(res, "Asked your phone for older messages", { before: r.before });
  } catch (err) { fail(res, next, err); }
});

/**
 * POST /whatsapp/history-all — "Load older messages for all chats": your phone asked again, chat by chat in the
 * background, for the older messages of each of your chats (newest first, up to 300). 409 while one is running.
 */
router.post("/history-all", checkPermission("whatsapp", "view"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const r = await fetchOlderForAll(await phoneOf(req));
    sendSuccess(res, `Asking your phone for older messages of ${r.chats} chat${r.chats === 1 ? "" : "s"}`, r);
  } catch (err) { fail(res, next, err); }
});

/**
 * A reply's `replyTo` (2026-12-13): the id of a message here in the same chat of the same WhatsApp, not deleted for
 * everyone. "" when there is none; null when it is refused (answered 400 here).
 */
async function replyTarget(req: AuthenticatedRequest, res: Response, owner: string, chat: string): Promise<string | null> {
  const id = str(req.body?.replyTo, 40);
  if (!id) return "";
  const ok = Types.ObjectId.isValid(id) && Types.ObjectId.isValid(owner)
    && !!(await WhatsAppMessage.exists({ _id: id, owner: new Types.ObjectId(owner), chat, revoked: null, messageId: { $ne: "" } }));
  if (!ok) { sendError(res, "That message can't be replied to — it isn't in this chat", 400); return null; }
  return id;
}

/** POST /whatsapp/send { chat, text, replyTo? } — from your own WhatsApp; chat is the number (or a chat's address). replyTo: a reply to that message. */
router.post("/send", checkPermission("whatsapp", "create"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const chat = str(req.body?.chat, 120), text = String(req.body?.text ?? "").trim().slice(0, 4000);
    if (!chat || !text) { sendError(res, "chat and text are required", 400); return; }
    const phone = await sendPhone(req, res);
    if (!phone) return;
    const to = chat.includes("@") ? chat : toIntl(chat);
    if (!(await mayUseChat(req, res, phone, to, true))) return;
    const replyTo = await replyTarget(req, res, phone, to);
    if (replyTo === null) return;
    const existed = await chatExists(phone, to);
    // Into the send queue: answered at once, sent in order from that WhatsApp (outbox.ts, 2026-12-07).
    const queued = await queueText(phone, chat, text, { by: await senderOn(req, phone), replyTo });
    await startedBy(req, phone, queued.chat, existed);
    sendSuccess(res, "Queued", { chat: queued.chat, queued: queued.id });
  } catch (err) { fail(res, next, err); }
});

/** POST /whatsapp/send-file (form: chat, caption, file, voice?) — a photo, video, audio or document, up to 25 MB; voice=1: a voice note. */
router.post("/send-file", checkPermission("whatsapp", "create"), upload.single("file"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const file = (req as AuthenticatedRequest & { file?: Express.Multer.File }).file;
    const chat = str(req.body?.chat, 120), caption = String(req.body?.caption ?? "").trim().slice(0, 1000);
    const voice = String(req.body?.voice ?? "") === "1";
    if (!chat || !file) { sendError(res, "chat and file are required", 400); return; }
    const phone = await sendPhone(req, res);
    if (!phone) return;
    const to = chat.includes("@") ? chat : toIntl(chat);
    if (!(await mayUseChat(req, res, phone, to, true))) return;
    const replyTo = await replyTarget(req, res, phone, to);
    if (replyTo === null) return;
    const existed = await chatExists(phone, to);
    const queued = await queueFile(phone, chat, file.buffer, file.mimetype || "application/octet-stream", file.originalname || "file", voice ? "" : caption, voice,
      { by: await senderOn(req, phone), replyTo });
    await startedBy(req, phone, queued.chat, existed);
    sendSuccess(res, "Queued", { chat: queued.chat, queued: queued.id });
  } catch (err) { fail(res, next, err); }
});

/** A kept message into the send queue for another chat — its words, or its file with the caption it had (as forwardMessage). */
async function queueForward(phone: string, source: { body?: string; media?: { type: string; mime: string; fileName: string; file: string } | null }, chat: string, by: { id: string; name: string } | undefined) {
  const media = source.media;
  const body = String(source.body ?? "").trim();
  if (!media) {
    if (!body) throw new WhatsAppError("There is nothing in that message to forward");
    return queueText(phone, chat, body, { forwarded: true, by });
  }
  if (!media.file || !existsSync(mediaPath(media.file))) throw new WhatsAppError("That file is no longer kept here, so it can't be forwarded");
  const voice = media.type === "audio" && body === LABEL.ptt;
  const caption = voice || body === LABEL[media.type] || body.startsWith("📄 ") ? "" : body;
  const buffer = await readFile(mediaPath(media.file));
  return queueFile(phone, chat, buffer, media.mime || "application/octet-stream", media.fileName || "file", caption, voice,
    { forwarded: true, by, ...(voice ? {} : { storedFile: media.file }) });
}

/**
 * POST /whatsapp/forward { messageId, chats: string[] } — a message you may read, sent again from your own WhatsApp to
 * up to 10 of your chats (or numbers). Each chat's answer on its own: one that fails does not stop the rest.
 */
router.post("/forward", checkPermission("whatsapp", "create"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const messageId = str(req.body?.messageId, 40);
    const chats = [...new Set((Array.isArray(req.body?.chats) ? req.body.chats : []).map((c: unknown) => str(c, 120)).filter(Boolean))] as string[];
    if (!isId(messageId) || !chats.length) { sendError(res, "messageId and at least one chat are required", 400); return; }
    if (chats.length > 10) { sendError(res, "Forward to up to 10 chats at a time", 400); return; }
    const source = await WhatsAppMessage.findOne({ _id: messageId, ...notDeleted(req) }).select("owner body media call revoked").lean();
    if (!source || (source.revoked && !admin(req))) { sendError(res, "Message not found", 404); return; }
    const owners = await readableOwners(viewer(req));
    if (owners && !owners.has(String(source.owner))) { sendError(res, "Message not found", 404); return; }
    if (source.call) { sendError(res, "A call can't be forwarded", 400); return; }
    const results: Array<{ chat: string; ok: boolean; error?: string; sentTo?: string }> = [];
    const phone = await sendPhone(req, res);
    if (!phone) return;
    const by = await senderOn(req, phone);
    for (const chat of chats) {
      try {
        const to = chat.includes("@") ? chat : toIntl(chat);
        const why = await chatRefusal(req, phone, to, true);
        if (why) { results.push({ chat, ok: false, error: why }); continue; }
        const existed = await chatExists(phone, to);
        const kept = await queueForward(phone, source, chat, by);
        await startedBy(req, phone, kept.chat, existed);
        results.push({ chat, ok: true, sentTo: kept.chat });
      } catch (err) {
        if (!(err instanceof WhatsAppError)) throw err;
        results.push({ chat, ok: false, error: err.message });
      }
    }
    const sent = results.filter((r) => r.ok).length;
    if (!sent) { sendError(res, results[0]?.error ?? "Not forwarded", 400); return; }
    sendSuccess(res, `Forwarding to ${sent} chat${sent === 1 ? "" : "s"}`, { results });
  } catch (err) { fail(res, next, err); }
});

/* ── New chat (2026-11-16) ───────────────────────────────────────────── */

/** The lead's holder's name, for "That's Sara's lead". */
async function holderName(leadId: unknown): Promise<{ name: string; holder: string }> {
  const l = await Lead.findById(leadId).select("name assignedTo").populate("assignedTo", "name email")
    .lean<{ name?: string; assignedTo?: { name?: string; email?: string } | null } | null>();
  return { name: String(l?.name ?? "").trim(), holder: String(l?.assignedTo?.name || l?.assignedTo?.email || "nobody") };
}

/**
 * POST /whatsapp/new-chat { leadId? | number?, text } — a chat started from your WhatsApp: one of your leads (a team
 * leader: their people's too; `number`: which of theirs), or a number typed in, and the first message. Another person's lead is refused, saying
 * whose; so is a number whose chat on a shared WhatsApp is someone else's. A number that is no lead's becomes your
 * chat — and, when they answer, your lead.
 */
router.post("/new-chat", checkPermission("whatsapp", "create"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const text = String(req.body?.text ?? "").trim().slice(0, 4000);
    const leadId = str(req.body?.leadId, 40), typed = str(req.body?.number, 40);
    if (!text) { sendError(res, "Type the first message", 400); return; }
    if (!leadId && !typed) { sendError(res, "Pick one of your leads or type a number", 400); return; }
    const scope = await leadScope(viewer(req));
    let number = "", lead: { id: string; name: string } | null = null;
    if (leadId) {
      if (!isId(leadId)) { sendError(res, "Lead not found", 404); return; }
      const l = await Lead.findById(leadId).select("name phone").lean<{ _id: Types.ObjectId; name?: string; phone?: string } | null>();
      if (!l) { sendError(res, "Lead not found", 404); return; }
      if (!(await Lead.exists({ _id: l._id, ...scope }))) {
        const h = await holderName(l._id);
        sendError(res, `${h.name || "This lead"} is ${h.holder}'s lead — only they message them`, 403); return;
      }
      // Which of their numbers (a lead's field can hold two): the one picked, else the first.
      const nums = intlNumbers(l.phone);
      number = typed && nums.includes(toIntl(typed)) ? toIntl(typed) : nums[0] ?? "";
      if (!number) { sendError(res, "This lead has no phone number to message", 400); return; }
      lead = { id: String(l._id), name: String(l.name ?? "").trim() };
    } else {
      number = toIntl(typed);
      if (!/^\d{9,15}$/.test(number)) { sendError(res, "Type the number with its country code, e.g. +971 50 123 4567", 400); return; }
      const known = (await leadsByKey()).get(phoneKey(number));
      if (known) {
        if (!(await Lead.exists({ _id: known, ...scope }))) {
          const h = await holderName(known);
          sendError(res, `That number is ${h.name || "a lead"}, ${h.holder}'s lead — only they message them`, 403); return;
        }
        const l = await Lead.findById(known).select("name").lean<{ name?: string } | null>();
        lead = { id: String(known), name: String(l?.name ?? "").trim() };
      }
    }
    const phone = await sendPhone(req, res);
    if (!phone) return;
    if (!(await mayUseChat(req, res, phone, number, true))) return;
    const existed = await chatExists(phone, number);
    const saved = await sendText(phone, number, text, { by: await senderOn(req, phone) });
    const chat = saved?.chat ?? number;
    await startedBy(req, phone, chat, existed);
    sendSuccess(res, existed ? "Sent" : "Chat started", { chat, lead, existed }, 201);
  } catch (err) { fail(res, next, err); }
});

/* ── The saved messages (the first reply, the follow-up steps), sent by hand ── */

/** GET /whatsapp/saved-messages — the first reply's parts and the follow-up steps, to pick one and send it now. */
router.get("/saved-messages", checkPermission("whatsapp", "create"), async (req: AuthenticatedRequest, res, next) => {
  // Their team's (its own messages, else the Default — 2026-11-03).
  // A Super Admin writing from someone else's WhatsApp picks from that person's team's.
  try {
    const phone = await sendPhone(req, res);
    if (!phone) return;
    // For a chat (?chat=…): only the messages for its number's country (2026-12-09).
    const chat = str(req.query.chat, 120);
    const country = chat ? await countryOfChat(phone, chat.includes("@") ? chat : toIntl(chat), phoneKeys(chat)[0] ?? "") : null;
    sendSuccess(res, "Saved messages", await listSavedMessages(phone === await phoneOf(req) ? req.user!.userId : phone, country));
  } catch (err) { next(err); }
});

/** POST /whatsapp/send-saved { chat, id } — that saved message ("first_reply:all": the whole first reply), sent now from your WhatsApp ({name} filled in). */
router.post("/send-saved", checkPermission("whatsapp", "create"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const chat = str(req.body?.chat, 120), id = str(req.body?.id, 40);
    if (!chat || !/^(first_reply:(\d{1,2}|all)|followup:\d{1,2}|(saved|group):[a-f0-9]{24})$/.test(id)) { sendError(res, "chat and a saved message are required", 400); return; }
    const phone = await sendPhone(req, res);
    if (!phone) return;
    const to = chat.includes("@") ? chat : toIntl(chat);
    if (!(await mayUseChat(req, res, phone, to, true))) return;
    const existed = await chatExists(phone, to);
    // Its parts into the send queue, each after the pause the one before it asks for — the page is answered at once.
    if (status(phone).status !== "connected") { sendError(res, "That WhatsApp is not linked — link it on the WhatsApp page", 409); return; }
    const batch = newBatch();
    let gap = 0;
    const result = await sendSavedMessage(phone, chat, id, undefined, await senderOn(req, phone), {
      text: (c, t, o) => { const g = gap; gap = 0; return queueText(phone, c, t, { ...o, gapMs: g, batch }); },
      file: (c, b, m, n, cap, v, o) => { const g = gap; gap = 0; return queueFile(phone, c, b, m, n, cap, v, { ...o, gapMs: g, batch }); },
      pause: async (ms) => { gap = ms; },
      // Whose team's messages: as GET /saved-messages lists them.
    }, phone === await phoneOf(req) ? req.user!.userId : phone);
    await startedBy(req, phone, to, existed);
    sendSuccess(res, "Queued", { chat: to, ...result });
  } catch (err) { fail(res, next, err); }
});

/* ── The send queue, and reactions (2026-12-07) ──────────────────────────── */

/** POST /whatsapp/outbox/:id/retry — one of yours that didn't go, queued again. */
router.post("/outbox/:id/retry", checkPermission("whatsapp", "create"), async (req: AuthenticatedRequest, res, next) => {
  try { const phone = await sendPhone(req, res); if (phone) sendSuccess(res, "Queued again", await retryQueued(String(req.params.id), phone)); } catch (err) { fail(res, next, err); }
});

/** DELETE /whatsapp/outbox/:id — one that waits or didn't go, taken out of the queue. */
router.delete("/outbox/:id", checkPermission("whatsapp", "create"), async (req: AuthenticatedRequest, res, next) => {
  try { const phone = await sendPhone(req, res); if (phone) sendSuccess(res, "Removed", await removeQueued(String(req.params.id), phone)); } catch (err) { fail(res, next, err); }
});

/** POST /whatsapp/react { messageId, emoji } — your reaction on a message of a chat you may write in ("" takes it off). */
router.post("/react", checkPermission("whatsapp", "create"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const messageId = str(req.body?.messageId, 40);
    const emoji = String(req.body?.emoji ?? "").trim();
    if (!isId(messageId)) { sendError(res, "messageId is required", 400); return; }
    if ([...emoji].length > 4) { sendError(res, "One emoji", 400); return; }
    const doc = await WhatsAppMessage.findOne({ _id: messageId, deleted: null, revoked: null }).select("owner chat messageId jid direction call").lean();
    if (!doc) { sendError(res, "Message not found", 404); return; }
    // From the WhatsApp the message is on: your own — a Super Admin, anyone's.
    const phone = isSuperAdmin(req.user!.role ?? null) ? String(doc.owner) : await phoneOf(req);
    if (String(doc.owner) !== phone) { sendError(res, "You can react only from the WhatsApp the message is on", 403); return; }
    if (!(await mayUseChat(req, res, phone, doc.chat, true))) return;
    await sendReaction(phone, doc, emoji);
    sendSuccess(res, emoji ? "Reacted" : "Reaction removed", { chat: doc.chat });
  } catch (err) { fail(res, next, err); }
});

/* ── WhatsApp Business labels (2026-12-07) ──────────────────────────────── */

/** POST /whatsapp/labels/set { chat, labelId, on } — a label put on a chat of yours, or taken off: on the phone too. */
router.post("/labels/set", checkPermission("whatsapp", "create"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const chat = str(req.body?.chat, 120); const labelId = str(req.body?.labelId, 40);
    if (!chat || !labelId || typeof req.body?.on !== "boolean") { sendError(res, "chat, labelId and on are required", 400); return; }
    const phone = await sendPhone(req, res);
    if (!phone) return;
    if (!(await mayUseChat(req, res, phone, chat))) return;
    await setChatLabel(phone, chat, labelId, req.body.on);
    sendSuccess(res, req.body.on ? "Label added" : "Label removed", { chat });
  } catch (err) { fail(res, next, err); }
});

/** POST /whatsapp/labels/map { labelId, status, lostReason? } — the lead status a label sets when put on a chat ("" none). */
router.post("/labels/map", checkPermission("whatsapp", "create"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const labelId = str(req.body?.labelId, 40);
    if (!labelId || typeof req.body?.status !== "string") { sendError(res, "labelId and status are required", 400); return; }
    const phone = await sendPhone(req, res);
    if (!phone) return;
    await setLabelStatus(phone, labelId, str(req.body.status, 40), str(req.body?.lostReason, 40));
    sendSuccess(res, "Saved", { labelId });
  } catch (err) { fail(res, next, err); }
});

/** POST /whatsapp/labels/hide { labelId, hidden } — a label kept out of the CRM's lists, or brought back. WhatsApp is not touched. */
router.post("/labels/hide", checkPermission("whatsapp", "create"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const labelId = str(req.body?.labelId, 40);
    if (!labelId || typeof req.body?.hidden !== "boolean") { sendError(res, "labelId and hidden are required", 400); return; }
    const phone = await sendPhone(req, res);
    if (!phone) return;
    await setLabelHidden(phone, labelId, req.body.hidden);
    sendSuccess(res, "Saved", { labelId });
  } catch (err) { fail(res, next, err); }
});

/** POST /whatsapp/labels/sync — the labels already on your WhatsApp Business, asked of WhatsApp again. */
router.post("/labels/sync", checkPermission("whatsapp", "create"), async (req: AuthenticatedRequest, res, next) => {
  try { const phone = await sendPhone(req, res); if (phone) sendSuccess(res, "Labels loaded", await syncLabels(phone)); } catch (err) { fail(res, next, err); }
});

/* ── Delete from the CRM's chat (2026-12-07) ─────────────────────────────── */

/**
 * DELETE /whatsapp/messages/:id — a message taken out of the CRM's chat: yours to delete where you may write in that
 * chat (a Super Admin: any). It stays on WhatsApp and is kept here, hidden from everyone but a Super Admin.
 */
router.delete("/messages/:id", checkPermission("whatsapp", "create"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const id = str(req.params.id, 40);
    if (!isId(id)) { sendError(res, "Message not found", 404); return; }
    const doc = await WhatsAppMessage.findOne({ _id: id, deleted: null }).select("owner chat").lean();
    if (!doc) { sendError(res, "Message not found", 404); return; }
    if (!isSuperAdmin(req.user!.role ?? null)) {
      const phone = await phoneOf(req);
      if (String(doc.owner) !== phone) { sendError(res, "Message not found", 404); return; }
      if (!(await mayUseChat(req, res, phone, doc.chat, true))) return;
    }
    const by = await User.findById(req.user!.userId).select("name email").lean<{ name?: string; email?: string } | null>();
    // Read with it: one nobody can see any more must not stay in the unread count.
    await WhatsAppMessage.updateOne({ _id: doc._id, deleted: null },
      { $set: { deleted: { by: new Types.ObjectId(req.user!.userId), byName: String(by?.name || by?.email || ""), at: new Date() }, read: true } });
    emitToUser(String(doc.owner), "whatsapp_update", { chat: doc.chat });
    sendSuccess(res, "Deleted from the CRM", { chat: doc.chat });
  } catch (err) { fail(res, next, err); }
});

/**
 * POST /whatsapp/messages/:id/revoke — one of ours deleted for everyone: on WhatsApp itself, so the client loses it. From
 * the WhatsApp it was sent from, by whoever may write in that chat (a Super Admin: anyone's). Kept here, its words shown
 * to a Super Admin only. It cannot be undone.
 */
router.post("/messages/:id/revoke", checkPermission("whatsapp", "create"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const id = str(req.params.id, 40);
    if (!isId(id)) { sendError(res, "Message not found", 404); return; }
    const doc = await WhatsAppMessage.findOne({ _id: id, ...notDeleted(req) }).select("owner chat messageId jid direction call at revoked").lean();
    if (!doc) { sendError(res, "Message not found", 404); return; }
    const phone = admin(req) ? String(doc.owner) : await phoneOf(req);
    if (String(doc.owner) !== phone) { sendError(res, "It can be deleted only from the WhatsApp it was sent from", 403); return; }
    if (!(await mayUseChat(req, res, phone, doc.chat))) return;
    const u = await User.findById(req.user!.userId).select("name email").lean<{ name?: string; email?: string } | null>();
    await revokeMessage(phone, doc, { id: req.user!.userId, name: String(u?.name || u?.email || "") });
    sendSuccess(res, "Deleted for everyone", { chat: doc.chat });
  } catch (err) { fail(res, next, err); }
});

/** POST /whatsapp/messages/:id/restore — a Super Admin puts a deleted message back in the chat. */
router.post("/messages/:id/restore", checkPermission("whatsapp", "view"), async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!isSuperAdmin(req.user!.role ?? null)) { sendError(res, "Only a Super Admin restores a deleted message", 403); return; }
    const id = str(req.params.id, 40);
    const doc = isId(id) ? await WhatsAppMessage.findOneAndUpdate({ _id: id, deleted: { $ne: null } }, { $unset: { deleted: 1 } }, { projection: { owner: 1, chat: 1 } }).lean() : null;
    if (!doc) { sendError(res, "Message not found", 404); return; }
    emitToUser(String(doc.owner), "whatsapp_update", { chat: doc.chat });
    sendSuccess(res, "Restored", { chat: doc.chat });
  } catch (err) { fail(res, next, err); }
});

/* ── Beside a chat: student or not, and the calls (2026-10-30) ───────────── */

/** A chat's number's last 9 digits: from its messages, else from the chat itself (a chat with none yet). */
async function keyOfChat(owner: string, chat: string): Promise<{ key: string; phone: string }> {
  const last = await WhatsAppMessage.findOne({ owner: new Types.ObjectId(owner), chat }).sort({ at: -1, _id: -1 }).select("key phone").lean<{ key?: string; phone?: string } | null>();
  const phone = last?.phone || (/^\d{9,15}$/.test(chat) ? chat : "");
  return { key: last?.key || phoneKey(phone), phone };
}

/** GET /whatsapp/chat-extras?ownerId=&chat= — whether they are a student, and their calls (3CX, the Call button, logged by hand). */
router.get("/chat-extras", checkPermission("whatsapp", "view"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const owner = await ownerFor(req, res, req.query.ownerId);
    if (!owner) return;
    const chat = str(req.query.chat, 120);
    if (!chat) { sendError(res, "chat is required", 400); return; }
    if (!(await mayUseChat(req, res, owner, chat))) return;
    const { key } = await keyOfChat(owner, chat);
    const mine = owner === await phoneOf(req) && canWhatsApp(viewer(req), "create");
    if (!key) { sendSuccess(res, "Chat", { student: { student: false, how: null, byName: "", at: null }, calls: { calls: [], total: 0, logged: 0, answered: 0 }, canEdit: false }); return; }
    const calls = await chatCalls(key);
    const superAdmin = isSuperAdmin(req.user!.role ?? null);
    for (const c of calls.calls) if (c.kind === "logged" && superAdmin) c.canDelete = true;
    sendSuccess(res, "Chat", { student: await studentMark(key), calls, canEdit: mine });
  } catch (err) { next(err); }
});

/** POST /whatsapp/student { chat, student } — mark the person in your chat a student, or not. */
router.post("/student", checkPermission("whatsapp", "create"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const chat = str(req.body?.chat, 120);
    if (!chat || typeof req.body?.student !== "boolean") { sendError(res, "chat and student (true/false) are required", 400); return; }
    const phone = await phoneOf(req);
    if (!(await mayUseChat(req, res, phone, chat))) return;
    const { key } = await keyOfChat(phone, chat);
    if (!key) { sendError(res, "This chat has no number to mark", 400); return; }
    sendSuccess(res, req.body.student ? "Marked a student" : "Not a student", await setStudent(key, req.body.student, req.user!.userId));
  } catch (err) { next(err); }
});

/** POST /whatsapp/calls { chat, answered, note? } — a call to the person in your chat, logged by hand: counts like a call. */
router.post("/calls", checkPermission("whatsapp", "create"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const chat = str(req.body?.chat, 120);
    if (!chat || typeof req.body?.answered !== "boolean") { sendError(res, "chat and answered (true/false) are required", 400); return; }
    const mine = await phoneOf(req);
    if (!(await mayUseChat(req, res, mine, chat))) return;
    const { key, phone } = await keyOfChat(mine, chat);
    if (!key) { sendError(res, "This chat has no number to log a call to", 400); return; }
    const doc = await logCall(key, phone, req.user!.userId, req.body.answered, str(req.body?.note, 300));
    sendSuccess(res, "Call logged", { id: String(doc._id) }, 201);
  } catch (err) { next(err); }
});

/** DELETE /whatsapp/calls/:id — a call logged by hand by mistake, taken off. Super Admin. */
router.delete("/calls/:id", async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!isSuperAdmin(req.user!.role ?? null)) { sendError(res, "Only a Super Admin can take a logged call off", 403); return; }
    const id = str(req.params.id, 40);
    if (!isId(id)) { sendError(res, "Call not found", 404); return; }
    const r = await CallLog.deleteOne({ _id: new Types.ObjectId(id), source: "manual" });
    if (!r.deletedCount) { sendError(res, "No call logged by hand with that id", 404); return; }
    sendSuccess(res, "Taken off", { id });
  } catch (err) { next(err); }
});

/* ── A chat that is no lead's ───────────────────────────────────────────── */

/** The chat's key (its number's last 9 digits, or its address), from its latest message. */
async function chatKey(owner: string, chat: string): Promise<string | null> {
  const last = await WhatsAppMessage.findOne({ owner: new Types.ObjectId(owner), chat }).sort({ at: -1, _id: -1 }).select("key").lean<{ key?: string } | null>();
  return last ? last.key || chat : null;
}

async function linkKey(key: string, leadId: Types.ObjectId, req: AuthenticatedRequest) {
  const me = await User.findById(req.user!.userId).select("name").lean<{ name?: string } | null>();
  await WhatsAppLink.updateOne({ key }, { $set: { key, lead: leadId, by: new Types.ObjectId(req.user!.userId), byName: me?.name ?? "", at: new Date() } }, { upsert: true });
  await WhatsAppMessage.updateMany(/^\d{9}$/.test(key) ? { key } : { chat: key }, { $set: { lead: leadId } });
  rememberLead(key, leadId);
}

/** GET /whatsapp/lead-options?search= — leads you may link a chat to: by name or number, up to 20. */
router.get("/lead-options", checkPermission("whatsapp", "create"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const q = str(req.query.search, 60);
    const filter: Record<string, unknown> = { ...(await leadScope(viewer(req))) };
    if (q) {
      const esc = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      // A number typed any way ("050 123 4567", "+97150…") finds the lead by its last 7 digits, spaces and all.
      const tail = q.replace(/\D/g, "").slice(-7);
      const byPhone = tail.length >= 5 ? [{ phone: { $regex: tail.split("").join("[\\s\\-.()]*") } }] : [];
      filter.$and = [{ $or: [{ name: { $regex: esc, $options: "i" } }, ...byPhone] }];
    }
    const leads = await Lead.find(filter).sort({ updatedAt: -1 }).limit(20).select("name phone status").lean<{ _id: Types.ObjectId; name?: string; phone?: string; status?: string }[]>();
    sendSuccess(res, "Leads", leads.map((l) => ({ id: String(l._id), name: String(l.name ?? "").trim(), phone: l.phone ?? "", status: l.status ?? "" })));
  } catch (err) { next(err); }
});

/**
 * POST /whatsapp/link { ownerId?, chat, leadId } — a number on no lead's record is theirs: the chat, its earlier
 * messages and anything that comes later from that number show under the lead. By whoever reads the chat and may see
 * the lead.
 */
router.post("/link", checkPermission("whatsapp", "create"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const owner = await ownerFor(req, res, req.body?.ownerId);
    if (!owner) return;
    const chat = str(req.body?.chat, 120), leadId = str(req.body?.leadId, 40);
    if (!chat || !isId(leadId)) { sendError(res, "chat and leadId are required", 400); return; }
    if (!(await mayUseChat(req, res, owner, chat))) return;
    const lead = await Lead.findOne({ _id: new Types.ObjectId(leadId), ...(await leadScope(viewer(req))) }).select("name").lean<{ _id: Types.ObjectId; name?: string } | null>();
    if (!lead) { sendError(res, "You can link chats only to leads you can see", 403); return; }
    const key = await chatKey(owner, chat);
    if (!key) { sendError(res, "No such chat", 404); return; }
    await linkKey(key, lead._id, req);
    sendSuccess(res, "Linked", { lead: { id: String(lead._id), name: String(lead.name ?? "").trim() } });
  } catch (err) { next(err); }
});

/**
 * POST /whatsapp/create-lead { ownerId?, chat, name? } — a lead made of a chat that is no lead's: its number, the name
 * given (else their WhatsApp name), source WhatsApp, held by the person whose WhatsApp it is. A number that turns out
 * to be a lead after all is linked to it instead.
 */
router.post("/create-lead", checkPermission("whatsapp", "create"), checkPermission("leads", "create"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const owner = await ownerFor(req, res, req.body?.ownerId);
    if (!owner) return;
    const chat = str(req.body?.chat, 120);
    if (chat && !(await mayUseChat(req, res, owner, chat))) return;
    const last = chat ? await WhatsAppMessage.findOne({ owner: new Types.ObjectId(owner), chat }).sort({ at: -1, _id: -1 }).select("phone key senderName direction").lean<{ phone?: string; key?: string } | null>() : null;
    if (!last) { sendError(res, "No such chat", 404); return; }
    if (!last.phone) { sendError(res, "WhatsApp didn't give this chat's number — link it to a lead instead", 400); return; }
    const existingId = (await leadsByKey()).get(phoneKey(last.phone));
    const existing = existingId ? await Lead.findById(existingId).select("name").lean<{ _id: Types.ObjectId; name?: string } | null>() : null;
    if (existing) {
      await linkKey(last.key || chat, existing._id, req);
      sendSuccess(res, "Already a lead — linked to it", { lead: { id: String(existing._id), name: String(existing.name ?? "").trim() }, existed: true });
      return;
    }
    const inName = await WhatsAppMessage.findOne({ owner: new Types.ObjectId(owner), chat, direction: "in", senderName: { $gt: "" } }).sort({ at: -1 }).select("senderName").lean<{ senderName?: string } | null>();
    // The name given, else theirs as saved in the owner's phone or their own on WhatsApp, else the one a message carried.
    const saved = (await contactNames(owner, [last.key ?? ""])).get(last.key ?? "") ?? "";
    const name = str(req.body?.name, 100) || (saved && !/^\+?\d+$/.test(saved) ? saved : "")
      || (inName?.senderName && !/^\d+$/.test(inName.senderName) ? inName.senderName : "") || `WhatsApp +${last.phone}`;
    // Held by whose WhatsApp it is — or by the one making it there, when it is shared with them.
    const holder = owner === await phoneOf(req) ? req.user!.userId : owner;
    const lead = await leadService.createLead({ name, phone: `+${last.phone}`, source: "WhatsApp", assignedTo: holder }, req.user!.userId) as unknown as { _id: Types.ObjectId };
    await linkKey(last.key || chat, lead._id, req);
    sendSuccess(res, "Lead created", { lead: { id: String(lead._id), name }, existed: false }, 201);
  } catch (err) { next(err); }
});

/* ── The lead page ──────────────────────────────────────────────────────── */

/**
 * GET /whatsapp/lead/:leadId — the lead's WhatsApp chats you may read (yours with them, and for a team leader, the
 * Sales Manager or a Super Admin their people's), and the numbers on their record, to message them from your own.
 */
router.get("/lead/:leadId", checkPermission("whatsapp", "view"), checkPermission("leads", "view"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const leadId = str(req.params.leadId, 40);
    if (!isId(leadId)) { sendError(res, "Lead not found", 404); return; }
    const lead = await Lead.findById(leadId).select("phone").lean<{ phone?: string } | null>();
    if (!lead) { sendError(res, "Lead not found", 404); return; }
    const v = viewer(req);
    const owners = await readableOwners(v);
    const linked = (await WhatsAppLink.find({ lead: new Types.ObjectId(leadId) }).select("key").lean()).map((l) => l.key);
    const filter: Record<string, unknown> = { $or: [{ key: { $in: [...phoneKeys(lead.phone), ...linked] } }, { chat: { $in: linked } }, { lead: new Types.ObjectId(leadId) }] };
    if (owners) filter.owner = { $in: [...owners].map((i) => new Types.ObjectId(i)) };
    Object.assign(filter, notDeleted(req));
    const docs = (await WhatsAppMessage.find(filter).sort({ at: -1, _id: -1 }).limit(400).lean<(MessageDoc & { owner: Types.ObjectId; ownerName?: string; chat: string; phone?: string })[]>()).reverse();
    const threads = new Map<string, { ownerId: string; ownerName: string; chat: string; phone: string; messages: ReturnType<typeof shape>[] }>();
    for (const m of docs) {
      const k = `${m.owner}|${m.chat}`;
      if (!threads.has(k)) threads.set(k, { ownerId: String(m.owner), ownerName: m.ownerName ?? "", chat: m.chat, phone: m.phone ?? "", messages: [] });
      threads.get(k)!.messages.push(shape(m, v.userId, admin(req)));
    }
    // A WhatsApp more than one person uses: its chat with this lead only for whose it is (holders.ts).
    for (const owner of new Set([...threads.values()].map((t) => t.ownerId))) {
      const here = [...threads.entries()].filter(([, t]) => t.ownerId === owner);
      const seen = await chatsSeen(req, owner, here.map(([, t]) => ({ chat: t.chat, lead: new Types.ObjectId(leadId) })));
      if (seen) for (const [k, t] of here) if (!seen(t.chat)) threads.delete(k);
    }
    const phone = await phoneOwnerOf(v.userId);
    const mine = status(phone);
    const canLink = canWhatsApp(v, "create");
    sendSuccess(res, "WhatsApp", {
      // Where the automatic follow-ups stand for this lead (services/whatsapp/followups.ts).
      followup: await leadFollowup(leadId),
      numbers: intlNumbers(lead.phone),
      canSend: canLink && mine.status === "connected",
      canLink,
      linked: mine.status === "connected",
      me: phone,
      // A Super Admin replies from another person's WhatsApp, when it is linked (2026-12-12) — as on the WhatsApp page.
      threads: [...threads.values()]
        .map((t) => ({ ...t, canReply: canLink && admin(req) && t.ownerId !== phone && status(t.ownerId).status === "connected" }))
        .sort((a, b) => Number(b.ownerId === phone) - Number(a.ownerId === phone)),
    });
  } catch (err) { next(err); }
});

/* ── One WhatsApp, more than one person (services/whatsapp/sharing.ts) ──── */

/** GET /whatsapp/sharing?ownerId= — who else uses this person's WhatsApp. Super Admin. */
router.get("/sharing", async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!isSuperAdmin(req.user!.role ?? null)) { sendError(res, "Only a Super Admin shares a WhatsApp", 403); return; }
    const owner = str(req.query.ownerId, 40);
    if (!isId(owner)) { sendError(res, "Bad ownerId", 400); return; }
    sendSuccess(res, "Shared with", { ownerId: owner, users: await sharersOf(owner) });
  } catch (err) { next(err); }
});

/**
 * PUT /whatsapp/sharing { ownerId, userIds } — exactly these people use this person's WhatsApp: they read and send from
 * it as their own and see its owner's leads. [] = nobody. Super Admin.
 */
router.put("/sharing", async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!isSuperAdmin(req.user!.role ?? null)) { sendError(res, "Only a Super Admin shares a WhatsApp", 403); return; }
    const owner = str(req.body?.ownerId, 40);
    const ids = Array.isArray(req.body?.userIds) ? (req.body.userIds as unknown[]).map((x) => str(x, 40)) : null;
    if (!isId(owner) || !ids || ids.length > 10) { sendError(res, "ownerId and userIds (up to 10) are required", 400); return; }
    const users = await setSharers(owner, ids);
    console.log(`[whatsapp] ${owner}'s WhatsApp now also used by: ${users.map((u) => u.name).join(", ") || "nobody"}`);
    sendSuccess(res, "Saved", { ownerId: owner, users });
  } catch (err) { fail(res, next, err); }
});

/* ── Automatic follow-ups (services/whatsapp/followups.ts) ──────────────── */

const myName = async (req: AuthenticatedRequest) => String((await User.findById(req.user!.userId).select("name").lean<{ name?: string } | null>())?.name ?? "");

/*
 * Each team's WhatsApp settings (2026-11-08, Teams → the team → WhatsApp): its follow-ups and its first reply. Changed
 * by a Super Admin or the team's leader; seen by them and the team's people.
 */
async function teamRights(req: AuthenticatedRequest, teamId: string): Promise<{ read: boolean; edit: boolean }> {
  if (isSuperAdmin(req.user!.role ?? null)) return { read: true, edit: true };
  if (!isId(teamId)) return { read: false, edit: false };
  const me = new Types.ObjectId(req.user!.userId);
  const t = await Team.findById(teamId).select("leaders members").lean<{ leaders?: Types.ObjectId[]; members?: Types.ObjectId[] } | null>();
  const leads = !!t?.leaders?.some((x) => String(x) === String(me));
  return { read: leads || !!t?.members?.some((x) => String(x) === String(me)), edit: leads };
}

/** A team's settings as the page shows them: each file with a link to play it, the team, whether you may change them. */
async function teamWaView(req: AuthenticatedRequest, teamId: string, canEdit: boolean) {
  const team = await Team.findById(teamId).select("name").lean<{ name?: string } | null>();
  if (!team) return null;
  const s = (await teamWa(teamId, true))!;
  const withUrl = <T extends { file: { file: string } | null }>(x: T) => (x.file ? { ...x, file: { ...x.file, url: followupFileUrl(x.file.file, req.user!.userId) } } : x);
  return {
    ...s, team: { id: teamId, name: team.name ?? "" }, canEdit, steps: s.steps.map(withUrl), firstReply: { ...s.firstReply, items: s.firstReply.items.map(withUrl) },
    savedGroups: s.savedGroups.map((g) => ({ ...g, items: g.items.map(withUrl) })),
  };
}

/** GET /whatsapp/followups/team/:teamId — the team's follow-ups and first reply (files with links to play them), and whether you may change them. */
router.get("/followups/team/:teamId", async (req: AuthenticatedRequest, res, next) => {
  try {
    const teamId = str(req.params.teamId, 40);
    const rights = await teamRights(req, teamId);
    if (!rights.read) { sendError(res, "Only the team's people, its leader and a Super Admin see its WhatsApp settings", 403); return; }
    const view = await teamWaView(req, teamId, rights.edit);
    if (!view) { sendError(res, "Team not found", 404); return; }
    sendSuccess(res, "WhatsApp settings", view);
  } catch (err) { next(err); }
});

/**
 * PUT /whatsapp/followups/team/:teamId { enabled, dailyLimit, steps: [{ waitMinutes, text, file? }],
 *   firstReply: { enabled, items: [{ text, file?, voice? }] } } — the team's leader or a Super Admin.
 */
router.put("/followups/team/:teamId", async (req: AuthenticatedRequest, res, next) => {
  try {
    const teamId = str(req.params.teamId, 40);
    if (!(await teamRights(req, teamId)).edit) { sendError(res, "Only the team's leader or a Super Admin changes its WhatsApp settings", 403); return; }
    const saved = await saveTeamWa(teamId, (req.body ?? {}) as Record<string, unknown>, await myName(req));
    sendSuccess(res, saved.enabled ? "Saved — follow-ups are on for this team" : "Saved — follow-ups are off for this team", await teamWaView(req, teamId, true));
  } catch (err) {
    if (err instanceof FollowupError) { sendError(res, err.message, err.statusCode); return; }
    next(err);
  }
});

const FOLLOWUP_FILE_TYPES = /^(image\/(jpeg|png|webp|gif)|video\/mp4|audio\/(mpeg|ogg|mp4|webm|x-m4a|aac)|application\/pdf)$/;
/** WhatsApp's own voice notes (.opus) are Ogg Opus, whatever the browser calls them — so they can go as voice notes. */
const mimeOfUpload = (mime: string, name: string) => {
  const m = mime.split(";")[0]!.trim().toLowerCase();
  if (m === "audio/opus" || (/\.(opus|ogg)$/i.test(name) && (!m || m === "application/octet-stream"))) return "audio/ogg";
  return m;
};
/** POST /whatsapp/followups/file (form: file) — a photo, video, audio or PDF for a step, up to 25 MB; kept once, sent to each. A Super Admin or a team leader. */
router.post("/followups/file", upload.single("file"), async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!isSuperAdmin(req.user!.role ?? null) && !(await Team.exists({ leaders: new Types.ObjectId(req.user!.userId) }))) {
      sendError(res, "Only a team leader or a Super Admin adds files to the WhatsApp messages", 403); return;
    }
    const file = (req as AuthenticatedRequest & { file?: Express.Multer.File }).file;
    if (!file) { sendError(res, "file is required", 400); return; }
    // An "AUDIO-….m4a.mp4" (sound only) is audio, whatever the browser called it — it goes as audio, not a video.
    const mime = realMime(file.buffer, mimeOfUpload(file.mimetype || "", file.originalname || ""));
    if (!FOLLOWUP_FILE_TYPES.test(mime)) { sendError(res, "A photo (JPG, PNG, WebP, GIF), an MP4 video, audio (OGG/Opus, MP3, M4A) or a PDF", 400); return; }
    const ext = (extname(file.originalname || "").toLowerCase().match(/^\.\w{1,10}$/)?.[0]) || `.${mime.split("/")[1]}`;
    const stored = `followups/${randomUUID()}${ext}`;
    await mkdir(mediaPath("followups"), { recursive: true });
    await writeFile(mediaPath(stored), file.buffer);
    sendSuccess(res, "Uploaded", { file: stored, name: file.originalname || `file${ext}`, mime, size: file.size }, 201);
  } catch (err) { next(err); }
});

/**
 * GET /whatsapp/followups/summary — for anyone with WhatsApp: whether automatic follow-ups are on, for your team(s), and
 * the steps (how long after, what they say, the file's name). Read only; a Super Admin also gets canEdit.
 */
router.get("/followups/summary", checkPermission("whatsapp", "view"), async (req: AuthenticatedRequest, res, next) => {
  try {
    // Their team's settings (2026-11-08); in no team: nothing automatic.
    const st = (await teamWaOfPerson(req.user!.userId)) ?? { team: "", enabled: false, dailyLimit: 0, steps: [], firstReply: { enabled: false, startedAt: null, items: [] } };
    const me = new Types.ObjectId(req.user!.userId);
    const mine = await Team.find({ status: "active", $or: [{ members: me }, { leaders: me }] }).select("name leaders").lean<{ _id: Types.ObjectId; name?: string; leaders?: Types.ObjectId[] }[]>();
    const all = await allTeamWa();
    sendSuccess(res, "Follow-ups", {
      enabled: st.enabled,
      teamId: st.team || null,
      canEdit: isSuperAdmin(req.user!.role ?? null) || mine.some((t) => String(t._id) === st.team && t.leaders?.some((l) => String(l) === String(me))),
      myTeams: mine.map((t) => ({ id: String(t._id), name: t.name ?? "", on: !!all.get(String(t._id))?.enabled })),
      dailyLimit: st.dailyLimit,
      steps: st.steps.map((x) => ({ waitMinutes: x.waitMinutes, text: x.text, fileName: x.file?.name ?? "" })),
      firstReply: { enabled: st.firstReply.enabled, items: st.firstReply.items.map((i) => ({ text: i.text, fileName: i.file?.name ?? "", voice: i.voice })) },
    });
  } catch (err) { next(err); }
});

/** GET /whatsapp/followups/recent — the latest 50 automatic follow-ups from the WhatsApps you may read. */
router.get("/followups/recent", checkPermission("whatsapp", "view"), async (req: AuthenticatedRequest, res, next) => {
  try {
    const owners = await readableOwners(viewer(req));
    const filter: Record<string, unknown> = { "auto.kind": "followup" };
    if (owners) filter.owner = { $in: [...owners].map((i) => new Types.ObjectId(i)) };
    const docs = await WhatsAppMessage.find(filter).sort({ at: -1 }).limit(50)
      .lean<(MessageDoc & { owner: Types.ObjectId; ownerName?: string; chat: string; phone?: string; key?: string; lead?: Types.ObjectId | null })[]>();
    const byKey = await leadsByKey();
    const leads = await leadsBrief(docs.map((m) => byKey.get(m.key || m.chat) ?? m.lead));
    sendSuccess(res, "Recent follow-ups", docs.map((m) => ({
      id: String(m._id), at: m.at, body: m.body ?? "", step: m.auto?.step ?? 0, of: m.auto?.of ?? 0,
      ownerId: String(m.owner), ownerName: m.ownerName ?? "", chat: m.chat, phone: m.phone ?? "",
      lead: leads.get(String(byKey.get(m.key || m.chat) ?? m.lead ?? "")) ?? null,
    })));
  } catch (err) { next(err); }
});

/** POST /whatsapp/followups/lead/:leadId/stop | /resume — for whoever may see the lead. Stopped until someone writes to them again. */
for (const action of ["stop", "resume"] as const) {
  router.post(`/followups/lead/:leadId/${action}`, checkPermission("whatsapp", "view"), async (req: AuthenticatedRequest, res, next) => {
    try {
      const leadId = str(req.params.leadId, 40);
      if (!isId(leadId)) { sendError(res, "Lead not found", 404); return; }
      const lead = await Lead.findOne({ _id: new Types.ObjectId(leadId), ...(await leadScope(viewer(req))) }).select("_id").lean();
      if (!lead) { sendError(res, "You can stop follow-ups only on leads you can see", 403); return; }
      await setLeadFollowupStopped(leadId, action === "stop", await myName(req));
      sendSuccess(res, action === "stop" ? "Follow-ups stopped" : "Follow-ups resumed", { followup: await leadFollowup(leadId) });
    } catch (err) { next(err); }
  });
}

export default router;
