/**
 * Checks the automatic WhatsApp follow-ups (services/whatsapp/followups.ts; the user, 2026-10-27: "this type of
 * follow-up we need in our CRMs, first the Sales CRM"), on a scratch database, through the API and the job, with a
 * stand-in for WhatsApp:
 *
 *   - Case 1: settings — each team's own (2026-11-08): changed by a Super Admin or the team's leader, seen by its
 *     people, not by another team's; checked; switching on stamps when.
 *   - Case 2: a quiet chat — step 1 once it is due, with {name}/{salesperson}; marked, logged on the lead; then step 2.
 *   - Case 3: it stops — they answer; a person writes again (starts over); Stop on the lead; Closed; the last step.
 *   - Case 4: only where it should — the lead's own salesperson, a team switched on, linked, written in after it was
 *     switched on, inside the working hours.
 *   - Case 5: gently — one per person a run, the daily limit, a number not on WhatsApp tried again only later.
 *   - Case 6: a step with a file — sent with it, the file kept once.
 *   - Case 7: what people see — the lead card, the chat marks, the recent list.
 *   - Case 9: the first reply on time (2026-10-28: it came many minutes late) — a catch-up from earlier is not a first
 *     message; a backlog of people not linked doesn't hold a linked person's up; two people's go alongside each
 *     other; too late (30 min) or an old catch-up already queued is let go.
 *   - Case 10: Settings plays its files (2026-10-29) — each file with a signed link that serves it (whole, or a part
 *     of it); tampered or expired links refused; an old "video" that is sound only shown as audio; the status page's
 *     message totals are right.
 *   - Case 11: none to a student (marked) or a closed lead — no follow-up step, no first reply; others still get them.
 *   - Case 12: another team's own settings — its first reply on its own switch (follow-ups off), its follow-up steps
 *     for its leads once on (Titans keeps its own), its people's saved messages; switched off, nothing.
 *   - Case 13: a team's saved messages in groups (2026-11-08) — set with its settings, checked, kept with their ids;
 *     its people see them (not another team's); one sent, or a whole group in order, {name} filled, marked.
 *   - Case 14: keyword replies (2026-11-08) — checked; a word or phrase, whole, any case, gets its saved message (or
 *     group) a minute on, marked; not twice in the rule's days, not when a person answered, not on a first message
 *     (the first reply's), not to a student; no match, no reply; another team's rules not used; not a follow-up step.
 *   - Case 15: whose team's follow-ups (2026-11-11) — the WhatsApp owner's, not the team the lead is filed under: a
 *     lead filed under Titans (on) held by Omar (Others, off) gets none, and its card says off.
 *   - Case 16: only Assigned and Follow-up leads get follow-ups (2026-11-11) — a Call back lead none, its card says
 *     why; a Follow-up lead gets them.
 *   - Case 17: the phone's own instant answer (2026-11-19 — a click-to-WhatsApp ad's answer to the question tapped) is
 *     not a person answering: the first reply still goes; the phone answering 30 seconds on still stops it.
 *   - Case 18: the first reply to new leads who never wrote (2026-12-13) — on per team; only new leads that came in
 *     since, not uploads/imports/handed-over/moved/written-to/other teams'/closed; once per number; 09:00–21:00 Dubai;
 *     a number not on WhatsApp marked; no follow-ups after it; switched off lets a waiting one go.
 *   - Case 8: the first reply — to someone's first message, a minute on: voice note, audio, link, brochure in order;
 *     not when a person answered, not off a team switched on, not twice; the follow-ups count from it.
 *
 * Run by whatsapp-followups-check.sh. Scratch database only.
 */
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { Types } from "mongoose";

const uri = process.env.MONGODB_URI ?? "";
if (!/127\.0\.0\.1|localhost/.test(uri) || !/e2e|test|scratch/i.test(uri)) {
  console.error(`Refusing to run: MONGODB_URI must be a scratch database, got "${uri}"`);
  process.exit(1);
}

let failures = 0, checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (ok) console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  else { failures++; console.log(`  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`); }
}
const section = (s: string) => console.log(`\n${s}`);
const j = (v: unknown) => String(JSON.stringify(v)).slice(0, 400);

const MEDIA = fs.mkdtempSync(path.join(os.tmpdir(), "wa-followups-"));
const vapid = (await import("web-push")).default.generateVAPIDKeys();
Object.assign(process.env, {
  VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey,
  JWT_SECRET: "wa-followups-check-jwt", JWT_REFRESH_SECRET: "wa-followups-check-refresh", NODE_ENV: "test",
  RUN_SCHEDULERS: "false", WHATSAPP_MEDIA_DIR: MEDIA, WHATSAPP_SESSION_DIR: path.join(MEDIA, "sessions"),
  R2_ACCOUNT_ID: "", R2_ACCESS_KEY_ID: "", R2_SECRET_ACCESS_KEY: "",
});

const mongoose = (await import("mongoose")).default;
await mongoose.connect(uri);
await mongoose.connection.dropDatabase();
const db = mongoose.connection.db!;
const { signAccessToken } = await import("../src/utils/jwt.js");
const wa = await import("../src/services/whatsapp/service.js");
const F = await import("../src/services/whatsapp/followups.js");

/* ── People: Titans (Lina leads Sam and Sally) is switched on; Omar's Others team isn't ── */
const perms = { leads: { view: true, create: true, edit: true, delete: false, approve: false, export: false },
  whatsapp: { view: true, create: true, edit: false, delete: false, approve: false, export: false } };
const superRole = new Types.ObjectId(), salesRole = new Types.ObjectId();
await db.collection("roles").insertMany([
  { _id: superRole, roleName: "Super Admin", isSystemRole: true, permissions: {} },
  { _id: salesRole, roleName: "Sales Staff", isSystemRole: false, permissions: perms },
]);
const people: Record<string, { id: Types.ObjectId; role: Types.ObjectId }> = {};
for (const [name, role] of [["Root", superRole], ["Lina", salesRole], ["Sam", salesRole], ["Sally", salesRole], ["Omar", salesRole]] as const) {
  const id = new Types.ObjectId();
  await db.collection("users").insertOne({ _id: id, name: name === "Sam" ? "Sam Varghese" : name, email: `${name.toLowerCase()}@test.local`, password: "x", role, status: "active" });
  people[name] = { id, role };
}
const P = (n: string) => people[n]!.id;
const titans = new Types.ObjectId(), others = new Types.ObjectId();
await db.collection("teams").insertMany([
  { _id: titans, name: "Titans", status: "active", leaders: [P("Lina")], members: [P("Sam"), P("Sally")] },
  { _id: others, name: "Others", status: "active", leaders: [], members: [P("Omar")] },
]);
await db.collection("commissionsettings").insertOne({ key: "default", salesManager: null, excludedUsers: [] });
// The working hours are the CRM's defaults: Mon–Sat 10:00–19:00, Dubai.

let n = 0;
const lead = async (name: string, phone: string, owner: string, team: Types.ObjectId, status = "assigned") => {
  const id = new Types.ObjectId();
  await db.collection("leads").insertOne({ _id: id, name, phone, assignedTo: P(owner), team, reporter: P(owner), status, activityLogs: [], createdAt: new Date(), updatedAt: new Date() });
  wa.forgetLeads();
  return id;
};
/** A message in a chat, kept as the CRM keeps them (key = the last 9 digits). */
const msg = (owner: string, phone: string, direction: "in" | "out", at: Date, extra: Record<string, unknown> = {}) =>
  db.collection("whatsapp_messages").insertOne({
    owner: P(owner), ownerName: owner, chat: phone, phone, key: phone.slice(-9), jid: `${phone}@s.whatsapp.net`, direction,
    body: direction === "out" ? "Hello from Delta" : "Hi", messageId: `M-${++n}`, senderName: "", sentBy: direction === "out" ? P(owner) : null,
    sentByName: "", lead: null, read: true, media: null, auto: null, at, createdAt: at, ...extra,
  });

/* ── A stand-in WhatsApp for each person ── */
type Sent = { jid: string; content: Record<string, unknown> };
const outbox: Record<string, Sent[]> = {};
function link(name: string) {
  outbox[name] = [];
  let k = 0;
  wa.attachSocketForCheck(String(P(name)), {
    sendMessage: async (jid: string, content: Record<string, unknown>) => { outbox[name]!.push({ jid, content }); return { key: { id: `SENT-${name}-${++k}-${Date.now()}` } }; },
    onWhatsApp: async (phone: string) => [{ exists: !phone.endsWith("0000"), jid: `${phone}@s.whatsapp.net` }],
    updateMediaMessage: async () => undefined,
    user: { id: "971500000001:1@s.whatsapp.net" },
  } as never, "971500000001");
}

/* ── The API ── */
const express = (await import("express")).default;
const routes = (await import("../src/routes/index.js")).default;
const { errorHandler } = await import("../src/middleware/errorHandler.js");
const app = express();
app.use(express.json());
app.use("/api/v1", routes);
app.use(errorHandler);
const server = app.listen(0);
const port = (server.address() as { port: number }).port;
const token = (name: string) => signAccessToken({ userId: String(people[name]!.id), email: `${name.toLowerCase()}@test.local`, roleId: String(people[name]!.role) });
type Answer = { status: number; body: { data?: any; message?: string } };
async function call(method: string, p: string, who: string, body?: unknown): Promise<Answer> {
  const res = await fetch(`http://127.0.0.1:${port}/api/v1${p}`, {
    method, headers: { "content-type": "application/json", authorization: `Bearer ${token(who)}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Answer["body"] };
}

/** The first working moment (Mon–Sat 10:00–19:00 Dubai) at or after `t`. */
function work(t: number): Date {
  for (let x = Math.ceil(t / 60_000) * 60_000; ; x += 15 * 60_000) {
    const d = new Date(x + 4 * 3600_000);
    const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
    if (d.getUTCDay() !== 0 && mins >= 600 && mins < 1140) return new Date(x);
  }
}
const H = 3600_000, D = 24 * H;
const run = async (at: Date) => { F.resetFollowupPacingForCheck(); return F.runFollowups(at); };
const autos = async (owner: string, phone: string) => (await db.collection("whatsapp_messages").find({ owner: P(owner), key: phone.slice(-9), "auto.kind": "followup" }).sort({ at: 1 }).toArray()) as any[];
const textOf = (s: Sent | undefined) => String(s?.content?.text ?? s?.content?.caption ?? "");

try {
  section("Case 1 — settings");
  const T = `/whatsapp/followups/team/${titans}`;
  let r = await call("GET", T, "Omar");
  check("another team's person can't open Titans' settings", r.status === 403, String(r.status));
  r = await call("GET", T, "Sam");
  check("a Titans member sees them, can't change them", r.status === 200 && r.body.data.canEdit === false, j(r.body.data?.canEdit));
  r = await call("GET", T, "Root");
  check("a Super Admin: never set — off, the five suggested steps (4h, 1d, 3d, 7d, 14d), may change them", r.status === 200 && r.body.data.enabled === false && r.body.data.saved === false
    && j(r.body.data.steps.map((s: any) => s.waitMinutes)) === j([240, 1440, 4320, 10080, 20160]) && r.body.data.canEdit === true && r.body.data.team?.name === "Titans", j(r.body.data));
  const steps = r.body.data.steps;
  r = await call("PUT", T, "Root", { enabled: true, dailyLimit: 60, steps: [{ waitMinutes: 10, text: "x" }] });
  check("a step 10 minutes after: refused", r.status === 400 && /30 minutes/.test(r.body.message ?? ""), j(r.body));
  r = await call("PUT", T, "Root", { enabled: true, dailyLimit: 60, steps: [{ waitMinutes: 60, text: "  " }] });
  check("a step with no words: refused", r.status === 400 && /write its message/.test(r.body.message ?? ""));
  r = await call("PUT", T, "Sam", { enabled: true, steps });
  check("a salesperson can't save them", r.status === 403);
  r = await call("PUT", `/whatsapp/followups/team/${others}`, "Lina", { enabled: true, dailyLimit: 60, steps });
  check("a team leader can't change another team's", r.status === 403);
  r = await call("PUT", T, "Lina", { enabled: true, dailyLimit: 60, steps });
  check("Titans' leader switches them on: when is stamped", r.status === 200 && r.body.data.enabled === true && !!r.body.data.startedAt, j(r.body.data));
  const started = new Date(r.body.data.startedAt);
  r = await call("PUT", T, "Root", { enabled: true, dailyLimit: 60, steps });
  check("saved again while on: the time it was switched on stays", new Date(r.body.data.startedAt).getTime() === started.getTime());
  r = await call("GET", T, "Root");
  check("…and who saved them last", r.body.data.updatedByName === "Root" && r.body.data.saved === true, j(r.body.data?.updatedByName));
  // The chats below were written in after it was switched on: move that back a week, as if it had been on a while.
  await db.collection("whatsapp_team_settings").updateOne({ team: titans }, { $set: { startedAt: new Date(Date.now() - 7 * D) } });
  F.resetFollowupPacingForCheck();

  section("Case 2 — a quiet chat");
  link("Sam");
  const asha = await lead("Asha Thomas", "+971 50 123 4567", "Sam", titans);
  await msg("Sam", "971501234567", "in", new Date(Date.now() - 6 * H));
  await msg("Sam", "971501234567", "out", new Date(Date.now() - 5 * H));   // Sam answered 5 hours ago; nothing since
  let t = work(Date.now());
  let res = await run(t);
  let sent = outbox.Sam!;
  check("step 1 is sent (4 hours after Sam's message)", res.sent === 1 && sent.length === 1 && sent[0]!.jid === "971501234567@s.whatsapp.net", j(res));
  check("…its words, with her first name and his", textOf(sent[0]) === "Hi Asha, just checking you saw my message. Happy to answer any questions about the course. — Sam", textOf(sent[0]));
  let a = await autos("Sam", "971501234567");
  check("…kept in the chat, marked step 1 of 5, as an automatic follow-up", a.length === 1 && a[0].auto.step === 1 && a[0].auto.of === 5 && a[0].sentByName === "Auto follow-up", j(a));
  const logged = (await db.collection("leads").findOne({ _id: asha }))!.activityLogs as any[];
  check("…and logged on the lead", logged.some((l) => l.action === "whatsapp_followup" && /follow-up 1 of 5/.test(l.description)), j(logged));
  res = await run(work(t.getTime() + 2 * H));
  check("two hours on: nothing (step 2 waits a day after step 1)", res.sent === 0 && outbox.Sam!.length === 1, j(res));
  res = await run(work(Date.now() + D + 5 * 60_000));
  check("a day on: step 2", res.sent === 1 && outbox.Sam!.length === 2 && /quick call/.test(textOf(outbox.Sam![1])), textOf(outbox.Sam![1]));

  section("Case 3 — it stops");
  const tick = () => new Promise((ok) => setTimeout(ok, 1100));   // WhatsApp times are whole seconds
  await tick();
  await wa.receive({ id: String(P("Sam")), name: "Sam Varghese" }, outbox as never, {
    key: { remoteJid: "971501234567@s.whatsapp.net", fromMe: false, id: "REPLY-1" }, message: { conversation: "Sorry, busy — call me Friday" },
    messageTimestamp: Math.floor(Date.now() / 1000), pushName: "Asha",
  } as never);
  await tick();
  res = await run(work(Date.now() + 10 * D));
  check("she answers: nothing more, however long", res.sent === 0 && outbox.Sam!.length === 2, j(res));
  r = await call("POST", "/whatsapp/send", "Sam", { chat: "971501234567", text: "Sure, I'll call Friday" });
  res = await run(work(Date.now() + 5 * H));
  check("Sam writes again and she goes quiet: it starts over at step 1", r.status === 200 && res.sent === 1 && outbox.Sam!.length === 4 && /just checking/.test(textOf(outbox.Sam![3])), j({ r: r.status, res, last: textOf(outbox.Sam![3]) }));
  r = await call("POST", `/whatsapp/followups/lead/${asha}/stop`, "Omar");
  check("Omar (another team) can't stop it on her", r.status === 403);
  r = await call("POST", `/whatsapp/followups/lead/${asha}/stop`, "Lina");
  check("her team leader stops it: the card says so, and who", r.status === 200 && r.body.data.followup.state === "stopped" && r.body.data.followup.byName === "Lina", j(r.body.data));
  res = await run(work(Date.now() + 3 * D));
  check("…nothing is sent while stopped", res.sent === 0 && outbox.Sam!.length === 4);
  r = await call("POST", `/whatsapp/followups/lead/${asha}/resume`, "Sam");
  res = await run(work(Date.now() + 3 * D));
  check("resumed: it goes on from where it was (step 2)", r.status === 200 && res.sent === 1 && /quick call/.test(textOf(outbox.Sam![4])), textOf(outbox.Sam![4]));
  await db.collection("leads").updateOne({ _id: asha }, { $set: { status: "closed" } });
  res = await run(work(Date.now() + 10 * D));
  check("she's Closed: no more", res.sent === 0);
  await db.collection("leads").updateOne({ _id: asha }, { $set: { status: "followup" } });
  // Each step after the one before (the stand-in keeps them at the real time): 3 days, 7 days, 14 days — then nothing.
  for (const days of [4, 8, 15, 30]) await run(work(Date.now() + days * D));
  a = await autos("Sam", "971501234567");
  const last = a.slice(-3).map((m) => m.auto.step);
  check("left alone: on to step 5, the last — and then nothing", j(last) === j([3, 4, 5]) && /last follow-up/.test(String(a.at(-1).body)), j(a.map((m) => m.auto.step)));
  r = await call("GET", `/whatsapp/lead/${asha}`, "Sam");
  check("…the card: all sent", r.body.data?.followup?.state === "done" && r.body.data.followup.sent === 5, j(r.body.data?.followup));

  section("Case 4 — only where it should");
  link("Sally"); link("Omar"); link("Lina");
  const before = { Sally: 0, Omar: 0, Lina: 0 };
  const omarLead = await lead("Bilal Khan", "0559876543", "Omar", others);
  await msg("Omar", "971559876543", "out", new Date(Date.now() - 5 * H));
  const samLead = await lead("Chen Li", "+971 52 111 2222", "Sam", titans);
  await msg("Lina", "971521112222", "out", new Date(Date.now() - 5 * H));        // Lina wrote to Sam's lead from her WhatsApp
  const old = await lead("Dana Old", "+971 52 333 4444", "Sally", titans);
  await msg("Sally", "971523334444", "out", new Date(Date.now() - 9 * D));        // before it was switched on
  const lost = await lead("Eve Lost", "+971 52 555 6666", "Sally", titans, "lost");
  await msg("Sally", "971525556666", "out", new Date(Date.now() - 5 * H));
  const unknown = "971527778888";
  await msg("Sally", unknown, "out", new Date(Date.now() - 5 * H));               // a number no lead has
  res = await run(work(Date.now() + 5 * 60_000));
  check("nothing goes: another team's lead, a chat on someone else's WhatsApp, before it was on, Lost, no lead",
    res.sent === 0 && outbox.Sally!.length === before.Sally && outbox.Omar!.length === before.Omar && outbox.Lina!.length === before.Lina, j({ res, s: outbox.Sally!.length, o: outbox.Omar!.length, l: outbox.Lina!.length }));
  void omarLead; void samLead; void old; void lost;
  const fay = await lead("Fay Quiet", "+971 52 999 1111", "Sally", titans);
  await msg("Sally", "971529991111", "out", new Date(Date.now() - 5 * H));
  wa.attachSocketForCheck(String(P("Sally")), null);
  res = await run(work(Date.now() + 5 * 60_000));
  check("Sally's WhatsApp not linked: nothing for her lead", res.sent === 0);
  link("Sally");
  // A Sunday, after it's due.
  let sunday = new Date(Date.now() + 5 * 60_000);
  while (new Date(sunday.getTime() + 4 * H).getUTCDay() !== 0) sunday = new Date(sunday.getTime() + H);
  res = await run(new Date(sunday.getTime() - (sunday.getTime() + 4 * H) % D + 12 * H));
  check("a Sunday: outside the working hours — nothing", res.sent === 0 && res.skipped === "outside working hours", j(res));
  res = await run(work(Date.now() + 5 * 60_000));
  check("linked again, in working hours: her step 1 goes", res.sent === 1 && outbox.Sally!.length === 1 && /Hi Fay/.test(textOf(outbox.Sally![0])), j(res));

  section("Case 5 — gently");
  await lead("Gia One", "+971 54 100 0001", "Sally", titans);
  await msg("Sally", "971541000001", "out", new Date(Date.now() - 5 * H));
  await lead("Hana Two", "+971 54 100 0002", "Sally", titans);
  await msg("Sally", "971541000002", "out", new Date(Date.now() - 5 * H));
  F.resetFollowupPacingForCheck();
  t = work(Date.now() + 5 * 60_000);
  res = await F.runFollowups(t);
  const r2 = await F.runFollowups(new Date(t.getTime() + 30_000));
  check("two due for Sally: one a run, and not again within a minute", res.sent === 1 && r2.sent === 0 && outbox.Sally!.length === 2, j({ res, r2 }));
  const r3 = await F.runFollowups(new Date(t.getTime() + 2 * 60_000 + 1000));
  check("…the other after the gap", r3.sent === 1 && outbox.Sally!.length === 3, j(r3));
  await call("PUT", `/whatsapp/followups/team/${titans}`, "Root", { enabled: true, dailyLimit: 1, steps });
  await lead("Ivy Three", "+971 54 100 0003", "Sally", titans);
  await msg("Sally", "971541000003", "out", new Date(Date.now() - 5 * H));
  const day = work(Date.now() + 5 * 60_000);
  await msg("Sally", "971549999999", "out", new Date(day.getTime() - 60_000), { auto: { kind: "followup", step: 1, of: 5 } });   // one already that day
  res = await run(day);
  check("the daily limit (1) reached: nothing more for her that day", res.sent === 0 && outbox.Sally!.length === 3, j(res));
  await db.collection("whatsapp_messages").deleteMany({ owner: P("Sally"), key: "549999999" });
  await call("PUT", `/whatsapp/followups/team/${titans}`, "Root", { enabled: true, dailyLimit: 60, steps });
  await db.collection("whatsapp_messages").deleteMany({ owner: P("Sally"), key: "971541000003".slice(-9) });
  await lead("Not On WA", "+971 54 200 0000", "Sally", titans);                  // the stand-in says …0000 is not on WhatsApp
  // Never reached WhatsApp (no address on it): a chat already going on, with its address, is sent to without asking.
  await msg("Sally", "971542000000", "out", new Date(Date.now() - 5 * H), { jid: "" });
  F.resetFollowupPacingForCheck();
  t = work(Date.now() + 5 * 60_000);
  res = await F.runFollowups(t);
  const again = await F.runFollowups(new Date(t.getTime() + 3 * 60_000));
  check("a number not on WhatsApp: not sent, and not tried again a few minutes later", res.sent === 0 && res.failed === 1 && again.sent === 0 && again.failed === 0, j({ res, again }));

  await db.collection("whatsapp_messages").deleteMany({ owner: P("Sally"), key: "542000000" });

  section("Case 6 — a step with a file");
  const fd = new FormData();
  fd.append("file", new Blob([new Uint8Array([1, 2, 3, 4])], { type: "video/mp4" }), "intro.mp4");
  let up = await fetch(`http://127.0.0.1:${port}/api/v1/whatsapp/followups/file`, { method: "POST", headers: { authorization: `Bearer ${token("Sam")}` }, body: fd });
  check("a salesperson can't upload one", up.status === 403);
  const bad = new FormData();
  bad.append("file", new Blob([new Uint8Array([1])], { type: "application/x-msdownload" }), "x.exe");
  up = await fetch(`http://127.0.0.1:${port}/api/v1/whatsapp/followups/file`, { method: "POST", headers: { authorization: `Bearer ${token("Root")}` }, body: bad });
  check("a program: refused", up.status === 400);
  up = await fetch(`http://127.0.0.1:${port}/api/v1/whatsapp/followups/file`, { method: "POST", headers: { authorization: `Bearer ${token("Root")}` }, body: fd });
  const file = ((await up.json()) as any).data;
  check("a video: kept under followups/", up.status === 201 && /^followups\/[\w-]+\.mp4$/.test(file.file) && fs.existsSync(path.join(MEDIA, file.file)), j(file));
  const withFile = steps.map((s: any, i: number) => (i === 0 ? { ...s, file } : s));
  r = await call("PUT", `/whatsapp/followups/team/${titans}`, "Root", { enabled: true, dailyLimit: 60, steps: withFile });
  check("…put on step 1", r.status === 200 && r.body.data.steps[0].file?.file === file.file);
  await lead("Jo Video", "+971 56 300 0001", "Sally", titans);
  await msg("Sally", "971563000001", "out", new Date(Date.now() - 5 * H));
  const filesBefore = fs.readdirSync(MEDIA, { recursive: true }).length;
  res = await run(work(Date.now() + 5 * 60_000));
  const v = outbox.Sally!.at(-1)!;
  check("step 1 goes as the video, the words as its caption", res.sent === 1 && v.content.video !== undefined && /Hi Jo/.test(String(v.content.caption)), j({ res, keys: Object.keys(v.content) }));
  const kept = (await autos("Sally", "971563000001"))[0];
  check("…kept pointing at the one file — no copy made", kept?.media?.file === file.file && fs.readdirSync(MEDIA, { recursive: true }).length === filesBefore, j(kept?.media));

  section("Case 7 — what people see");
  r = await call("GET", `/whatsapp/lead/${fay}`, "Sally");
  const fc = r.body.data?.followup;
  check("Fay's card: step 2 of 5 next, when, from Sally's WhatsApp (linked)", fc?.state === "waiting" && fc.step === 2 && fc.of === 5 && !!fc.nextAt && fc.ownerName === "Sally" && fc.linked === true, j(fc));
  r = await call("GET", `/whatsapp/lead/${omarLead}`, "Omar");
  check("a lead on a team not switched on: off", r.body.data?.followup?.state === "off" && r.body.data.followup.on === false, j(r.body.data?.followup));
  r = await call("GET", `/whatsapp/messages?chat=971501234567`, "Sam");
  const marked = (r.body.data?.messages ?? []).filter((m: any) => m.auto);
  check("in the chat, each automatic one says which step", marked.length === 7 && marked[0].auto.step === 1 && marked[0].auto.of === 5, j(marked.map((m: any) => m.auto)));
  r = await call("GET", "/whatsapp/followups/recent", "Lina");
  check("recent: her team leader sees her people's, newest first, with the lead", r.status === 200 && r.body.data.length >= 8 && r.body.data[0].lead?.name && r.body.data.every((x: any) => [String(P("Sam")), String(P("Sally"))].includes(x.ownerId)), j(r.body.data?.slice(0, 2)));
  r = await call("GET", "/whatsapp/followups/recent", "Omar");
  check("…Omar: none of theirs", r.status === 200 && r.body.data.length === 0, j(r.body.data));

  await call("PUT", `/whatsapp/followups/team/${titans}`, "Root", { enabled: false, dailyLimit: 60, steps });
  await lead("Kay Off", "+971 56 300 0002", "Sally", titans);
  await msg("Sally", "971563000002", "out", new Date(Date.now() - 5 * H));
  res = await run(work(Date.now() + 5 * 60_000));
  check("switched off: nothing at all", res.sent === 0 && res.skipped === "off", j(res));

  section("Case 8 — the first reply");
  const upload = async (bytes: Uint8Array, type: string, name: string) => {
    const f = new FormData();
    f.append("file", new Blob([bytes], { type }), name);
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/whatsapp/followups/file`, { method: "POST", headers: { authorization: `Bearer ${token("Root")}` }, body: f });
    return ((await res.json()) as any).data;
  };
  const opus = await upload(new Uint8Array(Buffer.from("OggS-voice-intro")), "", "intro.opus");
  check("a WhatsApp voice note (.opus) is taken as Ogg — it can go as a voice note", opus?.mime === "audio/ogg", j(opus));
  const mp3 = await upload(new Uint8Array([0x49, 0x44, 0x33, 1]), "audio/mpeg", "course.mp3");
  const pdf = await upload(new Uint8Array(Buffer.from("%PDF-1.4 brochure")), "application/pdf", "DELTA BROCHURE.pdf");
  const m4aMp4 = await upload(new Uint8Array(Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from("ftypM4A "), Buffer.alloc(8),
    Buffer.from([0, 0, 0, 0x21]), Buffer.from("hdlr"), Buffer.alloc(8), Buffer.from("soun"), Buffer.alloc(13)])), "video/mp4", "AUDIO-2026-10-24-11-20-02.m4a.mp4");
  check("an \"AUDIO-….m4a.mp4\" (sound only) is kept as audio, not a video", m4aMp4?.mime === "audio/mp4", j(m4aMp4));
  const items = [
    { file: opus, text: "", voice: true },
    { file: mp3, text: "", voice: true },
    { text: "Hi {name}, all the details: https://deltainstitutions.com/course" },
    { file: pdf, text: "Our brochure" },
  ];
  r = await call("PUT", `/whatsapp/followups/team/${titans}`, "Sam", { enabled: true, dailyLimit: 60, steps, firstReply: { enabled: true, items } });
  check("a salesperson can't set it up", r.status === 403);
  r = await call("PUT", `/whatsapp/followups/team/${titans}`, "Root", { enabled: true, dailyLimit: 60, steps, firstReply: { enabled: true, items: [] } });
  check("switched on with nothing to send: refused", r.status === 400 && /Add what the first reply sends/.test(r.body.message ?? ""), j(r.body));
  r = await call("PUT", `/whatsapp/followups/team/${titans}`, "Root", { enabled: true, dailyLimit: 60, steps, firstReply: { enabled: true, items } });
  check("switched on: 4 parts — the .opus a voice note, the MP3 ordinary audio — when stamped", r.status === 200 && r.body.data.firstReply.enabled && r.body.data.firstReply.items.length === 4
    && r.body.data.firstReply.items[0].voice === true && r.body.data.firstReply.items[1].voice === false && !!r.body.data.firstReply.startedAt, j(r.body.data?.firstReply));
  const first = async (owner: string, phone: string, id: string, body = "Hi, is this Delta?", name = "Nadia") =>
    wa.receive({ id: String(P(owner)), name: owner }, {} as never, {
      key: { remoteJid: `${phone}@s.whatsapp.net`, fromMe: false, id }, message: { conversation: body }, messageTimestamp: Math.floor(Date.now() / 1000), pushName: name,
    } as never);
  const firsts = () => db.collection("whatsapp_first_contacts");
  const before8 = outbox.Sally!.length;
  await first("Sally", "971551110001", "NEW-1");
  check("a first message ever: noted, waiting", (await firsts().findOne({ _id: `${P("Sally")}|551110001` } as never))?.status === "waiting");
  let fr = await F.runFirstReplies(new Date(Date.now() + 30_000), () => 0);
  check("half a minute on: nothing yet", fr.sent === 0 && outbox.Sally!.length === before8, j(fr));
  fr = await F.runFirstReplies(new Date(Date.now() + 61_000), () => 0);
  const sentNow = outbox.Sally!.slice(before8);
  check("a minute on: sent, in order — a voice note, an audio, the link, the brochure", fr.sent === 1 && sentNow.length === 4
    && (sentNow[0]!.content as any).ptt === true && (sentNow[1]!.content as any).audio && (sentNow[1]!.content as any).ptt === false
    && /Hi Nadia, all the details: https:\/\/deltainstitutions.com\/course/.test(String((sentNow[2]!.content as any).text)) && (sentNow[3]!.content as any).document && (sentNow[3]!.content as any).fileName === "DELTA BROCHURE.pdf",
    j(sentNow.map((x) => Object.keys(x.content))));
  const frMarked = (await db.collection("whatsapp_messages").find({ owner: P("Sally"), key: "551110001", "auto.kind": "first_reply" }).sort({ at: 1, _id: 1 }).toArray()) as any[];
  check("…kept, each marked as the first reply, part n of 4", frMarked.length === 4 && frMarked.map((m) => m.auto.step).join() === "1,2,3,4" && frMarked[0].sentByName === "Auto first reply", j(frMarked.map((m) => m.auto)));
  check("…done once", (await firsts().findOne({ _id: `${P("Sally")}|551110001` } as never))?.status === "sent" && (await F.runFirstReplies(new Date(Date.now() + 120_000), () => 0)).sent === 0);
  await first("Sally", "971551110001", "NEW-1b", "Hello again");
  check("their second message: not a first one", (await firsts().countDocuments({ key: "551110001" })) === 1);
  await first("Sally", "971551110002", "NEW-2");
  await call("POST", "/whatsapp/send", "Sally", { chat: "971551110002", text: "Hi! Sally here" });
  fr = await F.runFirstReplies(new Date(Date.now() + 61_000), () => 0);
  check("a person answered within the minute: no first reply", fr.sent === 0 && (await firsts().findOne({ key: "551110002" }))?.status === "answered", j(fr));
  await first("Omar", "971551110003", "NEW-3");
  fr = await F.runFirstReplies(new Date(Date.now() + 61_000), () => 0);
  check("on a team whose first reply isn't on (Others has none set): none", fr.sent === 0 && (await firsts().findOne({ key: "551110003" }))?.status === "off");
  await wa.receive({ id: String(P("Sally")), name: "Sally" }, {} as never, {
    key: { remoteJid: "971551110004@s.whatsapp.net", fromMe: false, id: "OLD-1" }, message: { conversation: "From last year" }, messageTimestamp: Math.floor(Date.now() / 1000) - 300 * 86400,
  } as never, { history: true });
  check("a past chat handed over at linking: not a first message", (await firsts().countDocuments({ key: "551110004" })) === 0);
  r = await call("GET", "/whatsapp/followups/summary", "Sally");
  check("the summary shows the first reply (read only)", r.body.data?.firstReply?.enabled === true && r.body.data.firstReply.items.length === 4 && r.body.data.firstReply.items[3].fileName === "DELTA BROCHURE.pdf", j(r.body.data?.firstReply));
  await lead("Nadia New", "+971 55 111 0001", "Sally", titans);
  const fu = await run(work(Date.now() + 5 * H));
  const after = (await db.collection("whatsapp_messages").find({ owner: P("Sally"), key: "551110001", "auto.kind": "followup" }).toArray()) as any[];
  check("she goes quiet after the first reply: follow-up step 1 counts from it", fu.sent >= 1 && after.length === 1 && after[0].auto.step === 1, j({ fu, after: after.map((m) => m.auto) }));

  section("Case 9 — the first reply on time");
  await wa.receive({ id: String(P("Sally")), name: "Sally" }, {} as never, {
    key: { remoteJid: "971551119001@s.whatsapp.net", fromMe: false, id: "CATCH-1" }, message: { conversation: "sent twenty minutes ago" },
    messageTimestamp: Math.floor(Date.now() / 1000) - 20 * 60, pushName: "Late",
  } as never, { quiet: true });
  check("a message WhatsApp catches up on from 20 min ago: not a first message (no first reply to it)", (await firsts().countDocuments({ key: "551119001" })) === 0);
  await first("Sally", "971551119002", "FRESH-1", "Hi!", "Fresh");
  check("…one sent just now still is", (await firsts().findOne({ key: "551119002" }))?.status === "waiting");
  // A backlog: 80 first messages to someone whose WhatsApp isn't linked (Root), older than the linked one's.
  const base = Date.now() - 2 * 60_000;
  await firsts().insertMany(Array.from({ length: 80 }, (_, i) => ({
    _id: `${P("Root")}|5599${String(i).padStart(5, "0")}`, owner: P("Root"), key: `5599${String(i).padStart(5, "0")}`, chat: `97155990${String(i).padStart(4, "0")}`,
    at: new Date(base - i * 1000), status: "waiting", createdAt: new Date(base - i * 1000),
  })) as never);
  const sallyBefore = outbox.Sally!.length;
  fr = await F.runFirstReplies(new Date(Date.now() + 61_000), () => 0);
  check("80 waiting for someone not linked don't hold Sally's up: hers goes at once", fr.sent === 1 && (await firsts().findOne({ key: "551119002" }))?.status === "sent" && outbox.Sally!.length > sallyBefore, j(fr));
  check("…theirs keep waiting (they may still link)", (await firsts().countDocuments({ owner: P("Root"), status: "waiting" })) === 80);
  fr = await F.runFirstReplies(new Date(Date.now() + 31 * 60_000), () => 0);
  check("half an hour on and still not linked: let go", (await firsts().countDocuments({ owner: P("Root"), status: "not_linked" })) === 80 && fr.skipped >= 80, j(fr));
  // Two people at once: each first reply has 4 parts, 250 ms apart — alongside each other, not one after the other.
  await lead("Sam's", "+971 55 111 9100", "Sam", titans);
  await first("Sam", "971551119003", "PAR-1", "Hello", "Par One");
  await first("Lina", "971551119004", "PAR-2", "Hello", "Par Two");
  const t0 = Date.now();
  fr = await F.runFirstReplies(new Date(Date.now() + 61_000), () => 250);
  const took = Date.now() - t0;
  check("two people's first replies go alongside each other (4 parts each, ~0.75 s each, not ~1.5 s together)", fr.sent === 2 && took < 1300, j({ fr, took }));
  // Already queued before this fix: a catch-up noted long after it was sent, and one that has waited too long while linked.
  await firsts().insertMany([
    { _id: `${P("Sally")}|551119005`, owner: P("Sally"), key: "551119005", chat: "971551119005", at: new Date(Date.now() - 20 * 60_000), createdAt: new Date(), status: "waiting" },
    { _id: `${P("Sally")}|551119006`, owner: P("Sally"), key: "551119006", chat: "971551119006", at: new Date(Date.now() - 40 * 60_000), createdAt: new Date(Date.now() - 40 * 60_000), status: "waiting" },
  ] as never);
  const sallyNow = outbox.Sally!.length;
  fr = await F.runFirstReplies(new Date(), () => 0);
  check("an old catch-up already queued: let go, nothing sent", (await firsts().findOne({ key: "551119005" }))?.status === "catch_up" && outbox.Sally!.length === sallyNow, j(await firsts().findOne({ key: "551119005" })));
  check("one waiting 40 min while linked: too late, nothing sent", (await firsts().findOne({ key: "551119006" }))?.status === "too_late");

  section("Case 10 — Settings plays its files");
  // An MP4 that is sound only, kept as a "video" before such files were told apart.
  const soundMp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from("ftypM4A "), Buffer.alloc(8), Buffer.from([0, 0, 0, 0x21]), Buffer.from("hdlr"), Buffer.alloc(8), Buffer.from("soun"), Buffer.alloc(13)]);
  fs.mkdirSync(path.join(MEDIA, "followups"), { recursive: true });
  fs.writeFileSync(path.join(MEDIA, "followups", "old-audio.mp4"), soundMp4);
  const WTS = db.collection("whatsapp_team_settings");
  await WTS.updateOne({ team: titans }, { $push: { "firstReply.items": { text: "", file: { file: "followups/old-audio.mp4", name: "AUDIO-2026-10-24-11-20-02.m4a.mp4", mime: "video/mp4", size: soundMp4.length }, voice: false } } });
  F.resetFollowupPacingForCheck();
  r = await call("GET", `/whatsapp/followups/team/${titans}`, "Root");
  const items10 = r.body.data?.firstReply?.items as any[];
  const oldAudio = items10?.find((x) => x.file?.file === "followups/old-audio.mp4");
  check("an old \"video\" that is sound only: shown as audio", oldAudio?.file?.mime === "audio/mp4", j(oldAudio?.file));
  check("every file comes with a link to look at or listen to it", items10?.filter((x) => x.file).every((x) => /^\/api\/v1\/whatsapp\/followups\/file-view\?/.test(x.file.url)), j(items10?.map((x) => x.file?.url)));
  const viewUrl = `http://127.0.0.1:${port}${oldAudio?.file?.url}`;
  let fres = await fetch(viewUrl);
  const whole = Buffer.from(await fres.arrayBuffer());
  check("…the link plays it: the file, as audio, with its length", fres.status === 200 && whole.equals(soundMp4) && fres.headers.get("content-type") === "audio/mp4" && fres.headers.get("accept-ranges") === "bytes", `${fres.status} ${fres.headers.get("content-type")}`);
  fres = await fetch(viewUrl, { headers: { range: "bytes=0-9" } });
  check("…a part of it on request (206) — so it can be skipped in", fres.status === 206 && (await fres.arrayBuffer()).byteLength === 10 && fres.headers.get("content-range") === `bytes 0-9/${soundMp4.length}`, String(fres.status));
  fres = await fetch(viewUrl.replace(/s=[^&]+/, "s=forged"));
  check("a tampered link: not found", fres.status === 404, String(fres.status));
  fres = await fetch(viewUrl.replace(/f=[^&]+/, "f=followups%2Fother.mp4"));
  check("…another file on the same signature: not found", fres.status === 404, String(fres.status));
  const u10 = new URL(viewUrl);
  u10.searchParams.set("e", String(Math.floor(Date.now() / 1000) - 10));
  fres = await fetch(u10);
  check("an expired link: refused (410)", fres.status === 410, String(fres.status));
  r = await call("GET", `/whatsapp/followups/team/${titans}`, "Omar");
  check("a team's settings with their links: not for another team's people", r.status === 403, String(r.status));
  r = await call("GET", "/whatsapp/saved-messages", "Sam");
  check("the saved-messages list shows it as audio too", (r.body.data as any[])?.find((m) => m.file?.name === "AUDIO-2026-10-24-11-20-02.m4a.mp4")?.file?.mime === "audio/mp4", j(r.body.data));
  r = await call("GET", "/whatsapp/status", "Root");
  const totals = Object.fromEntries((r.body.data?.owners as any[] ?? []).map((o) => [o.name, o.messages]));
  const expected = await db.collection("whatsapp_messages").countDocuments({ owner: P("Sally") });
  check("the status page's totals per person are right (Sally's)", r.status === 200 && expected > 0 && totals.Sally === expected, j({ totals, expected }));

  section("Case 11 — nothing automatic to a student, or to a closed lead (2026-10-30)");
  // Follow-ups: two quiet chats due at the same moment, one of them a student.
  const t11 = work(Date.now() + 10 * 60_000);
  await WTS.updateOne({ team: titans }, { $set: { enabled: true, startedAt: new Date(t11.getTime() - 10 * D) } });
  F.resetFollowupPacingForCheck();
  await lead("Plain Lead", "+971 55 300 0001", "Sally", titans);
  await lead("Student Lead", "+971 55 300 0002", "Sam", titans);
  await msg("Sally", "971553000001", "out", new Date(t11.getTime() - 5 * H));
  await msg("Sam", "971553000002", "out", new Date(t11.getTime() - 5 * H));
  await db.collection("whatsapp_tags").insertOne({ key: "553000002", student: true, byName: "Sam", by: P("Sam"), at: new Date() });
  const sallyN = outbox.Sally!.length, samN = outbox.Sam!.length;
  const fu11 = await run(t11);
  check("follow-ups: the plain lead gets step 1, the student none", outbox.Sally!.length === sallyN + 1 && outbox.Sam!.length === samN, j({ fu11, sally: outbox.Sally!.length - sallyN, sam: outbox.Sam!.length - samN }));
  const card = await call("GET", `/whatsapp/lead/${(await db.collection("leads").findOne({ name: "Student Lead" }))!._id}`, "Sam");
  check("…the student's lead card says why", card.body.data?.followup?.state === "student", j(card.body.data?.followup));
  // First reply: a student, and a closed lead, writing for the first time — none; anyone else still gets it.
  await db.collection("whatsapp_tags").insertOne({ key: "553000003", student: true, byName: "Sally", by: P("Sally"), at: new Date() });
  await lead("Closed One", "+971 55 300 0004", "Sally", titans, "closed");
  await first("Sally", "971553000003", "STU-FIRST", "Hi, it's me (a student)", "Stu");
  await first("Sally", "971553000004", "CLOSED-FIRST", "Hello again", "Closed");
  await first("Sally", "971553000005", "NEW-FIRST", "Hello, new here", "Newbie");
  const fr11 = await F.runFirstReplies(new Date(Date.now() + 61_000), () => 0);
  check("first reply: not to the student", (await firsts().findOne({ key: "553000003" }))?.status === "student", j(await firsts().findOne({ key: "553000003" })));
  check("…not to a closed lead", (await firsts().findOne({ key: "553000004" }))?.status === "ended", j(await firsts().findOne({ key: "553000004" })));
  check("…the new person still gets it", (await firsts().findOne({ key: "553000005" }))?.status === "sent" && fr11.sent === 1, j(fr11));

  section("Case 12 — another team's own settings");
  const own = { enabled: false, dailyLimit: 60, steps: [{ waitMinutes: 240, text: "Others step 1 for {name}" }], firstReply: { enabled: true, items: [{ text: "Others hello {name}" }] } };
  r = await call("PUT", `/whatsapp/followups/team/${others}`, "Omar", own);
  check("a member can't set their team's", r.status === 403, j(r.body));
  r = await call("PUT", `/whatsapp/followups/team/${others}`, "Root", { ...own, steps: [] });
  check("no steps: refused", r.status === 400 && /Between 1 and 8 steps/.test(r.body.message ?? ""), j(r.body));
  r = await call("PUT", `/whatsapp/followups/team/${new Types.ObjectId()}`, "Root", own);
  check("a team that isn't here: refused", r.status === 404, j(r.body));
  r = await call("PUT", `/whatsapp/followups/team/${others}`, "Root", own);
  check("Others gets its own (follow-ups off, first reply on)", r.status === 200 && r.body.data.enabled === false, j(r.body));
  r = await call("GET", `/whatsapp/followups/team/${others}`, "Omar");
  check("…Omar sees them: its step, its first reply on (stamped)", r.body.data?.steps?.[0]?.text === "Others step 1 for {name}" && r.body.data.firstReply.enabled === true && !!r.body.data.firstReply.startedAt, j(r.body.data));
  r = await call("GET", `/whatsapp/followups/team/${titans}`, "Root");
  check("…Titans' unchanged", r.body.data?.steps?.length === 5, j(r.body.data?.steps?.length));
  // Saved messages: each person their team's.
  link("Omar");
  const omarSaved = (await call("GET", "/whatsapp/saved-messages", "Omar")).body.data ?? [];
  const samSaved = (await call("GET", "/whatsapp/saved-messages", "Sam")).body.data ?? [];
  check("saved messages: Omar (Others) sees Others' — Sam (Titans) Titans'", omarSaved.some((m: any) => m.text === "Others step 1 for {name}") && omarSaved.some((m: any) => m.text === "Others hello {name}")
    && !samSaved.some((m: any) => /Others/.test(m.text)) && samSaved.filter((m: any) => m.kind === "followup").length === 5, j({ omar: omarSaved.map((m: any) => m.text), sam: samSaved.length }));
  r = await call("POST", "/whatsapp/send-saved", "Omar", { chat: "971554000009", id: "followup:1" });
  check("…and sending one sends Others' words", r.status === 200 && /^Others step 1 for there/.test(textOf(outbox.Omar!.at(-1))), j({ s: r.status, t: textOf(outbox.Omar!.at(-1)) }));
  // First reply: Others' own, on its own switch (its follow-ups are off).
  await first("Omar", "971554000001", "OTH-1", "Hello", "Olga");
  let fr12 = await F.runFirstReplies(new Date(Date.now() + 61_000), () => 0);
  check("first reply to Omar's WhatsApp: Others' own (its own switch)", (await firsts().findOne({ key: "554000001" }))?.status === "sent" && textOf(outbox.Omar!.at(-1)) === "Others hello Olga", j({ st: await firsts().findOne({ key: "554000001" }), t: textOf(outbox.Omar!.at(-1)) }));
  // Follow-ups: Others' switched on — its leads get Others' step.
  const t12 = work(Date.now() + 20 * 60_000);
  r = await call("PUT", `/whatsapp/followups/team/${others}`, "Root", { ...own, enabled: true });
  await db.collection("whatsapp_team_settings").updateOne({ team: others }, { $set: { startedAt: new Date(t12.getTime() - 10 * D) } });
  F.resetFollowupPacingForCheck();
  await lead("Otto Lead", "+971 55 400 0002", "Omar", others);
  await msg("Omar", "971554000002", "out", new Date(t12.getTime() - 5 * H));
  const omarN = outbox.Omar!.length;
  // One per person a run: Omar's other quiet Others chats (Bilal from Case 4, Olga above) go too.
  for (let k = 0; k < 4; k++) await run(new Date(t12.getTime() + k * 3 * 60_000));
  const new12 = outbox.Omar!.slice(omarN).map(textOf);
  check("follow-ups on Others leads: Others' step 1 (Otto's, and any other quiet one's)", new12.includes("Others step 1 for Otto") && new12.every((x) => /^Others step 1 for /.test(x)), j(new12));
  const card12 = await call("GET", `/whatsapp/lead/${(await db.collection("leads").findOne({ name: "Otto Lead" }))!._id}`, "Omar");
  // (The chat is dated in a later working hour, so the card may still show the step as coming.)
  const fu12 = card12.body.data?.followup;
  check("…its lead card counts Others' steps (1, not Titans' 5)", (fu12?.state === "waiting" && fu12.of === 1) || (fu12?.state === "done" && fu12.sent === 1), j(fu12));
  // Its first reply switched off: none.
  r = await call("PUT", `/whatsapp/followups/team/${others}`, "Root", { ...own, firstReply: { enabled: false, items: own.firstReply.items } });
  await first("Omar", "971554000003", "OTH-3", "Hi", "Oli");
  fr12 = await F.runFirstReplies(new Date(Date.now() + 61_000), () => 0);
  check("its first reply off: none for Omar's WhatsApp", r.status === 200 && (await firsts().findOne({ key: "554000003" }))?.status === "off", j(await firsts().findOne({ key: "554000003" })));
  r = await call("GET", "/whatsapp/followups/summary", "Omar");
  check("Omar's summary: his team's settings, not his to change", r.body.data?.teamId === String(others) && r.body.data.canEdit === false && r.body.data.steps?.[0]?.text === "Others step 1 for {name}", j(r.body.data));

  section("Case 13 — a team's saved messages, in groups");
  const base13 = (await call("GET", `/whatsapp/followups/team/${titans}`, "Lina")).body.data;
  const keep = { enabled: base13.enabled, dailyLimit: base13.dailyLimit, steps: base13.steps, firstReply: { enabled: base13.firstReply.enabled, items: base13.firstReply.items } };
  r = await call("PUT", `/whatsapp/followups/team/${titans}`, "Lina", { ...keep, savedGroups: [{ name: "  ", items: [] }] });
  check("a group with no name: refused", r.status === 400 && /give it a name/.test(r.body.message ?? ""), j(r.body));
  r = await call("PUT", `/whatsapp/followups/team/${titans}`, "Lina", { ...keep, savedGroups: [{ name: "Fees", items: [{ title: "", text: "" }] }] });
  check("a message with no words and no file: refused", r.status === 400 && /words or a file/.test(r.body.message ?? ""), j(r.body));
  const groups = [
    { name: "Fees & payment", items: [{ title: "Price", text: "Hi {name}, the course is AED 2,250." }, { text: "We take card, Tabby and bank transfer.\nAsk me anything." }] },
    { name: "Location", items: [{ title: "Address", text: "We're at Business Bay, Dubai." }] },
  ];
  r = await call("PUT", `/whatsapp/followups/team/${titans}`, "Lina", { ...keep, savedGroups: groups });
  const g13 = r.body.data?.savedGroups ?? [];
  check("Titans' leader saves two groups: names, ids, a title made from the first words when none", r.status === 200 && g13.length === 2 && g13[0].name === "Fees & payment"
    && g13[0].items.length === 2 && /^[a-f0-9]{24}$/.test(g13[0].items[0].id) && g13[0].items[1].title === "We take card, Tabby and bank transfer.", j(g13));
  r = await call("PUT", `/whatsapp/followups/team/${titans}`, "Lina", { ...keep, savedGroups: g13.map((g: any) => ({ ...g, items: g.items.map((i: any) => ({ ...i, text: i.text + " " })) })) });
  check("…saved again: each keeps its id", r.body.data?.savedGroups?.[0]?.items?.[0]?.id === g13[0].items[0].id, j(r.body.data?.savedGroups?.[0]?.items?.[0]));
  r = await call("PUT", `/whatsapp/followups/team/${titans}`, "Lina", keep);
  check("…a save that doesn't send them keeps them", (r.body.data?.savedGroups ?? []).length === 2, j(r.body.data?.savedGroups?.length));
  r = await call("PUT", `/whatsapp/followups/team/${titans}`, "Sam", { ...keep, savedGroups: [] });
  check("a member can't change them", r.status === 403);
  const samList = (await call("GET", "/whatsapp/saved-messages", "Sam")).body.data ?? [];
  const price = samList.find((m: any) => m.label === "Price");
  check("Sam's saved messages: his team's groups first, each with its group", price?.kind === "library" && price.group?.name === "Fees & payment" && samList[0]?.kind === "library" && samList.filter((m: any) => m.kind === "library").length === 3, j(samList.slice(0, 4)));
  const omarList = (await call("GET", "/whatsapp/saved-messages", "Omar")).body.data ?? [];
  check("…not Omar's (another team)", !omarList.some((m: any) => m.kind === "library"), j(omarList.map((m: any) => m.label)));
  link("Sam");
  await lead("Gina Fees", "+971 55 500 0001", "Sam", titans);
  r = await call("POST", "/whatsapp/send-saved", "Sam", { chat: "971555000001", id: price.id });
  const sent13 = await db.collection("whatsapp_messages").findOne({ owner: P("Sam"), key: "555000001", direction: "out" }, { sort: { at: -1 } });
  check("one sent: {name} filled, marked as the saved message by its title", r.status === 200 && textOf(outbox.Sam!.at(-1)) === "Hi Gina, the course is AED 2,250." && sent13?.saved?.kind === "library" && sent13.saved.title === "Price", j({ s: r.status, t: textOf(outbox.Sam!.at(-1)), m: sent13?.saved }));
  const n13 = outbox.Sam!.length;
  r = await call("POST", "/whatsapp/send-saved", "Sam", { chat: "971555000001", id: `group:${g13[0].id}` });
  check("a whole group: its messages in order", r.status === 200 && r.body.data?.parts === 2 && outbox.Sam!.length === n13 + 2 && /^Hi Gina/.test(textOf(outbox.Sam![n13])) && /^We take card/.test(textOf(outbox.Sam![n13 + 1])), j({ p: r.body.data, t: outbox.Sam!.slice(n13).map(textOf) }));
  r = await call("POST", "/whatsapp/send-saved", "Omar", { chat: "971555000001", id: price.id });
  check("another team's saved message: not there for Omar", r.status === 404, j(r.body));

  section("Case 14 — keyword replies");
  const s14 = (await call("GET", `/whatsapp/followups/team/${titans}`, "Lina")).body.data;
  const keep14 = { enabled: s14.enabled, dailyLimit: s14.dailyLimit, steps: s14.steps, firstReply: { enabled: s14.firstReply.enabled, items: s14.firstReply.items }, savedGroups: s14.savedGroups };
  const priceId = s14.savedGroups[0].items[0].id, locGroup = s14.savedGroups[1].id;
  const rules = [{ keywords: ["Price", "how much"], reply: `saved:${priceId}`, onceDays: 7 }, { keywords: ["location"], reply: `group:${locGroup}`, onceDays: 7 }];
  r = await call("PUT", `/whatsapp/followups/team/${titans}`, "Lina", { ...keep14, keywordReplies: { enabled: true, rules: [{ ...rules[0], keywords: ["a"] }] } });
  check("a one-letter keyword: refused", r.status === 400 && /2 to 60 letters/.test(r.body.message ?? ""), j(r.body));
  r = await call("PUT", `/whatsapp/followups/team/${titans}`, "Lina", { ...keep14, keywordReplies: { enabled: true, rules: [{ ...rules[0], reply: `saved:${new Types.ObjectId()}` }] } });
  check("a reply that isn't one of the team's saved messages: refused", r.status === 400 && /pick a saved message/.test(r.body.message ?? ""), j(r.body));
  r = await call("PUT", `/whatsapp/followups/team/${titans}`, "Lina", { ...keep14, keywordReplies: { enabled: true, rules: [] } });
  check("switched on with no rules: refused", r.status === 400, j(r.body));
  r = await call("PUT", `/whatsapp/followups/team/${titans}`, "Lina", { ...keep14, keywordReplies: { enabled: true, rules } });
  check("two rules saved, on, stamped; keywords kept in lower case", r.status === 200 && r.body.data.keywordReplies.enabled && !!r.body.data.keywordReplies.startedAt
    && j(r.body.data.keywordReplies.rules[0].keywords) === j(["price", "how much"]), j(r.body.data?.keywordReplies));
  const ruleIds = r.body.data.keywordReplies.rules.map((x: any) => x.id);
  const M = await import("../src/services/whatsapp/followups.js");
  const parsedRules = r.body.data.keywordReplies.rules;
  check("matching: whole words or phrases, any case, any punctuation — not inside another word",
    M.matchKeyword("What is the PRICE?", parsedRules)?.rule.id === ruleIds[0] && M.matchKeyword("How   much is it", parsedRules)?.rule.id === ruleIds[0]
    && M.matchKeyword("location pls", parsedRules)?.rule.id === ruleIds[1] && M.matchKeyword("it's priceless", parsedRules) === null && M.matchKeyword("hello", parsedRules) === null);
  F.resetFollowupPacingForCheck();
  link("Sam");
  const hits = () => db.collection("whatsapp_keyword_hits");
  // The latest hit noted in a chat (each is kept under the CRM's message id).
  const hitIn = async (key: string) => (await hits().find({ key }).sort({ createdAt: -1 }).limit(1).toArray())[0] ?? null;
  const sec = () => new Promise((ok) => setTimeout(ok, 1100));   // WhatsApp times are whole seconds
  // A chat going on already (not a first message).
  await lead("Kim Keyword", "+971 55 600 0001", "Sam", titans);
  await msg("Sam", "971556000001", "in", new Date(Date.now() - 2 * H));
  await msg("Sam", "971556000001", "out", new Date(Date.now() - H));
  await first("Sam", "971556000001", "KW-1", "Hi, what's the price?", "Kim");
  check("their message with a keyword: noted, waiting", (await hits().countDocuments({ key: "556000001", status: "waiting" })) === 1);
  let k14 = await M.runKeywordReplies(new Date(Date.now() + 30_000), () => 0);
  check("half a minute on: nothing yet", k14.sent === 0, j(k14));
  const nK = outbox.Sam!.length;
  k14 = await M.runKeywordReplies(new Date(Date.now() + 61_000), () => 0);
  const kw = await db.collection("whatsapp_messages").findOne({ owner: P("Sam"), key: "556000001", "auto.kind": "keyword" });
  check("a minute on: the Price message, {name} filled, marked as a keyword reply", k14.sent === 1 && outbox.Sam!.length === nK + 1 && textOf(outbox.Sam!.at(-1)) === "Hi Kim, the course is AED 2,250." && kw?.sentByName === "Auto keyword reply", j({ k14, t: textOf(outbox.Sam!.at(-1)), kw: kw?.auto }));
  await sec();
  await first("Sam", "971556000001", "KW-2", "how much again?", "Kim");
  k14 = await M.runKeywordReplies(new Date(Date.now() + 61_000), () => 0);
  check("the same rule again within its 7 days: not sent", k14.sent === 0 && (await hitIn("556000001"))?.status === "once", j(await hitIn("556000001")));
  await sec();
  await first("Sam", "971556000001", "KW-3", "and the location?", "Kim");
  const nG = outbox.Sam!.length;
  k14 = await M.runKeywordReplies(new Date(Date.now() + 61_000), () => 0);
  check("another rule (location → the Location group): its messages", k14.sent === 1 && outbox.Sam!.length === nG + 1 && /Business Bay/.test(textOf(outbox.Sam!.at(-1))), j({ k14, t: textOf(outbox.Sam!.at(-1)) }));
  // Answered by a person first.
  await msg("Sam", "971556000002", "in", new Date(Date.now() - 3 * H));
  await first("Sam", "971556000002", "KW-4", "price?", "Lee");
  await call("POST", "/whatsapp/send", "Sam", { chat: "971556000002", text: "It's 2,250 — Sam" });
  k14 = await M.runKeywordReplies(new Date(Date.now() + 61_000), () => 0);
  check("a person answered within the minute: none", (await hitIn("556000002"))?.status === "answered", j(await hitIn("556000002")));
  // A first message ever: the first reply's, not this.
  // A first message ever with a keyword (2026-11-11): the first reply goes, then the keyword reply after it.
  await first("Sam", "971556000003", "KW-5", "Hello, price please", "New");
  k14 = await M.runKeywordReplies(new Date(Date.now() + 61_000), () => 0);
  check("someone's first message ever: the keyword reply waits while the first reply is due", (await hitIn("556000003"))?.status === "waiting" && k14.sent === 0, j(await hitIn("556000003")));
  const nF = outbox.Sam!.length;
  await F.runFirstReplies(new Date(Date.now() + 61_000), () => 0);
  check("…the first reply goes", (await firsts().findOne({ key: "556000003" }))?.status === "sent" && outbox.Sam!.length > nF, j(await firsts().findOne({ key: "556000003" })));
  k14 = await M.runKeywordReplies(new Date(Date.now() + 61_000), () => 0);
  check("…then the keyword reply, after it (the first reply's messages aren't a person answering)", (await hitIn("556000003"))?.status === "sent" && textOf(outbox.Sam!.at(-1)) === "Hi New, the course is AED 2,250.", j({ h: await hitIn("556000003"), t: textOf(outbox.Sam!.at(-1)) }));
  // A student.
  await msg("Sam", "971556000004", "in", new Date(Date.now() - 3 * H));
  await db.collection("whatsapp_tags").insertOne({ key: "556000004", student: true, byName: "Sam", by: P("Sam"), at: new Date() });
  await first("Sam", "971556000004", "KW-6", "price?", "Stu");
  k14 = await M.runKeywordReplies(new Date(Date.now() + 61_000), () => 0);
  check("a student: none", (await hitIn("556000004"))?.status === "student", j(await hitIn("556000004")));
  // No keyword; and another team's WhatsApp.
  await first("Sam", "971556000001", "KW-7", "thanks!", "Kim");
  await msg("Omar", "971556000009", "in", new Date(Date.now() - 3 * H));
  await first("Omar", "971556000009", "KW-8", "price?", "Ola");
  check("no keyword, or another team's (no rules there): nothing noted", (await hits().countDocuments({ key: "556000001" })) === 3 && !(await hitIn("556000009")));
  const card14 = await call("GET", `/whatsapp/lead/${(await db.collection("leads").findOne({ name: "Kim Keyword" }))!._id}`, "Sam");
  check("a keyword reply isn't counted as a follow-up step (the chain starts again from it)", card14.body.data?.followup?.state !== "done" && (card14.body.data?.followup?.step ?? 1) === 1, j(card14.body.data?.followup));

  section("Case 15 — the follow-ups of the WhatsApp owner's team, not the lead's");
  // Others' follow-ups off; Titans' on (Case 1). A lead filed under Titans, held by Omar.
  r = await call("PUT", `/whatsapp/followups/team/${others}`, "Root", { enabled: false, dailyLimit: 60, steps: [{ waitMinutes: 240, text: "Others step 1 for {name}" }], firstReply: { enabled: false, items: [] } });
  check("Others' follow-ups switched off", r.status === 200 && r.body.data.enabled === false, j(r.body));
  const t15 = work(Date.now() + 40 * 60_000);
  await db.collection("whatsapp_team_settings").updateOne({ team: titans }, { $set: { enabled: true, startedAt: new Date(t15.getTime() - 10 * D) } });
  F.resetFollowupPacingForCheck();
  link("Omar");
  const filed = await lead("Filed Under Titans", "+971 55 700 0001", "Omar", titans);
  await msg("Omar", "971557000001", "out", new Date(t15.getTime() - 5 * H));
  const omar15 = outbox.Omar!.length;
  for (let k = 0; k < 3; k++) await run(new Date(t15.getTime() + k * 3 * 60_000));
  check("from Omar's WhatsApp (his team off): nothing — though the lead is filed under Titans (on)", outbox.Omar!.length === omar15, j(outbox.Omar!.slice(omar15).map(textOf)));
  const card15 = await call("GET", `/whatsapp/lead/${filed}`, "Omar");
  check("…its lead card says off", card15.body.data?.followup?.state === "off" && card15.body.data.followup.on === false, j(card15.body.data?.followup));

  section("Case 16 — only Assigned and Follow-up leads get follow-ups");
  const t16 = work(Date.now() + 60 * 60_000);
  await db.collection("whatsapp_team_settings").updateOne({ team: titans }, { $set: { enabled: true, startedAt: new Date(t16.getTime() - 10 * D) } });
  F.resetFollowupPacingForCheck();
  link("Sally");
  const cb = await lead("Call Back Carl", "+971 55 800 0001", "Sally", titans, "callback");
  await lead("Follow Up Fia", "+971 55 800 0002", "Sally", titans, "followup");
  await msg("Sally", "971558000001", "out", new Date(t16.getTime() - 5 * H));
  await msg("Sally", "971558000002", "out", new Date(t16.getTime() - 5 * H));
  const sally16 = outbox.Sally!.length;
  for (let k = 0; k < 4; k++) await run(new Date(t16.getTime() + k * 3 * 60_000));
  const sent16 = outbox.Sally!.slice(sally16);
  check("a Follow-up lead gets its step; a Call back lead none", sent16.some((x) => /^Hi Follow,/.test(textOf(x))) && !sent16.some((x) => /^Hi Call,/.test(textOf(x))), j(sent16.map(textOf)));
  const card16 = await call("GET", `/whatsapp/lead/${cb}`, "Sally");
  check("…the Call back lead's card says why", card16.body.data?.followup?.state === "status", j(card16.body.data?.followup));

  section("Case 17 — the phone's own instant answer isn't a person answering");
  link("Sally");
  await first("Sally", "971559000001", "AD-1", "Can I build websites and apps without coding?", "Adil");
  const ad1 = await firsts().findOne({ key: "559000001" });
  await msg("Sally", "971559000001", "out", new Date(new Date(ad1!.at).getTime() + 1000), { sentByName: "From their phone", body: "Yes! You can build websites and apps using AI tools." });
  await first("Sally", "971559000002", "AD-2", "Hello", "Bina");
  const ad2 = await firsts().findOne({ key: "559000002" });
  await msg("Sally", "971559000002", "out", new Date(new Date(ad2!.at).getTime() + 30_000), { sentByName: "From their phone", body: "Hi Bina, Sally here" });
  const fr17 = await F.runFirstReplies(new Date(Date.now() + 61_000), () => 0);
  check("the ad's answer from the phone a second later: the first reply still goes", (await firsts().findOne({ key: "559000001" }))?.status === "sent", j({ fr17, s: await firsts().findOne({ key: "559000001" }) }));
  check("…a reply from the phone 30 seconds later (a person): no first reply", (await firsts().findOne({ key: "559000002" }))?.status === "answered", j(await firsts().findOne({ key: "559000002" })));
  section("Case 18 — the first reply to new leads who never wrote (2026-12-13)");
  link("Sally"); link("Sam");
  const day0 = F.dubaiDayStart(new Date()).getTime();
  const noon = new Date(day0 + D + 12 * H), night = new Date(day0 + D + 23 * H), nine = new Date(day0 + 2 * D + 9 * H);
  check("09:00–21:00 Dubai goes now; 23:00 waits for 09:00 next day; 06:00 for 09:00 that day",
    F.newLeadSendAt(noon).getTime() === noon.getTime() && F.newLeadSendAt(night).getTime() === nine.getTime() && F.newLeadSendAt(new Date(day0 + D + 6 * H)).getTime() === day0 + D + 9 * H);
  r = await call("GET", `/whatsapp/followups/team/${titans}`, "Root");
  const fr18 = r.body.data.firstReply;
  r = await call("PUT", `/whatsapp/followups/team/${titans}`, "Root", { enabled: true, dailyLimit: 60, steps, firstReply: { enabled: true, items: fr18.items, toNewLeads: true } });
  check("switched on for Titans, stamped", r.status === 200 && r.body.data.firstReply.toNewLeads === true && !!r.body.data.firstReply.toNewLeadsAt, j(r.body.data?.firstReply));
  r = await call("PUT", `/whatsapp/followups/team/${titans}`, "Root", { enabled: true, dailyLimit: 60, steps, firstReply: { enabled: true, items: fr18.items } });
  check("a save from a screen without the switch keeps it on", r.body.data?.firstReply?.toNewLeads === true, j(r.body.data?.firstReply));
  await db.collection("whatsapp_team_settings").updateOne({ team: titans }, { $set: { "firstReply.toNewLeadsAt": new Date(noon.getTime() - H) } });
  await F.allTeamWa(true);
  const newLead = async (name: string, phone: string, owner: string, createdAt: Date, extra: Record<string, unknown> = {}) => {
    const id = new Types.ObjectId();
    await db.collection("leads").insertOne({ _id: id, name, phone, assignedTo: P(owner), team: titans, reporter: P(owner), status: "assigned",
      activityLogs: [{ action: "lead_created", description: "Lead was created" }], createdAt, updatedAt: createdAt, ...extra });
    wa.forgetLeads();
    return id;
  };
  const firsts18 = () => db.collection("whatsapp_first_contacts");
  const nina = await newLead("Nina New", "+971 55 920 0001", "Sally", new Date(noon.getTime() - 5 * 60_000));
  await newLead("Before Bea", "+971 55 920 0002", "Sally", new Date(noon.getTime() - 2 * H));
  await newLead("Upload Uma", "+971 55 920 0003", "Sally", new Date(noon.getTime() - 5 * 60_000), { activityLogs: [{ action: "lead_created", description: "Lead was created via bulk upload" }] });
  await newLead("Legacy Lia", "+971 55 920 0004", "Sally", new Date(noon.getTime() - 5 * 60_000), { activityLogs: [{ action: "lead_created", description: "Lead imported from legacy sheet (Meta)" }] });
  await newLead("Handed Hana", "+971 55 920 0005", "Sally", new Date(noon.getTime() - 5 * 60_000), { originalCreatedAt: new Date(noon.getTime() - 20 * D) });
  await newLead("Moved Mo", "+971 55 920 0006", "Sally", new Date(noon.getTime() - 5 * 60_000), { movedFrom: { crm: "sales", leadId: "x", at: new Date() } });
  await newLead("Written Wes", "+971 55 920 0007", "Sally", new Date(noon.getTime() - 5 * 60_000));
  await msg("Sally", "971559200007", "out", new Date(noon.getTime() - 60_000));
  await newLead("Omar Owns", "+971 55 920 0008", "Omar", new Date(noon.getTime() - 5 * 60_000));
  await newLead("Nowhere Nell", "+971 55 920 0000", "Sally", new Date(noon.getTime() - 5 * 60_000));
  await newLead("Quick Quinn", "+971 55 920 0009", "Sally", new Date(noon.getTime() - 5 * 60_000));
  await newLead("Closed Cleo", "+971 55 920 0010", "Sally", new Date(noon.getTime() - 5 * 60_000), { status: "closed" });
  const noted = await F.noteNewLeadFirstReplies(noon);
  const keys = (await firsts18().find({ kind: "new_lead" }).toArray()).map((d: any) => d.key).sort();
  check("noted: the new lead, the one not on WhatsApp, the quick one — not before it was on, an upload, an old-leads import, a handed-over or moved lead, one written to already, another team's, a closed one",
    noted.noted === 3 && keys.join() === "559200000,559200001,559200009", j({ noted, keys }));
  check("…waiting, from the lead's salesperson's WhatsApp, to its number", (await firsts18().findOne({ key: "559200001" }) as any)?.status === "waiting"
    && String((await firsts18().findOne({ key: "559200001" }) as any)?.owner) === String(P("Sally")) && (await firsts18().findOne({ key: "559200001" }) as any)?.chat === "971559200001");
  check("noting again: nothing new", (await F.noteNewLeadFirstReplies(new Date(noon.getTime() + 20_000))).noted === 0);
  await msg("Sally", "971559200009", "out", new Date(noon.getTime() + 30_000));   // Sally wrote to Quinn herself
  const sally18 = outbox.Sally!.length;
  const sent18 = await F.runFirstReplies(new Date(noon.getTime() + 61_000), () => 0);
  const out18 = outbox.Sally!.slice(sally18);
  check("a minute on: Nina gets the whole first reply, in order", (await firsts18().findOne({ key: "559200001" }) as any)?.status === "sent"
    && out18.filter((x) => x.jid.startsWith("971559200001")).length === fr18.items.length, j({ sent18, jids: out18.map((x) => x.jid) }));
  check("…its parts marked as a first reply to a new lead (cold)", (await db.collection("whatsapp_messages").countDocuments({ owner: P("Sally"), key: "559200001", "auto.kind": "first_reply", "auto.cold": true })) === fr18.items.length);
  check("…logged on the lead", ((await db.collection("leads").findOne({ _id: nina })) as any)?.activityLogs?.some((a: any) => /new lead who had not messaged/.test(a.description)));
  check("Sally wrote to Quinn first: none", (await firsts18().findOne({ key: "559200009" }) as any)?.status === "answered");
  check("a number not on WhatsApp: nothing sent, marked so", (await firsts18().findOne({ key: "559200000" }) as any)?.status === "not_on_whatsapp"
    && !outbox.Sally!.slice(sally18).some((x) => x.jid.startsWith("971559200000")), j(await firsts18().findOne({ key: "559200000" })));
  // Nina handed to Sam: never a second time
  await db.collection("leads").updateOne({ _id: nina }, { $set: { assignedTo: P("Sam") } });
  wa.forgetLeads();
  check("handed to Sam later: no second first reply", (await F.noteNewLeadFirstReplies(new Date(noon.getTime() + 2 * 60_000))).noted === 0);
  await db.collection("leads").updateOne({ _id: nina }, { $set: { assignedTo: P("Sally") } });
  wa.forgetLeads();
  const fuNina = await run(work(noon.getTime() + 5 * H));
  check("she stays quiet: no follow-up counts from that first reply", (await db.collection("whatsapp_messages").countDocuments({ owner: P("Sally"), key: "559200001", "auto.kind": "followup" })) === 0, j(fuNina));
  const card18 = await call("GET", `/whatsapp/lead/${nina}`, "Sally");
  check("…her lead card says why", card18.body.data?.followup?.state === "cold", j(card18.body.data?.followup));
  // At night: waits for 09:00
  await newLead("Night Nora", "+971 55 920 0011", "Sally", new Date(night.getTime() - 60_000));
  await F.noteNewLeadFirstReplies(night);
  const nora = await firsts18().findOne({ key: "559200011" }) as any;
  check("a lead at 23:00: noted for 09:00", nora?.status === "waiting" && new Date(nora.at).getTime() === nine.getTime(), j(nora));
  await F.runFirstReplies(new Date(night.getTime() + 61_000), () => 0);
  check("…nothing in the night", (await firsts18().findOne({ key: "559200011" }) as any)?.status === "waiting");
  await F.runFirstReplies(new Date(nine.getTime() + 61_000), () => 0);
  check("…sent just after 09:00", (await firsts18().findOne({ key: "559200011" }) as any)?.status === "sent");
  // Switched off: one waiting is let go
  await newLead("Late Lou", "+971 55 920 0012", "Sally", new Date(noon.getTime() + 3 * 60_000));
  await F.noteNewLeadFirstReplies(new Date(noon.getTime() + 4 * 60_000));
  r = await call("PUT", `/whatsapp/followups/team/${titans}`, "Root", { enabled: true, dailyLimit: 60, steps, firstReply: { enabled: true, items: fr18.items, toNewLeads: false } });
  check("switched off", r.body.data?.firstReply?.toNewLeads === false && !r.body.data.firstReply.toNewLeadsAt, j(r.body.data?.firstReply));
  await F.runFirstReplies(new Date(noon.getTime() + 6 * 60_000), () => 0);
  check("…the one waiting is not sent", (await firsts18().findOne({ key: "559200012" }) as any)?.status === "off", j(await firsts18().findOne({ key: "559200012" })));
  check("…and no new ones are noted", (await F.noteNewLeadFirstReplies(new Date(noon.getTime() + 7 * 60_000))).noted === 0);
} finally {
  server.close();
  await mongoose.disconnect();
  fs.rmSync(MEDIA, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
