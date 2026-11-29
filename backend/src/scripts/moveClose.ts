/**
 * Gives one closed lead — the lead, its enrolment and its commission record — to another person (the user, 2026-11-29:
 * a lead was assigned to one person, moved on for inactivity to another who closed it, and the enrolment stayed with the
 * first; the boards then showed the money on one row and the closing on another).
 *
 *   - the lead: its holder becomes the new person, with a line in its activity saying it was moved by hand;
 *   - its enrolment(s): the same holder;
 *   - the commission record of each: its closer — refused once commission lines are decided, so nothing already earned
 *     changes hands here.
 * The lead's team is left as it is. Revenue and closings both follow the new holder from the next reading of the boards
 * (a board that lists only people in a team shows nothing for somebody in none).
 *
 * Reads and prints only, unless --apply; --apply saves what was there to an undo file first (--undo <file> puts it
 * back). Run it from the API folder on the server:
 *
 *   bun src/scripts/moveClose.ts --lead <lead id> --to <the new holder's login email> [--apply]
 *   bun src/scripts/moveClose.ts --undo <file>
 */
import "dotenv/config";
import mongoose from "mongoose";
import { readFileSync, writeFileSync } from "node:fs";

const { EJSON } = mongoose.mongo.BSON;
const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const say = (s: string) => console.log(s);

const uri = process.env.MONGODB_URI ?? "";
if (!uri) { console.error("MONGODB_URI is not set."); process.exit(1); }
await mongoose.connect(uri);
const db = mongoose.connection.db!;
const leads = db.collection("leads"), students = db.collection("students"), sales = db.collection("commissionsales"), users = db.collection("users");
const done = async (code: number) => { await mongoose.disconnect(); process.exit(code); };

const undoFile = arg("--undo");
if (undoFile) {
  const u = EJSON.parse(readFileSync(undoFile, "utf8")) as { lead: any; students: any[]; sales: any[]; logAt: Date };
  await leads.updateOne({ _id: u.lead._id }, { $set: { assignedTo: u.lead.assignedTo }, $pull: { activityLogs: { action: "lead_transferred", createdAt: u.logAt } } as never });
  for (const s of u.students) await students.updateOne({ _id: s._id }, { $set: { assignedTo: s.assignedTo } });
  for (const c of u.sales) await sales.updateOne({ _id: c._id }, { $set: { closer: c.closer, closerName: c.closerName } });
  say(`Put back: the lead, ${u.students.length} enrolment(s), ${u.sales.length} commission record(s).`);
  await done(0);
}

const leadId = arg("--lead") ?? "", toEmail = (arg("--to") ?? "").trim().toLowerCase(), apply = process.argv.includes("--apply");
if (!mongoose.Types.ObjectId.isValid(leadId) || !toEmail) { console.error("Usage: --lead <lead id> --to <login email> [--apply]"); await done(1); }

const lead = await leads.findOne({ _id: new mongoose.Types.ObjectId(leadId) }, { projection: { assignedTo: 1, status: 1, team: 1 } });
if (!lead) { console.error("No such lead."); await done(1); }
const to = await users.findOne({ email: toEmail }, { projection: { name: 1, status: 1 } });
if (!to) { console.error(`No user with the email ${toEmail}.`); await done(1); }
if (to!.status !== "active") { console.error(`${to!.name} is not active.`); await done(1); }
const nameOf = async (id: unknown) => (id ? String((await users.findOne({ _id: id as never }, { projection: { name: 1 } }))?.name ?? "somebody who is no user now") : "nobody");

const theirs = await students.find({ leadId: lead!._id }, { projection: { assignedTo: 1, enrollmentNumber: 1, status: 1 } }).toArray();
const records = await sales.find({ student: { $in: theirs.map((s) => s._id) } }, { projection: { closer: 1, closerName: 1, lines: 1, state: 1, invoiceNumber: 1 } }).toArray();
const from = await nameOf(lead!.assignedTo);

say(`Lead ${leadId} (${lead!.status}): ${from} → ${to!.name}${String(lead!.assignedTo) === String(to!._id) ? "  (already)" : ""}`);
for (const s of theirs) say(`  enrolment ${s.enrollmentNumber ?? s._id} (${s.status}): ${await nameOf(s.assignedTo)} → ${to!.name}${String(s.assignedTo) === String(to!._id) ? "  (already)" : ""}`);
for (const c of records) say(`  commission record ${c.invoiceNumber ?? c._id} (${c.state}): closer ${c.closerName || (await nameOf(c.closer))} → ${to!.name}${String(c.closer) === String(to!._id) ? "  (already)" : ""}`);
if (!theirs.length) say("  no enrolment on this lead");

const decided = records.filter((c) => Array.isArray(c.lines) && c.lines.length > 0 && String(c.closer) !== String(to!._id));
if (decided.length) {
  console.error(`Refusing: commission is already decided on ${decided.map((c) => c.invoiceNumber ?? c._id).join(", ")}. Nothing changed.`);
  await done(1);
}
if (!apply) { say("\nNothing changed. Add --apply to do it."); await done(0); }

const logAt = new Date();
const file = `moveClose-undo-${leadId}-${logAt.getTime()}.json`;
writeFileSync(file, EJSON.stringify({ lead: { _id: lead!._id, assignedTo: lead!.assignedTo ?? null }, students: theirs.map((s) => ({ _id: s._id, assignedTo: s.assignedTo ?? null })), sales: records.map((c) => ({ _id: c._id, closer: c.closer ?? null, closerName: c.closerName ?? "" })), logAt }, undefined, 1));

await leads.updateOne({ _id: lead!._id }, {
  $set: { assignedTo: to!._id },
  $push: { activityLogs: { action: "lead_transferred", description: `Moved from ${from} to ${to!.name} by hand — the close is counted for ${to!.name}`.slice(0, 500), createdAt: logAt } } as never,
});
await students.updateMany({ leadId: lead!._id }, { $set: { assignedTo: to!._id } });
await sales.updateMany({ _id: { $in: records.map((c) => c._id) } }, { $set: { closer: to!._id, closerName: to!.name } });
say(`\nDone. What was there is in ${file} (--undo ${file} puts it back).`);
await done(0);
