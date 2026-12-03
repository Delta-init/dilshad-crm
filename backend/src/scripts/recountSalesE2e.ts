/**
 * src/scripts/recountSales.ts against a scratch database and a stand-in Root (2026-12-03): the dry run lists what each
 * named sale would earn at Root's plan now and writes nothing; --write changes those and nothing else — a sale not
 * named, another month's with the same invoice, an invoice two sales share and one Root would hold are left; with
 * --closer the sale, its enrolment and its lead change hands first, a sale not counted yet only changes hands; a second
 * run finds nothing; the undo file puts everything back. Refused with COMMISSION_FROM_ROOT off or an unknown person.
 *
 *   MONGODB_URI=mongodb://127.0.0.1:<port>/crm-recount-sales-e2e bun --no-env-file src/scripts/recountSalesE2e.ts
 */
import http from "node:http";
import mongoose from "mongoose";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const uri = process.env.MONGODB_URI ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\//.test(uri) || !/e2e/i.test(uri)) { console.error("Refusing: MONGODB_URI must be a scratch e2e database on 127.0.0.1"); process.exit(1); }
const { recountSales, undoRecountSales } = await import("./recountSales.js");
const { forgetRootPlan } = await import("../services/rootCommission.js");
let pass = 0, fail = 0;
const check = (label: string, ok: boolean, detail = "") => { if (ok) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${label}`); } else { fail++; console.log(`  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`); } };
const fails = async (p: Promise<unknown>) => { try { await p; return null; } catch (e) { return e as Error; } };
const j = (v: unknown) => (JSON.stringify(v) ?? "undefined").slice(0, 500);

await mongoose.connect(uri);
await mongoose.connection.db!.dropDatabase();
const db = mongoose.connection.db!;
const sales = db.collection("commissionsales"), students = db.collection("students"), leads = db.collection("leads");
const id = () => new mongoose.Types.ObjectId();
const team = id(), course = id();
const ann = id(), ben = id(), lea = id(), sam = id(), gone = id(), off = id();
const who: Record<string, string> = { [String(ann)]: "Ann", [String(ben)]: "Ben", [String(lea)]: "Lea", [String(sam)]: "Sam", [String(gone)]: "Gone", [String(off)]: "Off" };
await db.collection("users").insertMany([
  { _id: ann, name: "Ann", email: "ann@e2e.test", status: "active" }, { _id: ben, name: "Ben", email: "ben@e2e.test", status: "active" },
  { _id: off, name: "Off", email: "off@e2e.test", status: "inactive" },
]);

/* A stand-in Root: the course pays 5 / 0 / 2 in AED and 75 / 0 / 0 in rupees now; a sale closed by "Gone" is held. */
const SECRET = "recount-sales-e2e-secret";
const rootApi = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const send = (code: number, data: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify({ success: code === 200, data })); };
    if (req.headers["x-org-secret"] !== SECRET) return send(401, null);
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === "/api/v1/service/commission/plan") return send(200, { portal: "remote", tlRule: "always", tlSlab: false, tlPaidOnOwnClose: true, salesManager: { id: String(sam), name: "Sam" }, excluded: [], courses: [], month: "2026-11", slabsFrom: "", slabs: { sales: [], tl: [], sm: [] } });
    if (path !== "/api/v1/service/commission/resolve") return send(404, null);
    const b = JSON.parse(raw || "{}");
    const plan = { sales: 5, tl: 0, sm: 2, creditUsd: 0, salesInr: 75, tlInr: 0, smInr: 0 };
    if (b.closer === String(gone)) return send(200, { state: "waiting", reason: "The team has no leader", team: b.team, teamName: "Team", lines: [], plan });
    const l = (role: string, user: mongoose.Types.ObjectId, amount: number, amountInr = 0) => ({ role, user: String(user), userName: who[String(user)], amount, ...(amountInr ? { amountInr } : {}) });
    send(200, { state: "counted", reason: "", team: b.team, teamName: "Team", plan, lines: [l("sales", new mongoose.Types.ObjectId(b.closer), 5, 75), l("tl", lea, 0), l("sm", sam, 2)] });
  });
});
await new Promise<void>((ok) => rootApi.listen(0, "127.0.0.1", ok));
const ROOT_URL = `http://127.0.0.1:${(rootApi.address() as { port: number }).port}`;

const line = (role: string, user: mongoose.Types.ObjectId, amount: number) => ({ role, user, userName: who[String(user)], amount });
const make = async (o: { inv: string; closer: mongoose.Types.ObjectId; month?: string; state?: string; zero?: boolean }) => {
  const lead = id(), student = id(), _id = id();
  await leads.insertOne({ _id: lead, name: `Lead ${o.inv}`, assignedTo: o.closer, activityLogs: [] });
  await students.insertOne({ _id: student, leadId: lead, assignedTo: o.closer });
  const state = o.state ?? "counted";
  await sales.insertOne({
    _id, student, studentName: `Student ${o.inv}`, invoiceNumber: o.inv, course, courseName: "Course", closer: o.closer, closerName: who[String(o.closer)], team, teamName: "Team",
    saleDate: new Date("2026-11-03T08:00:00Z"), month: o.month ?? "2026-11", state, reason: state === "progress" ? "Next step: Finance approved" : "", fee: 99, paidShare: 1, owedShare: 0,
    collections: [{ paidAt: new Date("2026-11-03T08:00:00Z"), share: 1 }], countedAt: new Date("2026-11-03T09:00:00Z"),
    plan: o.zero === false ? { sales: 5, tl: 0, sm: 2, creditUsd: 0, salesInr: 75, tlInr: 0, smInr: 0 } : { sales: 0, tl: 0, sm: 0, creditUsd: 0 },
    lines: state !== "counted" ? [] : o.zero === false ? [{ ...line("sales", o.closer, 5), amountInr: 75 }, line("tl", lea, 0), line("sm", sam, 2)] : [line("sales", o.closer, 0), line("tl", lea, 0), line("sm", sam, 0)],
  });
  return { _id, student, lead };
};
const a1 = await make({ inv: "IN-1", closer: ann });                       // counted at zero
const a2 = await make({ inv: "IN-2", closer: ann });                       // counted at zero, not named
const a3 = await make({ inv: "IN-3", closer: ann, zero: false });          // already at Root's plan
const b1 = await make({ inv: "IN-4", closer: ben });                       // Ben's, counted at zero — to be Ann's
const b2 = await make({ inv: "IN-5", closer: ben, state: "progress" });    // Ben's, not counted yet — to be Ann's
const g1 = await make({ inv: "IN-6", closer: gone });                      // Root would hold it
const old = await make({ inv: "IN-1", closer: ann, month: "2026-10" });    // the same invoice, another month
await make({ inv: "IN-7", closer: ann }); await make({ inv: "IN-7", closer: ben });   // one invoice, two sales
const sale = (x: { _id: mongoose.Types.ObjectId }) => sales.findOne({ _id: x._id }) as Promise<any>;
const snap = async () => j([await sales.find({}).sort({ _id: 1 }).toArray(), await students.find({}).sort({ _id: 1 }).toArray(), await leads.find({}).sort({ _id: 1 }).toArray()].map((x) => JSON.stringify(x)).join("|").length);
const before = JSON.stringify([await sales.find({}).sort({ _id: 1 }).toArray(), await students.find({}).sort({ _id: 1 }).toArray(), await leads.find({}).sort({ _id: 1 }).toArray()]);
const all = async () => JSON.stringify([await sales.find({}).sort({ _id: 1 }).toArray(), await students.find({}).sort({ _id: 1 }).toArray(), await leads.find({}).sort({ _id: 1 }).toArray()]);
void snap;

console.log("\nCase 4 — refusals");
let err = await fails(recountSales({ month: "2026-11", invoices: ["IN-1"], write: true }));
check("COMMISSION_FROM_ROOT off: refused, nothing read", !!err && /COMMISSION_FROM_ROOT is off/.test(err.message), err?.message);
Object.assign(process.env, { COMMISSION_FROM_ROOT: "on", ROOT_ERP_API_URL: ROOT_URL, ROOT_ORG_SECRET: SECRET });
forgetRootPlan();
err = await fails(recountSales({ month: "2026-13", invoices: ["IN-1"], write: true }));
check("a bad month: refused", !!err && /--month is YYYY-MM/.test(err.message), err?.message);
err = await fails(recountSales({ month: "2026-11", invoices: [""], write: true }));
check("no invoices named: refused", !!err && /Name the sales/.test(err.message), err?.message);
err = await fails(recountSales({ month: "2026-11", invoices: ["IN-4"], closer: "nobody@e2e.test", write: true }));
check("an unknown person: refused", !!err && /No user with the email/.test(err.message), err?.message);
err = await fails(recountSales({ month: "2026-11", invoices: ["IN-4"], closer: "off@e2e.test", write: true }));
check("someone not active: refused", !!err && /is not active/.test(err.message), err?.message);
check("…and nothing changed by any of them", (await all()) === before);

console.log("\nCase 1 — counted again at Root's plan");
const dir = mkdtempSync(join(tmpdir(), "recount-sales-e2e-"));
let r = await recountSales({ month: "2026-11", invoices: ["IN-1", "IN-3", "IN-6", "IN-7", "IN-9"], write: false });
check("the dry run: one to change, one already there, three left — and nothing written", r.count === 1 && /1 sale to change, 1 already at Root's plan, 3 left/.test(r.lines.join("\n")) && (await all()) === before, r.lines.join(" | "));
check("…it says what moves: Ann AED +5 and INR +75, Sam AED +2", /Ann: AED \+5, INR \+75/.test(r.lines.join("\n")) && /Sam: AED \+2/.test(r.lines.join("\n")), r.lines.join(" | "));
check("…and why the others are left: held by Root, two sales on one invoice, no such invoice", /IN-6 .*Root would hold it now/.test(r.lines.join("\n")) && /IN-7: 2 sales/.test(r.lines.join("\n")) && /IN-9: no sale/.test(r.lines.join("\n")), r.lines.join(" | "));
const undo1 = join(dir, "undo1.json");
r = await recountSales({ month: "2026-11", invoices: ["IN-1", "IN-3", "IN-6", "IN-7", "IN-9"], write: true, undoFile: undo1 });
let s1 = await sale(a1);
check("--write: IN-1 has Root's lines and plan — sales 5 + INR 75, SM 2", r.count === 1 && s1.lines[0].amount === 5 && s1.lines[0].amountInr === 75 && s1.lines[2].amount === 2 && s1.plan.sales === 5 && s1.plan.salesInr === 75, j(s1.lines));
check("…when it was counted, its fee and payments stay", s1.countedAt.toISOString() === "2026-11-03T09:00:00.000Z" && s1.fee === 99 && s1.collections.length === 1 && String(s1.closer) === String(ann));
check("…the one not named, the other month's IN-1 and the held one are as they were", (await sale(a2)).lines[0].amount === 0 && (await sale(old)).lines[0].amount === 0 && (await sale(g1)).lines[0].amount === 0 && (await sale(a3)).lines[0].amount === 5);
r = await recountSales({ month: "2026-11", invoices: ["IN-1"], write: true });
check("a second run finds nothing to change", r.count === 0 && /already at Root's plan/.test(r.lines.join("\n")), r.lines.join(" | "));

console.log("\nCase 2 — given to another person, then counted");
const mid = await all();
r = await recountSales({ month: "2026-11", invoices: ["IN-4", "IN-5", "IN-3"], closer: "ANN@e2e.test", write: false });
check("the dry run: two change hands, Ann's own is left alone — nothing written", r.count === 2 && /Ben → Ann/.test(r.lines.join("\n")) && /not counted yet, so only whose it is/.test(r.lines.join("\n")) && (await all()) === mid, r.lines.join(" | "));
const undo2 = join(dir, "undo2.json");
r = await recountSales({ month: "2026-11", invoices: ["IN-4", "IN-5", "IN-3"], closer: "ann@e2e.test", write: true, undoFile: undo2 });
const s4 = await sale(b1), s5 = await sale(b2);
check("--write: the counted one is Ann's and earns at Root's plan — her line 5 + INR 75, none left for Ben", String(s4.closer) === String(ann) && s4.closerName === "Ann" && String(s4.lines[0].user) === String(ann) && s4.lines[0].amount === 5 && s4.lines[0].amountInr === 75 && !s4.lines.some((l: any) => String(l.user) === String(ben)), j(s4.lines));
check("…its enrolment and lead are hers, with a line in the lead's activity", String((await students.findOne({ _id: b1.student }))?.assignedTo) === String(ann) && String((await leads.findOne({ _id: b1.lead }))?.assignedTo) === String(ann)
  && /Moved from Ben to Ann by hand/.test(String((await leads.findOne({ _id: b1.lead }))?.activityLogs?.[0]?.description)));
check("…the one not counted yet only changes hands: still on its way, no lines", String(s5.closer) === String(ann) && s5.state === "progress" && s5.lines.length === 0 && String((await students.findOne({ _id: b2.student }))?.assignedTo) === String(ann), j(s5));

console.log("\nCase 3 — undo");
check("the second undo file puts the two back: Ben's again, the lead's activity line gone", (await undoRecountSales(undo2)) === 2 && (await all()) === mid);
check("the first puts IN-1 back: everything as it started", (await undoRecountSales(undo1)) === 1 && (await all()) === before);

rootApi.close();
await mongoose.disconnect();
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
