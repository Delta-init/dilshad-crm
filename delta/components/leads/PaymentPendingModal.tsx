"use client";

import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { BellRing, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { overlayVariants, modalVariants } from "@/lib/animations";

export interface PaymentPendingDetails {
  payAt: string;            // ISO
  paymentLink?: string;
  paymentAmount?: number | null;
  paymentNote?: string;
}

interface PaymentPendingModalProps {
  open:      boolean;
  leadName?: string;
  /** What was set before — "Change" on the lead page opens it filled in. */
  initial?:  { payAt?: string; link?: string; amount?: number | null; note?: string } | null;
  onConfirm: (details: PaymentPendingDetails) => void;
  onCancel:  () => void;
  loading?:  boolean;
}

/** A time as a datetime-local value in Dubai time (GST). */
function localGST(d: Date): string {
  return d.toLocaleString("sv-SE", { timeZone: "Asia/Dubai" }).slice(0, 16).replace(" ", "T");
}

const LINK = /^https?:\/\/\S+$/i;

/**
 * Shown whenever a lead is moved to "Payment Pending" (2026-12-13, Remote CRM): when they will pay (required — the
 * server makes it a "Payment due" reminder for the lead's owner), the payment link sent to them, the amount in AED
 * and a note. Kept open if saving fails, so nothing typed is lost.
 */
export function PaymentPendingModal({ open, leadName, initial, onConfirm, onCancel, loading }: PaymentPendingModalProps) {
  const [at,     setAt]     = useState("");
  const [link,   setLink]   = useState("");
  const [amount, setAmount] = useState("");
  const [note,   setNote]   = useState("");

  // A fresh form every time it opens (it is reused for one lead after another) — or the last one, to change it
  useEffect(() => {
    if (!open) return;
    setAt(initial?.payAt && new Date(initial.payAt) > new Date() ? localGST(new Date(initial.payAt)) : "");
    setLink(initial?.link ?? "");
    setAmount(initial?.amount != null ? String(initial.amount) : "");
    setNote(initial?.note ?? "");
    // Only when it opens: `initial` is a new object on each render of the page, and must not wipe what is typed
  }, [open]);

  // datetime-local strings compare in time order
  const inPast = !!at && at < localGST(new Date());
  const badLink = !!link.trim() && !LINK.test(link.trim());
  const amountNum = amount.trim() ? Number(amount) : null;
  const badAmount = amountNum !== null && (!Number.isFinite(amountNum) || amountNum < 0);

  function handleConfirm() {
    if (!at || inPast || badLink || badAmount) return;
    onConfirm({
      // entered in Dubai time — attach the +04:00 offset
      payAt: new Date(`${at}:00+04:00`).toISOString(),
      paymentLink: link.trim() || undefined,
      paymentAmount: amountNum,
      paymentNote: note.trim() || undefined,
    });
  }

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm"
            variants={overlayVariants}
            initial="hidden"
            animate="visible"
            exit="hidden"
            onClick={onCancel}
          />

          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-labelledby="payment-pending-title"
              className="pointer-events-auto w-full max-w-md rounded-2xl bg-card border border-border shadow-2xl overflow-hidden"
              variants={modalVariants}
              initial="hidden"
              animate="visible"
              exit="hidden"
            >
              <div className="flex items-center gap-3 p-5 border-b border-border/50 bg-emerald-500/5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/10">
                  <Wallet className="h-5 w-5 text-emerald-500" />
                </div>
                <div>
                  <h2 id="payment-pending-title" className="text-sm font-semibold text-foreground">Payment Pending</h2>
                  {leadName && <p className="text-xs text-muted-foreground truncate max-w-[280px]">{leadName}</p>}
                </div>
              </div>

              <div className="p-5 space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="pay-at" className="text-xs font-medium text-foreground">
                    When they will pay (GST) <span className="text-destructive">*</span>
                  </label>
                  <Input id="pay-at" type="datetime-local" value={at} min={localGST(new Date())} onChange={(e) => setAt(e.target.value)}
                    autoFocus aria-invalid={inPast} className="text-xs" />
                  {inPast ? (
                    <p className="text-[11px] text-destructive">That time has already passed.</p>
                  ) : (
                    <p className="text-[11px] text-primary/80 flex items-center gap-1">
                      <BellRing className="h-3 w-3" />
                      The lead&apos;s owner gets a &quot;Payment due&quot; reminder at this time, and a heads-up 30 minutes before.
                    </p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="pay-link" className="text-xs font-medium text-foreground">
                    Payment link <span className="text-muted-foreground">(optional)</span>
                  </label>
                  <Input id="pay-link" type="url" inputMode="url" placeholder="https://… (Tabby, Tamara, card link)" value={link}
                    onChange={(e) => setLink(e.target.value)} aria-invalid={badLink} className="text-xs" />
                  {badLink && <p className="text-[11px] text-destructive">A link starts with http:// or https://</p>}
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="pay-amount" className="text-xs font-medium text-foreground">
                    Amount (AED) <span className="text-muted-foreground">(optional)</span>
                  </label>
                  <Input id="pay-amount" type="number" min={0} step="any" inputMode="decimal" placeholder="e.g. 2500" value={amount}
                    onChange={(e) => setAmount(e.target.value)} aria-invalid={badAmount} className="text-xs" />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="pay-note" className="text-xs font-medium text-foreground">
                    Note <span className="text-muted-foreground">(optional)</span>
                  </label>
                  <Textarea id="pay-note" placeholder="e.g. Paying after salary, first instalment" value={note}
                    onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} className="text-xs resize-none" />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 px-5 py-4 border-t border-border/50 bg-muted/20">
                <Button variant="ghost" size="sm" onClick={onCancel} disabled={loading}>Cancel</Button>
                <Button size="sm" disabled={!at || inPast || badLink || badAmount || loading} onClick={handleConfirm} className="min-w-[140px]">
                  {loading ? "Saving…" : "Save & set reminder"}
                </Button>
              </div>
            </motion.div>
          </div>
        </>
      )}
    </AnimatePresence>
  );
}
