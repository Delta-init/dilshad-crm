import mongoose, { Schema, type Types } from "mongoose";

/*
 * WhatsApp Business labels (the user, 2026-12-07: "WhatsApp choose list — can we integrate here, we already use it on
 * our WhatsApp"): each linked WhatsApp Business account's own labels (name, colour), as WhatsApp tells them, and which
 * chats carry which. Read by the chat list (chips, the filter); a label is put on a chat or taken off from the CRM
 * too, which changes it on the phone. services/whatsapp/labels.ts.
 */
export interface IWhatsAppLabel {
  _id: Types.ObjectId;
  owner: Types.ObjectId;
  /** WhatsApp's own id of the label on that account. */
  labelId: string;
  name: string;
  /** WhatsApp's colour number (0–19). */
  color: number;
  deleted: boolean;
  /** The lead status this label sets when it is put on a lead's chat (2026-12-07) — "": none; `lostReason` with "lost". */
  status?: string;
  lostReason?: string;
  /**
   * Kept out of the CRM's lists (2026-12-08). Unset: WhatsApp's own chat lists (Favourites, Groups, Unread…), which it
   * tells as labels, are hidden by their name; set by hand from the Labels setup either way.
   */
  hidden?: boolean;
  updatedAt: Date;
}
const labelSchema = new Schema<IWhatsAppLabel>(
  {
    owner: { type: Schema.Types.ObjectId, ref: "User", required: true },
    labelId: { type: String, required: true },
    name: { type: String, default: "" },
    color: { type: Number, default: 0 },
    deleted: { type: Boolean, default: false },
    status: { type: String, default: "" },
    lostReason: { type: String, default: "" },
    hidden: { type: Boolean },
  },
  { timestamps: { createdAt: false, updatedAt: true }, versionKey: false, collection: "whatsapp_labels" },
);
labelSchema.index({ owner: 1, labelId: 1 }, { unique: true });
export const WhatsAppLabel = mongoose.model<IWhatsAppLabel>("WhatsAppLabel", labelSchema);

/** A label on a chat: `jid` as WhatsApp names the chat (a number's, or a private @lid one), `chat` as the CRM does when it could be told. */
export interface IWhatsAppChatLabel {
  _id: Types.ObjectId;
  owner: Types.ObjectId;
  jid: string;
  chat: string;
  labelId: string;
  at: Date;
}
const chatLabelSchema = new Schema<IWhatsAppChatLabel>(
  {
    owner: { type: Schema.Types.ObjectId, ref: "User", required: true },
    jid: { type: String, required: true },
    chat: { type: String, default: "" },
    labelId: { type: String, required: true },
    at: { type: Date, default: () => new Date() },
  },
  { versionKey: false, collection: "whatsapp_chat_labels" },
);
chatLabelSchema.index({ owner: 1, jid: 1, labelId: 1 }, { unique: true });
export const WhatsAppChatLabel = mongoose.model<IWhatsAppChatLabel>("WhatsAppChatLabel", chatLabelSchema);
