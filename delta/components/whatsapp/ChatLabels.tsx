"use client";

import { useState } from "react";
import { Check, Loader2, RefreshCw, Tag } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { errMsg, useWhatsAppLabels, type WALabel } from "@/hooks/useWhatsApp";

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
  if (!canEdit && !labels.length) return null;
  const on = new Set(ids ?? []);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="h-7 gap-1.5 px-2 text-xs" title="WhatsApp Business labels">
          <Tag className="h-3.5 w-3.5" />Labels{on.size ? ` (${on.size})` : ""}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 space-y-2 p-2 text-sm">
        {labels.length === 0 && <p className="px-1 py-2 text-xs text-muted-foreground">No labels here yet. They come from WhatsApp Business — load the ones already on the phone.</p>}
        <div className="max-h-64 space-y-0.5 overflow-y-auto">
          {labels.map((l) => {
            const busy = set.isPending && set.variables?.labelId === l.id;
            return (
              <button key={l.id} type="button" disabled={!canEdit || set.isPending}
                onClick={() => set.mutate({ chat, labelId: l.id, on: !on.has(l.id) }, { onError: (e) => toast.error(errMsg(e, "Couldn't change the label")) })}
                className={cn("flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-muted", !canEdit && "cursor-default hover:bg-transparent")}>
                <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: labelColor(l.color) }} />
                <span className="min-w-0 flex-1 truncate">{l.name}</span>
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" /> : on.has(l.id) && <Check className="h-3.5 w-3.5 text-primary" />}
              </button>
            );
          })}
        </div>
        {canEdit && (
          <div className="border-t pt-2">
            <Button type="button" variant="ghost" size="sm" className="h-7 w-full justify-start gap-1.5 px-2 text-xs" disabled={sync.isPending}
              onClick={() => sync.mutate(undefined, {
                onSuccess: (r) => toast.success(r.labels ? `${r.labels} label${r.labels === 1 ? "" : "s"} on ${r.chats} chat${r.chats === 1 ? "" : "s"}` : "WhatsApp sent no labels — they exist only on WhatsApp Business"),
                onError: (e) => toast.error(errMsg(e, "Couldn't load the labels")),
              })}>
              {sync.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}Load labels from the phone
            </Button>
            <p className="px-2 pt-1 text-[11px] text-muted-foreground">A change here changes the label on the phone too.</p>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
