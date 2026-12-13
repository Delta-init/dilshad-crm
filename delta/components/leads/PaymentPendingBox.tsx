"use client";

import { motion } from "framer-motion";
import { Copy, ExternalLink, Loader2, Pencil, Send, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/lib/toast";
import { errMsg, useWhatsAppSend } from "@/hooks/useWhatsApp";
import { listItemVariants } from "@/lib/animations";
import type { Lead } from "@/types/lead";

const dubai = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Dubai", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true });

/**
 * The lead page's "Payment Pending" box (2026-12-13, Remote CRM): when they will pay (overdue shown in red), the
 * amount, the payment link — copy it, open it, or send it to them on WhatsApp from your own — and Change, which opens
 * the same dialog filled in (a new date moves the reminder).
 */
export function PaymentPendingBox({ lead, onChange }: { lead: Lead; onChange: () => void }) {
  const p = lead.paymentPending;
  const send = useWhatsAppSend().text;
  if (lead.status !== "payment_pending" || !p) return null;
  const overdue = new Date(p.payAt).getTime() < Date.now();
  const first = String(lead.name ?? "").trim().split(/\s+/)[0] || "there";

  const copy = async () => {
    try { await navigator.clipboard.writeText(p.link!); toast.success("Payment link copied"); }
    catch { toast.error("Couldn't copy — select the link and copy it"); }
  };
  const sendLink = () => {
    if (!lead.phone) { toast.error("This lead has no phone number"); return; }
    const amount = p.amount != null ? ` for AED ${p.amount.toLocaleString("en-US")}` : "";
    send.mutate({ chat: lead.phone, text: `Hi ${first}, here is your payment link${amount}:\n${p.link}` }, {
      onSuccess: () => toast.success("Payment link sent on WhatsApp"),
      onError: (e) => toast.error(errMsg(e, "Not sent — is your WhatsApp linked?")),
    });
  };

  return (
    <motion.div variants={listItemVariants} initial="hidden" animate="visible" className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-3 space-y-2">
      <div className="flex items-center gap-1.5">
        <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-emerald-400">
          <Wallet className="h-3.5 w-3.5" /> Payment Pending
        </p>
        <motion.div whileTap={{ scale: 0.97 }} className="ml-auto">
          <Button size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs" onClick={onChange}><Pencil className="h-3 w-3" />Change</Button>
        </motion.div>
      </div>
      <p className="text-xs text-foreground">
        <span className="text-muted-foreground">Will pay: </span>
        <span className={overdue ? "font-medium text-destructive" : "font-medium"}>{dubai(p.payAt)} GST{overdue ? " · overdue" : ""}</span>
      </p>
      {p.amount != null && (
        <p className="text-xs text-foreground"><span className="text-muted-foreground">Amount: </span><span className="font-medium">AED {p.amount.toLocaleString("en-US")}</span></p>
      )}
      {p.note && <p className="text-xs text-muted-foreground whitespace-pre-wrap">{p.note}</p>}
      {p.link ? (
        <div className="space-y-1.5">
          <p className="truncate rounded-md border border-border/60 bg-background/60 px-2 py-1 text-[11px] text-muted-foreground" title={p.link}>{p.link}</p>
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" onClick={copy}><Copy className="h-3 w-3" />Copy</Button>
            <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" asChild>
              <a href={p.link} target="_blank" rel="noopener noreferrer"><ExternalLink className="h-3 w-3" />Open</a>
            </Button>
            <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" onClick={sendLink} disabled={send.isPending}>
              {send.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}Send on WhatsApp
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-[11px] text-muted-foreground">No payment link yet — Change to add one.</p>
      )}
      {p.setByName && <p className="text-[10px] text-muted-foreground">Set by {p.setByName}{p.setAt ? ` · ${dubai(p.setAt)}` : ""}</p>}
    </motion.div>
  );
}
