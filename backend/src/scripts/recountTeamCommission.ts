/**
 * A team's sales of a month counted again at the plan kept in Root now. Brought over from the Sales CRM (where it was
 * written for Team Legacy, 2026-11-03) when Remote CRM's teams could have plans of their own too (the user, 2026-11-28:
 * "team plan also needed for Remote, same as Dubai") — a team's sales of the month counted before its plan was entered
 * keep the amounts of the day they were counted, as every counted sale does, until counted again here.
 *
 * Each of the month's counted or held sales of the team is asked of Root afresh: who earns what at the plan kept there
 * now — the team's own row for the course where it has one. A counted sale gets Root's lines and amounts; a held sale
 * the amounts it will be settled at. Nothing else about a sale changes: its fee, payments, steps, when it was counted.
 * A sale Root would now hold (its team lost its leader, say) is listed and left as it is.
 *
 * Only with COMMISSION_FROM_ROOT on: team plans are kept in Root. Reads and prints only, unless --write; --write saves
 * the sales as they were to an undo file first (--undo <file> puts them back). Run it from the API folder on the
 * server, after the team's plan is entered in Root:
 *
 *   bun src/scripts/recountTeamCommission.ts --team "<the team's name>"         # this month (UAE), nothing written
 *   bun src/scripts/recountTeamCommission.ts --team "<the team's name>" --month 2026-11 --write
 *   bun src/scripts/recountTeamCommission.ts --undo <file>
 */
import "dotenv/config";
import mongoose from "mongoose";
import { readFileSync, writeFileSync } from "node:fs";
import { fromRoot, rootResolve } from "../services/rootCommission.js";

const { EJSON } = mongoose.mongo.BSON;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
/** This month in UAE time, YYYY-MM. */
const thisMonth = () => new Date(Date.now() + 4 * 60 * 60_000).toISOString().slice(0, 7);
const idOf = (v: unknown) => (v ? String((v as { _id?: unknown })._id ?? v) : "");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const r2 = (n: number) => Math.round(n * 100) / 100;

type Line = { role: string; user: unknown; userName: string; amount: number; note?: string };
type Amounts = { sales: number; tl: number; sm: number; creditUsd?: number };
const ROLE: Record<string, string> = { sales: "Sales", tl: "TL", sm: "SM" };
const sameLines = (a: Line[], b: Line[]) =>
  JSON.stringify(a.map((l) => [l.role, idOf(l.user), Number(l.amount) || 0, l.note ?? ""])) === JSON.stringify(b.map((l) => [l.role, idOf(l.user), Number(l.amount) || 0, l.note ?? ""]));
const samePlan = (a: Amounts | undefined, b: Amounts) =>
  (Number(a?.sales) || 0) === b.sales && (Number(a?.tl) || 0) === b.tl && (Number(a?.sm) || 0) === b.sm && (Number(a?.creditUsd) || 0) === (b.creditUsd ?? 0);
const planText = (p: Amounts | undefined) => `${Number(p?.sales) || 0} / ${Number(p?.tl) || 0} / ${Number(p?.sm) || 0}`;

/** The team by its name (any case) or its id — exactly one. */
async function teamOf(team: string): Promise<{ _id: mongoose.Types.ObjectId; name: string }> {
  const teams = mongoose.connection.db!.collection("teams");
  const t = team.trim();
  if (!t) throw new Error("Name the team: --team \"Team Legacy\"");
  const found = mongoose.Types.ObjectId.isValid(t)
    ? await teams.find({ _id: new mongoose.Types.ObjectId(t) }).project({ name: 1 }).toArray()
    : await teams.find({ name: { $regex: `^\\s*${escape(t)}\\s*$`, $options: "i" } }).project({ name: 1 }).toArray();
  if (!found.length) throw new Error(`No team is called "${t}"`);
  if (found.length > 1) throw new Error(`${found.length} teams are called "${t}" — give one's id instead: ${found.map((x) => String(x._id)).join(", ")}`);
  return { _id: found[0]!._id as mongoose.Types.ObjectId, name: String(found[0]!.name ?? "") };
}

export async function recountTeam(o: { team: string; month?: string; write: boolean; undoFile?: string }): Promise<{ lines: string[]; count: number; undoFile?: string }> {
  if (!fromRoot()) throw new Error("COMMISSION_FROM_ROOT is off here: this CRM counts with its own plan, and team plans are kept in Root. Nothing was read.");
  const month = o.month?.trim() || thisMonth();
  if (!MONTH.test(month)) throw new Error(`--month is YYYY-MM, not "${month}"`);
  const team = await teamOf(o.team);
  const sales = mongoose.connection.db!.collection("commissionsales");
  const found: any[] = await sales.find({ month, team: team._id, state: { $in: ["counted", "waiting"] } }).sort({ saleDate: 1 }).toArray();

  const out: string[] = [`${team.name} · ${month} · ${found.length} counted or held sale${found.length === 1 ? "" : "s"}`, ""];
  const changes: Array<{ sale: any; set: Record<string, unknown> }> = [];
  const moved = new Map<string, number>();
  let unchanged = 0;
  for (const s of found) {
    const head = `${s.invoiceNumber || "no invoice"} · ${s.studentName || "—"} · ${s.courseName || "no course"} · ${s.closerName || "no closer"}`;
    if (!s.course) { out.push(`${head}: no course on the sale — left as it is`); continue; }
    const r = await rootResolve({ closer: idOf(s.closer), team: String(team._id), course: idOf(s.course) });
    if (s.state === "waiting") {
      // Held: who earns it is decided once it settles; only the amounts it settles at move.
      if (samePlan(s.plan, r.plan)) { unchanged++; continue; }
      out.push(`${head} (held: ${s.reason || "waiting"}): settles at ${planText(s.plan)} → ${planText(r.plan)}`);
      changes.push({ sale: s, set: { plan: r.plan } });
      continue;
    }
    if (r.state !== "counted") { out.push(`${head}: Root would hold it now (${r.reason}) — left as it is`); continue; }
    if (sameLines(s.lines ?? [], r.lines) && samePlan(s.plan, r.plan)) { unchanged++; continue; }
    const was: Line[] = s.lines ?? [];
    const diff = r.lines.map((l) => {
      const before = was.find((x) => x.role === l.role && idOf(x.user) === idOf(l.user));
      const from = Number(before?.amount) || 0;
      moved.set(l.userName, r2((moved.get(l.userName) ?? 0) + l.amount - from));
      return `${ROLE[l.role] ?? l.role} ${l.userName} ${from} → ${l.amount}`;
    });
    for (const x of was) {
      if (!r.lines.some((l) => l.role === x.role && idOf(l.user) === idOf(x.user))) {
        diff.push(`${ROLE[x.role] ?? x.role} ${x.userName} ${x.amount} → gone`);
        moved.set(x.userName, r2((moved.get(x.userName) ?? 0) - (Number(x.amount) || 0)));
      }
    }
    out.push(`${head}: ${diff.join(" · ")}${(s.owedShare ?? 0) > 0 ? " — earned once the client pays in full" : ""}`);
    changes.push({ sale: s, set: { lines: r.lines, plan: r.plan } });
  }

  const count = changes.length;
  if (count) out.push("");
  out.push(`${count} sale${count === 1 ? "" : "s"} to change, ${unchanged} already at Root's plan`);
  const people = [...moved].filter(([, v]) => v !== 0);
  if (people.length) out.push(`Commission moves: ${people.map(([n, v]) => `${n} ${v > 0 ? "+" : ""}${v.toLocaleString("en-US")}`).join(", ")} (AED)`);
  if (!count && !unchanged && !found.length) out.push(`No sales of ${team.name} in ${month}.`);
  else if (!count) out.push(`Nothing to change — if ${team.name}'s plan should differ, is it entered in Root yet?`);
  if (count) out.push("A month finance has approved already keeps the amount approved; its CRM commission page shows the person as changed.");
  if (!o.write || !count) return { lines: out, count };

  const undoFile = o.undoFile ?? `recount-team-commission-undo-${team.name.replace(/\W+/g, "-")}-${month}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  writeFileSync(undoFile, EJSON.stringify(changes.map((c) => c.sale), undefined, 2, { relaxed: false }));
  if ((EJSON.parse(readFileSync(undoFile, "utf8")) as any[])?.length !== count) throw new Error(`The undo file ${undoFile} didn't read back — nothing changed`);
  for (const c of changes) await sales.updateOne({ _id: c.sale._id }, { $set: c.set });
  return { lines: [...out, "", "written"], count, undoFile };
}

/** Puts the sales back as they were saved. */
export async function undoRecountTeam(file: string): Promise<number> {
  const saved: any[] = EJSON.parse(readFileSync(file, "utf8"));
  for (const s of saved) await mongoose.connection.db!.collection("commissionsales").replaceOne({ _id: s._id }, s);
  return saved.length;
}

if (import.meta.main) {
  const argv = process.argv;
  const arg = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? String(argv[i + 1] ?? "") : ""; };
  await mongoose.connect(process.env.MONGODB_URI!, { authSource: "admin" });
  try {
    if (arg("--undo")) console.log(`Put back ${await undoRecountTeam(arg("--undo"))} sales from ${arg("--undo")}.`);
    else {
      const write = argv.includes("--write");
      const r = await recountTeam({ team: arg("--team"), month: arg("--month"), write });
      for (const l of r.lines) console.log(l);
      if (r.undoFile) console.log(`\nUndo file: ${r.undoFile}`);
      if (!write && r.count) console.log("\nNothing written. To change them: the same command with --write.");
    }
  } catch (e) { console.error((e as Error).message); process.exitCode = 1; }
  await mongoose.disconnect();
}
