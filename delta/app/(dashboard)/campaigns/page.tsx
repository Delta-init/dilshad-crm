"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, FileImage, Megaphone, Pause, Pencil, Play, Plus, Search, Send, Upload, X } from "lucide-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, ErrorState, TableSkeleton } from "@/components/shared/ListStates";
import { Pager } from "@/components/shared/Pager";
import { listContainerVariants, listItemVariants, pageVariants } from "@/lib/animations";
import { useAuthStore } from "@/lib/store/authStore";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { errMsg, useUploadFollowupFile } from "@/hooks/useWhatsApp";
import {
  useCampaignAction, useCampaignOptions, useCampaignSendNow, useCampaignPreview, useCampaigns, useCampaignSends, useCampaignTest, useSaveCampaign,
  type Campaign, type CampaignCurrency, type CampaignSend, type CampaignInput, type CampaignMessage,
} from "@/hooks/useWhatsAppCampaigns";

/**
 * WhatsApp campaigns (the user, 2026-11-29: "send an offer message … 2 messages, 2 min delay, then the next 2 … AED
 * for Middle East numbers, INR for Indian ones … from one person's WhatsApp only, to that team's leads that are not
 * closed"). A Super Admin makes a campaign, sees who it would go to, sends a test to their own phone, and starts it;
 * it then goes two at a time, inside working hours, up to the day's limit. Nothing goes before Start.
 */

const CURRENCIES: { key: CampaignCurrency; label: string; who: string }[] = [
  { key: "AED", label: "AED message", who: "Gulf numbers (+971, +966, +974, +965, +968, +973)" },
  { key: "INR", label: "INR message", who: "Indian numbers (+91)" },
];
const EMPTY: CampaignInput = { name: "", sender: "", team: "", onlyChatted: true, dailyLimit: 80, messages: { AED: { text: "", file: null }, INR: { text: "", file: null } } };
const STATUS: Record<Campaign["status"], { label: string; cls: string }> = {
  draft: { label: "Draft", cls: "bg-muted text-muted-foreground" },
  running: { label: "Sending", cls: "bg-primary/10 text-primary" },
  paused: { label: "Paused", cls: "bg-amber-500/10 text-amber-600 dark:text-amber-400" },
  done: { label: "Finished", cls: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" },
};
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "");

export default function CampaignsPage() {
  const user = useAuthStore((st) => st.user);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const superAdmin = mounted && Boolean(user?.role?.isSystemRole && user.role.roleName === "Super Admin");
  const list = useCampaigns(superAdmin);
  const [editing, setEditing] = useState<Campaign | "new" | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  if (mounted && !superAdmin) {
    return <EmptyState icon={Megaphone} title="WhatsApp campaigns" text="Only a Super Admin runs WhatsApp campaigns."
      action={<Button asChild variant="outline"><Link href="/whatsapp">Back to WhatsApp</Link></Button>} />;
  }

  return (
    <motion.div variants={pageVariants} initial="hidden" animate="visible" className="space-y-5 pb-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10">
          <Megaphone className="h-5 w-5 text-primary" />
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-bold text-foreground">WhatsApp campaigns</h1>
          <p className="text-sm text-muted-foreground">One offer, from one person&apos;s WhatsApp, to one team&apos;s open leads — two messages, a wait of about two minutes, then the next two.</p>
        </div>
        <motion.div whileTap={{ scale: 0.97 }}>
          <Button onClick={() => setEditing("new")}><Plus className="mr-1.5 h-4 w-4" />New campaign</Button>
        </motion.div>
      </div>

      <div className="flex gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm text-foreground">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <p>
          WhatsApp can restrict or ban a personal number that sends offers in bulk. Sending slowly, a daily limit and writing only to people who already chat
          with the sender lower that risk — they do not remove it. A sent message cannot be taken back.
        </p>
      </div>

      {list.isLoading || !mounted ? <TableSkeleton rows={3} />
        : list.error ? <ErrorState onRetry={() => list.refetch()} />
        : !list.data?.length ? (
          <EmptyState icon={Megaphone} title="No campaigns yet" text="Make one, see who it would go to, test it on your own phone, then start it."
            action={<Button onClick={() => setEditing("new")}><Plus className="mr-1.5 h-4 w-4" />New campaign</Button>} />
        ) : (
          <motion.div variants={listContainerVariants} initial="hidden" animate="visible" className="space-y-3">
            {list.data.map((c) => (
              <CampaignCard key={c.id} c={c} open={open === c.id} onToggle={() => setOpen(open === c.id ? null : c.id)} onEdit={() => setEditing(c)} />
            ))}
          </motion.div>
        )}

      <AnimatePresence>
        {editing && <CampaignForm key={editing === "new" ? "new" : editing.id} campaign={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      </AnimatePresence>
    </motion.div>
  );
}

function CampaignCard({ c, open, onToggle, onEdit }: { c: Campaign; open: boolean; onToggle: () => void; onEdit: () => void }) {
  const act = useCampaignAction();
  const test = useCampaignTest();
  const [confirm, setConfirm] = useState(false);
  const [phone, setPhone] = useState("");
  const preview = useCampaignPreview(open && c.status === "draft" ? c.id : null);
  const p = c.progress;
  const total = p.waiting + p.sent + p.failed + p.skipped;
  const started = c.status !== "draft";
  const run = (action: "start" | "pause") => act.mutate({ id: c.id, action }, {
    onSuccess: () => toast.success(action === "start" ? "Sending — two at a time" : "Paused"),
    onError: (e) => toast.error(errMsg(e, "That did not work")),
  });

  return (
    <motion.div variants={listItemVariants} className="rounded-xl border border-border bg-card text-card-foreground">
      <div className="flex flex-wrap items-center gap-3 p-4">
        <button type="button" onClick={onToggle} className="min-w-0 flex-1 text-left">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate font-semibold text-foreground">{c.name}</span>
            <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium", STATUS[c.status].cls)}>{STATUS[c.status].label}</span>
          </div>
          <p className="mt-0.5 text-sm text-muted-foreground">
            From {c.sender.name || "—"}&apos;s WhatsApp{c.sender.linked ? "" : " (not linked)"} · to {c.team.name || "—"} · up to {c.dailyLimit} a day
            {c.onlyChatted ? " · only people who already chat with them" : " · everybody, also people who never wrote"}
          </p>
          {started && (
            <p className="mt-1 text-sm text-foreground">
              {p.sent} sent of {total} · {p.waiting} waiting{p.skipped ? ` · ${p.skipped} skipped` : ""}{p.failed ? ` · ${p.failed} not sent` : ""} · {p.sentToday} today
              {c.status === "running" && c.nextBatchAt ? ` · next at ${when(c.nextBatchAt)}` : ""}
            </p>
          )}
          {c.waitingFor && (
            <p className="mt-1 flex items-start gap-1.5 text-sm text-amber-600 dark:text-amber-400">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />Not sending right now: {c.waitingFor}.
            </p>
          )}
        </button>
        <div className="flex flex-wrap gap-2">
          {(c.status === "draft" || c.status === "paused") && <motion.div whileTap={{ scale: 0.97 }}><Button variant="outline" size="sm" onClick={onEdit}><Pencil className="mr-1.5 h-3.5 w-3.5" />Change</Button></motion.div>}
          {c.status === "running" && <motion.div whileTap={{ scale: 0.97 }}><Button variant="outline" size="sm" disabled={act.isPending} onClick={() => run("pause")}><Pause className="mr-1.5 h-3.5 w-3.5" />Pause</Button></motion.div>}
          {c.status === "paused" && <motion.div whileTap={{ scale: 0.97 }}><Button size="sm" disabled={act.isPending} onClick={() => run("start")}><Play className="mr-1.5 h-3.5 w-3.5" />Carry on</Button></motion.div>}
          {c.status === "draft" && <motion.div whileTap={{ scale: 0.97 }}><Button size="sm" disabled={act.isPending} onClick={() => setConfirm(true)}><Play className="mr-1.5 h-3.5 w-3.5" />Start</Button></motion.div>}
        </div>
      </div>

      {started && total > 0 && (
        <div className="mx-4 mb-3 h-1.5 overflow-hidden rounded-full bg-muted">
          <div className="h-full origin-left rounded-full bg-primary transition-transform" style={{ transform: `scaleX(${(p.sent + p.skipped + p.failed) / total})` }} />
        </div>
      )}

      {open && (
        <div className="space-y-4 border-t border-border p-4">
          <div className="grid gap-3 md:grid-cols-2">
            {CURRENCIES.map(({ key, label, who }) => (
              <div key={key} className="rounded-lg border border-border bg-muted/40 p-3">
                <p className="text-xs font-medium text-muted-foreground">{label} · {who}</p>
                {c.messages[key].file && <p className="mt-1.5 flex items-center gap-1.5 text-sm text-foreground"><FileImage className="h-4 w-4 text-primary" />{c.messages[key].file!.name}</p>}
                <p className="mt-1.5 whitespace-pre-wrap text-sm text-foreground">{c.messages[key].text || (c.messages[key].file ? "" : "Nothing — these numbers get no message.")}</p>
              </div>
            ))}
          </div>

          {c.status === "draft" && (
            <div className="rounded-lg border border-border p-3 text-sm">
              <p className="font-medium text-foreground">Who it would go to</p>
              {preview.isLoading ? <p className="mt-1 text-muted-foreground">Counting…</p>
                : preview.error ? <p className="mt-1 text-destructive">{errMsg(preview.error, "Could not count")}</p>
                : preview.data && (
                  <>
                    <p className="mt-1 text-foreground">{preview.data.total} people — {preview.data.byCurrency.AED} get the AED message, {preview.data.byCurrency.INR} the INR one.</p>
                    <p className="mt-1 text-muted-foreground">
                      Left out: {preview.data.left.notOpen} closed, lost, repeat or wrong number · {preview.data.left.neverChatted} never chatted with the sender ·{" "}
                      {preview.data.left.otherCountry} from another country · {preview.data.left.noMessageForCurrency} with no message for their currency ·{" "}
                      {preview.data.left.optedOut} asked to stop · {preview.data.left.sameNumber} same number twice · {preview.data.left.noNumber} no number.
                    </p>
                    {preview.data.total > 0 && <p className="mt-1 text-muted-foreground">At {c.dailyLimit} a day that is about {Math.ceil(preview.data.total / c.dailyLimit)} day{Math.ceil(preview.data.total / c.dailyLimit) === 1 ? "" : "s"}.</p>}
                  </>
                )}
            </div>
          )}

          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex-1">
              <Label htmlFor={`test-${c.id}`}>Send a test to one number</Label>
              <Input id={`test-${c.id}`} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Your own number, with country code — 9715…, 9198…" className="mt-1" />
            </div>
            <motion.div whileTap={{ scale: 0.97 }}>
              <Button variant="outline" disabled={test.isPending || phone.replace(/\D/g, "").length < 9}
                onClick={() => test.mutate({ id: c.id, phone }, {
                  onSuccess: (r) => toast.success(`Test sent to ${r.chat} — the ${r.currency} message`),
                  onError: (e) => toast.error(errMsg(e, "The test did not go")),
                })}>
                <Send className="mr-1.5 h-4 w-4" />{test.isPending ? "Sending…" : "Send test"}
              </Button>
            </motion.div>
          </div>

          {started && <Sends id={c.id} senderName={c.sender.name} canSend={c.status === "running" || c.status === "paused"} />}
        </div>
      )}

      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Start “{c.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              It will send from {c.sender.name}&apos;s WhatsApp to the open leads of {c.team.name}, two at a time, up to {c.dailyLimit} a day, every day of the week between the working day's hours.
              You can pause it, but a message that has gone cannot be taken back.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Not yet</AlertDialogCancel>
            <AlertDialogAction onClick={() => run("start")}>Start sending</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </motion.div>
  );
}

const COUNTRIES = [{ code: "971", name: "UAE" }, { code: "966", name: "Saudi Arabia" }, { code: "974", name: "Qatar" }, { code: "965", name: "Kuwait" }, { code: "968", name: "Oman" }, { code: "973", name: "Bahrain" }, { code: "91", name: "India" }];
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Dubai" });
const SEND_TABS = [{ key: "", label: "All" }, { key: "sent", label: "Sent" }, { key: "waiting", label: "Waiting" }, { key: "skipped", label: "Skipped" }, { key: "failed", label: "Not sent" }];

function Sends({ id, senderName, canSend }: { id: string; senderName: string; canSend: boolean }) {
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(50);
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [code, setCode] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  // The search waits for typing to stop.
  useEffect(() => { const t = setTimeout(() => { setSearch(typed.trim()); setPage(1); }, 350); return () => clearTimeout(t); }, [typed]);
  const q = useCampaignSends(id, { status, q: search, code: code === "all" ? "" : code, from, to, page, limit });
  const narrowed = !!search || code !== "all" || !!from || !!to;
  const clear = () => { setTyped(""); setSearch(""); setCode("all"); setFrom(""); setTo(""); setPage(1); };
  const sendNow = useCampaignSendNow();
  const [asking, setAsking] = useState<CampaignSend | null>(null);
  const go = (r: CampaignSend) => sendNow.mutate({ id, sendId: r.id }, {
    onSuccess: () => toast.success(`Sent to ${r.name || "+" + r.chat}`),
    onError: (e) => toast.error(errMsg(e, "It did not go")),
  });
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {SEND_TABS.map((t) => (
          <button key={t.key} type="button" onClick={() => { setStatus(t.key); setPage(1); }}
            className={cn("rounded-full border px-2.5 py-1 text-xs font-medium", status === t.key ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground hover:text-foreground")}>
            {t.label}
          </button>
        ))}
      </div>
      <div className="flex flex-col gap-2 lg:flex-row lg:items-end">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Search a name or a number…" className="pl-8" aria-label="Search" />
        </div>
        <div>
          <Label className="text-xs text-muted-foreground">Country</Label>
          <Select value={code} onValueChange={(v) => { setCode(v); setPage(1); }}>
            <SelectTrigger className="mt-1 w-full lg:w-40"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All countries</SelectItem>
              {COUNTRIES.map((c) => <SelectItem key={c.code} value={c.code}>+{c.code} {c.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label htmlFor={`from-${id}`} className="text-xs text-muted-foreground">First message from</Label>
          <Input id={`from-${id}`} type="date" value={from} max={to || undefined} onChange={(e) => { setFrom(e.target.value); setPage(1); }} className="mt-1 w-full lg:w-40" />
        </div>
        <div>
          <Label htmlFor={`to-${id}`} className="text-xs text-muted-foreground">to</Label>
          <Input id={`to-${id}`} type="date" value={to} min={from || undefined} onChange={(e) => { setTo(e.target.value); setPage(1); }} className="mt-1 w-full lg:w-40" />
        </div>
        <div>
          <Label className="text-xs text-muted-foreground">Rows</Label>
          <Select value={String(limit)} onValueChange={(v) => { setLimit(Number(v)); setPage(1); }}>
            <SelectTrigger className="mt-1 w-full lg:w-24"><SelectValue /></SelectTrigger>
            <SelectContent>{[25, 50, 100, 200].map((n) => <SelectItem key={n} value={String(n)}>{n}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        {narrowed && <Button variant="ghost" size="sm" onClick={clear}><X className="mr-1 h-3.5 w-3.5" />Clear</Button>}
      </div>
      {q.data && <p className="text-xs text-muted-foreground">{q.data.total} {q.data.total === 1 ? "person" : "people"}{narrowed || status ? " match" : ""}</p>}
      {q.isLoading ? <TableSkeleton rows={4} /> : !q.data?.rows.length ? <p className="py-3 text-sm text-muted-foreground">{narrowed ? "Nobody matches." : "Nobody here."}</p> : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
              <tr><th className="px-3 py-2 font-medium">Lead</th><th className="px-3 py-2 font-medium">Number</th><th className="px-3 py-2 font-medium">First message</th><th className="px-3 py-2 font-medium">Message</th><th className="px-3 py-2 font-medium">Status</th><th className="px-3 py-2 font-medium">When / why</th>{canSend && <th className="px-3 py-2" />}</tr>
            </thead>
            <tbody>
              {q.data.rows.map((r) => (
                <tr key={r.id} className="border-t border-border">
                  <td className="px-3 py-2 text-foreground">{r.name || "—"}</td>
                  <td className="px-3 py-2 text-muted-foreground">+{r.chat}</td>
                  <td className="px-3 py-2 text-muted-foreground">{r.firstMessageAt ? day(r.firstMessageAt) : "Never wrote"}</td>
                  <td className="px-3 py-2 text-muted-foreground">{r.currency}</td>
                  <td className="px-3 py-2 text-foreground">{r.status === "failed" ? "Not sent" : r.status === "sending" ? "Waiting" : r.status[0].toUpperCase() + r.status.slice(1)}</td>
                  <td className="px-3 py-2 text-muted-foreground">{r.status === "sent" ? `${when(r.sentAt)}${r.reason ? ` · ${r.reason}` : ""}` : r.reason}</td>
                  {canSend && (
                    <td className="px-3 py-1.5 text-right">
                      {(r.status === "waiting" || r.status === "failed") && (
                        <motion.div whileTap={{ scale: 0.97 }} className="inline-block">
                          <Button variant="outline" size="sm" disabled={sendNow.isPending} onClick={() => setAsking(r)}>
                            <Send className="mr-1.5 h-3.5 w-3.5" />{sendNow.isPending && sendNow.variables?.sendId === r.id ? "Sending…" : "Send now"}
                          </Button>
                        </motion.div>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {q.data && q.data.total > limit && <Pager page={page} totalPages={Math.ceil(q.data.total / limit)} total={q.data.total} onPage={setPage} />}

      <AlertDialog open={!!asking} onOpenChange={(o) => { if (!o) setAsking(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Send to {asking?.name || `+${asking?.chat}`} now?</AlertDialogTitle>
            <AlertDialogDescription>
              The {asking?.currency} message goes to +{asking?.chat} from {senderName}&apos;s WhatsApp right away — outside the pace, the hours and the daily limit.
              It cannot be taken back. Sending many in a row is what gets a number restricted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Not now</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (asking) go(asking); setAsking(null); }}>Send now</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function CampaignForm({ campaign, onClose }: { campaign: Campaign | null; onClose: () => void }) {
  const options = useCampaignOptions();
  const save = useSaveCampaign();
  const [f, setF] = useState<CampaignInput>(campaign
    ? { name: campaign.name, sender: campaign.sender.id, team: campaign.team.id, onlyChatted: campaign.onlyChatted, dailyLimit: campaign.dailyLimit, messages: campaign.messages }
    : EMPTY);
  const setMsg = (k: CampaignCurrency, patch: Partial<CampaignMessage>) => setF((x) => ({ ...x, messages: { ...x.messages, [k]: { ...x.messages[k], ...patch } } }));
  const has = (k: CampaignCurrency) => !!f.messages[k].text.trim() || !!f.messages[k].file;
  // Paused after some were sent: the list stands, so who sends and who gets it stay as they are.
  const locked = !!campaign && campaign.status === "paused" && campaign.progress.sent + campaign.progress.failed > 0;
  const backToDraft = !!campaign && campaign.status === "paused" && !locked;

  const submit = () => {
    if (!f.name.trim()) { toast.error("Give the campaign a name"); return; }
    if (!f.sender) { toast.error("Pick whose WhatsApp sends it"); return; }
    if (!f.team) { toast.error("Pick the team whose leads get it"); return; }
    if (!has("AED") && !has("INR")) { toast.error("Add what it sends: words or a poster, for AED, INR or both"); return; }
    if (!(f.dailyLimit >= 1 && f.dailyLimit <= 300)) { toast.error("The daily limit is 1 to 300 messages"); return; }
    save.mutate({ id: campaign?.id, input: f }, {
      onSuccess: () => { toast.success(locked ? "Saved — press Carry on to send again" : backToDraft ? "Saved — it is a draft again, press Start to send" : "Saved as a draft — nothing has been sent"); onClose(); },
      onError: (e) => toast.error(errMsg(e, "Could not save")),
    });
  };

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4" onClick={onClose}>
      <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 20 }} onClick={(e) => e.stopPropagation()}
        className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-t-2xl border border-border bg-card p-5 text-card-foreground sm:rounded-2xl" role="dialog" aria-modal="true" aria-label="Campaign">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-foreground">{campaign ? "Change the campaign" : "New campaign"}</h2>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></Button>
        </div>

        <div className="space-y-4">
          {(locked || backToDraft) && (
            <p className="rounded-lg border border-border bg-muted/40 p-3 text-sm text-muted-foreground">
              {locked
                ? "Some have already been sent this campaign, so the sender, the team and who it goes to stay as they are. The name, the messages (for those still waiting) and the daily limit can change."
                : "Nobody has been sent this yet. Saving makes it a draft again — the list is made afresh when you press Start."}
            </p>
          )}
          <div>
            <Label htmlFor="c-name">Name</Label>
            <Input id="c-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="AI Academy offer" className="mt-1" maxLength={120} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label>Whose WhatsApp sends it</Label>
              <Select value={f.sender} onValueChange={(v) => setF({ ...f, sender: v })} disabled={locked}>
                <SelectTrigger className="mt-1"><SelectValue placeholder={options.isLoading ? "Loading…" : "Pick a person"} /></SelectTrigger>
                <SelectContent>
                  {(options.data?.senders ?? []).map((s) => <SelectItem key={s.id} value={s.id}>{s.name}{s.phone ? ` · +${s.phone}` : ""}{s.linked ? "" : " (not linked now)"}</SelectItem>)}
                </SelectContent>
              </Select>
              {options.data && !options.data.senders.length && <p className="mt-1 text-xs text-muted-foreground">Nobody has linked a WhatsApp in the CRM yet.</p>}
            </div>
            <div>
              <Label>Team whose open leads get it</Label>
              <Select value={f.team} onValueChange={(v) => setF({ ...f, team: v })} disabled={locked}>
                <SelectTrigger className="mt-1"><SelectValue placeholder={options.isLoading ? "Loading…" : "Pick a team"} /></SelectTrigger>
                <SelectContent>{(options.data?.teams ?? []).map((t) => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>

          {CURRENCIES.map(({ key, label, who }) => (
            <MessageBox key={key} label={label} who={who} value={f.messages[key]} onChange={(patch) => setMsg(key, patch)} />
          ))}
          <p className="text-xs text-muted-foreground">Write {"{name}"} where the lead&apos;s first name goes. A number from any other country gets no message. Anybody who answers “stop” is taken off the list.</p>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="c-limit">Most messages a day</Label>
              <Input id="c-limit" type="number" min={1} max={300} value={f.dailyLimit} onChange={(e) => setF({ ...f, dailyLimit: Number(e.target.value) })} className="mt-1" />
            </div>
            <div className="flex items-start gap-3 rounded-lg border border-border p-3">
              <Switch checked={f.onlyChatted} disabled={locked} onCheckedChange={(v) => setF({ ...f, onlyChatted: v })} aria-label="Only people who already chat with the sender" />
              <div className="text-sm">
                <p className="font-medium text-foreground">Only people who already chat with the sender</p>
                <p className="text-muted-foreground">Off sends to strangers too — the people most likely to report the number.</p>
              </div>
            </div>
          </div>
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <motion.div whileTap={{ scale: 0.97 }}><Button onClick={submit} disabled={save.isPending}>{save.isPending ? "Saving…" : locked ? "Save" : "Save as draft"}</Button></motion.div>
        </div>
      </motion.div>
    </motion.div>
  );
}

function MessageBox({ label, who, value, onChange }: { label: string; who: string; value: CampaignMessage; onChange: (patch: Partial<CampaignMessage>) => void }) {
  const upload = useUploadFollowupFile();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-medium text-foreground">{label}</p>
          <p className="text-xs text-muted-foreground">{who}</p>
        </div>
        {value.file ? (
          <span className="flex items-center gap-1.5 rounded-full bg-primary/10 px-2.5 py-1 text-xs text-primary">
            <FileImage className="h-3.5 w-3.5" />{value.file.name}
            <button type="button" onClick={() => onChange({ file: null })} aria-label="Remove the poster"><X className="h-3.5 w-3.5" /></button>
          </span>
        ) : (
          <Button type="button" variant="outline" size="sm" disabled={upload.isPending} onClick={() => input.current?.click()}>
            <Upload className="mr-1.5 h-3.5 w-3.5" />{upload.isPending ? "Uploading…" : "Add the poster"}
          </Button>
        )}
        <input ref={input} type="file" accept="image/*,video/mp4,application/pdf" className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            upload.mutate(file, { onSuccess: (r) => onChange({ file: r }), onError: (err) => toast.error(errMsg(err, "The file did not upload")) });
          }} />
      </div>
      <Textarea value={value.text} onChange={(e) => onChange({ text: e.target.value })} maxLength={1000} rows={4} className="mt-2"
        placeholder="The words under the poster. Leave both empty and these numbers get nothing." />
    </div>
  );
}
