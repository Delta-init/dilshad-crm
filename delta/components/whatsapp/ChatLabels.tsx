"use client";

import { useState } from "react";
import { Check, Eye, EyeOff, Loader2, RefreshCw, Settings2, Tag } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { errMsg, useWhatsAppLabels, type WALabel, type WALabelReport } from "@/hooks/useWhatsApp";

/* ────────────────────────────────────────────────────────────────────────────
   WhatsApp Business labels (2026-12-07): the account's own labels, shown on
   its chats and put on a chat or taken off from here — on the phone too.
   backend/src/services/whatsapp/labels.ts.
──────────────────────────────────────────────────────────────────────────── */

/** WhatsApp's 20 label colours, by its colour number (near enough to the phone's). */
const LABEL_COLORS = [
  "#ff9485", "#64c4ff", "#ffd429", "#dfaef0", "#99b6c1", "#55ccb3", "#ff9dff", "#d3a91d", "#6d7cce", "#d7e752",
  "#00d0e2", "#ffc5c7", "#93ceac", "#f74848", "#00a0f2", "#83e422", "#ffaf04", "#b5ebff", "#9ba6ff", "#9368cf",
];
export const labelColor = (n: number) => LABEL_COLORS[((Math.round(n) % 20) + 20) % 20]!;

/**
 * What a label can do to the lead when it is put on their chat (2026-12-07): nothing, or one of these statuses —
 * "lost:<reason>" for Lost. One way: a status changed in the CRM touches no label.
 */
const LABEL_STATUS_OPTIONS = [
  { value: "none", label: "No status" },
  { value: "lost:not_interested", label: "Lost · Not Interested" }, { value: "lost:price_too_high", label: "Lost · Price Too High" },
  { value: "lost:competitor", label: "Lost · Chose Competitor" }, { value: "lost:budget_issue", label: "Lost · Budget Issue" },
  { value: "lost:wrong_timing", label: "Lost · Wrong Timing" }, { value: "lost:unresponsive", label: "Lost · Unresponsive" }, { value: "lost:other", label: "Lost · Other" },
  { value: "wrong_number", label: "Wrong Number" }, { value: "callback", label: "Call Back" }, { value: "pending_response", label: "Pending Response" },
  { value: "not_connected", label: "Not Connected" }, { value: "cnc", label: "CNC" }, { value: "mia", label: "MIA" },
];
const statusValue = (l: WALabel) => (!l.status ? "none" : l.status === "lost" ? `lost:${l.lostReason || "other"}` : l.status);

/** The lead status a label sets, picked. */
function StatusSelect({ l, className }: { l: WALabel; className?: string }) {
  const { map } = useWhatsAppLabels();
  return (
    <Select value={statusValue(l)} disabled={map.isPending}
      onValueChange={(v) => {
        const [status, lostReason] = v === "none" ? ["", ""] : v.split(":");
        map.mutate({ labelId: l.id, status: status ?? "", lostReason: lostReason ?? "" }, {
          onSuccess: () => toast.success(status ? `"${l.name}" now sets the lead to ${LABEL_STATUS_OPTIONS.find((o) => o.value === v)?.label}` : `"${l.name}" no longer changes the status`),
          onError: (e) => toast.error(errMsg(e, "Couldn't save it")),
        });
      }}>
      <SelectTrigger className={cn("h-7 w-40 shrink-0 text-xs", l.status ? "border-primary/50 text-primary" : "text-muted-foreground", className)} aria-label={`Status that ${l.name} sets`}><SelectValue /></SelectTrigger>
      <SelectContent align="end">{LABEL_STATUS_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value} className="text-xs">{o.label}</SelectItem>)}</SelectContent>
    </Select>
  );
}

/** What a recheck found, in a sentence or two. */
function reportText(r: WALabelReport) {
  if (!r.labels && !r.hidden) return "WhatsApp sent no labels — they exist only on WhatsApp Business.";
  const found = `${r.labels} label${r.labels === 1 ? "" : "s"} on ${r.chats} chat${r.chats === 1 ? "" : "s"}`;
  const fresh = (r.newLabels || r.newChats) ? ` — ${r.newLabels ?? 0} new label${r.newLabels === 1 ? "" : "s"}, ${r.newChats ?? 0} more chat${r.newChats === 1 ? "" : "s"} than before` : " — nothing was missing";
  return `${found}${fresh}.`;
}

/**
 * Labels setup (2026-12-08): every label of this WhatsApp in one place — how many chats carry it, the lead status it
 * sets, whether it shows in the CRM — and "Recheck labels", which reads them all from the phone again and says what it
 * found. `counts`: chats per label id, of the chats loaded.
 */
export function LabelSetup({ labels, hidden, counts, canEdit }: { labels: WALabel[]; hidden: WALabel[]; counts: Record<string, number>; canEdit: boolean }) {
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<WALabelReport | null>(null);
  const { sync, hide } = useWhatsAppLabels();
  if (!canEdit && !labels.length) return null;
  const row = (l: WALabel, off: boolean) => (
    <div key={l.id} className={cn("flex items-center gap-2 rounded-md px-2 py-1.5", off && "opacity-60")}>
      <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: labelColor(l.color) }} />
      <span className="min-w-0 flex-1 truncate text-sm">{l.name}</span>
      <span className="w-16 shrink-0 text-right text-xs text-muted-foreground">{off ? "hidden" : `${counts[l.id] ?? 0} chat${(counts[l.id] ?? 0) === 1 ? "" : "s"}`}</span>
      {canEdit && !off && <StatusSelect l={l} />}
      {canEdit && (
        <Button type="button" variant="ghost" size="icon" className="h-7 w-7 shrink-0" disabled={hide.isPending}
          title={off ? "Show in the CRM" : "Hide from the CRM"} aria-label={off ? `Show ${l.name} in the CRM` : `Hide ${l.name} from the CRM`}
          onClick={() => hide.mutate({ labelId: l.id, hidden: !off }, { onError: (e) => toast.error(errMsg(e, "Couldn't save it")) })}>
          {off ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
        </Button>
      )}
    </div>
  );
  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setReport(null); }}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" className="h-9 w-9 shrink-0 p-0" title="Labels setup" aria-label="Labels setup"><Settings2 className="h-4 w-4" /></Button>
      </DialogTrigger>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Labels setup</DialogTitle>
          <DialogDescription>
            The labels of this WhatsApp. A label with a status moves the lead to it when the label is put on their chat — here or on the phone. A label put on here goes on the phone too.
          </DialogDescription>
        </DialogHeader>
        {canEdit && (
          <div className="space-y-2 rounded-md border p-3">
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1 text-xs text-muted-foreground">Missing a label, or a chat's label? Read them all from the phone again.</div>
              <Button type="button" size="sm" className="h-8 shrink-0 gap-1.5" disabled={sync.isPending}
                onClick={() => { setReport(null); sync.mutate(undefined, { onSuccess: setReport, onError: (e) => toast.error(errMsg(e, "Couldn't recheck the labels")) }); }}>
                {sync.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}Recheck labels
              </Button>
            </div>
            {report && (
              <div className="text-xs">
                <p className="font-medium">{reportText(report)}</p>
                {!!report.problems?.length && (
                  <p className="mt-1 text-destructive">WhatsApp refused part of it: {report.problems.join("; ")}. Try once more; if it stays, unlink this WhatsApp and link it again.</p>
                )}
              </div>
            )}
          </div>
        )}
        <div className="max-h-[50vh] space-y-0.5 overflow-y-auto">
          {labels.length === 0 && <p className="px-2 py-3 text-xs text-muted-foreground">No labels here yet. They come from WhatsApp Business — recheck to read the ones on the phone.</p>}
          {labels.map((l) => row(l, false))}
          {hidden.length > 0 && <p className="border-t px-2 pb-1 pt-3 text-[11px] font-medium text-muted-foreground">Hidden — WhatsApp's own lists, and ones you hid</p>}
          {hidden.map((l) => row(l, true))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The labels a chat carries, as small chips. */
export function LabelChips({ ids, labels, className }: { ids?: string[]; labels: WALabel[]; className?: string }) {
  const mine = (ids ?? []).map((id) => labels.find((l) => l.id === id)).filter((l): l is WALabel => !!l);
  if (!mine.length) return null;
  return (
    <span className={cn("flex flex-wrap items-center gap-1", className)}>
      {mine.map((l) => (
        <span key={l.id} className="inline-flex max-w-[9rem] items-center gap-1 rounded-full border px-1.5 py-px text-[10px] font-medium text-foreground" style={{ borderColor: labelColor(l.color) }}>
          <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: labelColor(l.color) }} /><span className="truncate">{l.name}</span>
        </span>
      ))}
    </span>
  );
}

/**
 * The labels of an open chat: tick one to put it on, untick to take it off — it changes on the phone too. Only on your
 * own linked WhatsApp (`canEdit`); "Load from the phone" asks WhatsApp for the labels made before the CRM knew them.
 */
export function LabelPicker({ chat, ids, labels, canEdit }: { chat: string; ids?: string[]; labels: WALabel[]; canEdit: boolean }) {
  const [open, setOpen] = useState(false);
  const { set, sync } = useWhatsAppLabels();
  // Tying a label to a status needs a server that knows it (the labels then carry `status`).
  const canMap = canEdit && labels.some((l) => typeof l.status === "string");
  if (!canEdit && !labels.length) return null;
  const on = new Set(ids ?? []);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="h-7 gap-1.5 px-2 text-xs" title="WhatsApp Business labels">
          <Tag className="h-3.5 w-3.5" />Labels{on.size ? ` (${on.size})` : ""}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className={cn("space-y-2 p-2 text-sm", canMap ? "w-[26rem] max-w-[calc(100vw-2rem)]" : "w-64")}>
        {labels.length === 0 && <p className="px-1 py-2 text-xs text-muted-foreground">No labels here yet. They come from WhatsApp Business — load the ones already on the phone.</p>}
        <div className="max-h-64 space-y-0.5 overflow-y-auto">
          {labels.map((l) => {
            const busy = set.isPending && set.variables?.labelId === l.id;
            return (
              <div key={l.id} className="flex items-center gap-1">
              <button type="button" disabled={!canEdit || set.isPending}
                onClick={() => set.mutate({ chat, labelId: l.id, on: !on.has(l.id) }, { onError: (e) => toast.error(errMsg(e, "Couldn't change the label")) })}
                className={cn("flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-muted", !canEdit && "cursor-default hover:bg-transparent")}>
                <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: labelColor(l.color) }} />
                <span className="min-w-0 flex-1 truncate">{l.name}</span>
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" /> : on.has(l.id) && <Check className="h-3.5 w-3.5 text-primary" />}
              </button>
              {canMap && <StatusSelect l={l} />}
              </div>
            );
          })}
        </div>
        {canEdit && (
          <div className="border-t pt-2">
            <Button type="button" variant="ghost" size="sm" className="h-7 w-full justify-start gap-1.5 px-2 text-xs" disabled={sync.isPending}
              onClick={() => sync.mutate(undefined, {
                onSuccess: (r) => (r.problems?.length ? toast.error(`${reportText(r)} WhatsApp refused part of it: ${r.problems.join("; ")}`) : toast.success(reportText(r))),
                onError: (e) => toast.error(errMsg(e, "Couldn't load the labels")),
              })}>
              {sync.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}Recheck labels from the phone
            </Button>
            <p className="px-2 pt-1 text-[11px] text-muted-foreground">
              A change here changes the label on the phone too.{canMap ? " A label with a status moves the lead to it when the label is put on their chat — here or on the phone." : ""}
            </p>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
