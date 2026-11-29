import mongoose, { Schema, type Types } from "mongoose";

/*
 * A WhatsApp campaign (2026-11-29: "send all customers an offer message … 2 messages, 2 min delay, then the next 2 …
 * AED for Middle East numbers, INR for Indian ones … only from one person's WhatsApp, to the AI Academy team's leads
 * that are not closed").
 *
 * One person's linked WhatsApp sends one offer to one team's open leads, two at a time with a wait between, up to a
 * limit a day, inside working hours. Each lead gets the message for its number's country — dirhams for the Gulf,
 * rupees for India — and a number from anywhere else gets none. Nothing goes until a Super Admin starts it.
 *
 * `whatsapp_campaign_sends` is the list it works through: a row per number, made when the campaign is started, so
 * nobody is sent it twice and a pause or a restart carries on where it stopped. `whatsapp_opt_outs` are the numbers
 * that answered "stop": left out of this campaign and every later one.
 */

export interface ICampaignFile { file: string; name: string; mime: string; size: number }
export interface ICampaignMessage { text: string; file: ICampaignFile | null }
export type CampaignCurrency = "AED" | "INR";
export type CampaignStatus = "draft" | "running" | "paused" | "done";

export interface IWhatsAppCampaign {
  _id: Types.ObjectId;
  name: string;
  /** Whose linked WhatsApp sends it — that one only. */
  sender: Types.ObjectId;
  /** The team whose leads get it. */
  team: Types.ObjectId;
  /** Only people who have a chat with the sender already. Strangers are who report a number. */
  onlyChatted: boolean;
  dailyLimit: number;
  messages: Record<CampaignCurrency, ICampaignMessage>;
  status: CampaignStatus;
  startedAt: Date | null;
  /** The earliest the next two may go. */
  nextBatchAt: Date | null;
  /** Up to when their answers have been read for "stop". */
  optOutReadAt: Date | null;
  createdByName: string;
  createdAt: Date;
  updatedAt: Date;
}

const fileSchema = new Schema<ICampaignFile>({
  file: { type: String, required: true },
  name: { type: String, default: "" },
  mime: { type: String, default: "" },
  size: { type: Number, default: 0 },
}, { _id: false });

const messageSchema = new Schema<ICampaignMessage>({
  text: { type: String, default: "", maxlength: 1000 },
  file: { type: fileSchema, default: null },
}, { _id: false });

const campaignSchema = new Schema<IWhatsAppCampaign>({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  sender: { type: Schema.Types.ObjectId, ref: "User", required: true },
  team: { type: Schema.Types.ObjectId, ref: "Team", required: true },
  onlyChatted: { type: Boolean, default: true },
  dailyLimit: { type: Number, default: 80, min: 1, max: 300 },
  messages: {
    AED: { type: messageSchema, default: () => ({ text: "", file: null }) },
    INR: { type: messageSchema, default: () => ({ text: "", file: null }) },
  },
  status: { type: String, enum: ["draft", "running", "paused", "done"], default: "draft" },
  startedAt: { type: Date, default: null },
  nextBatchAt: { type: Date, default: null },
  optOutReadAt: { type: Date, default: null },
  createdByName: { type: String, default: "" },
}, { timestamps: true, collection: "whatsapp_campaigns" });

export const WhatsAppCampaign = mongoose.model<IWhatsAppCampaign>("WhatsAppCampaign", campaignSchema);

export type CampaignSendStatus = "waiting" | "sending" | "sent" | "failed" | "skipped";

export interface IWhatsAppCampaignSend {
  _id: Types.ObjectId;
  campaign: Types.ObjectId;
  lead: Types.ObjectId;
  leadName: string;
  /** The number's last 9 digits — how a number is one person across the CRM. */
  key: string;
  /** The number in full, as WhatsApp takes it. */
  chat: string;
  currency: CampaignCurrency;
  status: CampaignSendStatus;
  /** Why it was skipped or failed, in words. */
  reason: string;
  sentAt: Date | null;
  /** When this person first wrote to the sender on WhatsApp — null: never. Not set at all on rows made before 2026-11-29 (filled when the list is opened). */
  firstMessageAt?: Date | null;
  createdAt: Date;
}

const sendSchema = new Schema<IWhatsAppCampaignSend>({
  campaign: { type: Schema.Types.ObjectId, ref: "WhatsAppCampaign", required: true },
  lead: { type: Schema.Types.ObjectId, ref: "Lead", required: true },
  leadName: { type: String, default: "" },
  key: { type: String, required: true },
  chat: { type: String, required: true },
  currency: { type: String, enum: ["AED", "INR"], required: true },
  status: { type: String, enum: ["waiting", "sending", "sent", "failed", "skipped"], default: "waiting" },
  reason: { type: String, default: "" },
  sentAt: { type: Date, default: null },
  firstMessageAt: { type: Date },
}, { timestamps: { createdAt: true, updatedAt: false }, collection: "whatsapp_campaign_sends" });

// One row per number per campaign: what keeps anybody from getting it twice.
sendSchema.index({ campaign: 1, key: 1 }, { unique: true });
sendSchema.index({ campaign: 1, status: 1, _id: 1 });

export const WhatsAppCampaignSend = mongoose.model<IWhatsAppCampaignSend>("WhatsAppCampaignSend", sendSchema);

export interface IWhatsAppOptOut { _id: Types.ObjectId; key: string; chat: string; said: string; at: Date }

const optOutSchema = new Schema<IWhatsAppOptOut>({
  key: { type: String, required: true, unique: true },
  chat: { type: String, default: "" },
  said: { type: String, default: "" },
  at: { type: Date, default: () => new Date() },
}, { collection: "whatsapp_opt_outs" });

export const WhatsAppOptOut = mongoose.model<IWhatsAppOptOut>("WhatsAppOptOut", optOutSchema);
