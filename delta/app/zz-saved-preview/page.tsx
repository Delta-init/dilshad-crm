"use client";
// TEMPORARY test page (2026-12-13) — deleted after the check.
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { LeadWhatsAppCard } from "@/components/leads/LeadWhatsAppCard";

const many = Array.from({ length: 9 }, (_, i) => ({ id: `saved:${String(i).padStart(24, "a")}`, kind: "library", step: 0, label: `Saved ${i + 1}`, text: `Text number ${i + 1}`, group: { id: i < 3 ? "g1" : "g2", name: i < 3 ? "Fees & payment" : "Demo" } }));

export default function Page() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  qc.setQueryData(["whatsapp", "lead", "testlead"], { numbers: ["919000000001"], canSend: true, canLink: true, linked: true, me: "u1",
    threads: [{ ownerId: "u1", ownerName: "Me", chat: "919000000001", phone: "919000000001", messages: [] }] });
  qc.setQueryData(["whatsapp", "saved-messages", "", "919000000001"], many);
  return (
    <div className="p-6">
      <button className="rounded border px-3 py-2" onClick={() => setOpen(true)}>Open chat</button>
      {open && <LeadWhatsAppCard leadId="testlead" popup={{ open: true, onOpenChange: (o) => { if (!o) setOpen(false); }, title: "Test" }} />}
    </div>
  );
}
