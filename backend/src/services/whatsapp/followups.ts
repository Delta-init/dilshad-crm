import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { Types } from "mongoose";
import { Lead } from "../../models/Lead.js";
import { Team } from "../../models/Team.js";
import { User } from "../../models/User.js";
import { WhatsAppLink, WhatsAppMessage } from "../../models/WhatsAppMessage.js";
import { type IFirstReplyItem, type IFollowupStep, type IWhatsAppFollowupSettings } from "../../models/WhatsAppFollowupSettings.js";
import { WhatsAppTeamSettings, type IKeywordRule, type ISavedGroup, type IStatusRule } from "../../models/WhatsAppTeamSettings.js";
import { teamsOf } from "../../models/leadTeamOnAssign.js";
import { getAppSettings, isWithinWorkingHours } from "../settingsService.js";
import { isStudentKey, studentKeys } from "./chatExtras.js";
import { phoneKeys } from "./leads.js";
import { anyAudience, audienceOf, countryOfChat, fits, type Audience, type Country } from "./audience.js";
import { connectedOwnerIds, contactNames, isAudioOnlyMp4, isConnected, leadsByKey, mediaPath, sendFile, sendText, toIntl, whatsappEnabled, WhatsAppError, type Owner } from "./service.js";

/* ────────────────────────────────────────────────────────────────────────────
   Automatic WhatsApp follow-ups (the user, 2026-10-27: "this type of follow-up
   thing we need in our CRMs — first in the Sales CRM", after loop2.ai's).

   A lead someone wrote to on WhatsApp and who has not answered is followed up
   from that person's own linked WhatsApp: step 1 a while after the last message,
   step 2 a while after step 1, and so on — by default 4 hours, 1 day, 3 days,
   7 days and 14 days, the last saying it is the last. Each step's text (and a
   file, if it has one) is the Super Admin's, with {name} and {salesperson}.

   It stops when the lead answers, when they are Closed, Lost or Repeated, or when
   someone presses Stop on the lead; a message a person writes to them starts it
   again from step 1. Only for the lead's own salesperson, on the teams switched
   on, inside the working hours (Settings → working hours), and only for chats a
   person wrote in after it was switched on.

   Gently, for the WhatsApp number's sake: one automatic message per person every
   1–2 minutes at most, and no more than the daily limit each (Dubai days).
   Nothing is sent while their WhatsApp is not linked here.

   The chain is never stored: it is read from the chat itself — the messages
   after the last one a person sent, each automatic one marked with its step.

   The first reply (2026-10-28: "two audios, a link and the brochure as the first
   message when a client messages first"): someone's first message ever to a
   linked WhatsApp of a team switched on is noted (whatsapp_first_contacts); a
   minute on, unless a person has answered, the Super Admin's items go out in
   order a few seconds apart — words, files, audio as voice notes — at any hour.
   They count as our message: if the client then goes quiet, the follow-ups
   start from them.
──────────────────────────────────────────────────────────────────────────── */

const MIN = 60_000;
export const DEFAULT_STEPS: IFollowupStep[] = [
  { waitMinutes: 4 * 60, text: "Hi {name}, just checking you saw my message. Happy to answer any questions about the course. — {salesperson}", file: null },
  { waitMinutes: 24 * 60, text: "Hi {name}, would a quick call help? Tell me a time that suits you and I'll call you.", file: null },
  { waitMinutes: 3 * 24 * 60, text: "Hi {name}, if it helps I can share the course details, or arrange a free session with one of our mentors.", file: null },
  { waitMinutes: 7 * 24 * 60, text: "Hi {name}, just following up — are you still interested in learning trading with Delta?", file: null },
  { waitMinutes: 14 * 24 * 60, text: "Hi {name}, this will be my last follow-up. Maybe now isn't the right time — whenever you're ready, just message me here. — {salesperson}", file: null },
];
/** Leads in these never get one. */
const ENDED = new Set(["closed", "lost", "repeated", "language_barrier"]); // language_barrier 2026-12-14 (closed out — no shared language)
/** Follow-ups only for leads in these (the owner, 2026-11-11: "only assigned and follow-up get the follow-up message"). */
const FOLLOWED_UP = new Set(["assigned", "followup"]);
/** How far back a chat may have gone quiet and still be followed up: the whole default chain and then some. */
const LOOK_BACK_DAYS = 45;
const DEFAULT_DAILY_LIMIT = 60;

/* ── Settings — each team's own (2026-11-08) ────────────────────────────── */

export type FirstReply = IWhatsAppFollowupSettings["firstReply"];
/** A team's WhatsApp settings (models/WhatsAppTeamSettings.ts): its follow-ups and its first reply. */
export type TeamWa = {
  team: string; enabled: boolean; startedAt: Date | null; dailyLimit: number; steps: IFollowupStep[]; firstReply: FirstReply;
  /** Its saved messages, in groups (2026-11-08) — sent by hand from a chat. */
  savedGroups: SavedGroup[];
  /** Keyword replies (2026-11-08). */
  keywordReplies: { enabled: boolean; startedAt: Date | null; rules: KeywordRule[] };
  /** Status from their reply (2026-12-07). */
  statusRules: { enabled: boolean; startedAt: Date | null; rules: StatusRule[] };
  updatedByName: string; updatedAt: Date | null;
  /** False: never set — everything off, the steps shown are the suggested ones. */
  saved: boolean;
  /** This server keeps who each message is for (2026-12-09) — the screen shows the choice only then. */
  audiences: true;
};
export type SavedItem = { id: string; title: string; text: string; file: { file: string; name: string; mime: string; size: number } | null; voice: boolean; to: Audience };
export type SavedGroup = { id: string; name: string; items: SavedItem[] };
export type KeywordRule = { id: string; keywords: string[]; reply: string; onceDays: number };
export type StatusRule = { id: string; keywords: string[]; status: string; lostReason: string };
const NOTHING = (team: string): TeamWa => ({
  team, enabled: false, startedAt: null, dailyLimit: DEFAULT_DAILY_LIMIT, steps: DEFAULT_STEPS,
  firstReply: { enabled: false, startedAt: null, items: [], skipWords: [], toNewLeads: false, toNewLeadsAt: null }, savedGroups: [], keywordReplies: { enabled: false, startedAt: null, rules: [] },
  statusRules: { enabled: false, startedAt: null, rules: [] },
  updatedByName: "", updatedAt: null, saved: false, audiences: true,
});

/**
 * A file's type as it really is: one uploaded as an MP4 before sound-only MP4s were told apart ("AUDIO-….m4a.mp4",
 * 2026-10-28) is audio — read from the file once, then remembered (a kept file never changes).
 */
const soundOnly = new Map<string, boolean>();
function realFile<T extends { file: string; mime: string } | null>(f: T): T {
  if (!f || !/^video\/mp4$/i.test(f.mime)) return f;
  let audio = soundOnly.get(f.file);
  if (audio === undefined) {
    try { audio = existsSync(mediaPath(f.file)) && isAudioOnlyMp4(readFileSync(mediaPath(f.file))); } catch { audio = false; }
    soundOnly.set(f.file, audio);
  }
  return audio ? { ...f, mime: "audio/mp4" } : f;
}

let cache: { at: number; value: Map<string, TeamWa> } | null = null;
/** Every team's settings that were ever saved, by team. */
export async function allTeamWa(fresh = false): Promise<Map<string, TeamWa>> {
  if (!fresh && cache && Date.now() - cache.at < 30_000) return cache.value;
  const docs = await WhatsAppTeamSettings.find().lean();
  const value = new Map(docs.map((d) => [String(d.team), {
    team: String(d.team),
    enabled: d.enabled ?? false,
    startedAt: d.startedAt ?? null,
    dailyLimit: d.dailyLimit ?? DEFAULT_DAILY_LIMIT,
    steps: d.steps?.length ? d.steps.map((x) => ({ waitMinutes: x.waitMinutes, text: x.text, file: realFile(x.file ?? null), to: audienceOf(x.to) })) : DEFAULT_STEPS,
    firstReply: {
      enabled: d.firstReply?.enabled ?? false,
      startedAt: d.firstReply?.startedAt ?? null,
      items: (d.firstReply?.items ?? []).map((i) => ({ text: i.text ?? "", file: realFile(i.file ?? null), voice: i.voice === true, to: audienceOf(i.to) })),
      skipWords: d.firstReply?.skipWords ?? [],
      toNewLeads: d.firstReply?.toNewLeads === true,
      toNewLeadsAt: d.firstReply?.toNewLeadsAt ?? null,
    },
    savedGroups: (d.savedGroups ?? []).map((g) => ({
      id: String(g._id), name: g.name,
      items: (g.items ?? []).map((i) => ({ id: String(i._id), title: i.title ?? "", text: i.text ?? "", file: realFile(i.file ?? null), voice: i.voice === true, to: audienceOf(i.to) })),
    })),
    keywordReplies: {
      enabled: d.keywordReplies?.enabled ?? false,
      startedAt: d.keywordReplies?.startedAt ?? null,
      rules: (d.keywordReplies?.rules ?? []).map((r) => ({ id: String(r._id), keywords: r.keywords ?? [], reply: r.reply, onceDays: r.onceDays ?? 7 })),
    },
    statusRules: {
      enabled: d.statusRules?.enabled ?? false,
      startedAt: d.statusRules?.startedAt ?? null,
      rules: (d.statusRules?.rules ?? []).map((r) => ({ id: String(r._id), keywords: r.keywords ?? [], status: r.status, lostReason: r.lostReason ?? "" })),
    },
    updatedByName: d.updatedByName ?? "",
    updatedAt: d.updatedAt ?? null,
    saved: true,
    audiences: true,
  } satisfies TeamWa]));
  cache = { at: Date.now(), value };
  return value;
}

/** A team's settings — never set: everything off. */
export async function teamWa(team: unknown, fresh = false): Promise<TeamWa | null> {
  if (!team) return null;
  return (await allTeamWa(fresh)).get(String(team)) ?? NOTHING(String(team));
}

/** A person's team's settings: the team they lead, else the first they're in (as their leads' team); none: null. */
export async function teamWaOfPerson(userId: string, fresh = false): Promise<TeamWa | null> {
  return teamWa((await teamsOf(userId)).home, fresh);
}

export class FollowupError extends Error {
  constructor(message: string, readonly statusCode = 400) { super(message); }
}

/** Follow-up steps, checked: 1–8, each 30 minutes to 60 days after the one before, with words. */
function parseSteps(input: unknown): IFollowupStep[] {
  const raw = Array.isArray(input) ? input : null;
  if (!raw || raw.length < 1 || raw.length > 8) throw new FollowupError("Between 1 and 8 steps");
  return raw.map((s, i) => {
    const r = (s ?? {}) as Record<string, unknown>;
    const wait = Math.round(Number(r.waitMinutes));
    if (!Number.isFinite(wait) || wait < 30 || wait > 60 * 24 * 60) throw new FollowupError(`Step ${i + 1}: wait between 30 minutes and 60 days`);
    const text = String(r.text ?? "").trim().slice(0, 1000);
    if (!text) throw new FollowupError(`Step ${i + 1}: write its message`);
    const f = r.file as Record<string, unknown> | null | undefined;
    const file = f && typeof f.file === "string" && /^followups\/[\w-]+\.\w{1,10}$/.test(f.file)
      ? { file: f.file, name: String(f.name ?? "").slice(0, 200), mime: String(f.mime ?? "").slice(0, 100), size: Number(f.size) || 0 }
      : null;
    return { waitMinutes: wait, text, file, to: audienceOf(r.to) };
  });
}

/** A first reply, checked (at most 6 parts, each words or a file); switched on now, it starts from now. */
function parseFirstReply(fr: Record<string, unknown>, before: FirstReply): FirstReply {
  const raw = Array.isArray(fr.items) ? fr.items : [];
  if (raw.length > 6) throw new FollowupError("The first reply has at most 6 parts");
  const items: IFirstReplyItem[] = raw.map((x, i) => {
    const r = (x ?? {}) as Record<string, unknown>;
    const f = r.file as Record<string, unknown> | null | undefined;
    const file = f && typeof f.file === "string" && /^followups\/[\w-]+\.\w{1,10}$/.test(f.file)
      ? { file: f.file, name: String(f.name ?? "").slice(0, 200), mime: String(f.mime ?? "").slice(0, 100), size: Number(f.size) || 0 }
      : null;
    const text = String(r.text ?? "").trim().slice(0, 1000);
    if (!text && !file) throw new FollowupError(`First reply part ${i + 1}: words or a file`);
    // A voice note only from Opus (Ogg / WebM); any other audio — an M4A, an MP3 — goes as ordinary audio.
    return { text, file, voice: !!file && /^audio\/(ogg|webm)/.test(file.mime) && r.voice !== false, to: audienceOf(r.to) };
  });
  const on = fr.enabled === true;
  if (on && !items.length) throw new FollowupError("Add what the first reply sends, or switch it off");
  // To new leads who never wrote too (2026-12-13): not sent at all — a screen from before there was a switch — keeps it.
  const toNew = on && (fr.toNewLeads === undefined ? before.toNewLeads === true : fr.toNewLeads === true);
  return {
    enabled: on, items, startedAt: on && !before.enabled ? new Date() : on ? before.startedAt : null, skipWords: parseSkipWords(fr.skipWords, before.skipWords ?? []),
    toNewLeads: toNew, toNewLeadsAt: toNew ? (before.toNewLeads && before.toNewLeadsAt ? before.toNewLeadsAt : new Date()) : null,
  };
}

/**
 * The words that stop the first reply, checked (2026-11-27: "if they sent a message with a specific message it will
 * never send our initial message"): up to 50 words or phrases of 2 to 60 characters, lower-cased, each once. Not sent
 * at all — a screen from before there were any — keeps the ones there are.
 */
function parseSkipWords(raw: unknown, before: string[]): string[] {
  if (raw === undefined) return before;
  const words = [...new Set((Array.isArray(raw) ? raw : []).map((k) => String(k ?? "").trim().toLowerCase().replace(/\s+/g, " ")).filter(Boolean))];
  if (words.length > 50) throw new FollowupError("At most 50 words or phrases stop the first reply");
  const off = words.find((k) => k.length < 2 || k.length > 60);
  if (off) throw new FollowupError(`"${off}" — a word or phrase that stops the first reply is 2 to 60 characters`);
  return words;
}

/**
 * Whether what somebody wrote has one of a team's skip words in it — a whole word or phrase, anywhere, case and
 * punctuation aside, as a keyword reply is matched. The word found, or null.
 */
export function skipWordIn(texts: string[], words: string[] | undefined): string | null {
  if (!words?.length) return null;
  const rule = [{ id: "skip", keywords: words, reply: "", onceDays: 1 }];
  for (const text of texts) {
    const hit = text ? matchKeyword(text, rule) : null;
    if (hit) return hit.keyword;
  }
  return null;
}

/**
 * The saved message groups, checked (2026-11-08): up to 20 groups of up to 30 messages, each group named, each message
 * words or a file (a title, else its first words). An id the screen sent back is kept, so a message keeps its id.
 */
function parseSavedGroups(input: unknown): ISavedGroup[] {
  const raw = Array.isArray(input) ? input : [];
  if (raw.length > 20) throw new FollowupError("At most 20 groups of saved messages");
  const idOr = (v: unknown) => (typeof v === "string" && /^[a-f0-9]{24}$/.test(v) ? new Types.ObjectId(v) : new Types.ObjectId());
  return raw.map((g, gi) => {
    const r = (g ?? {}) as Record<string, unknown>;
    const name = String(r.name ?? "").trim().slice(0, 60);
    if (!name) throw new FollowupError(`Saved messages group ${gi + 1}: give it a name`);
    const items = Array.isArray(r.items) ? r.items : [];
    if (items.length > 30) throw new FollowupError(`${name}: at most 30 messages`);
    return {
      _id: idOr(r.id), name,
      items: items.map((x, i) => {
        const it = (x ?? {}) as Record<string, unknown>;
        const f = it.file as Record<string, unknown> | null | undefined;
        const file = f && typeof f.file === "string" && /^followups\/[\w-]+\.\w{1,10}$/.test(f.file)
          ? { file: f.file, name: String(f.name ?? "").slice(0, 200), mime: String(f.mime ?? "").slice(0, 100), size: Number(f.size) || 0 }
          : null;
        const text = String(it.text ?? "").trim().slice(0, 1000);
        if (!text && !file) throw new FollowupError(`${name}, message ${i + 1}: words or a file`);
        const title = (String(it.title ?? "").trim() || text.split("\n")[0]!.slice(0, 40) || file?.name || `Message ${i + 1}`).slice(0, 80);
        return { _id: idOr(it.id), title, text, file, voice: !!file && /^audio\/(ogg|webm)/.test(file.mime) && it.voice !== false, to: audienceOf(it.to) };
      }),
    };
  });
}

/**
 * Keyword replies, checked (2026-11-08): up to 30 rules, each 1–20 words or phrases (2–60 letters, compared without
 * case), the saved message or group it sends (one of those being saved), and how many days (1–90) before the same
 * chat gets it again. Switched on now, only messages from now on.
 */
function parseKeywordReplies(input: unknown, groups: ISavedGroup[], before: TeamWa["keywordReplies"]): { enabled: boolean; startedAt: Date | null; rules: IKeywordRule[] } {
  const kr = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const raw = Array.isArray(kr.rules) ? kr.rules : [];
  if (raw.length > 30) throw new FollowupError("At most 30 keyword replies");
  const items = new Set(groups.flatMap((g) => g.items.map((i) => `saved:${i._id}`)));
  const whole = new Set(groups.map((g) => `group:${g._id}`));
  const rules = raw.map((x, i) => {
    const r = (x ?? {}) as Record<string, unknown>;
    const keywords = [...new Set((Array.isArray(r.keywords) ? r.keywords : []).map((k) => String(k ?? "").trim().toLowerCase().replace(/\s+/g, " ")).filter(Boolean))];
    if (!keywords.length || keywords.length > 20) throw new FollowupError(`Keyword reply ${i + 1}: 1 to 20 words or phrases`);
    const short = keywords.find((k) => k.length < 2 || k.length > 60);
    if (short !== undefined) throw new FollowupError(`Keyword reply ${i + 1}: "${short}" — 2 to 60 letters`);
    const reply = String(r.reply ?? "");
    if (!items.has(reply) && !whole.has(reply)) throw new FollowupError(`Keyword reply ${i + 1}: pick a saved message (or group) to send — save a new one first`);
    const days = Math.round(Number(r.onceDays ?? 7));
    if (!Number.isFinite(days) || days < 1 || days > 90) throw new FollowupError(`Keyword reply ${i + 1}: once in 1 to 90 days`);
    return { _id: typeof r.id === "string" && /^[a-f0-9]{24}$/.test(r.id) ? new Types.ObjectId(r.id) : new Types.ObjectId(), keywords, reply, onceDays: days };
  });
  const on = kr.enabled === true;
  if (on && !rules.length) throw new FollowupError("Add a keyword reply, or switch them off");
  return { enabled: on, rules, startedAt: on ? (before.enabled && before.startedAt ? before.startedAt : new Date()) : null };
}

/** The statuses a status rule may set, and the reasons a lost one may carry (models/Lead.ts). */
export const STATUS_RULE_STATUSES = ["lost", "wrong_number", "callback", "pending_response"] as const;
const LOST_REASONS = new Set(["price_too_high", "not_interested", "competitor", "unresponsive", "budget_issue", "wrong_timing", "other"]);
/** A lead still being worked: only these are moved by a status rule — never a closed, lost or repeated one, or one with a meeting. */
const WORKED = new Set(["new", "assigned", "pending_response", "followup", "callback", "not_connected", "cnc", "mia"]);

/**
 * Status rules as sent by the screen, checked: 0–20 rules, each 1–20 words or phrases of 2–60 letters (kept in lower
 * case), a status a rule may set, and for Lost its reason. Switched on now, only messages from now on.
 */
function parseStatusRules(input: unknown, before: TeamWa["statusRules"]): { enabled: boolean; startedAt: Date | null; rules: IStatusRule[] } {
  const sr = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const raw = Array.isArray(sr.rules) ? sr.rules : [];
  if (raw.length > 20) throw new FollowupError("At most 20 status rules");
  const rules = raw.map((x, i) => {
    const r = (x ?? {}) as Record<string, unknown>;
    const keywords = [...new Set((Array.isArray(r.keywords) ? r.keywords : []).map((k) => String(k ?? "").trim().toLowerCase().replace(/\s+/g, " ")).filter(Boolean))];
    if (!keywords.length || keywords.length > 20) throw new FollowupError(`Status rule ${i + 1}: 1 to 20 words or phrases`);
    const short = keywords.find((k) => k.length < 2 || k.length > 60);
    if (short !== undefined) throw new FollowupError(`Status rule ${i + 1}: "${short}" — 2 to 60 letters`);
    const status = String(r.status ?? "");
    if (!(STATUS_RULE_STATUSES as readonly string[]).includes(status)) throw new FollowupError(`Status rule ${i + 1}: pick the status it sets`);
    const lostReason = status === "lost" ? String(r.lostReason ?? "") : "";
    if (status === "lost" && !LOST_REASONS.has(lostReason)) throw new FollowupError(`Status rule ${i + 1}: pick why the lead is lost`);
    return { _id: typeof r.id === "string" && /^[a-f0-9]{24}$/.test(r.id) ? new Types.ObjectId(r.id) : new Types.ObjectId(), keywords, status, lostReason };
  });
  const on = sr.enabled === true;
  if (on && !rules.length) throw new FollowupError("Add a status rule, or switch them off");
  return { enabled: on, rules, startedAt: on ? (before.enabled && before.startedAt ? before.startedAt : new Date()) : null };
}

/** The first rule a message matches: one of its words or phrases, whole, anywhere in it — case and accents aside. */
export function matchKeyword<R extends { keywords: string[] }>(text: string, rules: R[]): { rule: R; keyword: string } | null {
  const t = ` ${text.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  for (const rule of rules) {
    for (const k of rule.keywords) {
      const w = k.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
      if (w && t.includes(` ${w} `)) return { rule, keyword: k };
    }
  }
  return null;
}

/**
 * A team's settings, saved (by a Super Admin or its leader — the route decides): follow-ups on or off (switched on
 * now, only chats written in from now on), 1–8 steps, a limit of 1–300 a day, and the first reply.
 */
export async function saveTeamWa(teamId: string, input: Record<string, unknown>, byName: string): Promise<TeamWa> {
  if (!/^[a-f0-9]{24}$/.test(teamId) || !(await Team.exists({ _id: new Types.ObjectId(teamId) }))) throw new FollowupError("No such team", 404);
  const before = (await teamWa(teamId, true))!;
  const steps = parseSteps(input.steps);
  const limit = Math.round(Number(input.dailyLimit ?? DEFAULT_DAILY_LIMIT));
  if (!Number.isFinite(limit) || limit < 1 || limit > 300) throw new FollowupError("The daily limit is 1 to 300 messages");
  const enabled = input.enabled === true;
  const fr = (input.firstReply && typeof input.firstReply === "object" ? input.firstReply : { enabled: false, items: [] }) as Record<string, unknown>;
  const firstReply = parseFirstReply(fr, before.firstReply);
  // The saved messages: as sent, or as they were when the screen sends none.
  const savedGroups = Array.isArray(input.savedGroups) ? parseSavedGroups(input.savedGroups) : parseSavedGroups(before.savedGroups);
  // Keyword replies: as sent, or as they were (each still pointing at a saved message being kept).
  const keywordReplies = parseKeywordReplies(input.keywordReplies && typeof input.keywordReplies === "object" ? input.keywordReplies : before.keywordReplies, savedGroups, before.keywordReplies);
  // Status rules: as sent, or as they were when the screen sends none (an older screen).
  const statusRules = parseStatusRules(input.statusRules && typeof input.statusRules === "object" ? input.statusRules : before.statusRules, before.statusRules);
  // A screen from before each message said who it is for (2026-12-09) sends none: what was set is kept — a step and a
  // first-reply part by its place, a saved message by its id.
  if (input.audiences !== true) {
    steps.forEach((s, i) => { s.to = audienceOf(before.steps[i]?.to); });
    firstReply.items.forEach((it, i) => { it.to = audienceOf(before.firstReply.items[i]?.to); });
    const was = new Map(before.savedGroups.flatMap((g) => g.items.map((i) => [i.id, i.to] as const)));
    for (const g of savedGroups) for (const it of g.items) it.to = audienceOf(was.get(String(it._id)));
  }
  await WhatsAppTeamSettings.updateOne({ team: new Types.ObjectId(teamId) }, {
    $set: {
      team: new Types.ObjectId(teamId), enabled, steps, dailyLimit: limit, firstReply, savedGroups, keywordReplies, statusRules, updatedByName: byName,
      startedAt: enabled ? (before.enabled && before.startedAt ? before.startedAt : new Date()) : null,
    },
  }, { upsert: true });
  cache = null;
  return (await teamWa(teamId, true))!;
}

/* ── One chat's chain, read from its messages ───────────────────────────── */

type Msg = { _id: Types.ObjectId; direction: "in" | "out"; at: Date; chat: string; auto?: { kind?: string; step: number; cold?: boolean } | null; history?: boolean };

export type ChainState =
  | { state: "replied" }                        // their message is the last: nothing to follow up
  | { state: "before" }                         // a person last wrote before follow-ups were switched on
  | { state: "cold" }                           // only our first reply to a new lead who never wrote (2026-12-13): none
  | { state: "stopped"; byName: string }
  | { state: "done"; sent: number }             // every step sent
  | { state: "waiting"; step: number; of: number; dueAt: Date; chat: string };

/** Where a chat stands: newest first, the automatic messages since the last one a person sent, and what comes next. */
export function chainOf(newestFirst: Msg[], settings: Pick<TeamWa, "startedAt" | "steps">, stopped: { at: Date | null; byName: string }): ChainState | null {
  const last = newestFirst[0];
  if (!last) return null;
  if (last.direction === "in") return { state: "replied" };
  let sent = 0;
  let anchor: Msg | null = null;
  for (const m of newestFirst) {
    // An automatic first reply is our message like one a person writes: the follow-ups count from it.
    if (m.direction === "out" && m.auto && m.auto.kind !== "first_reply" && m.auto.kind !== "keyword") { sent++; continue; }
    if (m.direction === "in") return { state: "replied" };   // can't be: nothing goes after an answer on its own
    anchor = m;
    break;
  }
  if (!anchor) return null;   // only automatic messages kept (an older chat cut off): leave it be
  // The first reply sent to a new lead who had never written (2026-12-13): no follow-ups after it — they start again
  // as usual once a person writes to them.
  if (anchor.auto?.kind === "first_reply" && anchor.auto.cold) return { state: "cold" };
  // A past chat brought in at linking never starts one.
  if (!settings.startedAt || anchor.at < settings.startedAt || anchor.history) return { state: "before" };
  if (stopped.at && stopped.at >= anchor.at) return { state: "stopped", byName: stopped.byName };
  if (sent >= settings.steps.length) return { state: "done", sent };
  return { state: "waiting", step: sent + 1, of: settings.steps.length, dueAt: new Date(last.at.getTime() + settings.steps[sent]!.waitMinutes * MIN), chat: last.chat };
}

const recent = (owner: Types.ObjectId | string, key: string) =>
  WhatsAppMessage.find({ owner: new Types.ObjectId(String(owner)), key }).sort({ at: -1, _id: -1 }).limit(40).select("direction at chat auto history").lean<Msg[]>();

/** The first working moment at or after `at` (in 15-minute steps, a week and a day at most). */
async function nextWorkingMoment(at: Date): Promise<Date> {
  const app = await getAppSettings();
  let t = at.getTime();
  for (let i = 0; i < 8 * 24 * 4; i++, t += 15 * MIN) if (isWithinWorkingHours(app, new Date(t))) return new Date(t);
  return at;
}

const firstName = (v: unknown) => String(v ?? "").trim().split(/\s+/)[0] ?? "";
/** A team's steps that go to a number in this country, in their order. */
export const stepsFor = (steps: IFollowupStep[], country: Country | null) => steps.filter((s) => fits(s.to, country));

/** {name} — the lead's first name (or "there"); {salesperson} — the sender's. */
export const fillText = (text: string, leadName: unknown, ownerName: unknown) =>
  text.replace(/\{name\}/g, firstName(leadName) || "there").replace(/\{salesperson\}/g, firstName(ownerName) || "the Delta team");

/* ── The lead page: where its follow-ups stand ──────────────────────────── */

export type LeadFollowup = {
  on: boolean;                 // switched on for the team of the person whose WhatsApp it is
  // "status": in a status that gets none — only Assigned and Follow-up do (2026-11-11).
  state: "off" | "ended" | "status" | "student" | "no_chat" | ChainState["state"];
  step?: number; of?: number; nextAt?: string; sent?: number; byName?: string;
  ownerName?: string; linked?: boolean;
};

export async function leadFollowup(leadId: string): Promise<LeadFollowup> {
  const lead = await Lead.findById(leadId).select("phone status team assignedTo waFollowupStoppedAt waFollowupStoppedByName")
    .lean<{ phone?: string; status?: string; team?: Types.ObjectId | null; assignedTo?: Types.ObjectId | null; waFollowupStoppedAt?: Date | null; waFollowupStoppedByName?: string } | null>();
  if (!lead) return { on: false, state: "off" };
  // The follow-ups of the team of the person whose WhatsApp it is — its holder's (2026-11-11: a lead filed under
  // another team went on getting that team's follow-ups from someone whose own team had them off).
  const settings = lead.assignedTo ? await teamWaOfPerson(String(lead.assignedTo)) : null;
  const on = !!settings?.enabled;
  if (!on) return { on, state: "off" };
  if (ENDED.has(String(lead.status))) return { on, state: "ended" };
  if (!FOLLOWED_UP.has(String(lead.status))) return { on, state: "status" };
  // A student — marked so in a chat, or enrolled — gets none (2026-10-30).
  if ((await studentKeys(phoneKeys(lead.phone))).size) return { on, state: "student" };
  if (!lead.assignedTo) return { on, state: "no_chat" };
  const owner = await User.findById(lead.assignedTo).select("name").lean<{ name?: string } | null>();
  const linked = (await WhatsAppLink.find({ lead: new Types.ObjectId(leadId) }).select("key").lean()).map((l) => l.key).filter((k) => /^\d{9}$/.test(k));
  // The chat with the latest message, of the lead's numbers.
  let best: Msg[] = [];
  for (const key of new Set([...phoneKeys(lead.phone), ...linked])) {
    const msgs = await recent(lead.assignedTo, key);
    if (msgs[0] && (!best[0] || msgs[0].at > best[0].at)) best = msgs;
  }
  const base = { on, ownerName: String(owner?.name ?? ""), linked: isConnected(String(lead.assignedTo)) };
  // That team's steps — the ones for this number's country (2026-12-09).
  const mine = anyAudience(settings!.steps)
    ? { ...settings!, steps: stepsFor(settings!.steps, await countryOfChat(lead.assignedTo, best[0]?.chat ?? "", phoneKeys(lead.phone)[0] ?? "", lead.phone)) }
    : settings!;
  const chain = chainOf(best, mine, { at: lead.waFollowupStoppedAt ?? null, byName: lead.waFollowupStoppedByName ?? "" });
  if (!chain) return { ...base, state: "no_chat" };
  if (chain.state === "waiting") return { ...base, state: "waiting", step: chain.step, of: chain.of, nextAt: (await nextWorkingMoment(chain.dueAt)).toISOString() };
  if (chain.state === "done") return { ...base, state: "done", sent: chain.sent };
  if (chain.state === "stopped") return { ...base, state: "stopped", byName: chain.byName };
  return { ...base, state: chain.state };
}

/** Stop the follow-ups on a lead (until someone writes to them again), or let them go on. */
export async function setLeadFollowupStopped(leadId: string, stop: boolean, byName: string) {
  await Lead.updateOne({ _id: new Types.ObjectId(leadId) }, { $set: stop
    ? { waFollowupStoppedAt: new Date(), waFollowupStoppedByName: byName }
    : { waFollowupStoppedAt: null, waFollowupStoppedByName: "" } });
}

/* ── The job ────────────────────────────────────────────────────────────── */

const nextSendAt = new Map<string, number>();      // owner → not before (the 1–2 minute gap)
const failedUntil = new Map<string, number>();     // owner|key|step → don't try again before
const gapMs = () => MIN + Math.floor(Math.random() * MIN);
const RETRY_FAILED_MS = 6 * 60 * MIN;

export type RunResult = { ok: boolean; sent: number; skipped?: string; failed?: number };
let running = false;

/** One look: every chat a step is due in, oldest due first, at most one per person — and sent. */
export async function runFollowups(now = new Date()): Promise<RunResult> {
  if (running) return { ok: false, sent: 0, skipped: "a run is already going" };
  running = true;
  try {
    // Each team its own (2026-11-08): the teams with follow-ups on.
    const teams = new Map([...(await allTeamWa(true))].filter(([, t]) => t.enabled && t.startedAt));
    if (!teams.size) return { ok: true, sent: 0, skipped: "off" };
    const firstOn = Math.min(...[...teams.values()].map((t) => t.startedAt!.getTime()));
    if (!isWithinWorkingHours(await getAppSettings(), now)) return { ok: true, sent: 0, skipped: "outside working hours" };

    const since = new Date(Math.max(firstOn, now.getTime() - LOOK_BACK_DAYS * 24 * 60 * MIN));
    // Each chat's latest message (by number), where it is ours: theirs is an answer, and nothing is due.
    const lasts = await WhatsAppMessage.aggregate<{ _id: { owner: Types.ObjectId; key: string }; direction: string }>([
      { $match: { at: { $gte: since }, key: { $gt: "" } } },
      { $sort: { at: -1, _id: -1 } },
      { $group: { _id: { owner: "$owner", key: "$key" }, direction: { $first: "$direction" } } },
      { $match: { direction: "out" } },
    ]);
    const connectedLive = lasts.filter((c) => isConnected(String(c._id.owner)));
    // Never to a student — marked so in a chat, or enrolled (2026-10-30).
    const students = await studentKeys(connectedLive.map((c) => c._id.key));
    const live = connectedLive.filter((c) => !students.has(c._id.key));
    if (!live.length) return { ok: true, sent: 0 };

    const byKey = await leadsByKey();
    const leadIds = [...new Set(live.map((c) => byKey.get(c._id.key)).filter(Boolean).map(String))];
    const leads = new Map((await Lead.find({ _id: { $in: leadIds.map((i) => new Types.ObjectId(i)) } })
      .select("name phone status team assignedTo waFollowupStoppedAt waFollowupStoppedByName")
      .lean<{ _id: Types.ObjectId; name?: string; phone?: string; status?: string; team?: Types.ObjectId | null; assignedTo?: Types.ObjectId | null; waFollowupStoppedAt?: Date | null; waFollowupStoppedByName?: string }[]>())
      .map((l) => [String(l._id), l]));

    type Due = { owner: string; key: string; lead: NonNullable<ReturnType<typeof leads.get>>; chain: Extract<ChainState, { state: "waiting" }>; steps: IFollowupStep[]; limit: number };
    const due: Due[] = [];
    // Each WhatsApp's owner's team (one they lead first): its follow-ups, whatever team the lead is filed under
    // (2026-11-11 — the first reply and the keyword replies go by it already).
    const homeOf = new Map<string, string | null>();
    const homeTeam = async (owner: string) => {
      if (!homeOf.has(owner)) homeOf.set(owner, (await teamsOf(owner)).home?.toString() ?? null);
      return homeOf.get(owner)!;
    };
    for (const c of live) {
      const owner = String(c._id.owner);
      const lead = leads.get(String(byKey.get(c._id.key) ?? ""));
      // The lead's own salesperson, their team's follow-ups switched on, and not over.
      if (!lead || String(lead.assignedTo ?? "") !== owner || !FOLLOWED_UP.has(String(lead.status))) continue;
      const home = await homeTeam(owner);
      const settings = home ? teams.get(home) : undefined;
      if (!settings) continue;
      const msgs = await recent(owner, c._id.key);
      // Only the steps for this number's country (2026-12-09) — the chain is counted over those.
      const steps = anyAudience(settings.steps) ? stepsFor(settings.steps, await countryOfChat(owner, msgs[0]?.chat ?? "", c._id.key, lead.phone)) : settings.steps;
      const chain = chainOf(msgs, { startedAt: settings.startedAt, steps }, { at: lead.waFollowupStoppedAt ?? null, byName: lead.waFollowupStoppedByName ?? "" });
      if (chain?.state !== "waiting" || chain.dueAt > now) continue;
      if ((failedUntil.get(`${owner}|${c._id.key}|${chain.step}`) ?? 0) > now.getTime()) continue;
      due.push({ owner, key: c._id.key, lead, chain, steps, limit: settings.dailyLimit });
    }
    due.sort((a, b) => a.chain.dueAt.getTime() - b.chain.dueAt.getTime());

    // Today in Dubai (UTC+4, no summer time) — the daily limit's day.
    const dayStart = new Date(Math.floor((now.getTime() + 4 * 60 * MIN) / (24 * 60 * MIN)) * 24 * 60 * MIN - 4 * 60 * MIN);
    const done = new Set<string>();
    let sent = 0, failed = 0;
    for (const d of due) {
      if (done.has(d.owner) || (nextSendAt.get(d.owner) ?? 0) > now.getTime()) continue;
      const today = await WhatsAppMessage.countDocuments({ owner: new Types.ObjectId(d.owner), "auto.kind": "followup", at: { $gte: dayStart } });
      if (today >= d.limit) { done.add(d.owner); continue; }
      done.add(d.owner);
      nextSendAt.set(d.owner, now.getTime() + gapMs());
      const step = d.steps[d.chain.step - 1]!;
      const ownerDoc = await User.findById(d.owner).select("name").lean<{ name?: string } | null>();
      const text = fillText(step.text, d.lead.name, ownerDoc?.name);
      const auto = { kind: "followup" as const, step: d.chain.step, of: d.chain.of };
      try {
        if (step.file && existsSync(mediaPath(step.file.file))) {
          const buffer = await readFile(mediaPath(step.file.file));
          await sendFile(d.owner, d.chain.chat, buffer, step.file.mime || "application/octet-stream", step.file.name || "file", text, false, { auto, storedFile: step.file.file });
        } else {
          await sendText(d.owner, d.chain.chat, text, { auto });
        }
        sent++;
        await Lead.updateOne({ _id: d.lead._id }, { $push: { activityLogs: {
          action: "whatsapp_followup",
          description: `WhatsApp follow-up ${d.chain.step} of ${d.chain.of} sent automatically from ${ownerDoc?.name ?? "their"} WhatsApp`,
          createdAt: new Date(),
        } } });
      } catch (err) {
        failed++;
        failedUntil.set(`${d.owner}|${d.key}|${d.chain.step}`, now.getTime() + RETRY_FAILED_MS);
        console.warn(`[whatsapp follow-ups] step ${d.chain.step} to ${d.lead.name ?? d.key} not sent`, err instanceof Error ? err.message : err);
      }
    }
    return { ok: true, sent, failed };
  } finally {
    running = false;
  }
}

/* ── The first reply ────────────────────────────────────────────────────── */

const FIRST = "whatsapp_first_contacts";
/**
 * A message from the phone this soon after theirs is the phone's own automatic answer — a click-to-WhatsApp ad's answer
 * to the question tapped, a WhatsApp Business greeting — not a person (2026-11-19: those were stopping the first reply).
 */
const INSTANT_PHONE_MS = 10_000;
const notInstantPhone = (at: Date) => ({ $nor: [{ sentByName: "From their phone", at: { $lt: new Date(at.getTime() + INSTANT_PHONE_MS) } }] });
export const FIRST_REPLY_AFTER_MS = MIN;
/** How long a first message waits for its sender's WhatsApp to be linked again before it is let go. */
const FIRST_REPLY_WAIT_LINK_MS = 30 * MIN;
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
let firstRunning = false;

/* ── The first reply to new leads who never wrote (2026-12-13) ──────────────
   For a team with "also to new leads" on: a lead from a sheet, a form or by hand, assigned to someone of that team,
   who has no chat with their WhatsApp gets the team's first reply from it — noted here as a first contact of kind
   "new_lead", then sent by runFirstReplies like any other. Not bulk uploads or old-leads imports, not a lead handed
   over or moved from another CRM, never twice to one number; between 21:00 and 09:00 Dubai it waits for 09:00. */
const NEW_LEAD_LOOK_BACK_MS = 12 * 60 * MIN;
const DUBAI_MS = 4 * 60 * MIN;
const NEW_LEAD_HOURS = { from: 9, to: 21 };
/** Midnight of `now`'s Dubai day. */
export const dubaiDayStart = (now: Date) => new Date(Math.floor((now.getTime() + DUBAI_MS) / (24 * 60 * MIN)) * 24 * 60 * MIN - DUBAI_MS);
/** `now` if it is within 09:00–21:00 Dubai, else the next 09:00. */
export function newLeadSendAt(now: Date): Date {
  const hour = new Date(now.getTime() + DUBAI_MS).getUTCHours();
  if (hour >= NEW_LEAD_HOURS.from && hour < NEW_LEAD_HOURS.to) return now;
  const nine = new Date(dubaiDayStart(now).getTime() + NEW_LEAD_HOURS.from * 60 * MIN);
  return hour < NEW_LEAD_HOURS.from ? nine : new Date(nine.getTime() + 24 * 60 * MIN);
}

export async function noteNewLeadFirstReplies(now = new Date()): Promise<{ noted: number }> {
  const teams = [...(await allTeamWa()).values()].filter((t) => t.firstReply.enabled && t.firstReply.toNewLeads && t.firstReply.items.length && t.firstReply.toNewLeadsAt);
  if (!teams.length) return { noted: 0 };
  const earliest = new Date(Math.max(now.getTime() - NEW_LEAD_LOOK_BACK_MS, Math.min(...teams.map((t) => t.firstReply.toNewLeadsAt!.getTime()))));
  const leads = await Lead.find({
    createdAt: { $gte: earliest },
    assignedTo: { $ne: null },
    phone: { $nin: [null, ""] },
    status: { $nin: [...ENDED] },
    // createdAt is reset when a lead is handed over (it keeps the first one here); moved from another CRM.
    originalCreatedAt: { $in: [null] },
    movedFrom: { $in: [null] },
    "activityLogs.0.description": { $not: /bulk upload|legacy sheet/i },
  }).select("phone assignedTo createdAt").limit(500).lean<{ _id: Types.ObjectId; phone?: string; assignedTo: Types.ObjectId; createdAt: Date }[]>();
  if (!leads.length) return { noted: 0 };
  const col = WhatsAppMessage.db.collection(FIRST);
  let noted = 0;
  for (const l of leads) {
    const owner = String(l.assignedTo);
    const s = await teamWaOfPerson(owner);
    const fr = s?.firstReply;
    if (!fr?.enabled || !fr.toNewLeads || !fr.toNewLeadsAt || l.createdAt < fr.toNewLeadsAt) continue;
    const key = phoneKeys(l.phone)[0];
    const chat = toIntl(l.phone);
    if (!key || chat.length < 9) continue;
    // Never twice to one number, and not to someone already in a chat with this WhatsApp (they wrote, or were written to).
    if (await col.findOne({ $or: [{ _id: `${owner}|${key}` as never }, { key, kind: "new_lead" }] }, { projection: { _id: 1 } })) continue;
    if (await WhatsAppMessage.exists({ owner: l.assignedTo, key })) continue;
    if (await isStudentKey(key)) continue;
    const at = newLeadSendAt(now);
    const r = await col.insertOne({
      _id: `${owner}|${key}` as never, owner: l.assignedTo, key, chat, at, status: "waiting", kind: "new_lead", lead: l._id, since: l.createdAt, createdAt: at,
    }).catch(() => null);   // noted already
    if (r) noted++;
  }
  return { noted };
}

/** A first message noted more than this after it was sent is a catch-up, not someone writing in now. */
const FIRST_REPLY_CATCH_UP_MS = 5 * MIN;

/**
 * One look at the first messages noted: a minute on, the first reply goes — unless a person answered, it's off, the
 * owner isn't on a team switched on, or it came before the first reply was switched on. `gapMs`: between its parts.
 *
 * Quick (2026-10-28 — first replies were coming many minutes late): only messages of people whose WhatsApp is linked
 * are taken, so ones waiting for someone to relink never fill the batch; each person's are sent alongside everyone
 * else's rather than one after another; and anything that can no longer be a first reply in time is let go first —
 * waited 30 minutes, or a catch-up from earlier that was queued as new.
 */
export async function runFirstReplies(now = new Date(), gapMs = () => 3000 + Math.floor(Math.random() * 2000)): Promise<{ sent: number; skipped: number }> {
  if (firstRunning) return { sent: 0, skipped: 0 };
  firstRunning = true;
  const col = WhatsAppMessage.db.collection(FIRST);
  let sent = 0, skipped = 0;
  try {
    const linked = connectedOwnerIds().map((id) => new Types.ObjectId(id));
    const tooOld = new Date(now.getTime() - FIRST_REPLY_WAIT_LINK_MS);
    // Let go first, so they never stand in front of a real one: too late now…
    skipped += (await col.updateMany({ status: "waiting", at: { $lt: tooOld }, owner: { $nin: linked } }, { $set: { status: "not_linked", decidedAt: now } })).modifiedCount;
    skipped += (await col.updateMany({ status: "waiting", at: { $lt: tooOld } }, { $set: { status: "too_late", decidedAt: now } })).modifiedCount;
    // …and a catch-up from earlier, noted as new (before only fresh ones were noted).
    skipped += (await col.updateMany(
      { status: "waiting", $expr: { $gt: [{ $subtract: [{ $ifNull: ["$createdAt", "$at"] }, "$at"] }, FIRST_REPLY_CATCH_UP_MS] } },
      { $set: { status: "catch_up", decidedAt: now } },
    )).modifiedCount;
    if (!linked.length) return { sent, skipped };

    cache = null;   // the teams' settings read fresh, once a run
    const due = (await col.find({ status: "waiting", owner: { $in: linked }, at: { $lte: new Date(now.getTime() - FIRST_REPLY_AFTER_MS) } }).sort({ at: 1 }).limit(200).toArray()) as unknown as
      { _id: string; owner: Types.ObjectId; key: string; chat: string; at: Date; createdAt?: Date; kind?: string; since?: Date }[];

    const one = async (d: (typeof due)[number]) => {
      const close = async (status: string) => { await col.updateOne({ _id: d._id as never }, { $set: { status, decidedAt: now } }); skipped++; };
      // The WhatsApp owner's team's first reply (2026-11-03): its own — with its own switch — else the Default, for
      // someone on a team ticked for follow-ups.
      // The WhatsApp owner's team's first reply, on its own switch (2026-11-08); someone in no team: none.
      const mine = await teamWaOfPerson(String(d.owner));
      if (!mine) { await close("not_on_team"); return; }
      const fr = mine.firstReply;
      // Before it was switched on — by when it reached the CRM (WhatsApp's own times are whole seconds).
      if (!fr.enabled || !fr.items.length || !fr.startedAt || (d.createdAt ?? d.at) < fr.startedAt) { await close("off"); return; }
      // A new lead who never wrote (2026-12-13): only while the team still has that on; "answered" counts from the lead
      // coming in — their salesperson wrote first — and the team's daily limit is kept.
      const newLead = d.kind === "new_lead";
      if (newLead && !fr.toNewLeads) { await close("off"); return; }
      const from = newLead && d.since ? d.since : d.at;
      // Answered — not counting the phone's own instant automatic answer.
      const answered = await WhatsAppMessage.countDocuments({ owner: d.owner, key: d.key, direction: "out", at: { $gte: from }, ...notInstantPhone(from) });
      if (answered) { await close("answered"); return; }
      if (newLead && await col.countDocuments({ owner: d.owner, kind: "new_lead", status: "sent", sentAt: { $gte: dubaiDayStart(now) } }) >= mine.dailyLimit) { await close("daily_limit"); return; }
      // One of the team's skip words in what they have written so far (2026-11-27): no first reply for this chat, ever —
      // closed like the others, so it is not looked at again, with the word that stopped it.
      if (fr.skipWords?.length) {
        const wrote = await WhatsAppMessage.find({ owner: d.owner, key: d.key, direction: "in", at: { $gte: from } }).sort({ at: 1 }).limit(20).select("body").lean<{ body?: string }[]>();
        const word = skipWordIn(wrote.map((m) => m.body ?? ""), fr.skipWords);
        if (word) { await col.updateOne({ _id: d._id as never }, { $set: { status: "skip_word", skipWord: word, decidedAt: now } }); skipped++; return; }
      }
      // Not to a student, nor to a lead already closed, lost or a repeat (2026-10-30).
      if (await isStudentKey(d.key)) { await close("student"); return; }
      const leadNow = (await leadsByKey()).get(d.key);
      if (leadNow && ENDED.has(String((await Lead.findById(leadNow).select("status").lean<{ status?: string } | null>())?.status))) { await close("ended"); return; }
      const owner = String(d.owner);
      // The parts for this number's country (2026-12-09); none for it: no first reply.
      const leadPhone = leadNow ? (await Lead.findById(leadNow).select("phone").lean<{ phone?: string } | null>())?.phone : undefined;
      const country = anyAudience(fr.items) ? await countryOfChat(owner, d.chat, d.key, leadPhone) : null;
      const items = fr.items.filter((it) => fits(it.to, country));
      if (!items.length) { await close("no_audience"); return; }
      if (!isConnected(owner)) return;   // unlinked a moment ago: looked at again next time
      // Taken first: another process (or run) doesn't send it twice.
      const claim = await col.updateOne({ _id: d._id as never, status: "waiting" }, { $set: { status: "sending", decidedAt: now } });
      if (claim.modifiedCount !== 1) return;
      const lead = (await leadsByKey()).get(d.key) ?? null;
      const leadDoc = lead ? await Lead.findById(lead).select("name").lean<{ name?: string } | null>() : null;
      const ownerDoc = await User.findById(owner).select("name").lean<{ name?: string } | null>();
      // {name}: the lead's, else theirs as saved in the phone or on WhatsApp — a first message is often from no lead yet.
      const theirName = leadDoc?.name || (await contactNames(owner, [d.key])).get(d.key) || "";
      let parts = 0;
      try {
        for (const [i, item] of items.entries()) {
          if (i > 0) await sleep(gapMs());
          const auto = { kind: "first_reply" as const, step: i + 1, of: items.length, ...(newLead ? { cold: true } : {}) };
          const text = fillText(item.text, theirName, ownerDoc?.name);
          if (item.file && existsSync(mediaPath(item.file.file))) {
            const buffer = await readFile(mediaPath(item.file.file));
            await sendFile(owner, d.chat, buffer, item.file.mime || "application/octet-stream", item.file.name || "file", item.voice ? "" : text, item.voice, { auto, storedFile: item.file.file });
            // A voice note carries no words: they follow on their own.
            if (item.voice && text) await sendText(owner, d.chat, text, { auto });
          } else if (text) {
            await sendText(owner, d.chat, text, { auto });
          }
          parts++;
        }
        await col.updateOne({ _id: d._id as never }, { $set: { status: "sent", parts, sentAt: new Date() } });
        sent++;
        if (lead) await Lead.updateOne({ _id: lead }, { $push: { activityLogs: { action: "whatsapp_followup", description: `WhatsApp first reply sent automatically from ${ownerDoc?.name ?? "their"} WhatsApp (${parts} part${parts === 1 ? "" : "s"})${newLead ? " — a new lead who had not messaged" : ""}`, createdAt: new Date() } } });
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        // Their number isn't on WhatsApp — found on the first part, so nothing went (2026-12-13).
        const notOn = parts === 0 && /is not on WhatsApp/i.test(why);
        await col.updateOne({ _id: d._id as never }, { $set: { status: notOn ? "not_on_whatsapp" : "failed", parts, error: why } });
        console.warn(`[whatsapp first reply] to ${d.chat} stopped after ${parts} part(s)`, err instanceof Error ? err.message : err);
      }
    };

    // Each person's one after another (their WhatsApp sends one at a time); everyone's alongside each other.
    const byOwner = new Map<string, typeof due>();
    for (const d of due) byOwner.set(String(d.owner), [...(byOwner.get(String(d.owner)) ?? []), d]);
    await Promise.all([...byOwner.values()].map(async (list) => {
      for (const d of list) await one(d).catch((err) => console.error("[whatsapp first reply] not decided", err));
    }));
    return { sent, skipped };
  } finally {
    firstRunning = false;
  }
}

/** Every minute, in the process that holds the WhatsApp links — does nothing until switched on. */
export function startWhatsAppFollowups(): void {
  if (!whatsappEnabled()) return;
  // Keyword replies, every 15 seconds — like the first reply, a minute after their message.
  setInterval(() => {
    void runKeywordReplies().then((r) => { if (r.sent) console.log(`[whatsapp keyword reply] ${r.sent} sent`); })
      .catch((err) => console.error("[whatsapp keyword reply] not run", err));
  }, 15_000);
  const tick = async () => {
    const r = await runFollowups().catch((err) => ({ ok: false, sent: 0, skipped: String(err) }) as RunResult);
    if (r.sent || r.failed) console.log(`[whatsapp follow-ups] ${r.sent} sent${r.failed ? `, ${r.failed} not sent` : ""}`);
    else if (!r.ok && r.skipped !== "a run is already going") console.error(`[whatsapp follow-ups] not run: ${r.skipped}`);
  };
  setTimeout(() => void tick(), 90_000);
  setInterval(() => void tick(), MIN);
  // The first reply, every 15 seconds — it is meant to come a minute after their message.
  const first = async () => {
    await noteNewLeadFirstReplies().catch((err) => console.error("[whatsapp first reply] new leads not looked at", err));
    const r = await runFirstReplies().catch((err) => { console.error("[whatsapp first reply] not run", err); return { sent: 0, skipped: 0 }; });
    if (r.sent) console.log(`[whatsapp first reply] ${r.sent} sent`);
  };
  setInterval(() => void first(), 15_000);
}

/** For the check only: forget the gaps and the failures, as a fresh process would. */
export function resetFollowupPacingForCheck(): void {
  nextSendAt.clear();
  failedUntil.clear();
  cache = null;
  firstRunning = false;
  keywordRunning = false;
}

/* ── Keyword replies (2026-11-08) ───────────────────────────────────────── */

/* ── Status from their reply (2026-12-07) ───────────────────────────────── */

const STATUS_HITS = "whatsapp_status_hits";
const STATUS_LABEL: Record<string, string> = { lost: "Lost", wrong_number: "Wrong Number", callback: "Call Back", pending_response: "Pending Response", not_connected: "Not Connected", cnc: "CNC", mia: "MIA" };

/** The statuses a WhatsApp label may set (2026-12-07): those a rule may, and the other ones that need nothing more said. */
export const LABEL_STATUSES = ["lost", "wrong_number", "callback", "pending_response", "not_connected", "cnc", "mia"] as const;
export const isLostReason = (v: string) => LOST_REASONS.has(v);

type MovableLead = { id: Types.ObjectId; name: string; from: string; holder: string };
/** The lead of a number that something automatic may move to `status`: one still being worked, not a student, not there already. */
export async function movableLead(ownerId: string, key: string, status: string): Promise<MovableLead | null> {
  if (!key || await isStudentKey(key)) return null;
  const leadId = (await leadsByKey()).get(key);
  if (!leadId) return null;
  const lead = await Lead.findById(leadId).select("name status assignedTo").lean<{ name?: string; status?: string; assignedTo?: Types.ObjectId | null } | null>();
  const from = String(lead?.status ?? "");
  if (!lead || !WORKED.has(from) || from === status) return null;
  return { id: leadId, name: String(lead.name ?? ""), from, holder: lead.assignedTo ? String(lead.assignedTo) : ownerId };
}

/**
 * That lead put in `status` by something automatic, as a person would from the lead's page (LeadService.updateLeadStatus,
 * in the name of the lead's holder): the lead's log says it was automatic and `why`; its holder is told.
 */
export async function moveLeadAuto(lead: MovableLead, status: string, lostReason: string, why: string): Promise<void> {
  const label = STATUS_LABEL[status] ?? status;
  const { LeadService } = await import("../leadService.js");
  await new LeadService().updateLeadStatus(String(lead.id), status as never, lead.holder, lostReason || undefined, status === "lost" ? `Set automatically — ${why}` : undefined);
  await Lead.updateOne({ _id: lead.id }, { $push: { activityLogs: {
    action: "status_changed",
    description: `Status set to "${label}" automatically — ${why}. Change the status back if that is wrong.`,
    createdAt: new Date(),
  } } });
  const { notify } = await import("../notificationService.js");
  void notify({
    userIds: [lead.holder], type: "status_changed", title: `${lead.name || "A lead"} → ${label} (automatic)`,
    body: `${why.charAt(0).toUpperCase()}${why.slice(1)}. Change the status back if that is wrong.`,
    url: `/leads/${String(lead.id)}`, tag: `wa-status-${String(lead.id)}`,
  }).catch(() => undefined);
}

/**
 * A message just received on someone's WhatsApp: when their team's status rules are on and it matches one, the lead of
 * that number — one still being worked, not a student — is put in the rule's status at once (once per message).
 */
export async function applyStatusRule(ownerId: string, key: string, chat: string, messageId: string, text: string): Promise<{ lead: string; status: string } | null> {
  const team = await teamWaOfPerson(ownerId);
  const sr = team?.statusRules;
  if (!team || !sr?.enabled || !sr.startedAt || Date.now() < sr.startedAt.getTime() || !sr.rules.length) return null;
  const hit = matchKeyword(text, sr.rules);
  if (!hit) return null;
  const lead = await movableLead(ownerId, key, hit.rule.status);
  if (!lead) return null;
  const noted = await WhatsAppMessage.db.collection(STATUS_HITS).insertOne({
    _id: messageId as never, owner: new Types.ObjectId(ownerId), team: team.team, key, chat, lead: lead.id, rule: hit.rule.id, keyword: hit.keyword,
    from: lead.from, to: hit.rule.status, at: new Date(),
  }).then(() => true).catch(() => false);   // this message did it already
  if (!noted) return null;
  const said = text.replace(/\s+/g, " ").trim().slice(0, 200);
  await moveLeadAuto(lead, hit.rule.status, hit.rule.lostReason, `their WhatsApp message had "${hit.keyword}": "${said}"`);
  return { lead: String(lead.id), status: hit.rule.status };
}

const HITS = "whatsapp_keyword_hits";
let keywordRunning = false;

/**
 * A message just received on someone's WhatsApp: when their team's keyword replies are on and it matches a rule, it is
 * noted (one per message), to be answered a minute on by runKeywordReplies.
 */
export async function noteKeywordHit(ownerId: string, key: string, chat: string, messageId: string, text: string, at: Date): Promise<void> {
  const team = await teamWaOfPerson(ownerId);
  const kr = team?.keywordReplies;
  // Switched on before it reached the CRM (WhatsApp's own times are whole seconds — as the first reply goes by).
  if (!team || !kr?.enabled || !kr.startedAt || Date.now() < kr.startedAt.getTime() || !kr.rules.length) return;
  const hit = matchKeyword(text, kr.rules);
  if (!hit) return;
  await WhatsAppMessage.db.collection(HITS).insertOne({
    _id: messageId as never, owner: new Types.ObjectId(ownerId), team: team.team, key, chat, rule: hit.rule.id, keyword: hit.keyword,
    reply: hit.rule.reply, at, status: "waiting", createdAt: new Date(),
  }).catch(() => undefined);   // noted already
}

/**
 * One look at the keyword hits noted: a minute on, the rule's saved message (or whole group) goes from the same
 * WhatsApp — unless a person (or the first reply) answered, they are a student or a closed/lost/repeated lead, the
 * same chat had this rule's reply within its days, or the rule is gone or switched off. Let go after 30 minutes.
 */
export async function runKeywordReplies(now = new Date(), gapMs = () => 3000 + Math.floor(Math.random() * 2000)): Promise<{ sent: number; skipped: number }> {
  if (keywordRunning) return { sent: 0, skipped: 0 };
  keywordRunning = true;
  const col = WhatsAppMessage.db.collection(HITS);
  let sent = 0, skipped = 0;
  try {
    skipped += (await col.updateMany({ status: "waiting", at: { $lt: new Date(now.getTime() - FIRST_REPLY_WAIT_LINK_MS) } }, { $set: { status: "too_late", decidedAt: now } })).modifiedCount;
    const linked = connectedOwnerIds().map((id) => new Types.ObjectId(id));
    if (!linked.length) return { sent, skipped };
    cache = null;
    const due = (await col.find({ status: "waiting", owner: { $in: linked }, at: { $lte: new Date(now.getTime() - FIRST_REPLY_AFTER_MS) } }).sort({ at: 1 }).limit(200).toArray()) as unknown as
      { _id: string; owner: Types.ObjectId; key: string; chat: string; rule: string; reply: string; at: Date }[];
    for (const d of due) {
      const close = async (status: string) => { await col.updateOne({ _id: d._id as never }, { $set: { status, decidedAt: now } }); skipped++; };
      const owner = String(d.owner);
      const team = await teamWaOfPerson(owner);
      const rule = team?.keywordReplies.enabled ? team.keywordReplies.rules.find((r) => r.id === d.rule) : undefined;
      if (!team || !rule) { await close("off"); continue; }
      // The first reply going out to them still: this waits for it, then goes after it (2026-11-11 — the first reply
      // doesn't say what they asked; before, the keyword reply was dropped for it).
      const first = await WhatsAppMessage.db.collection(FIRST).findOne({ _id: `${owner}|${d.key}` as never, status: { $in: ["waiting", "sending"] } });
      if (first) continue;
      // A person answered (an automatic message — the first reply, a follow-up — doesn't count).
      if (await WhatsAppMessage.countDocuments({ owner: d.owner, key: d.key, direction: "out", at: { $gte: d.at }, $or: [{ auto: null }, { auto: { $exists: false } }], ...notInstantPhone(d.at) })) { await close("answered"); continue; }
      if (await isStudentKey(d.key)) { await close("student"); continue; }
      const leadId = (await leadsByKey()).get(d.key);
      const leadDoc = leadId ? await Lead.findById(leadId).select("name status phone").lean<{ name?: string; status?: string; phone?: string } | null>() : null;
      if (leadDoc && ENDED.has(String(leadDoc.status))) { await close("ended"); continue; }
      const again = await col.findOne({ owner: d.owner, key: d.key, rule: d.rule, status: "sent", at: { $gte: new Date(d.at.getTime() - rule.onceDays * 24 * 60 * MIN) } });
      if (again) { await close("once"); continue; }
      const [kind, id] = rule.reply.split(":");
      const group = team.savedGroups.find((g) => (kind === "group" ? g.id === id : g.items.some((it) => it.id === id)));
      const every = kind === "group" ? group?.items ?? [] : (group?.items ?? []).filter((it) => it.id === id);
      if (!every.length) { await close("off"); continue; }
      // Only what is for this number's country (2026-12-09); nothing for it: no reply.
      const country = anyAudience(every) ? await countryOfChat(owner, d.chat, d.key, leadDoc?.phone) : null;
      const items = every.filter((it) => fits(it.to, country));
      if (!items.length) { await close("no_audience"); continue; }
      if (!isConnected(owner)) continue;
      const claim = await col.updateOne({ _id: d._id as never, status: "waiting" }, { $set: { status: "sending", decidedAt: now } });
      if (claim.modifiedCount !== 1) continue;
      const ownerDoc = await User.findById(owner).select("name").lean<{ name?: string } | null>();
      const theirName = leadDoc?.name || (await contactNames(owner, [d.key])).get(d.key) || "";
      let parts = 0;
      try {
        for (const [i, item] of items.entries()) {
          if (i > 0) await sleep(gapMs());
          const auto = { kind: "keyword" as const, step: i + 1, of: items.length };
          const text = fillText(item.text, theirName, ownerDoc?.name);
          if (item.file && existsSync(mediaPath(item.file.file))) {
            const buffer = await readFile(mediaPath(item.file.file));
            await sendFile(owner, d.chat, buffer, item.file.mime || "application/octet-stream", item.file.name || "file", item.voice ? "" : text, item.voice, { auto, storedFile: item.file.file });
            if (item.voice && text) await sendText(owner, d.chat, text, { auto });
          } else if (text) {
            await sendText(owner, d.chat, text, { auto });
          }
          parts++;
        }
        await col.updateOne({ _id: d._id as never }, { $set: { status: "sent", parts, sentAt: new Date() } });
        sent++;
        if (leadId) await Lead.updateOne({ _id: leadId }, { $push: { activityLogs: { action: "whatsapp_followup", description: `WhatsApp keyword reply sent automatically from ${ownerDoc?.name ?? "their"} WhatsApp ("${items[0]!.title}")`, createdAt: new Date() } } });
      } catch (err) {
        await col.updateOne({ _id: d._id as never }, { $set: { status: "failed", parts, error: err instanceof Error ? err.message : String(err) } });
        console.warn(`[whatsapp keyword reply] to ${d.chat} stopped after ${parts} part(s)`, err instanceof Error ? err.message : err);
      }
    }
    return { sent, skipped };
  } finally {
    keywordRunning = false;
  }
}

/* ── The saved messages, sent by hand ───────────────────────────────────── */

/** One of the Super Admin's saved messages, as the chat's picker lists it. */
export type SavedMessage = {
  id: string;                                   // "first_reply:1", "followup:3", "saved:<id>" (a team's saved message)
  kind: "first_reply" | "followup" | "library";
  /** A team's saved message: its group. */
  group?: { id: string; name: string };
  step: number;
  label: string;                                // "First reply · part 1 of 2", "Follow-up 3 of 5 · after 3 days"
  text: string;                                 // as written, {name}/{salesperson} unfilled
  file: { name: string; mime: string } | null;
  voice: boolean;
  /** Who it is for (2026-12-09): "all", "in", "ae", "other". */
  to: Audience;
};

const afterWait = (minutes: number) =>
  minutes % (24 * 60) === 0 ? `${minutes / (24 * 60)} day${minutes === 24 * 60 ? "" : "s"}`
    : minutes % 60 === 0 ? `${minutes / 60} hour${minutes === 60 ? "" : "s"}` : `${minutes} min`;

/**
 * Every saved message — the first reply's parts and the follow-up steps — for a person to pick and send now (the
 * owner, 2026-10-28: "the first message and the follow-up messages … we can select and send"). Whether the automatic
 * ones are switched on makes no difference here.
 */
export async function listSavedMessages(userId?: string, country: Country | null = null): Promise<SavedMessage[]> {
  // The person's team's (2026-11-03), else the Default.
  const s = userId ? await teamWaOfPerson(userId) : null;
  if (!s) return [];
  const first = s.firstReply?.items ?? [];
  return [
    // The team's saved messages, group by group (2026-11-08).
    ...s.savedGroups.flatMap((g) => g.items.map((it, i) => ({
      id: `saved:${it.id}`, kind: "library" as const, step: i + 1, group: { id: g.id, name: g.name },
      label: it.title, text: it.text, file: it.file ? { name: it.file.name, mime: it.file.mime } : null, voice: it.voice, to: audienceOf(it.to),
    }))),
    ...first.map((it, i) => ({
      id: `first_reply:${i + 1}`, kind: "first_reply" as const, step: i + 1,
      label: first.length > 1 ? `First reply · part ${i + 1} of ${first.length}` : "First reply",
      text: it.text ?? "", file: it.file ? { name: it.file.name, mime: it.file.mime } : null, voice: !!it.voice, to: audienceOf(it.to),
    })),
    ...s.steps.map((st, i) => ({
      id: `followup:${i + 1}`, kind: "followup" as const, step: i + 1,
      label: `Follow-up ${i + 1} of ${s.steps.length} · after ${afterWait(st.waitMinutes)}`,
      text: st.text, file: st.file ? { name: st.file.name, mime: st.file.mime } : null, voice: false, to: audienceOf(st.to),
    })),
    // For a chat: only the ones for its number's country (2026-12-09).
  ].filter((m) => (m.text.trim() || m.file) && fits(m.to, country));
}

/**
 * A saved message sent now from this person's WhatsApp to this chat, {name} and {salesperson} filled in — one part
 * ("first_reply:2", "followup:3"), or the whole first reply ("first_reply:all": every part in order, a few seconds
 * apart, as the automatic one goes). Their own message (marked with which saved one it was), not an automatic one:
 * the automatic steps carry on as if they had typed it.
 */
/** How a saved message's parts go: sent now (the default), or handed to the send queue (outbox.ts), which paces them. */
export type SavedVia = {
  text: (chat: string, text: string, opts: { saved: { kind: "first_reply" | "followup" | "library"; step: number; title?: string }; by?: Owner }) => Promise<unknown>;
  file: (chat: string, buffer: Buffer, mime: string, name: string, caption: string, voice: boolean,
    opts: { saved: { kind: "first_reply" | "followup" | "library"; step: number; title?: string }; by?: Owner; storedFile?: string }) => Promise<unknown>;
  pause: (ms: number) => Promise<void>;
};

export async function sendSavedMessage(userId: string, chat: string, id: string, gapMs = () => 3000 + Math.floor(Math.random() * 2000),
  by?: Owner, via?: SavedVia, teamOf?: string): Promise<{ parts: number }> {
  const go: SavedVia = via ?? {
    text: (c, t, o) => sendText(userId, c, t, o),
    file: (c, b, m, n, cap, v, o) => sendFile(userId, c, b, m, n, cap, v, o),
    pause: (ms) => sleep(ms).then(() => undefined),
  };
  const [kind, stepRaw] = id.split(":");
  // The same list they picked from (2026-11-03): `teamOf`'s team — the route says whose, as it does for the list. A
  // Super Admin writing from someone else's WhatsApp picks from that person's team's, and is in none themselves
  // (2026-12-09: every pick answered "There is no first reply saved yet" / "not there any more").
  const s = (await teamWaOfPerson(teamOf ?? by?.id ?? userId)) ?? NOTHING("");
  // {salesperson}: whoever sends it — someone the WhatsApp is shared with, else its owner.
  const owner = by ?? await User.findById(userId).select("name").lean<{ name?: string } | null>();
  // {name}: the lead's, else theirs as saved in the phone or on WhatsApp.
  const key = phoneKeys(chat)[0] ?? "";
  const leadId = key ? (await leadsByKey()).get(key) : undefined;
  const lead = leadId ? await Lead.findById(leadId).select("name phone").lean<{ name?: string; phone?: string } | null>() : null;
  // A whole group, or the whole first reply: only the parts for this number's country (2026-12-09). One message picked
  // by hand goes as picked.
  const countryNow = () => countryOfChat(userId, chat, key, lead?.phone);
  const theirName = lead?.name || (key ? (await contactNames(userId, [key])).get(key) : "") || "";

  /** One part; how many messages it took (a voice note with words is two), 0 when it had nothing left to send. */
  const one = async (item: { text?: string; file?: { file: string; name: string; mime: string } | null; voice?: boolean }, saved: { kind: "first_reply" | "followup" | "library"; step: number; title?: string }) => {
    const text = fillText(item.text ?? "", theirName, owner?.name);
    const voice = !!item.voice;
    if (item.file && existsSync(mediaPath(item.file.file))) {
      const buffer = await readFile(mediaPath(item.file.file));
      await go.file(chat, buffer, item.file.mime || "application/octet-stream", item.file.name || "file", voice ? "" : text, voice,
        { saved, by, ...(voice ? {} : { storedFile: item.file.file }) });
      // A voice note carries no words: they follow on their own.
      if (voice && text.trim()) { await go.text(chat, text, { saved, by }); return 2; }
      return 1;
    }
    if (!text.trim()) return 0;
    await go.text(chat, text, { saved, by });
    return 1;
  };

  // A team's saved message, or a whole group of them in order (2026-11-08).
  if (kind === "saved" || kind === "group") {
    const group = kind === "group" ? s.savedGroups.find((g) => g.id === stepRaw) : s.savedGroups.find((g) => g.items.some((it) => it.id === stepRaw));
    const every = kind === "group" ? group?.items ?? [] : (group?.items ?? []).filter((it) => it.id === stepRaw);
    if (!group || !every.length) throw new WhatsAppError("That saved message is not there any more — reopen the list", 404);
    const country = kind === "group" && anyAudience(every) ? await countryNow() : null;
    const items = every.filter((it) => fits(it.to, country));
    if (!items.length) throw new WhatsAppError("Nothing in that group is for this number's country", 409);
    let parts = 0;
    for (const it of items) {
      if (parts > 0) await go.pause(gapMs());
      parts += await one(it, { kind: "library", step: group.items.indexOf(it) + 1, title: it.title });
    }
    if (!parts) throw new WhatsAppError("That saved message's file is no longer kept here", 410);
    return { parts };
  }

  if (kind === "first_reply" && stepRaw === "all") {
    const every = s.firstReply?.items ?? [];
    if (!every.length) throw new WhatsAppError("There is no first reply saved yet", 404);
    const country = anyAudience(every) ? await countryNow() : null;
    const items = every.filter((it) => fits(it.to, country));
    if (!items.length) throw new WhatsAppError("No part of the first reply is for this number's country", 409);
    let parts = 0;
    for (const item of items) {
      if (parts > 0) await go.pause(gapMs());
      parts += await one(item, { kind: "first_reply", step: every.indexOf(item) + 1 });
    }
    if (!parts) throw new WhatsAppError("The first reply's files are no longer kept here", 410);
    return { parts };
  }

  const step = Number(stepRaw);
  const item = kind === "first_reply" ? s.firstReply?.items?.[step - 1]
    : kind === "followup" ? s.steps[step - 1] : undefined;
  if (!item || !Number.isInteger(step)) throw new WhatsAppError("That saved message is not there any more — reopen the list", 404);
  const parts = await one(item, { kind: kind as "first_reply" | "followup", step });
  if (!parts) throw new WhatsAppError("That saved message's file is no longer kept here", 410);
  return { parts };
}
