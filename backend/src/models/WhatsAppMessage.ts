import mongoose, { Schema, type Types } from "mongoose";

/*
 * One WhatsApp message on a salesperson's own linked WhatsApp (2026-10-27, as in CS Portal) — received, sent
 * from the CRM, or sent from their phone (services/whatsapp/service.ts). `owner` is the person whose WhatsApp it is.
 *
 * `chat` is the other side's number (digits with the country code), or WhatsApp's own address for it when the number
 * can't be told. `key` is the number's last 9 digits — how a number is matched to a lead, as the Sales CRM matches
 * them; `lead` is the lead it was matched or linked to, null for a number no lead has.
 *
 * Photos and files are kept on the server's disk (WHATSAPP_MEDIA_DIR), `media.file` the path under it.
 */
export interface IWhatsAppMessage {
  _id: Types.ObjectId;
  owner: Types.ObjectId;
  ownerName: string;
  chat: string;
  phone: string;
  key: string;
  jid: string;
  direction: "in" | "out";
  body: string;
  messageId: string;
  senderName: string;
  sentBy: Types.ObjectId | null;
  sentByName: string;
  lead: Types.ObjectId | null;
  read: boolean;
  media: { type: string; mime: string; fileName: string; file: string; size: number } | null;
  /** Sent by the CRM on its own — an automatic follow-up, which step (services/whatsapp/followups.ts). Null: by a person. */
  /** `cold` (2026-12-13): a first reply to a new lead who had not written — no follow-ups count from it. */
  auto?: { kind: "followup" | "first_reply" | "keyword"; step: number; of: number; cold?: boolean } | null;
  /** Sent by a person from another chat's message (Forward, 2026-10-28). */
  forwarded?: boolean;
  /**
   * A reply to an earlier message (2026-12-13, "reply option"): which one, by WhatsApp's id for it, what it said, and
   * whether it was ours — ours sent as a quote from the CRM, or theirs (or ours from the phone) quoting one on WhatsApp.
   */
  quote?: { id: string; body: string; fromMe: boolean } | null;
  /**
   * Sent by a person from the saved messages — which one (the first reply's part, a follow-up step, or one of the team's
   * saved messages: "library", its title — 2026-11-08). Not automatic.
   */
  saved?: { kind: "followup" | "first_reply" | "library"; step: number; title?: string } | null;
  /** From before the WhatsApp was linked (WhatsApp's copy of past chats, handed over at linking — 2026-10-27). */
  history?: boolean;
  /**
   * How far a message we sent got, as WhatsApp says (2026-12-07): 2 sent, 3 delivered, 4 read, 5 played (a voice
   * note). Unset on ones from before, and on theirs.
   */
  ack?: number;
  /** Reactions on it — one each side at most: ours ("me") and theirs ("them"). */
  reactions?: { from: "me" | "them"; emoji: string; at: Date }[];
  /** A WhatsApp call to this number, shown as a line in the chat: how it ended. */
  call?: { id: string; video: boolean; status: "ringing" | "missed" | "answered" | "declined" } | null;
  /**
   * Deleted from the CRM's chat by someone (2026-12-07) — still on WhatsApp, and still here: hidden from everyone but a
   * Super Admin, who sees it marked with who and when. Everything automatic still counts it: it really went or came.
   */
  deleted?: { by: Types.ObjectId; byName: string; at: Date } | null;
  /**
   * Deleted for everyone on WhatsApp itself (2026-12-07) — by whom (from the CRM, or "From their phone") and when. The
   * client no longer has it; here its words are kept, shown to a Super Admin only — everyone else sees that it was deleted.
   */
  revoked?: { by: Types.ObjectId | null; byName: string; at: Date } | null;
  /** When one of ours was delivered and read, as WhatsApp said it (2026-12-07; earlier ones carry only `ack`). */
  ackAt?: { delivered?: Date | null; read?: Date | null } | null;
  at: Date;
  createdAt: Date;
}

const whatsAppMessageSchema = new Schema<IWhatsAppMessage>(
  {
    owner: { type: Schema.Types.ObjectId, ref: "User", required: true },
    ownerName: { type: String, default: "" },
    chat: { type: String, required: true },
    phone: { type: String, default: "" },
    key: { type: String, default: "" },
    jid: { type: String, default: "" },
    direction: { type: String, enum: ["in", "out"], required: true },
    body: { type: String, default: "" },
    messageId: { type: String, default: "" },
    senderName: { type: String, default: "" },
    sentBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    sentByName: { type: String, default: "" },
    lead: { type: Schema.Types.ObjectId, ref: "Lead", default: null },
    read: { type: Boolean, default: false },
    media: {
      type: new Schema({
        type: { type: String, required: true },
        mime: { type: String, default: "" },
        fileName: { type: String, default: "" },
        file: { type: String, default: "" },
        size: { type: Number, default: 0 },
      }, { _id: false }),
      default: null,
    },
    quote: { type: new Schema({ id: String, body: String, fromMe: Boolean }, { _id: false }), default: null },
    auto: {
      type: new Schema({
        // "keyword": a reply to a keyword in their message (2026-11-08) — like the first reply, an anchor, not a step.
        kind: { type: String, enum: ["followup", "first_reply", "keyword"], required: true },
        step: { type: Number, required: true },
        of: { type: Number, required: true },
        cold: { type: Boolean, default: undefined },
      }, { _id: false }),
      default: null,
    },
    forwarded: { type: Boolean, default: undefined },
    saved: {
      type: new Schema({
        kind: { type: String, enum: ["followup", "first_reply", "library"], required: true },
        step: { type: Number, required: true },
        title: { type: String, default: undefined },
      }, { _id: false }),
      default: undefined,
    },
    history: { type: Boolean, default: undefined },
    ack: { type: Number, default: undefined },
    ackAt: { type: new Schema({ delivered: { type: Date, default: null }, read: { type: Date, default: null } }, { _id: false }), default: undefined },
    revoked: {
      type: new Schema({ by: { type: Schema.Types.ObjectId, ref: "User", default: null }, byName: { type: String, default: "" }, at: { type: Date, required: true } }, { _id: false }),
      default: undefined,
    },
    reactions: {
      type: [new Schema({ from: { type: String, enum: ["me", "them"], required: true }, emoji: { type: String, required: true }, at: { type: Date, required: true } }, { _id: false })],
      default: undefined,
    },
    call: {
      type: new Schema({ id: { type: String, required: true }, video: { type: Boolean, default: false },
        status: { type: String, enum: ["ringing", "missed", "answered", "declined"], required: true } }, { _id: false }),
      default: undefined,
    },
    deleted: {
      type: new Schema({ by: { type: Schema.Types.ObjectId, ref: "User", required: true }, byName: { type: String, default: "" }, at: { type: Date, required: true } }, { _id: false }),
      default: undefined,
    },
    at: { type: Date, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false, collection: "whatsapp_messages" },
);

// The same WhatsApp message once per owner: a reconnect replays what came while away.
whatsAppMessageSchema.index({ owner: 1, messageId: 1 }, { unique: true, partialFilterExpression: { messageId: { $gt: "" } } });
whatsAppMessageSchema.index({ owner: 1, chat: 1, at: -1 });
// One person's messages newest first — the chat list reads them in this order rather than sorting them all (2026-10-29).
whatsAppMessageSchema.index({ owner: 1, at: -1, _id: -1 });
whatsAppMessageSchema.index({ owner: 1, direction: 1, read: 1 });
whatsAppMessageSchema.index({ key: 1 });
whatsAppMessageSchema.index({ lead: 1, at: -1 });
// Each person's automatic follow-ups by time — the daily limit and the recent list.
whatsAppMessageSchema.index({ owner: 1, "auto.kind": 1, at: -1 }, { partialFilterExpression: { "auto.kind": "followup" } });

export const WhatsAppMessage = mongoose.model<IWhatsAppMessage>("WhatsAppMessage", whatsAppMessageSchema);

/*
 * A number linked to a lead by hand: it is on no lead's record (a second number, a relative's), so its chats — earlier
 * and later — show under that lead. `key` is the number's last 9 digits, or the chat's WhatsApp address when no
 * number could be told.
 */
export interface IWhatsAppLink {
  _id: Types.ObjectId;
  key: string;
  lead: Types.ObjectId;
  by: Types.ObjectId;
  byName: string;
  at: Date;
}

const whatsAppLinkSchema = new Schema<IWhatsAppLink>(
  {
    key: { type: String, required: true, unique: true },
    lead: { type: Schema.Types.ObjectId, ref: "Lead", required: true },
    by: { type: Schema.Types.ObjectId, ref: "User", required: true },
    byName: { type: String, default: "" },
    at: { type: Date, required: true },
  },
  { versionKey: false, collection: "whatsapp_links" },
);

export const WhatsAppLink = mongoose.model<IWhatsAppLink>("WhatsAppLink", whatsAppLinkSchema);

/*
 * A contact's names on someone's WhatsApp (2026-10-28): `name` as they saved it in their phone, `notify` the name the
 * person set on WhatsApp themselves, `verifiedName` a business's. Keyed by the number's last 9 digits, per owner — a
 * chat, and a lead made of it, are called by these rather than "WhatsApp +…".
 */
export interface IWhatsAppContact {
  _id: Types.ObjectId;
  owner: Types.ObjectId;
  key: string;
  phone: string;
  name: string;
  notify: string;
  verifiedName: string;
  updatedAt: Date;
}

const whatsAppContactSchema = new Schema<IWhatsAppContact>(
  {
    owner: { type: Schema.Types.ObjectId, ref: "User", required: true },
    key: { type: String, required: true },
    phone: { type: String, default: "" },
    name: { type: String, default: "" },
    notify: { type: String, default: "" },
    verifiedName: { type: String, default: "" },
  },
  { timestamps: { createdAt: false, updatedAt: true }, versionKey: false, collection: "whatsapp_contacts" },
);
whatsAppContactSchema.index({ owner: 1, key: 1 }, { unique: true });

export const WhatsAppContact = mongoose.model<IWhatsAppContact>("WhatsAppContact", whatsAppContactSchema);
/** The best name a contact has: as saved in the phone, else their own WhatsApp name, else a business's. */
export const contactName = (c?: Pick<IWhatsAppContact, "name" | "notify" | "verifiedName"> | null) => String(c?.name || c?.notify || c?.verifiedName || "").trim();

/*
 * A number marked a student (2026-10-30): by its last 9 digits, the same whoever's WhatsApp they write to. Students
 * get no automatic first reply or follow-ups; the chat shows "Student".
 */
export interface IWhatsAppTag {
  _id: Types.ObjectId;
  key: string;
  student: boolean;
  byName: string;
  by: Types.ObjectId | null;
  at: Date;
}
const whatsAppTagSchema = new Schema<IWhatsAppTag>(
  {
    key: { type: String, required: true, unique: true },
    student: { type: Boolean, default: false },
    byName: { type: String, default: "" },
    by: { type: Schema.Types.ObjectId, ref: "User", default: null },
    at: { type: Date, default: () => new Date() },
  },
  { versionKey: false, collection: "whatsapp_tags" },
);
export const WhatsAppTag = mongoose.model<IWhatsAppTag>("WhatsAppTag", whatsAppTagSchema);

/*
 * Who holds a chat on a WhatsApp more than one person uses (the user, 2026-11-16: "user 1 and user 2 on the same
 * WhatsApp — user 1 only sees his leads' WhatsApp, and they can start a new chat from here"). Kept for a chat someone
 * started from the CRM: `user` is who. A lead's chat is its holder's whatever this says (services/whatsapp/holders.ts);
 * this decides a number that is no lead's (yet) — and gives the lead made when they answer to that person.
 */
export interface IWhatsAppChatHolder {
  _id: Types.ObjectId;
  owner: Types.ObjectId;
  chat: string;
  user: Types.ObjectId;
  at: Date;
}
const whatsAppChatHolderSchema = new Schema<IWhatsAppChatHolder>(
  {
    owner: { type: Schema.Types.ObjectId, ref: "User", required: true },
    chat: { type: String, required: true },
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    at: { type: Date, default: () => new Date() },
  },
  { versionKey: false, collection: "whatsapp_chat_holders" },
);
whatsAppChatHolderSchema.index({ owner: 1, chat: 1 }, { unique: true });
export const WhatsAppChatHolder = mongoose.model<IWhatsAppChatHolder>("WhatsAppChatHolder", whatsAppChatHolderSchema);
