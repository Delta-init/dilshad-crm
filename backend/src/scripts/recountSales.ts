/**
 * Named sales counted again at the plan kept in Root now — and, when asked, given to another person first (the user,
 * 2026-12-03: November sales of a course counted while its row in the plan was still 0 show no commission, as every
 * counted sale keeps the amounts of the day it was counted; "prepare it, and Shan's change to abshar also").
 *
 * Each sale is named by its invoice number, in one month (invoice numbers repeat across finance's organizations and
 * years; one that names two sales of the month is listed and left).
 *
 *   - Counted again: a counted sale is asked of Root afresh — who earns what at the plan kept there now — and gets
 *     Root's lines and amounts (the rupee amounts with them, and the mentor's fee where its close named a meeting); a
 *     held sale the amounts it will settle at. Its fee, payments, steps and when it was counted stay as they are. A
 *     sale Root would now hold is listed and left as it is.
 *   - --closer <login email>: the sale is that person's first — the commission record's closer, the enrolment's and
 *     the lead's holder (a line in the lead's activity says it was moved by hand) — then counted again as theirs. A
 *     sale still on its way to finance's approval only changes hands. The sale's team stays as it is.
 *
 * A month finance has approved or paid already keeps what was approved: its CRM commission page shows the person as
 * changed. Only with COMMISSION_FROM_ROOT on. Reads and prints only, unless --write; --write saves what was there to an
 * undo file first (--undo <file> puts it back). Run it from the API folder on the server:
 *
 *   bun src/scripts/recountSales.ts --month 2026-11 --invoices IN-00001,IN-00002
 *   bun src/scripts/recountSales.ts --month 2026-11 --invoices IN-00003 --closer somebody@example.com --write
 *   bun src/scripts/recountSales.ts --undo <file>
 */
import "dotenv/config";
import mongoose from "mongoose";
import { readFileSync, writeFileSync } from "node:fs";
import { fromRoot, rootResolve } from "../services/rootCommission.js";

const { EJSON } = mongoose.mongo.BSON;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const idOf = (v: unknown) => (v ? String((v as { _id?: unknown })._id ?? v) : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
const r2 = (n: number) => Math.round(n * 100) / 100;
const ROLE: Record<string, string> = { sales: "Sales", tl: "TL", sm: "SM" };

type Line = { role: string; user: unknown; userName: string; amount: number; amountInr?: number; note?: string };
const sameLines = (a: Line[], b: Line[]) => {
  const key = (l: Line[]) => JSON.stringify(l.map((x) => [x.role, idOf(x.user), num(x.amount), num(x.amountInr), x.note ?? ""]));
  return key(a) === key(b);
};
const money = (l: { amount?: number; amountInr?: number } | undefined) => `AED ${num(l?.amount)}${num(l?.amountInr) ? ` + INR ${num(l?.amountInr)}` : ""}`;

/* eslint-disable @typescript-eslint/no-explicit-any */
type Change = { sale: any; set: Record<string, unknown>; student?: { _id: unknown; assignedTo: unknown }; lead?: { _id: unknown; assignedTo: unknown }; to?: mongoose.Types.ObjectId; note?: string };

export async function recountSales(o: { month: string; invoices: string[]; closer?: string; write: boolean; undoFile?: string }): Promise<{ lines: string[]; count: number; undoFile?: string }> {
  if (!fromRoot()) throw new Error("COMMISSION_FROM_ROOT is off here: this CRM counts with its own plan, and the plan is kept in Root. Nothing was read.");
  if (!MONTH.test(o.month)) throw new Error(`--month is YYYY-MM, not "${o.month}"`);
  const invoices = [...new Set(o.invoices.map((s) => s.trim()).filter(Boolean))];
  if (!invoices.length) throw new Error("Name the sales: --invoices IN-00001,IN-00002");
  const db = mongoose.connection.db!;
  const sales = db.collection("commissionsales"), students = db.collection("students"), leads = db.collection("leads"), users = db.collection("users");

  let to: { _id: mongoose.Types.ObjectId; name: string } | null = null;
  if (o.closer?.trim()) {
    const email = o.closer.trim().toLowerCase();
    const u = await users.findOne({ email }, { projection: { name: 1, status: 1 } });
    if (!u) throw new Error(`No user with the email ${email}. Nothing was changed.`);
    if (u.status !== "active") throw new Error(`${u.name} is not active. Nothing was changed.`);
    to = { _id: u._id as mongoose.Types.ObjectId, name: String(u.name ?? "") };
  }

  const out: string[] = [`${o.month} · ${invoices.length} invoice${invoices.length === 1 ? "" : "s"} named${to ? ` · to be ${to.name}'s` : ""}`, ""];
  const changes: Change[] = [];
  const moved = new Map<string, { aed: number; inr: number }>();
  const add = (name: string, aed: number, inr: number) => { const m = moved.get(name) ?? { aed: 0, inr: 0 }; moved.set(name, { aed: r2(m.aed + aed), inr: r2(m.inr + inr) }); };
  let unchanged = 0, left = 0;

  for (const inv of invoices) {
    const found: any[] = await sales.find({ month: o.month, invoiceNumber: inv }).toArray();
    if (!found.length) { out.push(`${inv}: no sale of ${o.month} has this invoice — left`); left++; continue; }
    if (found.length > 1) { out.push(`${inv}: ${found.length} sales of ${o.month} have this invoice — left as they are`); left++; continue; }
    const s = found[0];
    const head = `${inv} · ${s.studentName || "—"} · ${s.courseName || "no course"} · ${s.closerName || "no closer"}`;
    if (s.oldBooks) { out.push(`${head}: from finance's old books — left as it is`); left++; continue; }
    if (s.state === "reversed" || s.state === "excluded") { out.push(`${head}: ${s.state} — left as it is`); left++; continue; }

    const moving = !!to && idOf(s.closer) !== String(to._id);
    const closer = to ? String(to._id) : idOf(s.closer);
    const hands: Pick<Change, "student" | "lead" | "to" | "note"> = {};
    const set: Record<string, unknown> = {};
    if (moving) {
      set.closer = to!._id; set.closerName = to!.name;
      const st = await students.findOne({ _id: s.student }, { projection: { assignedTo: 1, leadId: 1 } });
      if (st) {
        hands.student = { _id: st._id, assignedTo: st.assignedTo ?? null };
        const lead = st.leadId ? await leads.findOne({ _id: st.leadId }, { projection: { assignedTo: 1 } }) : null;
        if (lead) hands.lead = { _id: lead._id, assignedTo: lead.assignedTo ?? null };
      }
      hands.to = to!._id;
      hands.note = `Moved from ${s.closerName || "nobody"} to ${to!.name} by hand — the close is counted for ${to!.name}`.slice(0, 500);
    }
    const handsText = moving ? `${s.closerName || "nobody"} → ${to!.name}${hands.student ? "" : " (no enrolment found: the commission record only)"}` : "";

    if (s.state === "progress") {
      // Not counted yet: it only changes hands; it is counted at the plan of the day finance approves it.
      if (!moving) { out.push(`${head}: not counted yet (${s.reason || "on its way"}) — nothing to count again`); left++; continue; }
      out.push(`${head}: ${handsText} — not counted yet, so only whose it is`);
      changes.push({ sale: s, set, ...hands });
      continue;
    }
    if (!s.course) { out.push(`${head}: no course on the sale — left as it is`); left++; continue; }

    const meeting = s.meeting?.mentorEmail ? { mentorEmail: String(s.meeting.mentorEmail), mentorName: s.meeting.mentorName, meetingId: s.meeting.meetingId, at: s.meeting.at ? new Date(s.meeting.at).toISOString() : undefined } : null;
    const r = await rootResolve({ closer, team: idOf(s.team), course: idOf(s.course), meeting });
    if (s.state === "waiting") {
      // Held: who earns it is decided once it settles; only the amounts it settles at (and whose it is) move.
      const same = JSON.stringify(s.plan ?? {}) === JSON.stringify(r.plan);
      if (same && !moving) { unchanged++; continue; }
      out.push(`${head} (held: ${s.reason || "waiting"}): ${[handsText, same ? "" : "the amounts it settles at follow the plan now"].filter(Boolean).join(" · ")}`);
      changes.push({ sale: s, set: { ...set, plan: r.plan }, ...hands });
      continue;
    }
    if (r.state !== "counted") { out.push(`${head}: Root would hold it now${moving ? ` as ${to!.name}'s` : ""} (${r.reason}) — left as it is`); left++; continue; }
    const was: Line[] = s.lines ?? [];
    if (!moving && sameLines(was, r.lines as Line[]) && JSON.stringify(s.plan ?? {}) === JSON.stringify(r.plan)) { unchanged++; continue; }
    const diff = (r.lines as Line[]).map((l) => {
      const before = was.find((x) => x.role === l.role && idOf(x.user) === idOf(l.user));
      add(l.userName, num(l.amount) - num(before?.amount), num(l.amountInr) - num(before?.amountInr));
      return `${ROLE[l.role] ?? l.role} ${l.userName} ${money(before)} → ${money(l)}`;
    });
    for (const x of was) {
      if (!(r.lines as Line[]).some((l) => l.role === x.role && idOf(l.user) === idOf(x.user))) {
        diff.push(`${ROLE[x.role] ?? x.role} ${x.userName} ${money(x)} → gone`);
        add(x.userName, -num(x.amount), -num(x.amountInr));
      }
    }
    out.push(`${head}: ${[handsText, ...diff].filter(Boolean).join(" · ")}${(s.owedShare ?? 0) > 0 ? " — the client still owes" : ""}`);
    changes.push({ sale: s, set: { ...set, lines: r.lines, plan: r.plan, team: r.team ?? s.team, teamName: r.teamName || s.teamName, ...(meeting ? { mentor: r.mentor ?? null } : {}) }, ...hands });
  }

  const count = changes.length;
  out.push("");
  out.push(`${count} sale${count === 1 ? "" : "s"} to change, ${unchanged} already at Root's plan${left ? `, ${left} left as they are` : ""}`);
  const people = [...moved].filter(([, v]) => v.aed !== 0 || v.inr !== 0);
  if (people.length) {
    out.push("What each person's plan amounts move by (paid in rupees, the rupee amount is what is earned):");
    for (const [name, v] of people) out.push(`  ${name}: AED ${v.aed >= 0 ? "+" : ""}${v.aed}${v.inr ? `, INR ${v.inr >= 0 ? "+" : ""}${v.inr}` : ""}`);
  }
  if (count) out.push("A month finance has approved or paid already keeps what was approved; its CRM commission page shows the person as changed.");
  if (!o.write || !count) return { lines: out, count };

  const logAt = new Date();
  const undoFile = o.undoFile ?? `recount-sales-undo-${o.month}-${logAt.toISOString().replace(/[:.]/g, "-")}.json`;
  writeFileSync(undoFile, EJSON.stringify({ logAt, changes: changes.map((c) => ({ sale: c.sale, student: c.student ?? null, lead: c.lead ?? null })) }, undefined, 2, { relaxed: false }));
  if ((EJSON.parse(readFileSync(undoFile, "utf8")) as any)?.changes?.length !== count) throw new Error(`The undo file ${undoFile} didn't read back — nothing changed`);
  for (const c of changes) {
    await sales.updateOne({ _id: c.sale._id }, { $set: c.set });
    if (c.student && c.to) await students.updateOne({ _id: c.student._id as never }, { $set: { assignedTo: c.to } });
    if (c.lead && c.to) {
      await leads.updateOne({ _id: c.lead._id as never }, {
        $set: { assignedTo: c.to },
        $push: { activityLogs: { action: "lead_transferred", description: c.note, createdAt: logAt } } as never,
      });
    }
  }
  return { lines: [...out, "", "written"], count, undoFile };
}

/** Puts the sales, and whose their enrolments and leads are, back as they were saved. */
export async function undoRecountSales(file: string): Promise<number> {
  const db = mongoose.connection.db!;
  const saved = EJSON.parse(readFileSync(file, "utf8")) as { logAt: Date; changes: Array<{ sale: any; student: any; lead: any }> };
  for (const c of saved.changes) {
    await db.collection("commissionsales").replaceOne({ _id: c.sale._id }, c.sale);
    if (c.student) await db.collection("students").updateOne({ _id: c.student._id }, { $set: { assignedTo: c.student.assignedTo } });
    if (c.lead) {
      await db.collection("leads").updateOne({ _id: c.lead._id }, {
        $set: { assignedTo: c.lead.assignedTo },
        $pull: { activityLogs: { action: "lead_transferred", createdAt: saved.logAt } } as never,
      });
    }
  }
  return saved.changes.length;
}

if (import.meta.main) {
  const argv = process.argv;
  const arg = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? String(argv[i + 1] ?? "") : ""; };
  await mongoose.connect(process.env.MONGODB_URI!, { authSource: "admin" });
  try {
    if (arg("--undo")) console.log(`Put back ${await undoRecountSales(arg("--undo"))} sales from ${arg("--undo")}.`);
    else {
      const write = argv.includes("--write");
      const r = await recountSales({ month: arg("--month"), invoices: arg("--invoices").split(","), closer: arg("--closer"), write });
      for (const l of r.lines) console.log(l);
      if (r.undoFile) console.log(`\nUndo file: ${r.undoFile}`);
      if (!write && r.count) console.log("\nNothing written. To change them: the same command with --write.");
    }
  } catch (e) { console.error((e as Error).message); process.exitCode = 1; }
  await mongoose.disconnect();
}
