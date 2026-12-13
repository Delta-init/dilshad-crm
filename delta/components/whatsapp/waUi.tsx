"use client";

import { Fragment, useEffect, useRef, useState, type ClipboardEvent, type ChangeEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { Ban, Check, CheckCheck, ChevronDown, Clock, FileText, Forward, Info, Loader2, Mic, Paperclip, Reply, RotateCcw, SendHorizontal, Smile, SmilePlus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import type { WAMedia, WAMessage } from "@/hooks/useWhatsApp";

/* ────────────────────────────────────────────────────────────────────────────
   The pieces both WhatsApp screens share — the WhatsApp page and the lead
   page's card: a chat's messages, and the box to write one. As CS
   Portal's (frontend/src/components/whatsapp/waUi.jsx), 2026-10-27.
──────────────────────────────────────────────────────────────────────────── */

export const WA_GREEN = "#25D366";
const time = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "");
const dayOf = (iso?: string) => (iso ? new Date(iso).toDateString() : "");
const dayLabel = (iso?: string) => {
  if (!iso) return "";
  const d = new Date(iso), today = new Date();
  const yesterday = new Date(); yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
};
export const shortTime = (iso?: string) => {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? time(iso) : d.toLocaleDateString("en-GB", { day: "2-digit", month: "short" });
};

const KIND: Record<string, string> = { image: "📷 Photo", sticker: "🔖 Sticker", video: "🎥 Video", audio: "🎵 Audio", document: "📄 Document" };

function Media({ media }: { media: WAMedia | null }) {
  const [broken, setBroken] = useState(false);
  if (!media) return null;
  const src = media.url;
  if (!src) return <p className="text-xs italic opacity-70">{media.type === "document" ? media.fileName || "Document" : "File"} — not kept (too large)</p>;
  // A file the server no longer has shows as such, never as an empty space.
  if (broken) return <p className="text-xs italic opacity-70">{KIND[media.type] || "File"} — couldn&apos;t load</p>;
  const fail = () => setBroken(true);
  // eslint-disable-next-line @next/next/no-img-element
  if (media.type === "sticker") return <img src={src} alt="Sticker" onError={fail} className="h-36 w-36 object-contain" />;
  if (media.type === "image") {
    // eslint-disable-next-line @next/next/no-img-element
    return <a href={src} target="_blank" rel="noopener noreferrer"><img src={src} alt="" onError={fail} className="mb-1 max-h-64 max-w-full rounded-md object-contain" /></a>;
  }
  if (media.type === "video") return <video src={src} controls onError={fail} className="mb-1 max-h-64 max-w-full rounded-md" />;
  if (media.type === "audio") return <audio src={src} controls onError={fail} className="mb-1 w-60 max-w-full" />;
  return (
    <a href={src} target="_blank" rel="noopener noreferrer" className="mb-1 inline-flex items-center gap-1.5 rounded-md bg-black/5 px-2 py-1.5 text-xs font-medium hover:bg-black/10 dark:bg-white/10">
      <FileText className="h-4 w-4" />{media.fileName || "Document"}
    </a>
  );
}

/** Who sent it, for the line under a message: automatic (which), a saved message picked (which), or the person. */
function sentLine(m: WAMessage, out: boolean): string {
  if (m.pending === "queued") return "Waiting to send · ";
  if (m.pending === "sending") return "Sending… · ";
  if (m.pending === "failed") return `Not sent — ${m.failedReason || "try again"} · `;
  if (m.auto) return m.auto.kind === "first_reply" ? `Auto first reply · ${m.auto.step} of ${m.auto.of} · `
    : m.auto.kind === "keyword" ? `Auto keyword reply${m.auto.of > 1 ? ` · ${m.auto.step} of ${m.auto.of}` : ""} · ` : `Auto follow-up · step ${m.auto.step} of ${m.auto.of} · `;
  const saved = m.saved ? (m.saved.kind === "library" ? `${m.saved.title || "Saved message"} (saved) · ` : m.saved.kind === "first_reply" ? `First reply ${m.saved.step} (saved) · ` : `Follow-up ${m.saved.step} (saved) · `) : "";
  return saved + (out && m.sentByName ? `${m.sentByName} · ` : "");
}

/** Forward on a message — shown on hover, and always on a touch screen. */
function ForwardButton({ onClick, out }: { onClick: () => void; out: boolean }) {
  return (
    <button type="button" onClick={onClick} aria-label="Forward" title="Forward"
      className={cn("self-center rounded-full bg-background/80 p-1.5 text-muted-foreground shadow-sm hover:text-foreground [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:none)]:hidden [@media(hover:none)]:group-data-[held=true]:inline-flex",
        out ? "order-first mr-1" : "ml-1")}>
      <Forward className="h-3.5 w-3.5" />
    </button>
  );
}

/** Reply on a message (2026-12-13) — shown on hover, and always on a touch screen. */
function ReplyButton({ onClick, out }: { onClick: () => void; out: boolean }) {
  return (
    <button type="button" onClick={onClick} aria-label="Reply" title="Reply"
      className={cn("self-center rounded-full bg-background/80 p-1.5 text-muted-foreground shadow-sm hover:text-foreground [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:none)]:hidden [@media(hover:none)]:group-data-[held=true]:inline-flex",
        out ? "order-first mr-1" : "ml-1")}>
      <Reply className="h-3.5 w-3.5" />
    </button>
  );
}

/** Over a reply: the message it answers, as WhatsApp shows it — whose, and its words. */
function QuoteBox({ quote, out }: { quote: NonNullable<WAMessage["quote"]>; out: boolean }) {
  return (
    <div className={cn("mb-1 rounded-md border-l-4 px-2 py-1 text-xs", quote.fromMe ? "border-emerald-500" : "border-sky-500",
      out ? "bg-emerald-950/5 dark:bg-black/20" : "bg-black/5 dark:bg-white/5")}>
      <p className={cn("font-semibold", quote.fromMe ? "text-emerald-700 dark:text-emerald-400" : "text-sky-700 dark:text-sky-400")}>{quote.fromMe ? "You" : "Them"}</p>
      <p className="line-clamp-3 whitespace-pre-wrap break-words opacity-80">{quote.body || "A message"}</p>
    </div>
  );
}

/** Above the message box while replying (2026-12-13): the message being answered, and ✕ to stop replying. */
export function ReplyBar({ m, onCancel }: { m: WAMessage; onCancel: () => void }) {
  return (
    <div className="flex items-center gap-2 border-t bg-muted/60 px-3 py-2">
      <Reply className="h-4 w-4 shrink-0 text-emerald-600" />
      <div className="min-w-0 flex-1 rounded-md border-l-4 border-emerald-500 bg-background/70 px-2 py-1 text-xs">
        <p className="font-semibold text-emerald-700 dark:text-emerald-400">Replying to {m.direction === "out" ? "your message" : "them"}</p>
        <p className="truncate text-muted-foreground">{m.body || "A message"}</p>
      </div>
      <button type="button" onClick={onCancel} aria-label="Stop replying" title="Stop replying" className="rounded-full p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

/** What a chat's messages can do, where the reader may: reply, forward, react, and — one that didn't go — send again or remove. */
export interface MessageActions {
  /** Reply to it: a quote over what is sent next (2026-12-13). */
  onReply?: (m: WAMessage) => void;
  onForward?: (m: WAMessage) => void;
  onReact?: (m: WAMessage, emoji: string) => void;
  onRetry?: (m: WAMessage) => void;
  onRemove?: (m: WAMessage) => void;
  /** Delete it from the CRM's chat (it stays on WhatsApp); a Super Admin can put a deleted one back. */
  onDelete?: (m: WAMessage) => void;
  onRestore?: (m: WAMessage) => void;
  /** Delete one of ours for everyone — on WhatsApp itself, so the client loses it. It cannot be undone. */
  onRevoke?: (m: WAMessage) => void;
}

/** WhatsApp deletes a message for everyone only within about two days. */
const REVOKE_WINDOW_MS = 48 * 3_600_000;

/**
 * Delete on a message — shown on hover, and always on a touch screen. Two ways: from the CRM only (it stays on
 * WhatsApp), and — one of ours, within two days — for everyone, on WhatsApp itself. Each asks before it goes.
 */
function DeleteButton({ m, out, onDelete, onRevoke }: { m: WAMessage; out: boolean; onDelete?: (m: WAMessage) => void; onRevoke?: (m: WAMessage) => void }) {
  const [open, setOpen] = useState(false);
  const [sure, setSure] = useState(false);
  const canRevoke = !!onRevoke && out && !m.revoked && !m.call && Date.now() - Date.parse(m.at) < REVOKE_WINDOW_MS;
  if (!onDelete && !canRevoke) return null;
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setSure(false); }}>
      <PopoverTrigger asChild>
        <button type="button" aria-label="Delete" title="Delete"
          className={cn("self-center rounded-full bg-background/80 p-1.5 text-muted-foreground shadow-sm hover:text-destructive [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:none)]:hidden [@media(hover:none)]:group-data-[held=true]:inline-flex",
            open && "!opacity-100", out ? "order-first mr-1" : "ml-1")}>
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="center" className="w-64 space-y-2 p-3 text-xs">
        {sure ? (
          <>
            <p className="font-semibold">Delete for everyone?</p>
            <p className="text-muted-foreground">It is removed on WhatsApp — the client no longer sees it. This cannot be undone.</p>
            <div className="flex justify-end gap-2">
              <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setSure(false)}>Back</Button>
              <Button type="button" size="sm" variant="destructive" className="h-7 px-2 text-xs" onClick={() => { setOpen(false); setSure(false); onRevoke!(m); }}>Delete for everyone</Button>
            </div>
          </>
        ) : (
          <>
            <p className="font-semibold">Delete this message?</p>
            {onDelete && (
              <button type="button" className="w-full rounded-md border px-2.5 py-2 text-left hover:bg-muted" onClick={() => { setOpen(false); onDelete(m); }}>
                <span className="font-medium">Delete from the CRM</span>
                <span className="block text-muted-foreground">Hidden from the chat here. It stays on WhatsApp — on the phone and theirs.</span>
              </button>
            )}
            {canRevoke && (
              <button type="button" className="w-full rounded-md border border-destructive/40 px-2.5 py-2 text-left hover:bg-destructive/10" onClick={() => setSure(true)}>
                <span className="font-medium text-destructive">Delete for everyone</span>
                <span className="block text-muted-foreground">Removed on WhatsApp too, for the client as well.</span>
              </button>
            )}
            <div className="flex justify-end"><Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setOpen(false)}>Keep</Button></div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");

/** A message's info: when it went, was delivered and read, who sent it and how. */
function InfoButton({ m, out }: { m: WAMessage; out: boolean }) {
  const [open, setOpen] = useState(false);
  const how = m.auto ? (m.auto.kind === "first_reply" ? "Automatic first reply" : m.auto.kind === "keyword" ? "Automatic keyword reply" : `Automatic follow-up ${m.auto.step} of ${m.auto.of}`)
    : m.saved ? (m.saved.kind === "library" ? `Saved message${m.saved.title ? ` “${m.saved.title}”` : ""}` : m.saved.kind === "first_reply" ? `First reply, part ${m.saved.step}` : `Follow-up step ${m.saved.step}`) + ", sent by hand"
    : m.forwarded ? "Forwarded" : "";
  const ack = m.ack ?? 0;
  const rows: [string, string][] = [
    [out ? "Sent" : "Received", when(m.at)],
    ...(out ? [
      ["Delivered", m.ackAt?.delivered ? when(m.ackAt.delivered) : ack >= 3 ? "Yes (time not kept)" : ack >= 2 ? "Not yet" : "Unknown"],
      ["Read", m.ackAt?.read ? when(m.ackAt.read) : ack >= 4 ? "Yes (time not kept)" : ack >= 2 ? "Not yet" : "Unknown"],
      ["Sent by", m.sentByName || m.senderName || "—"],
    ] as [string, string][] : [["From", m.senderName || "—"] as [string, string]]),
    ...(how ? [["How", how] as [string, string]] : []),
    ...(m.media ? [["File", `${m.media.fileName || m.media.type}${m.media.size ? ` · ${Math.max(1, Math.round(m.media.size / 1024))} KB` : ""}`] as [string, string]] : []),
    ...(m.reactions?.length ? [["Reactions", m.reactions.map((r) => `${r.emoji} ${r.from === "me" ? "us" : "them"}`).join("  ")] as [string, string]] : []),
    ...(m.history ? [["Note", "Came with the past chats when the phone was linked"] as [string, string]] : []),
    ...(m.revoked ? [["Deleted for everyone", `${m.revoked.byName ? `${m.revoked.byName} · ` : ""}${when(m.revoked.at)}`] as [string, string]] : []),
    ...(m.deleted ? [["Deleted from the CRM", `${m.deleted.byName ? `${m.deleted.byName} · ` : ""}${when(m.deleted.at)}`] as [string, string]] : []),
  ];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label="Message info" title="Message info"
          className={cn("self-center rounded-full bg-background/80 p-1.5 text-muted-foreground shadow-sm hover:text-foreground [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:none)]:hidden [@media(hover:none)]:group-data-[held=true]:inline-flex",
            open && "!opacity-100", out ? "order-first mr-1" : "ml-1")}>
          <Info className="h-3.5 w-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="center" className="w-72 p-3 text-xs">
        <p className="mb-2 font-semibold">Message info</p>
        <dl className="space-y-1">
          {rows.map(([k, v]) => (
            <div key={k} className="flex gap-2"><dt className="w-28 shrink-0 text-muted-foreground">{k}</dt><dd className="min-w-0 flex-1 break-words">{v}</dd></div>
          ))}
        </dl>
      </PopoverContent>
    </Popover>
  );
}

/** On a message deleted for everyone: who did it and when (its words are there only for a Super Admin). */
function RevokedLine({ m }: { m: WAMessage }) {
  if (!m.revoked) return null;
  return (
    <p className="mt-1 flex flex-wrap items-center justify-end gap-x-1.5 text-[11px] font-medium text-rose-600 dark:text-rose-400">
      <Ban className="h-3 w-3" />Deleted for everyone{m.revoked.byName ? ` by ${m.revoked.byName}` : ""} · {when(m.revoked.at)}
    </p>
  );
}

/** On a deleted message, as a Super Admin sees it: who deleted it and when, and Restore. */
function DeletedLine({ m, onRestore }: { m: WAMessage; onRestore?: (m: WAMessage) => void }) {
  if (!m.deleted) return null;
  return (
    <p className="mt-1 flex flex-wrap items-center justify-end gap-x-2 text-[11px] font-medium text-rose-600 dark:text-rose-400">
      <Trash2 className="h-3 w-3" />Deleted{m.deleted.byName ? ` by ${m.deleted.byName}` : ""} · {new Date(m.deleted.at).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
      {onRestore && <button type="button" onClick={() => onRestore(m)} className="flex items-center gap-1 text-primary hover:underline"><RotateCcw className="h-3 w-3" />Restore</button>}
    </p>
  );
}

/** The ticks on one of ours, as on WhatsApp: one sent, two delivered, two blue read. Nothing where WhatsApp never said. */
function Ticks({ m }: { m: WAMessage }) {
  if (m.direction !== "out" || m.pending) return m.pending === "queued" ? <Clock className="ml-1 inline h-3 w-3 align-[-2px]" aria-label="Waiting to send" /> : null;
  if (!m.ack || m.ack < 2) return null;
  if (m.ack === 2) return <Check className="ml-1 inline h-3.5 w-3.5 align-[-3px]" aria-label="Sent" />;
  return <CheckCheck className={cn("ml-1 inline h-3.5 w-3.5 align-[-3px]", m.ack >= 4 && "text-sky-500 opacity-100")} aria-label={m.ack >= 4 ? "Read" : "Delivered"} />;
}

const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

/** React to a message — shown on hover, and always on a touch screen. Your own reaction pressed again takes it off. */
function ReactButton({ m, out, onReact }: { m: WAMessage; out: boolean; onReact: (m: WAMessage, emoji: string) => void }) {
  const [open, setOpen] = useState(false);
  const mine = m.reactions?.find((r) => r.from === "me")?.emoji ?? "";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label="React" title="React"
          className={cn("self-center rounded-full bg-background/80 p-1.5 text-muted-foreground shadow-sm hover:text-foreground [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:none)]:hidden [@media(hover:none)]:group-data-[held=true]:inline-flex",
            open && "!opacity-100", out ? "order-first mr-1" : "ml-1")}>
          <SmilePlus className="h-3.5 w-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="center" className="flex w-auto gap-1 p-1.5">
        {QUICK_REACTIONS.map((e) => (
          <button key={e} type="button" onClick={() => { onReact(m, mine === e ? "" : e); setOpen(false); }}
            className={cn("rounded-full px-1.5 py-0.5 text-xl leading-none hover:bg-muted", mine === e && "bg-primary/15 ring-1 ring-primary/40")}
            aria-label={mine === e ? `Remove ${e}` : `React ${e}`}>{e}</button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

/** The reactions on a message, under its bubble. */
function Reactions({ m, out }: { m: WAMessage; out: boolean }) {
  if (!m.reactions?.length) return null;
  return (
    <div className={cn("-mt-1.5 flex gap-1 px-2", out ? "justify-end" : "justify-start")}>
      {m.reactions.map((r) => (
        <span key={r.from} title={r.from === "me" ? "Your reaction" : "Their reaction"}
          className="rounded-full border border-border bg-background px-1.5 py-0.5 text-sm leading-none shadow-sm">{r.emoji}</span>
      ))}
    </div>
  );
}

/** Under one that didn't go: send it again, or take it out of the queue. */
function FailedActions({ m, onRetry, onRemove }: { m: WAMessage; onRetry?: (m: WAMessage) => void; onRemove?: (m: WAMessage) => void }) {
  if (m.pending !== "failed" || !m.outboxId || (!onRetry && !onRemove)) return null;
  return (
    <div className="mt-1 flex justify-end gap-3 text-[11px] font-medium">
      {onRetry && <button type="button" onClick={() => onRetry(m)} className="flex items-center gap-1 text-primary hover:underline"><RotateCcw className="h-3 w-3" />Send again</button>}
      {onRemove && <button type="button" onClick={() => onRemove(m)} className="flex items-center gap-1 text-muted-foreground hover:underline"><Trash2 className="h-3 w-3" />Remove</button>}
    </div>
  );
}

/**
 * On a touch screen (2026-12-13) a message's buttons (reply, forward, react, delete, info) show only once it is pressed
 * and held, as on WhatsApp; a touch anywhere else hides them. With a mouse they show on hover as before.
 */
function useHoldToShow() {
  const [held, setHeld] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const row = useRef<HTMLDivElement | null>(null);
  const cancel = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null; } };
  useEffect(() => {
    if (!held) return undefined;
    const away = (e: TouchEvent | MouseEvent) => {
      const t = e.target as Element | null;
      // Not while one of its own menus (react, delete) is open over the page.
      if (!t || row.current?.contains(t) || t.closest("[data-radix-popper-content-wrapper],[role=dialog],[role=menu]")) return;
      setHeld(false);
    };
    document.addEventListener("touchstart", away, { passive: true });
    document.addEventListener("mousedown", away);
    return () => { document.removeEventListener("touchstart", away); document.removeEventListener("mousedown", away); };
  }, [held]);
  useEffect(() => cancel, []);
  return {
    ref: row,
    "data-held": held ? "true" : "false",
    onTouchStart: () => { cancel(); timer.current = setTimeout(() => { setHeld(true); navigator.vibrate?.(15); }, 450); },
    onTouchEnd: cancel,
    onTouchMove: cancel,
    onTouchCancel: cancel,
    onContextMenu: (e: ReactMouseEvent) => { if (window.matchMedia("(hover: none)").matches) e.preventDefault(); },
  };
}

export function MessageBubble({ m, onReply, onForward, onReact, onRetry, onRemove, onDelete, onRestore, onRevoke }: { m: WAMessage } & MessageActions) {
  const out = m.direction === "out";
  // What can be done to it: nothing while it hasn't gone or once it is deleted, and a call is only a line.
  const live = !m.pending && !m.call && !m.deleted && !m.revoked;
  const deletable = !m.pending && !m.deleted;
  const info = !m.pending && !m.call;
  const label = m.media && ["📷 Photo", "🎥 Video", "🎵 Audio", "🎤 Voice note", "🔖 Sticker"].includes(m.body);
  const hold = useHoldToShow();
  if (m.media?.type === "sticker" && m.media.url) {
    // A sticker stands on its own, as on WhatsApp: no bubble, its time underneath.
    return (
      <div {...hold} className={cn("group flex [@media(hover:none)]:select-none [@media(hover:none)]:[-webkit-touch-callout:none]", out ? "justify-end" : "justify-start")}>
        <div className={cn("flex max-w-[78%] flex-col", out ? "items-end" : "items-start")}>
          <Media media={m.media} />
          <span className="mt-0.5 rounded-md bg-background/80 px-1.5 text-[10px] text-muted-foreground">
            {out && m.sentByName ? `${m.sentByName} · ` : ""}{time(m.at)}<Ticks m={m} />
          </span>
          <Reactions m={m} out={out} />
          <RevokedLine m={m} />
          <DeletedLine m={m} onRestore={onRestore} />
        </div>
        {onReply && live && <ReplyButton out={out} onClick={() => onReply(m)} />}
        {onForward && live && <ForwardButton out={out} onClick={() => onForward(m)} />}
        {onReact && live && <ReactButton m={m} out={out} onReact={onReact} />}
        {deletable && <DeleteButton m={m} out={out} onDelete={onDelete} onRevoke={onRevoke} />}
        {info && <InfoButton m={m} out={out} />}
      </div>
    );
  }
  return (
    <div {...hold} className={cn("group flex [@media(hover:none)]:select-none [@media(hover:none)]:[-webkit-touch-callout:none]", out ? "justify-end" : "justify-start")}>
     <div className="flex max-w-[78%] flex-col">
      <div className={cn(
        "rounded-2xl px-3 py-2 text-sm shadow-sm",
        (m.pending === "sending" || m.pending === "queued") && "opacity-70",
        m.call?.status === "missed" && "font-medium text-rose-700 dark:text-rose-300",
        m.deleted && "opacity-60 outline-dashed outline-1 outline-rose-400",
        m.revoked && !m.deleted && "outline-dashed outline-1 outline-rose-400/70",
        m.pending === "failed" && "ring-1 ring-rose-400",
        out ? "rounded-br-md bg-[#d9fdd3] text-slate-900 dark:bg-emerald-900/70 dark:text-emerald-50" : "rounded-bl-md bg-white text-slate-900 dark:bg-zinc-800 dark:text-zinc-100",
      )}>
        {m.forwarded && <p className="mb-0.5 flex items-center gap-1 text-[11px] italic opacity-60"><Forward className="h-3 w-3" />Forwarded</p>}
        {m.quote && <QuoteBox quote={m.quote} out={out} />}
        <Media media={m.media} />
        {!label && m.body && <p className="whitespace-pre-wrap break-words">{m.body}</p>}
        <p className={cn("mt-0.5 text-right text-[10px]", m.pending === "failed" ? "font-medium text-rose-600" : "opacity-60")}>
          {sentLine(m, out)}{time(m.at)}<Ticks m={m} />
        </p>
      </div>
      <Reactions m={m} out={out} />
      <FailedActions m={m} onRetry={onRetry} onRemove={onRemove} />
      <RevokedLine m={m} />
      <DeletedLine m={m} onRestore={onRestore} />
     </div>
      {onReply && live && <ReplyButton out={out} onClick={() => onReply(m)} />}
      {onForward && live && <ForwardButton out={out} onClick={() => onForward(m)} />}
      {onReact && live && <ReactButton m={m} out={out} onReact={onReact} />}
      {deletable && <DeleteButton m={m} out={out} onDelete={onDelete} onRevoke={onRevoke} />}
      {info && <InfoButton m={m} out={out} />}
    </div>
  );
}

/** A chat's messages, with a line for each day, kept scrolled to the newest. */
export function Thread({ messages = [], empty = "No messages yet", className = "", onReply, onForward, onReact, onRetry, onRemove, onDelete, onRestore, onRevoke }: {
  messages?: WAMessage[]; empty?: string; className?: string;
  /** Forward on each message — where the reader has a linked WhatsApp of their own to send it from. */
} & MessageActions) {
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const last = messages[messages.length - 1]?.id;
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [last]);
  // Scrolled up to read older ones (2026-12-12): a button back down to the newest.
  const [away, setAway] = useState(false);
  const onScroll = () => { const el = box.current; if (el) setAway(el.scrollHeight - el.scrollTop - el.clientHeight > 160); };
  const toLatest = () => { const el = box.current; if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" }); };
  return (
    <div className={cn("relative flex flex-col", className)}>
    <div ref={box} onScroll={onScroll} className="min-h-0 flex-1 space-y-2 overflow-y-auto bg-[#efeae2] p-3 dark:bg-zinc-950">
      {messages.length === 0 && <p className="py-10 text-center text-sm text-muted-foreground">{empty}</p>}
      {messages.map((m, i) => (
        <Fragment key={m.id}>
          {dayOf(m.at) !== dayOf(messages[i - 1]?.at) && (
            <div className="flex justify-center"><span className="rounded-md bg-background/90 px-2 py-0.5 text-[11px] text-muted-foreground shadow-sm">{dayLabel(m.at)}</span></div>
          )}
          <MessageBubble m={m} onReply={onReply} onForward={onForward} onReact={onReact} onRetry={onRetry} onRemove={onRemove} onDelete={onDelete} onRestore={onRestore} onRevoke={onRevoke} />
        </Fragment>
      ))}
      <div ref={end} />
    </div>
      {away && (
        <button type="button" onClick={toLatest} title="Latest messages" aria-label="Scroll to the latest messages"
          className="absolute bottom-3 right-3 flex h-9 w-9 items-center justify-center rounded-full border bg-background text-muted-foreground shadow-md hover:text-foreground">
          <ChevronDown className="h-5 w-5" />
        </button>
      )}
    </div>
  );
}

/** The emoji panel's emojis, by group (space-separated: some are several characters). */
const EMOJI = [
  ["Smileys", "😀 😃 😄 😁 😆 😅 😂 🤣 😊 😇 🙂 🙃 😉 😌 😍 🥰 😘 😋 😛 😜 🤪 🤓 😎 🤩 🥳 😏 😒 😞 😔 😟 😕 🙁 😣 😖 😫 😩 🥺 😢 😭 😤 😠 😡 🤯 😳 😱 😨 😰 😥 😓 🤗 🤔 🤭 🤫 😶 😐 😑 😬 🙄 😯 😮 😲 🥱 😴 😪 😵 🤐 🥴 🤢 🤧 😷 🤒 🤕"],
  ["Hands", "👍 👎 👌 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ ✋ 🤚 🖐️ 👋 🤝 🙏 👏 🙌 👐 🤲 💪 ✍️"],
  ["Hearts", "❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝"],
  ["Things", "🎉 🎊 🎁 🏆 🥇 ⭐ 🌟 ✨ 🔥 💯 ✅ ✔️ ❌ ⚠️ ❗ ❓ 💡 📌 📍 📅 ⏰ ⌛ 📞 📱 💻 📧 📝 📚 🎓 💰 💵 💳 📈 📉 🚀 🌙 ☀️ 🌹 ☕"],
].map(([name, list]) => ({ name: name!, list: list!.split(" ") }));

/* Voice notes, recorded here. The server sends Opus as a WhatsApp voice note — Firefox records it in Ogg; Chrome,
   Edge and a current Safari in WebM (the server re-wraps it); an older Safari only records MP4, which goes as plain
   audio. Five minutes at most. */
const VOICE_TYPES = ["audio/ogg;codecs=opus", "audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
const VOICE_EXT: Record<string, string> = { "audio/ogg": "ogg", "audio/webm": "webm", "audio/mp4": "m4a" };
const MAX_VOICE_S = 300;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const canRecord = () => typeof window !== "undefined" && typeof window.MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
const fmtSize = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

type Rec = { recorder: MediaRecorder; stream: MediaStream; chunks: Blob[]; timer: ReturnType<typeof setInterval> };

/** The microphone while a voice note is recorded: start, the seconds so far, and finish (keep → the recording, or null). */
function useVoiceRecorder() {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const rec = useRef<Rec | null>(null);
  const release = (r: Rec | null) => { if (r) { clearInterval(r.timer); r.stream.getTracks().forEach((t) => t.stop()); } };
  const start = async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mimeType = VOICE_TYPES.find((t) => window.MediaRecorder.isTypeSupported?.(t));
    let recorder: MediaRecorder;
    // Speech needs little: 32 kbps keeps five minutes near a megabyte.
    try { recorder = new window.MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32000 }); } catch (e) { stream.getTracks().forEach((t) => t.stop()); throw e; }
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
    recorder.start(250);
    const began = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - began) / 1000)), 250);
    rec.current = { recorder, stream, chunks, timer };
    setSeconds(0);
    setRecording(true);
  };
  const finish = (keep: boolean) => new Promise<Blob | null>((resolve) => {
    const r = rec.current;
    if (!r) { resolve(null); return; }
    rec.current = null;
    const done = () => {
      release(r);
      setRecording(false);
      setSeconds(0);
      const type = r.recorder.mimeType || r.chunks[0]?.type || "audio/webm";
      resolve(keep && r.chunks.length ? new Blob(r.chunks, { type }) : null);
    };
    if (r.recorder.state === "inactive") done();
    else { r.recorder.onstop = done; r.recorder.stop(); }
  });
  useEffect(() => () => release(rec.current), []);
  return { recording, seconds, start, finish };
}

/** The file about to go: a photo shows itself, anything else its name and size. */
function Attachment({ file, onRemove, disabled }: { file: File; onRemove: () => void; disabled: boolean }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!file.type.startsWith("image/")) { setUrl(""); return undefined; }
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  return (
    <div className="flex items-center gap-3 border-t bg-card px-3 py-2">
      {url
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={url} alt="" className="h-14 w-14 shrink-0 rounded-md border object-cover" />
        : <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-md border bg-muted text-muted-foreground"><FileText className="h-6 w-6" /></span>}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{file.name || "Pasted image"}</p>
        <p className="text-xs text-muted-foreground">{fmtSize(file.size)} · what you write below goes with it</p>
      </div>
      <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0" disabled={disabled} onClick={onRemove} aria-label="Remove the file">
        <X className="h-4 w-4" />
      </Button>
    </div>
  );
}

/**
 * Write a message, attach a file, or record a voice note. A file — picked with the clip, pasted (a screenshot) or
 * dropped on the box — waits above the box to be checked, with what is written as its caption, until Send (up to
 * 25 MB). With nothing written the microphone takes Send's place, as on WhatsApp: tap it to record, then send or
 * throw the recording away. Enter sends; Shift+Enter is a new line; the smiley opens emojis where the cursor is.
 */
export function Composer({ onSendText, onSendFile, disabled = false, placeholder = "Write a message", extra, replying, onCancelReply }: {
  onSendText: (text: string) => Promise<void>;
  onSendFile: (file: File, caption: string, voice?: boolean) => Promise<void>;
  disabled?: boolean;
  placeholder?: string;
  /** More buttons beside the clip — the saved messages on the WhatsApp page. */
  extra?: ReactNode;
  /** The message being replied to (2026-12-13): shown over the box, ✕ to stop replying. */
  replying?: WAMessage | null;
  onCancelReply?: () => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const voice = useVoiceRecorder();
  const addEmoji = (emoji: string) => {
    const box = textRef.current;
    const start = box?.selectionStart ?? text.length;
    const end = box?.selectionEnd ?? text.length;
    setText((t) => t.slice(0, start) + emoji + t.slice(end));
    requestAnimationFrame(() => {
      if (!box) return;
      box.focus();
      box.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  };
  const run = async (fn: () => Promise<void>, clear = true) => {
    setBusy(true);
    try { await fn(); if (clear) { setText(""); setFile(null); } } catch { /* the caller says what went wrong */ } finally { setBusy(false); }
  };
  const attach = (f: File | undefined) => {
    if (!f) return;
    if (f.size > MAX_FILE_BYTES) { toast.error(`${f.name || "That file"} is ${fmtSize(f.size)} — files up to 25 MB`); return; }
    setFile(f);
    textRef.current?.focus();
  };
  /*
   * Sent the moment Send is pressed (2026-10-29): the box clears at once and the next message can be written while this
   * one goes — it shows in the chat as "Sending…". If it doesn't go, what was written comes back to the box (unless
   * something new has been written there meanwhile).
   */
  const send = () => {
    const t = text.trim();
    const f = file;
    if (!f && !t) return;
    setText("");
    setFile(null);
    textRef.current?.focus();
    void (f ? onSendFile(f, t) : onSendText(t)).catch(() => {
      setText((now) => (now.trim() ? now : t));
      if (f) setFile((now) => now ?? f);
    });
  };
  const pick = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    attach(f);
  };
  // A screenshot pasted in becomes the attachment; pasted text stays text.
  const paste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const f = e.clipboardData?.files?.[0];
    if (f) { e.preventDefault(); attach(f); }
  };
  const record = async () => {
    try { await voice.start(); } catch (e) {
      const err = e as { name?: string; message?: string };
      toast.error(err?.name === "NotAllowedError" ? "Allow the microphone for this site to record a voice note" : `Can't record here — ${err?.message || "no microphone"}`);
    }
  };
  const sendVoice = async () => {
    const blob = await voice.finish(true);
    if (!blob) return;
    const type = blob.type.split(";")[0]!;
    const note = new File([blob], `voice-note.${VOICE_EXT[type] || "webm"}`, { type: blob.type });
    void run(() => onSendFile(note, "", true), false);
  };
  // Five minutes is a voice note's limit here: it goes as it is.
  useEffect(() => { if (voice.recording && voice.seconds >= MAX_VOICE_S) void sendVoice(); });

  if (voice.recording) {
    return (
      <div className="flex items-center gap-2 border-t bg-muted/50 p-2">
        <Button type="button" variant="ghost" size="icon" className="h-9 w-9 shrink-0 text-rose-600 hover:text-rose-700" onClick={() => void voice.finish(false)} aria-label="Throw the recording away">
          <Trash2 className="h-4 w-4" />
        </Button>
        <div className="flex flex-1 items-center gap-2 rounded-md border bg-card px-3 py-2 text-sm">
          <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-rose-500" />
          Recording <span className={cn("tabular-nums", voice.seconds >= MAX_VOICE_S - 30 ? "text-rose-600" : "text-muted-foreground")}>{clock(voice.seconds)}</span>
          <span className="ml-auto hidden text-xs text-muted-foreground sm:inline">up to {clock(MAX_VOICE_S)}</span>
        </div>
        <Button type="button" size="icon" className="h-9 w-9 shrink-0 text-white" style={{ backgroundColor: WA_GREEN }} onClick={() => void sendVoice()} aria-label="Send the voice note">
          <SendHorizontal className="h-4 w-4" />
        </Button>
      </div>
    );
  }

  const canSend = !!file || !!text.trim();
  return (
    <div
      className={dragging ? "ring-2 ring-inset ring-emerald-400" : undefined}
      onDragOver={(e) => { if (e.dataTransfer?.types?.includes("Files")) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => { const f = e.dataTransfer?.files?.[0]; setDragging(false); if (f) { e.preventDefault(); attach(f); } }}
    >
      {replying && onCancelReply && <ReplyBar m={replying} onCancel={onCancelReply} />}
      {file && <Attachment file={file} onRemove={() => setFile(null)} disabled={busy} />}
      <div className="flex items-end gap-2 border-t bg-muted/50 p-2">
        <input ref={fileRef} type="file" className="hidden" onChange={pick} />
        <Popover>
          <PopoverTrigger asChild>
            <Button type="button" variant="ghost" size="icon" className="h-9 w-9 shrink-0" disabled={disabled || busy} aria-label="Emoji">
              <Smile className="h-4 w-4" />
            </Button>
          </PopoverTrigger>
          <PopoverContent side="top" align="start" className="w-80 p-2">
            <div className="max-h-64 space-y-2 overflow-y-auto">
              {EMOJI.map((g) => (
                <div key={g.name}>
                  <p className="px-1 pb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{g.name}</p>
                  <div className="grid grid-cols-8 gap-0.5">
                    {g.list.map((e) => (
                      <button key={e} type="button" onClick={() => addEmoji(e)} className="rounded p-1 text-xl leading-none hover:bg-muted">{e}</button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </PopoverContent>
        </Popover>
        <Button type="button" variant="ghost" size="icon" className="h-9 w-9 shrink-0" disabled={disabled || busy} onClick={() => fileRef.current?.click()} aria-label="Attach a file">
          <Paperclip className="h-4 w-4" />
        </Button>
        {extra}
        <Textarea ref={textRef} value={text} onChange={(e) => setText(e.target.value)} rows={1} disabled={disabled || busy} placeholder={file ? "Add a caption (optional)" : placeholder}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
          onPaste={paste}
          className="max-h-32 min-h-9 resize-none bg-card py-2" />
        {canSend || busy || !canRecord() ? (
          <Button type="button" size="icon" className="h-9 w-9 shrink-0 text-white" style={{ backgroundColor: WA_GREEN }} disabled={disabled || busy || !canSend} onClick={send} aria-label="Send">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <SendHorizontal className="h-4 w-4" />}
          </Button>
        ) : (
          <Button type="button" size="icon" className="h-9 w-9 shrink-0 text-white" style={{ backgroundColor: WA_GREEN }} disabled={disabled} onClick={() => void record()} aria-label="Record a voice note" title="Record a voice note">
            <Mic className="h-4 w-4" />
          </Button>
        )}
      </div>
    </div>
  );
}
