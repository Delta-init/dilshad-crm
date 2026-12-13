"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { History, Loader2, Maximize2, MessageCircle, Repeat } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogHeader, ResponsiveDialogTitle } from "@/components/ui/responsive-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/lib/toast";
import { Composer, Thread, WA_GREEN } from "@/components/whatsapp/waUi";
import { ForwardDialog, SavedMessagesButton } from "@/components/whatsapp/ForwardAndSaved";
import { errMsg, useFetchOlderMessages, useLeadFollowupStop, useLeadWhatsApp, useWhatsAppDeleteMessage, useWhatsAppReact, useWhatsAppSend, useWhatsAppStatus, type WAFollowup, type WAMessage } from "@/hooks/useWhatsApp";

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Dubai", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");

/** One line: where the automatic follow-ups stand for this lead, with Stop / Resume. Nothing when they are off for the team. */
function FollowupLine({ leadId, f }: { leadId: string; f?: WAFollowup }) {
  const stop = useLeadFollowupStop();
  if (!f?.on) return null;
  const text: Record<WAFollowup["state"], string> = {
    off: "", ended: "Off — the lead is closed, lost or repeated",
    status: "Off — only Assigned and Follow-up leads get follow-ups",
    student: "Off — a student (marked so in WhatsApp, or enrolled)",
    no_chat: "Starts once their salesperson messages them on WhatsApp",
    replied: "They answered — none due",
    before: "None for this chat (it went quiet before follow-ups were switched on)",
    cold: "None — only the first reply went to this new lead; they start once someone writes to them",
    stopped: `Stopped${f.byName ? ` by ${f.byName}` : ""} — writing to them starts them again`,
    done: `All ${f.sent ?? ""} sent — no answer`,
    waiting: `Step ${f.step} of ${f.of} next, ${when(f.nextAt)}${f.ownerName ? ` from ${f.ownerName}'s WhatsApp` : ""}${f.linked === false ? " (not linked — won't go until it is)" : ""}`,
  };
  const act = async (s: boolean) => {
    try { await stop.mutateAsync({ leadId, stop: s }); toast.success(s ? "Follow-ups stopped" : "Follow-ups resumed"); }
    catch (e) { toast.error(errMsg(e, "Not changed")); }
  };
  return (
    <div className="flex items-center justify-between gap-2 border-b bg-muted/40 px-3 py-2 text-xs">
      <span className="flex items-center gap-1.5 text-muted-foreground"><Repeat className="h-3.5 w-3.5" />Auto follow-up: {text[f.state]}</span>
      {f.state === "waiting" && <Button size="sm" variant="outline" className="h-7 text-xs" disabled={stop.isPending} onClick={() => act(true)}>Stop</Button>}
      {f.state === "stopped" && <Button size="sm" variant="outline" className="h-7 text-xs" disabled={stop.isPending} onClick={() => act(false)}>Resume</Button>}
    </div>
  );
}

/**
 * The lead page's WhatsApp (2026-10-27, as CS Portal's student card): their chats you may read — yours, and for
 * a team leader, the Sales Manager or a Super Admin their people's — and, when your WhatsApp is linked, a box to
 * message them on one of the numbers on their record.
 */
export function LeadWhatsAppCard({ leadId, popup }: {
  leadId: string;
  /** Only the big window, opened from elsewhere (the Leads table's Chat button, 2026-12-13); no card. */
  popup?: { open: boolean; onOpenChange: (open: boolean) => void; title?: string };
}) {
  const { data, isLoading } = useLeadWhatsApp(popup && !popup.open ? "" : leadId);
  const send = useWhatsAppSend();
  const older = useFetchOlderMessages();
  const [number, setNumber] = useState("");
  // The chats in a big window (2026-12-12), to read and write more comfortably.
  const [big, setBig] = useState(false);
  // On each message, as on the WhatsApp page (2026-12-13): reply (in your chat, or a Super Admin's in theirs), forward,
  // react and delete — in your own chat with them.
  const shown = !popup || popup.open;
  const { data: st } = useWhatsAppStatus(shown);
  const react = useWhatsAppReact();
  const del = useWhatsAppDeleteMessage();
  const [forwarding, setForwarding] = useState<WAMessage | null>(null);
  /** The message being replied to, and in which thread ("mine", or `${ownerId}|${chat}` for another person's). */
  const [replying, setReplying] = useState<{ thread: string; m: WAMessage } | null>(null);
  useEffect(() => { if (!number && data?.numbers?.length) setNumber(data.numbers[0]!); }, [data?.numbers, number]);
  if (!data && !popup) return null;
  const threads = data?.threads ?? [];
  const mine = threads.filter((t) => t.ownerId === data?.me);
  const others = threads.filter((t) => t.ownerId !== data?.me);
  if (!popup && !threads.length && !data?.canLink) return null;   // nothing to read, and not someone who could write

  // ownerId: a Super Admin writing from another person's WhatsApp, in that person's chat with them (2026-12-12).
  // A reply: only in the thread it was picked in; the bar closes once it is sent.
  const replyIn = (thread: string) => (replying?.thread === thread ? replying.m.id : undefined);
  const sendText = async (text: string, chat = number, ownerId?: string) => {
    const thread = ownerId ? `${ownerId}|${chat}` : "mine";
    const replyTo = replyIn(thread);
    try { await send.text.mutateAsync({ chat, text, ...(ownerId ? { ownerId } : {}), ...(replyTo ? { replyTo } : {}) }); setReplying(null); } catch (e) { toast.error(errMsg(e, "Not sent")); throw e; }
  };
  const sendFile = async (file: File, caption: string, voice = false, chat = number, ownerId?: string) => {
    const thread = ownerId ? `${ownerId}|${chat}` : "mine";
    const replyTo = replyIn(thread);
    try { await send.file.mutateAsync({ chat, file, caption, voice, ...(ownerId ? { ownerId } : {}), ...(replyTo ? { replyTo } : {}) }); setReplying(null); } catch (e) { toast.error(errMsg(e, "Not sent")); throw e; }
  };
  const canAct = !!data?.canSend;
  const myActions = {
    onReply: canAct ? (m: WAMessage) => setReplying({ thread: "mine", m }) : undefined,
    onForward: st?.me?.status === "connected" ? setForwarding : undefined,
    onReact: canAct ? (m: WAMessage, emoji: string) => react.mutate({ messageId: m.id, emoji }, { onError: (e) => toast.error(errMsg(e, "Couldn't react")) }) : undefined,
    onDelete: canAct ? (m: WAMessage) => del.remove.mutate(m.id, { onSuccess: () => toast.success("Deleted from the CRM — it stays on WhatsApp"), onError: (e) => toast.error(errMsg(e, "Couldn't delete it")) }) : undefined,
    onRevoke: canAct ? (m: WAMessage) => del.revoke.mutate(m.id, { onSuccess: () => toast.success("Deleted for everyone"), onError: (e) => toast.error(errMsg(e, "Couldn't delete it for everyone")) }) : undefined,
  };
  const myMessages = mine.flatMap((t) => t.messages).sort((a, b) => String(a.at).localeCompare(String(b.at)));
  /** Older messages of your chat(s) with them, from your phone — they land a few seconds later. */
  const loadOlder = async () => {
    try {
      for (const t of mine) await older.mutateAsync(t.chat);
      toast.success("Asked your phone — older messages appear in a few seconds");
    } catch (e) { toast.error(errMsg(e, "Couldn't ask your phone")); }
  };

  const body = (large: boolean) => !data ? null : (
    <>
          <FollowupLine leadId={leadId} f={data.followup} />
          {data.canLink && (
            <>
              {data.canSend && myMessages.length > 0 && (
                <div className="flex justify-center border-b bg-muted/30 py-1.5">
                  <Button variant="ghost" size="sm" className="h-7 gap-1.5 text-xs" disabled={older.isPending} onClick={() => void loadOlder()}>
                    {older.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <History className="h-3.5 w-3.5" />}Load older messages
                  </Button>
                </div>
              )}
              <Thread messages={myMessages} className={large ? "h-[42dvh] md:h-[55vh]" : "max-h-96 min-h-32"} empty={data.linked ? "No messages with them yet" : "Your WhatsApp is not linked"} {...myActions} />
              {data.canSend && data.numbers.length > 0 && (
                <>
                  {data.numbers.length > 1 && (
                    <div className="flex items-center gap-2 border-t px-3 py-2 text-sm">
                      <span className="text-muted-foreground">To</span>
                      <Select value={number} onValueChange={setNumber}>
                        <SelectTrigger className="h-8 w-56"><SelectValue /></SelectTrigger>
                        <SelectContent>{data.numbers.map((n) => <SelectItem key={n} value={n}>+{n}</SelectItem>)}</SelectContent>
                      </Select>
                    </div>
                  )}
                  <Composer onSendText={sendText} onSendFile={sendFile} placeholder={`Message +${number}`}
                    replying={replying?.thread === "mine" ? replying.m : null} onCancelReply={() => setReplying(null)}
                    // Your team's saved messages and groups, as on the WhatsApp page (2026-12-13).
                    extra={number ? <SavedMessagesButton chat={number} inDialog={large} /> : undefined} />
                </>
              )}
              {data.canSend && data.numbers.length === 0 && <p className="border-t p-3 text-center text-xs text-muted-foreground">No phone number on their record</p>}
              {!data.linked && (
                <p className="border-t p-3 text-center text-xs text-muted-foreground">
                  <Link href="/whatsapp" className="text-primary hover:underline">Link your WhatsApp</Link> to message them from here
                </p>
              )}
            </>
          )}
          {others.map((t) => (
            <div key={`${t.ownerId}|${t.chat}`} className="border-t">
              <p className="bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground">
                {t.ownerName}&apos;s WhatsApp{t.phone ? ` · +${t.phone}` : ""} — {t.canReply ? "you are writing from it as Super Admin" : "read only"}
              </p>
              <Thread messages={t.messages} className={large ? "h-[36dvh] md:h-[45vh]" : "max-h-80"}
                onReply={t.canReply ? (m) => setReplying({ thread: `${t.ownerId}|${t.chat}`, m }) : undefined} />
              {t.canReply && (
                <Composer
                  onSendText={(text) => sendText(text, t.chat, t.ownerId)}
                  onSendFile={(file, caption, voice) => sendFile(file, caption, voice, t.chat, t.ownerId)}
                  placeholder={`Message from ${t.ownerName || "their"}'s WhatsApp`}
                  replying={replying?.thread === `${t.ownerId}|${t.chat}` ? replying.m : null} onCancelReply={() => setReplying(null)}
                />
              )}
            </div>
          ))}
    </>
  );

  if (popup) {
    const empty = !!data && !(data.threads?.length) && !data.canLink;
    return (
      // On a phone a drawer from the bottom (the user, 2026-12-13: "drawer instead of popup in mobile"), the
      // message box at its foot; on a computer the same big window as the card's.
      <>
      <ResponsiveDialog open={popup.open} onOpenChange={popup.onOpenChange}>
        <ResponsiveDialogContent desktopClassName="flex max-h-[92vh] max-w-3xl flex-col gap-0 overflow-hidden p-0">
          <ResponsiveDialogHeader className="border-b px-4 py-3 pr-12">
            <ResponsiveDialogTitle className="flex items-center gap-2 text-base"><MessageCircle className="h-4 w-4" style={{ color: WA_GREEN }} />{popup.title ? `${popup.title} · WhatsApp` : "WhatsApp"}</ResponsiveDialogTitle>
          </ResponsiveDialogHeader>
          <div className="min-h-0 flex-1 md:overflow-y-auto">
            {!data
              ? <p className="flex items-center justify-center gap-2 p-10 text-sm text-muted-foreground">{isLoading ? <><Loader2 className="h-4 w-4 animate-spin" />Loading the chat…</> : "Couldn't load this lead's WhatsApp"}</p>
              : empty
                ? <p className="p-10 text-center text-sm text-muted-foreground">No WhatsApp chat with this lead that you can read. <Link href="/whatsapp" className="text-primary hover:underline">Open WhatsApp</Link></p>
                : body(true)}
          </div>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
      <ForwardDialog message={forwarding} myId={st?.me?.phoneOwnerId || st?.me?.id || ""} onClose={() => setForwarding(null)} />
      </>
    );
  }
  return (
    <Card className="overflow-hidden border-border/50">
      <CardHeader className="border-b pb-3">
        <CardTitle className="flex items-center justify-between gap-2 text-base">
          <span className="flex items-center gap-2"><MessageCircle className="h-4 w-4" style={{ color: WA_GREEN }} />WhatsApp</span>
          <span className="flex items-center gap-3">
            <button type="button" onClick={() => setBig(true)} title="Open in a bigger window" aria-label="Open WhatsApp in a bigger window"
              className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
              <Maximize2 className="h-4 w-4" />
            </button>
            <Link href="/whatsapp" className="text-xs font-normal text-primary hover:underline">All chats</Link>
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        {!big && body(false)}
      </CardContent>
      <Dialog open={big} onOpenChange={setBig}>
        <DialogContent className="flex max-h-[92vh] max-w-3xl flex-col gap-0 overflow-hidden p-0">
          <DialogHeader className="border-b px-4 py-3">
            <DialogTitle className="flex items-center gap-2 text-base"><MessageCircle className="h-4 w-4" style={{ color: WA_GREEN }} />WhatsApp</DialogTitle>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-y-auto">{body(true)}</div>
        </DialogContent>
      </Dialog>
      <ForwardDialog message={forwarding} myId={st?.me?.phoneOwnerId || st?.me?.id || ""} onClose={() => setForwarding(null)} />
    </Card>
  );
}
