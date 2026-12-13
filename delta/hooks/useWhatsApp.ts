"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import api from "@/lib/axios";

/*
 * WhatsApp (the user, 2026-10-27: "the CS Portal's WhatsApp — we need it here also"): each person links their
 * own WhatsApp with a QR and chats with their leads; a team leader reads their team's chats, the Sales Manager and a
 * Super Admin everyone's. The API is /whatsapp (backend/src/routes/whatsappRoutes.ts).
 */

export type WAStatus = "disconnected" | "connecting" | "qr_ready" | "connected";

export interface WAMedia { type: string; mime: string; fileName: string; size: number; url: string }
export interface WAMessage {
  id: string; direction: "in" | "out"; body: string; at: string; senderName: string; sentByName: string; media: WAMedia | null;
  /** Sent by the CRM on its own — an automatic follow-up, its step. */
  auto?: { kind?: "followup" | "first_reply" | "keyword"; step: number; of: number } | null;
  /** Sent by a person: forwarded from another chat (2026-10-28). */
  forwarded?: boolean;
  /** A reply (2026-12-13): the message it answers — its words, and whether it was ours. */
  quote?: { body: string; fromMe: boolean } | null;
  /** Sent by a person from the saved messages — which one (a team's saved message: "library", its title). */
  saved?: { kind?: "followup" | "first_reply" | "library"; step: number; title?: string } | null;
  /**
   * Not gone yet: on this screen only before the server has it ("sending"), or in the server's send queue — waiting
   * its turn ("queued"), going ("sending"), or it didn't go and why ("failed"; `outboxId` to send it again or remove it).
   */
  pending?: "queued" | "sending" | "failed";
  failedReason?: string;
  outboxId?: string;
  /** One of ours: how far it got — 2 sent, 3 delivered, 4 read, 5 played. Null where WhatsApp never said. */
  ack?: number | null;
  /** Reactions on it: ours ("me") and theirs ("them"). */
  reactions?: { from: "me" | "them"; emoji: string }[];
  /** A WhatsApp call, as a line in the chat. */
  call?: { video: boolean; status: "ringing" | "missed" | "answered" | "declined" } | null;
  /** Deleted from the CRM's chat — only a Super Admin is given these, to see who deleted what. */
  deleted?: { byName: string; at: string } | null;
  /**
   * Deleted for everyone on WhatsApp (2026-12-07): by whom and when. Its words reach only a Super Admin — everyone else
   * is given "This message was deleted" as the body.
   */
  revoked?: { byName: string; at: string } | null;
  /** When one of ours was delivered and read (kept from 2026-12-07; earlier ones have only the ticks). */
  ackAt?: { delivered: string | null; read: string | null } | null;
  /** It came with the past chats when the phone was linked, not as it happened. */
  history?: boolean;
}
export interface WALead { id: string; name: string; status: string; owner: string }
/** A WhatsApp Business label of a linked account (2026-12-07); `color` is WhatsApp's colour number. */
export interface WALabel {
  id: string; name: string; color: number;
  /** The lead status it sets when put on a lead's chat ("" none; absent from an older server), and why for "lost". */
  status?: string; lostReason?: string;
  /** Kept out of the CRM's lists (WhatsApp's own chat lists, or hidden by hand) — only the Labels setup shows these. */
  hidden?: boolean;
}
export interface WAChat {
  chat: string; phone: string; name: string; whatsappName: string; lead: WALead | null;
  last: { body: string; at: string; direction: "in" | "out"; media: string | null }; unread: number; count: number;
  /** For the list's filters (2026-12-07): the first reply went, and which follow-up steps went — by hand or automatic. */
  firstReply?: boolean; followups?: number[];
  /** In Dubai days (2026-12-07): a label was put on it today, its lead's status changed today, its lead was made today. */
  labelToday?: boolean; statusToday?: boolean; leadToday?: boolean;
  /** The WhatsApp Business labels on it (2026-12-07), by label id. */
  labels?: string[];
  /** A student — marked so, or enrolled (2026-10-30): no automatic messages. */
  student?: "marked" | "enrolled" | null;
}
/** `usesWhatsAppOf`: whose WhatsApp they use instead of their own (shared by a Super Admin, 2026-10-31). */
export interface WAOwner { id: string; name: string; team: string; status: WAStatus; phone: string; messages: number; usesWhatsAppOf?: string | null }
export interface WAStatusAnswer {
  enabled: boolean; canLink: boolean;
  /**
   * Your WhatsApp: your own, or the one shared with you (`sharedFrom`, whose; `phoneOwnerId` is whose chats are yours).
   * `alsoUsedBy`: the others using it.
   */
  me: {
    id: string; name: string; status: WAStatus; phone: string; qr: string;
    phoneOwnerId?: string; sharedFrom?: { id: string; name: string } | null; alsoUsedBy?: { id: string; name: string }[];
  };
  /** A Super Admin: may share someone's WhatsApp with others. */
  canShare?: boolean;
  owners: WAOwner[];
}
/** Where a lead's automatic follow-ups stand (api services/whatsapp/followups.ts). */
export interface WAFollowup {
  on: boolean;
  state: "off" | "ended" | "status" | "student" | "no_chat" | "replied" | "before" | "cold" | "stopped" | "done" | "waiting";
  step?: number; of?: number; nextAt?: string; sent?: number; byName?: string; ownerName?: string; linked?: boolean;
}
/** `url`: to look at or listen to it (Settings only, a short-lived link). */
/** Who a team message is for (2026-12-09): everyone, Indian numbers (+91), UAE numbers (+971), or every other country. */
export type WAAudience = "all" | "in" | "ae" | "other";
export const WA_AUDIENCES: { value: WAAudience; label: string; short: string }[] = [
  { value: "all", label: "Everyone", short: "Everyone" },
  { value: "in", label: "India (+91)", short: "India" },
  { value: "ae", label: "UAE (+971)", short: "UAE" },
  { value: "other", label: "Other countries", short: "Other" },
];
export interface WAFollowupStep { waitMinutes: number; text: string; file: { file: string; name: string; mime: string; size: number; url?: string } | null; to?: WAAudience }
export interface WAFirstReplyItem { text: string; file: WAFollowupStep["file"]; voice: boolean; to?: WAAudience }
/** A team's WhatsApp settings (2026-11-08, Teams → the team → WhatsApp): its follow-ups and its first reply. */
export interface WATeamSettings {
  team: { id: string; name: string }; canEdit: boolean;
  /** False: never set — everything off, the steps shown are the suggested ones. */
  saved: boolean;
  /** The server keeps who each message is for (2026-12-09) — absent from an older server: the choice is not shown. */
  audiences?: boolean;
  enabled: boolean; startedAt: string | null; dailyLimit: number; steps: WAFollowupStep[];
  /** `skipWords`: a first message with one of these words or phrases gets no first reply (absent from an older server). */
  firstReply: { enabled: boolean; startedAt: string | null; items: WAFirstReplyItem[]; skipWords?: string[]; toNewLeads?: boolean; toNewLeadsAt?: string | null };
  /** The team's saved messages, in groups — sent by hand from a chat. */
  savedGroups: WASavedGroup[];
  /** Keyword replies (2026-11-08): a message with one of a rule's words gets its saved message a minute on. */
  keywordReplies: { enabled: boolean; startedAt: string | null; rules: WAKeywordRule[] };
  /** Status from their reply (2026-12-07): a lead's message with one of a rule's words sets the lead's status (absent from an older server). */
  statusRules?: { enabled: boolean; startedAt: string | null; rules: WAStatusRule[] };
  updatedByName: string; updatedAt: string | null;
}
/** `status`: lost | wrong_number | callback | pending_response; `lostReason` when lost. */
export interface WAStatusRule { id?: string; keywords: string[]; status: string; lostReason: string }
/** `reply`: "saved:<message id>" or "group:<group id>". */
export interface WAKeywordRule { id?: string; keywords: string[]; reply: string; onceDays: number }
export interface WASavedItem { id?: string; title: string; text: string; file: WAFollowupStep["file"]; voice: boolean; to?: WAAudience }
export interface WASavedGroup { id?: string; name: string; items: WASavedItem[] }
export interface WARecentFollowup {
  id: string; at: string; body: string; step: number; of: number; ownerId: string; ownerName: string; chat: string; phone: string; lead: WALead | null;
}
export interface WALeadCard {
  followup?: WAFollowup;
  numbers: string[]; canSend: boolean; canLink: boolean; linked: boolean; me: string;
  /** canReply: a Super Admin may send from this person's WhatsApp here — it is linked (2026-12-12). */
  threads: { ownerId: string; ownerName: string; chat: string; phone: string; messages: WAMessage[]; canReply?: boolean }[];
}
export interface WALeadOption { id: string; name: string; phone: string; status: string }

const data = <T,>(r: { data: { data: T } }) => r.data.data;
export function errMsg(e: unknown, fallback: string) {
  return (e as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback;
}

export function useWhatsAppStatus(enabled = true) {
  return useQuery({
    queryKey: ["whatsapp", "status"],
    queryFn: async () => data<WAStatusAnswer>(await api.get("/whatsapp/status")),
    enabled,
    // Quickly while a QR is waiting to be scanned.
    refetchInterval: (q) => (["connecting", "qr_ready"].includes(q.state.data?.me?.status ?? "") ? 2000 : 15000),
  });
}

export function useWhatsAppChats(ownerId: string) {
  return useQuery({
    queryKey: ["whatsapp", "chats", ownerId],
    queryFn: async () => data<{ ownerId: string; canSend: boolean; labels?: WALabel[]; hiddenLabels?: WALabel[]; chats: WAChat[] }>(await api.get("/whatsapp/chats", { params: { ownerId } })),
    enabled: !!ownerId,
    // A new message refreshes these at once over the socket (whatsapp_message); this is only the fallback.
    refetchInterval: 30_000,
  });
}

export function useWhatsAppMessages(ownerId: string, chat: string) {
  return useQuery({
    queryKey: ["whatsapp", "messages", ownerId, chat],
    queryFn: async () => data<{ canSend: boolean; messages: WAMessage[] }>(await api.get("/whatsapp/messages", { params: { ownerId, chat } })),
    enabled: !!ownerId && !!chat,
    refetchInterval: 15_000,
  });
}

/** Your own unread count — the menu's badge. */
export function useWhatsAppUnread(enabled: boolean) {
  return useQuery({
    queryKey: ["whatsapp", "unread"],
    queryFn: async () => data<{ unread: number }>(await api.get("/whatsapp/unread")).unread,
    enabled,
    refetchInterval: 60_000,
  });
}

export function useLeadWhatsApp(leadId: string) {
  return useQuery({
    queryKey: ["whatsapp", "lead", leadId],
    queryFn: async () => data<WALeadCard>(await api.get(`/whatsapp/lead/${leadId}`)),
    enabled: !!leadId,
    refetchInterval: 10000,
    retry: false,
  });
}

export function useWhatsAppLeadOptions(search: string, enabled: boolean) {
  return useQuery({
    queryKey: ["whatsapp", "lead-options", search],
    queryFn: async () => data<WALeadOption[]>(await api.get("/whatsapp/lead-options", { params: { search } })),
    enabled,
    staleTime: 30_000,
  });
}

function useRefresh() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["whatsapp"] });
}

export function useWhatsAppLink() {
  const refresh = useRefresh();
  return {
    connect: useMutation({ mutationFn: async () => data(await api.post("/whatsapp/connect")), onSuccess: refresh }),
    disconnect: useMutation({ mutationFn: async () => data(await api.post("/whatsapp/disconnect")), onSuccess: refresh }),
  };
}

/** A Super Admin sets who else uses someone's WhatsApp (exactly these people; [] = nobody). */
export function useWhatsAppSharing() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async (v: { ownerId: string; userIds: string[] }) =>
      data<{ ownerId: string; users: { id: string; name: string }[] }>(await api.put("/whatsapp/sharing", v)),
    onSuccess: refresh,
  });
}

/**
 * Sending. The lists refresh after it in the background — not awaited (2026-10-29): waiting for every WhatsApp list
 * on the page to load again held the message box for seconds after each message. A send the server never answers is
 * given up after a minute (a file after five).
 */
/**
 * Whose WhatsApp the sends below go from when it isn't your own (2026-12-07): a Super Admin reading someone else's
 * WhatsApp writes from it. Set by the WhatsApp page while it shows that person's chats, cleared when it leaves.
 */
let sendAs = "";
export const setWhatsAppSendAs = (ownerId: string) => { sendAs = ownerId; };
const as = () => (sendAs ? { ownerId: sendAs } : {});

export function useWhatsAppSend() {
  const refresh = useRefresh();
  const later = () => { void refresh(); };
  return {
    text: useMutation({
      // ownerId: from that person's WhatsApp, for this message only (a Super Admin, 2026-12-12); else as the page set.
      // replyTo: the message (its id here) this one replies to — sent as a quote (2026-12-13).
      mutationFn: async (v: { chat: string; text: string; ownerId?: string; replyTo?: string }) =>
        data<{ chat: string }>(await api.post("/whatsapp/send", { ...as(), ...v }, { timeout: 60_000 })),
      onSuccess: later,
    }),
    file: useMutation({
      mutationFn: async (v: { chat: string; file: File; caption: string; voice?: boolean; ownerId?: string; replyTo?: string }) => {
        const form = new FormData();
        form.append("chat", v.chat);
        form.append("caption", v.caption);
        form.append("file", v.file);
        if (v.voice) form.append("voice", "1");
        if (v.replyTo) form.append("replyTo", v.replyTo);
        if (v.ownerId || sendAs) form.append("ownerId", v.ownerId || sendAs);
        return data<{ chat: string }>(await api.post("/whatsapp/send-file", form, { headers: { "Content-Type": "multipart/form-data" }, timeout: 300_000 }));
      },
      onSuccess: later,
    }),
  };
}

/* ── The send queue and reactions (2026-12-07) ── */

/** One in the send queue that didn't go: sent again, or taken out. */
export function useWhatsAppOutbox() {
  const refresh = useRefresh();
  const later = () => { void refresh(); };
  return {
    retry: useMutation({ mutationFn: async (id: string) => data<{ chat: string }>(await api.post(`/whatsapp/outbox/${id}/retry`, as())), onSettled: later }),
    remove: useMutation({ mutationFn: async (id: string) => data<{ chat: string }>(await api.delete(`/whatsapp/outbox/${id}`, { params: as() })), onSettled: later }),
  };
}

/** A message deleted from the CRM's chat (it stays on WhatsApp) — and, for a Super Admin, put back. */
export function useWhatsAppDeleteMessage() {
  const refresh = useRefresh();
  const later = () => { void refresh(); };
  return {
    remove: useMutation({ mutationFn: async (id: string) => data<{ chat: string }>(await api.delete(`/whatsapp/messages/${id}`)), onSettled: later }),
    restore: useMutation({ mutationFn: async (id: string) => data<{ chat: string }>(await api.post(`/whatsapp/messages/${id}/restore`)), onSettled: later }),
    /** Deleted for everyone, on WhatsApp itself — it cannot be undone. */
    revoke: useMutation({ mutationFn: async (id: string) => data<{ chat: string }>(await api.post(`/whatsapp/messages/${id}/revoke`)), onSettled: later }),
  };
}

/** Your reaction on a message ("" takes it off). */
export function useWhatsAppReact() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async (v: { messageId: string; emoji: string }) => data<{ chat: string }>(await api.post("/whatsapp/react", v)),
    onSettled: () => { void refresh(); },
  });
}

/** What a recheck of the labels found (`newLabels` … `problems` absent from an older server). */
export interface WALabelReport { labels: number; chats: number; newLabels?: number; newChats?: number; hidden?: number; problems?: string[] }

/** WhatsApp Business labels: put one on a chat or take it off (on the phone too), and load the ones already on the phone. */
export function useWhatsAppLabels() {
  const refresh = useRefresh();
  return {
    set: useMutation({
      mutationFn: async (v: { chat: string; labelId: string; on: boolean }) => data<{ chat: string }>(await api.post("/whatsapp/labels/set", { ...v, ...as() })),
      onSettled: () => { void refresh(); },
    }),
    map: useMutation({
      mutationFn: async (v: { labelId: string; status: string; lostReason?: string }) => data<{ labelId: string }>(await api.post("/whatsapp/labels/map", { ...v, ...as() })),
      onSettled: () => { void refresh(); },
    }),
    sync: useMutation({
      mutationFn: async () => data<WALabelReport>(await api.post("/whatsapp/labels/sync", as())),
      onSettled: () => { void refresh(); },
    }),
    /** Keep a label out of the CRM's lists, or bring it back. WhatsApp is not touched. */
    hide: useMutation({
      mutationFn: async (v: { labelId: string; hidden: boolean }) => data<{ labelId: string }>(await api.post("/whatsapp/labels/hide", { ...v, ...as() })),
      onSettled: () => { void refresh(); },
    }),
  };
}

/* ── Forward, and the saved messages sent by hand (2026-10-28) ── */

export interface WAForwardResult { chat: string; ok: boolean; error?: string; sentTo?: string }

/** A message sent again from your own WhatsApp to up to 10 of your chats (or numbers). */
export function useWhatsAppForward() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async (v: { messageId: string; chats: string[] }) =>
      data<{ results: WAForwardResult[] }>(await api.post("/whatsapp/forward", { ...v, ...as() })),
    onSuccess: refresh,
  });
}

/** The Super Admin's first reply (its parts) and follow-up steps, to pick one and send it now. */
export interface WASavedMessage {
  id: string; kind: "first_reply" | "followup" | "library"; step: number; label: string; text: string;
  file: { name: string; mime: string } | null; voice: boolean;
  /** Who it is for (2026-12-09) — the list for a chat holds only the ones for its number's country. */
  to?: WAAudience;
  /** A team's saved message: its group (2026-11-08). */
  group?: { id: string; name: string };
}
export function useWhatsAppSavedMessages(enabled: boolean, chat = "") {
  return useQuery({
    queryKey: ["whatsapp", "saved-messages", sendAs, chat],
    queryFn: async () => data<WASavedMessage[]>(await api.get("/whatsapp/saved-messages", { params: { ...as(), ...(chat ? { chat } : {}) } })),
    enabled,
    staleTime: 30_000,
  });
}
export function useWhatsAppSendSaved() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async (v: { chat: string; id: string }) => data<{ chat: string; parts: number }>(await api.post("/whatsapp/send-saved", { ...v, ...as() })),
    onSuccess: refresh,
  });
}

/* ── Beside a chat: student or not, and the calls (2026-10-30) ── */

export interface WAChatCall {
  id: string; kind: "3cx" | "logged" | "click"; at: string; direction: "in" | "out"; answered: boolean; status: string;
  talkSeconds: number; by: string; note: string; recordings: number; canDelete?: boolean;
}
export interface WAChatExtras {
  student: { student: boolean; how: "marked" | "enrolled" | null; byName: string; at: string | null };
  calls: { calls: WAChatCall[]; total: number; logged: number; answered: number };
  canEdit: boolean;
}
export function useWhatsAppChatExtras(ownerId: string, chat: string) {
  return useQuery({
    queryKey: ["whatsapp", "extras", ownerId, chat],
    queryFn: async () => data<WAChatExtras>(await api.get("/whatsapp/chat-extras", { params: { ownerId, chat } })),
    enabled: !!ownerId && !!chat,
    refetchInterval: 30_000,
  });
}
export function useWhatsAppChatTools() {
  const refresh = useRefresh();
  const later = () => { void refresh(); };
  return {
    student: useMutation({ mutationFn: async (v: { chat: string; student: boolean }) => data(await api.post("/whatsapp/student", v)), onSuccess: later }),
    logCall: useMutation({ mutationFn: async (v: { chat: string; answered: boolean; note?: string }) => data(await api.post("/whatsapp/calls", v)), onSuccess: later }),
    deleteCall: useMutation({ mutationFn: async (id: string) => data(await api.delete(`/whatsapp/calls/${id}`)), onSuccess: later }),
  };
}

/* ── Automatic follow-ups ── */

/** A team's WhatsApp settings — for its people, its leader and a Super Admin (`canEdit`: its leader or a Super Admin). */
export function useTeamWhatsApp(teamId: string) {
  return useQuery({
    queryKey: ["whatsapp", "team-settings", teamId],
    queryFn: async () => data<WATeamSettings>(await api.get(`/whatsapp/followups/team/${teamId}`)),
    enabled: !!teamId,
    retry: false,
  });
}

export function useSaveTeamWhatsApp() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async (v: { teamId: string; enabled: boolean; dailyLimit: number; steps: WAFollowupStep[]; firstReply: { enabled: boolean; items: WAFirstReplyItem[]; skipWords?: string[]; toNewLeads?: boolean }; savedGroups: WASavedGroup[];
      keywordReplies: { enabled: boolean; rules: WAKeywordRule[] }; statusRules?: { enabled: boolean; rules: WAStatusRule[] }; audiences?: boolean }) =>
      data<WATeamSettings>(await api.put(`/whatsapp/followups/team/${v.teamId}`, {
        enabled: v.enabled, dailyLimit: v.dailyLimit, steps: v.steps, firstReply: v.firstReply, savedGroups: v.savedGroups, keywordReplies: v.keywordReplies,
        ...(v.statusRules ? { statusRules: v.statusRules } : {}),
        // Says each message's "who gets it" is being sent — without it the server keeps what it has.
        ...(v.audiences ? { audiences: true } : {}),
      })),
    onSuccess: refresh,
  });
}

export function useUploadFollowupFile() {
  return useMutation({
    mutationFn: async (file: File) => {
      const form = new FormData();
      form.append("file", file);
      return data<NonNullable<WAFollowupStep["file"]>>(await api.post("/whatsapp/followups/file", form, { headers: { "Content-Type": "multipart/form-data" } }));
    },
  });
}

export function useRecentFollowups(enabled = true) {
  return useQuery({
    queryKey: ["whatsapp", "followups-recent"],
    queryFn: async () => data<WARecentFollowup[]>(await api.get("/whatsapp/followups/recent")),
    enabled,
    refetchInterval: 60_000,
    retry: false,
  });
}

/** For anyone with WhatsApp: whether follow-ups are on (for their teams), the steps; a Super Admin may edit. */
export interface WAFollowupSummary {
  /** Their team's (2026-11-08): `teamId` its settings' team, `canEdit` its leader or a Super Admin. */
  enabled: boolean; canEdit: boolean; teamId: string | null; myTeams: { id: string; name: string; on: boolean }[]; dailyLimit: number;
  steps: { waitMinutes: number; text: string; fileName: string }[];
  firstReply?: { enabled: boolean; items: { text: string; fileName: string; voice: boolean }[] };
}
export function useWhatsAppFollowupSummary() {
  return useQuery({
    queryKey: ["whatsapp", "followup-summary"],
    queryFn: async () => data<WAFollowupSummary>(await api.get("/whatsapp/followups/summary")),
    staleTime: 60_000,
    retry: false,
  });
}

/** "Load older messages": asks your phone for the 50 before the oldest kept in this chat; they land a few seconds later. */
export function useFetchOlderMessages() {
  return useMutation({ mutationFn: async (chat: string) => data<{ before: string }>(await api.post("/whatsapp/history", { chat })) });
}

/** "Load older messages for all chats": the phone asked again for each of your chats, in the background. */
export function useFetchOlderForAll() {
  return useMutation({ mutationFn: async () => data<{ chats: number; seconds: number }>(await api.post("/whatsapp/history-all")) });
}

export function useLeadFollowupStop() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: async (v: { leadId: string; stop: boolean }) => data(await api.post(`/whatsapp/followups/lead/${v.leadId}/${v.stop ? "stop" : "resume"}`)),
    onSuccess: refresh,
  });
}

export function useWhatsAppChatActions() {
  const refresh = useRefresh();
  return {
    read: useMutation({ mutationFn: async (chat: string) => data(await api.post("/whatsapp/read", { chat })), onSuccess: refresh }),
    link: useMutation({
      mutationFn: async (v: { ownerId: string; chat: string; leadId: string }) => data<{ lead: { id: string; name: string } }>(await api.post("/whatsapp/link", v)),
      onSuccess: refresh,
    }),
    createLead: useMutation({
      mutationFn: async (v: { ownerId: string; chat: string; name?: string }) =>
        data<{ lead: { id: string; name: string }; existed: boolean }>(await api.post("/whatsapp/create-lead", v)),
      onSuccess: refresh,
    }),
  };
}
