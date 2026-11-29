/**
 * src/scripts/recountTeamCommission.ts (Remote CRM, brought over from the Sales CRM 2026-11-28) against a scratch database and a stand-in Root: the dry run lists the team's
 * sales of the month whose lines or amounts Root's plan now changes, and what each person's commission moves by,
 * writing nothing; --write changes those and nothing else — another month, another team, a reversed sale, a sale
 * already at Root's plan and one Root would now hold are left; a held sale gets the amounts it settles at; a second run
 * finds nothing; the undo file puts the sales back exactly. Refused with COMMISSION_FROM_ROOT off, or for a team that
 * isn't there or isn't one.
 *
 *   MONGODB_URI=mongodb://127.0.0.1:<port>/crm-team-recount-e2e bun --no-env-file src/scripts/recountTeamCommissionE2e.ts
 */
import http from "node:http";
import mongoose from "mongoose";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const uri = process.env.MONGODB_URI ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\//.test(uri) || !/e2e/i.test(uri)) { console.error("Refusing: MONGODB_URI must be a scratch e2e database on 127.0.0.1"); process.exit(1); }
const { recountTeam, undoRecountTeam } = await import("./recountTeamCommission.js");
const { forgetRootPlan } = await import("../services/rootCommission.js");
let pass = 0, fail = 0;
const check = (label: string, ok: boolean, detail = "") => { if (ok) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${label}`); } else { fail++; console.log(`  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`); } };
const fails = async (p: Promise<unknown>) => { try { await p; return null; } catch (e) { return e as Error; } };

await mongoose.connect(uri);
await mongoose.connection.db!.dropDatabase();
const db = mongoose.connection.db!;
const sales = db.collection("commissionsales");
const id = () => new mongoose.Types.ObjectId();
const legacy = id(), titan = id(), twin1 = id(), twin2 = id();
await db.collection("teams").insertMany([
  { _id: legacy, name: "Team Legacy", status: "active" }, { _id: titan, name: "Team Titan", status: "active" },
  { _id: twin1, name: "Twins", status: "active" }, { _id: twin2, name: "twins", status: "inactive" },
]);
const ria = id(), lena = id(), abrar = id(), mo = id(), tom = id(), gone = id();
const mbt = id(), dwt = id();
const who: Record<string, string> = { [String(ria)]: "Ria", [String(lena)]: "Lena", [String(abrar)]: "Abrar", [String(mo)]: "Mo", [String(tom)]: "Tom", [String(gone)]: "Gone" };
const line = (role: string, user: mongoose.Types.ObjectId, amount: number) => ({ role, user, userName: who[String(user)], amount });

/* A stand-in Root: Team Legacy's own MBT 300 / 120 / 150; everything else at the portal's (MBT 230 / 85 / 100, DWT
   500 / 200 / 300). A sale closed by "Gone" is held now — its team, Root says, has no leader. */
const SECRET = "team-recount-e2e-secret";
const asked: any[] = [];
const rootApi = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const send = (code: number, data: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify({ success: code === 200, data })); };
    if (req.headers["x-org-secret"] !== SECRET) return send(401, null);
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === "/api/v1/service/commission/plan") {
      return send(200, { portal: "remote", tlRule: "always", tlSlab: false, tlPaidOnOwnClose: true, salesManager: { id: String(abrar), name: "Abrar" }, excluded: [], courses: [], month: "2026-11", slabsFrom: "", slabs: { sales: [], tl: [], sm: [] } });
    }
    if (path !== "/api/v1/service/commission/resolve") return send(404, null);
    const b = JSON.parse(raw || "{}");
    asked.push(b);
    const own = b.team === String(legacy) && b.course === String(mbt);
    const row = own ? { sales: 300, tl: 120, sm: 150, creditUsd: 500 } : b.course === String(dwt) ? { sales: 500, tl: 200, sm: 300, creditUsd: 1000 } : { sales: 230, tl: 85, sm: 100, creditUsd: 500 };
    const teamName = b.team === String(legacy) ? "Team Legacy" : "Team Titan";
    if (b.closer === String(gone)) return send(200, { state: "waiting", reason: "Team Legacy has no leader", team: b.team, teamName, lines: [], plan: row });
    const tl = b.team === String(legacy) ? lena : tom;
    const l = (role: string, user: mongoose.Types.ObjectId, amount: number) => ({ role, user: String(user), userName: who[String(user)], amount });
    send(200, { state: "counted", reason: "", team: b.team, teamName, plan: row, lines: [l("sales", new mongoose.Types.ObjectId(b.closer), row.sales), l("tl", tl, row.tl), l("sm", abrar, row.sm)] });
  });
});
await new Promise<void>((ok) => rootApi.listen(0, "127.0.0.1", ok));
const ROOT_URL = `http://127.0.0.1:${(rootApi.address() as { port: number }).port}`;

const at = new Date("2026-11-02T08:00:00Z");
const counted = (o: { n: number; closer: mongoose.Types.ObjectId; team: mongoose.Types.ObjectId; course: mongoose.Types.ObjectId; plan: number[]; month?: string; state?: string; extra?: object }) => {
  const [s, t, m] = o.plan;
  const tl = o.team.equals(legacy) ? lena : tom;
  return {
    _id: id(), student: id(), studentName: `Student ${o.n}`, invoiceNumber: `IN-0${o.n}`, course: o.course, courseName: o.course.equals(mbt) ? "MBT" : "DWT",
    closer: o.closer, closerName: who[String(o.closer)], team: o.team, teamName: o.team.equals(legacy) ? "Team Legacy" : "Team Titan",
    saleDate: at, month: o.month ?? "2026-11", state: o.state ?? "counted", fee: 2250, countedAt: at, stepsDoneAt: at,
    plan: { sales: s, tl: t, sm: m, creditUsd: o.course.equals(mbt) ? 500 : 1000 },
    lines: (o.state ?? "counted") === "counted" ? [line("sales", o.closer, s!), line("tl", tl, t!), line("sm", abrar, m!)] : [],
    ...o.extra,
  };
};
const s = {
  legacyMbt: counted({ n: 1, closer: ria, team: legacy, course: mbt, plan: [230, 85, 100] }),
  legacyDwt: counted({ n: 2, closer: ria, team: legacy, course: dwt, plan: [500, 200, 300] }),
  october: counted({ n: 3, closer: ria, team: legacy, course: mbt, plan: [230, 85, 100], month: "2026-10" }),
  titan: counted({ n: 4, closer: mo, team: titan, course: mbt, plan: [230, 85, 100] }),
  held: counted({ n: 5, closer: ria, team: legacy, course: mbt, plan: [230, 85, 100], state: "waiting", extra: { reason: "Team Legacy has 2 leaders — a team needs exactly one" } }),
  reversed: counted({ n: 6, closer: ria, team: legacy, course: mbt, plan: [230, 85, 100], state: "reversed" }),
  nowHeld: counted({ n: 7, closer: gone, team: legacy, course: mbt, plan: [230, 85, 100] }),
  owed: counted({ n: 8, closer: lena, team: legacy, course: mbt, plan: [230, 85, 100], extra: { owedShare: 0.5 } }),
};
await sales.insertMany(Object.values(s));
const all = async () => JSON.stringify(await sales.find().sort({ invoiceNumber: 1 }).toArray());
const before = await all();
const one = (doc: { _id: mongoose.Types.ObjectId }) => sales.findOne({ _id: doc._id });
const amounts = (doc: any) => (doc?.lines ?? []).map((l: any) => `${l.role}:${l.userName}:${l.amount}`).join(" ");

console.log("\nRefusals");
let err = await fails(recountTeam({ team: "Team Legacy", month: "2026-11", write: false }));
check("COMMISSION_FROM_ROOT off: refused, nothing read", !!err && /COMMISSION_FROM_ROOT is off/.test(err.message), err?.message);
Object.assign(process.env, { COMMISSION_FROM_ROOT: "on", ROOT_ERP_API_URL: ROOT_URL, ROOT_ORG_SECRET: SECRET });
forgetRootPlan();
err = await fails(recountTeam({ team: "Team Nobody", month: "2026-11", write: false }));
check("a team that isn't there: refused", !!err && /No team is called "Team Nobody"/.test(err.message), err?.message);
err = await fails(recountTeam({ team: "twins", month: "2026-11", write: false }));
check("two teams of that name (any case): refused, with their ids", !!err && /2 teams are called/.test(err.message) && err.message.includes(String(twin1)), err?.message);
err = await fails(recountTeam({ team: "", write: false }));
check("no team named: refused", !!err && /Name the team/.test(err.message), err?.message);
err = await fails(recountTeam({ team: "Team Legacy", month: "2026-13", write: false }));
check("a bad month: refused", !!err && /--month is YYYY-MM/.test(err.message), err?.message);

console.log("\nDry run");
let r = await recountTeam({ team: "team legacy", month: "2026-11", write: false });
const text = r.lines.join("\n");
check("finds the three to change: Legacy's MBT sale, its held one, the one still owing", r.count === 3, text);
check("…each line's move: Sales Ria 230 → 300 · TL Lena 85 → 120 · SM Abrar 100 → 150", text.includes("IN-01 · Student 1 · MBT · Ria: Sales Ria 230 → 300 · TL Lena 85 → 120 · SM Abrar 100 → 150"), text);
check("…the held sale settles at 230 / 85 / 100 → 300 / 120 / 150", /IN-05 .*held: Team Legacy has 2 leaders.*settles at 230 \/ 85 \/ 100 → 300 \/ 120 \/ 150/.test(text), text);
check("…the one still owing says it is earned once paid in full", /IN-08 .*— earned once the client pays in full/.test(text), text);
check("…Root would hold one now: listed, left", /IN-07 .*Root would hold it now \(Team Legacy has no leader\) — left as it is/.test(text), text);
check("…the DWT sale already at Root's plan: counted as unchanged", /3 sales to change, 1 already at Root's plan/.test(text), text);
check("…what each person's commission moves by — Lena +35 as TL on Ria's, +105 on her own (the held one not in it: nobody earns it yet)", text.includes("Commission moves: Ria +70, Lena +140, Abrar +100 (AED)"), text);
check("…October, Team Titan and the reversed sale not asked about", !asked.some((b) => b.closer === String(mo)) && asked.length === 5, String(asked.length));
check("…nothing written", (await all()) === before);

console.log("\n--write");
const dir = mkdtempSync(join(tmpdir(), "team-recount-e2e-"));
r = await recountTeam({ team: String(legacy), month: "2026-11", write: true, undoFile: join(dir, "undo.json") });
check("written, with an undo file", r.count === 3 && r.lines.at(-1) === "written" && !!r.undoFile, r.lines.join(" | "));
const mbtNow: any = await one(s.legacyMbt);
check("Legacy's MBT sale: 300 / Lena 120 / Abrar 150, its plan too", amounts(mbtNow) === "sales:Ria:300 tl:Lena:120 sm:Abrar:150" && mbtNow.plan.sales === 300 && mbtNow.plan.creditUsd === 500, amounts(mbtNow));
check("…its people still ids, not strings", mbtNow.lines.every((l: any) => l.user instanceof mongoose.Types.ObjectId));
check("…nothing else about it moved: fee, counted at, steps done", mbtNow.fee === 2250 && +mbtNow.countedAt === +at && +mbtNow.stepsDoneAt === +at && mbtNow.state === "counted");
const heldNow: any = await one(s.held);
check("the held sale: to settle at 300 / 120 / 150, still held, still no lines", heldNow.plan.sales === 300 && heldNow.plan.tl === 120 && heldNow.state === "waiting" && heldNow.lines.length === 0);
check("the one still owing: changed too", amounts(await one(s.owed)) === "sales:Lena:300 tl:Lena:120 sm:Abrar:150", amounts(await one(s.owed)));
const untouched = [s.legacyDwt, s.october, s.titan, s.reversed, s.nowHeld];
const now = await Promise.all(untouched.map((x) => one(x)));
check("left as they were: the DWT sale, October's, Team Titan's, the reversed one, the one Root would hold",
  now.every((d, i) => JSON.stringify(d) === JSON.stringify(untouched[i])), now.map((d) => amounts(d)).join(" | "));
r = await recountTeam({ team: "Team Legacy", month: "2026-11", write: true, undoFile: join(dir, "again.json") });
check("a second run finds nothing to change, writes nothing", r.count === 0 && !r.undoFile && /0 sales to change, 4 already at Root's plan/.test(r.lines.join("\n")), r.lines.join(" | "));

console.log("\n--undo");
check("puts the three back", (await undoRecountTeam(join(dir, "undo.json"))) === 3);
check("…exactly as they were", (await all()) === before);
r = await recountTeam({ team: "Team Legacy", month: "2026-10", write: false });
check("another month (October): its own sales only, the October one to change", r.count === 1 && r.lines.some((l) => l.startsWith("IN-03 ")), r.lines.join(" | "));

console.log(`\n${pass}/${pass + fail} checks passed`);
rootApi.close();
await mongoose.disconnect();
process.exit(fail ? 1 : 0);
