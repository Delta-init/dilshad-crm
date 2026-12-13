import mongoose, { Schema, type Types } from "mongoose";

/*
 * The send queue (the user, 2026-12-07: "when sending is loading — instead of that, the queue thing"). A message a
 * person sends from the CRM — typed, a file, a saved message's parts, a forward — waits here and goes out in order
 * from its owner's WhatsApp (services/whatsapp/outbox.ts); the page gets its answer at once. Sent, it leaves this
 * collection: the message itself is then in whatsapp_messages, as before. One that didn't go stays, marked failed
 * with why, until it is sent again or taken away.
 *
 * Not in whatsapp_messages while it waits: everything that reads a chat's messages (the automatic follow-ups, the
 * campaigns, the chat list) must see only what really went.
 */
export interface IWhatsAppOutbox {
  _id: Types.ObjectId;
  /** Whose WhatsApp sends it. */
  owner: Types.ObjectId;
  /** The number (digits with the country code), or a chat's own address. */
  chat: string;
  /** Who pressed send, when not the owner (a shared WhatsApp). */
  by: { id: string; name: string } | null;
  text: string;
  /** A file kept under the WhatsApp media folder. `keep`: it belongs to something else (a saved message, a forwarded one). */
  file: { file: string; mime: string; name: string; size: number; keep: boolean } | null;
  voice: boolean;
  forwarded: boolean;
  /** A reply (2026-12-13): the message here it quotes — sent as a quote, or plain if that one is gone by then. */
  replyTo: string;
  saved: { kind: "followup" | "first_reply" | "library"; step: number; title?: string } | null;
  /** Parts of one saved group or first reply: the pause before this one, and the batch it belongs to. */
  gapMs: number;
  batch: string;
  state: "queued" | "sending" | "failed";
  error: string;
  /** The order they go in, per owner. */
  seq: number;
  createdAt: Date;
}

const schema = new Schema<IWhatsAppOutbox>(
  {
    owner: { type: Schema.Types.ObjectId, ref: "User", required: true },
    chat: { type: String, required: true },
    by: { type: new Schema({ id: String, name: String }, { _id: false }), default: null },
    text: { type: String, default: "" },
    file: { type: new Schema({ file: String, mime: String, name: String, size: Number, keep: Boolean }, { _id: false }), default: null },
    voice: { type: Boolean, default: false },
    forwarded: { type: Boolean, default: false },
    replyTo: { type: String, default: "" },
    saved: { type: new Schema({ kind: String, step: Number, title: String }, { _id: false }), default: null },
    gapMs: { type: Number, default: 0 },
    batch: { type: String, default: "" },
    state: { type: String, enum: ["queued", "sending", "failed"], default: "queued" },
    error: { type: String, default: "" },
    seq: { type: Number, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false, collection: "whatsapp_outbox" },
);
schema.index({ owner: 1, state: 1, seq: 1 });
schema.index({ owner: 1, chat: 1 });

export const WhatsAppOutbox = mongoose.model<IWhatsAppOutbox>("WhatsAppOutbox", schema);
