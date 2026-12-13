import mongoose, { Schema, type Types } from "mongoose";
import type { IFirstReplyItem, IFollowupStep } from "./WhatsAppFollowupSettings.js";

/*
 * A team's WhatsApp settings (the owner, 2026-11-08: "by the team, on the team's page — the current ones only for the AI
 * Academy team"): its automatic follow-ups — on or off, since when, how many a person's WhatsApp sends in a day, the
 * steps — and its first reply, with its own switch. Set by a Super Admin or the team's leader (Teams → the team →
 * WhatsApp); read by services/whatsapp/followups.ts. A team with none sends nothing automatic.
 *
 * The one-for-everyone document before it (whatsapp_followup_settings) was moved here once, to AI Academy.
 */
/** `to` (2026-12-09): who gets it — "all", "in" (+91), "ae" (+971), "other"; services/whatsapp/audience.ts. */
export interface ISavedItem { _id: Types.ObjectId; title: string; text: string; file: { file: string; name: string; mime: string; size: number } | null; voice: boolean; to?: string }
export interface ISavedGroup { _id: Types.ObjectId; name: string; items: ISavedItem[] }
/** `reply`: "saved:<item id>" or "group:<group id>" — one of the team's saved messages, or a whole group in order. */
export interface IKeywordRule { _id: Types.ObjectId; keywords: string[]; reply: string; onceDays: number }
/** A status rule (2026-12-07): a message with one of these words puts the lead in `status` (`lostReason` when lost). */
export interface IStatusRule { _id: Types.ObjectId; keywords: string[]; status: string; lostReason: string }

export interface IWhatsAppTeamSettings {
  _id: Types.ObjectId;
  team: Types.ObjectId;
  enabled: boolean;
  /** When follow-ups were last switched on: only chats a person wrote in after it are followed up. */
  startedAt: Date | null;
  dailyLimit: number;
  steps: IFollowupStep[];
  /** `skipWords` (2026-11-27): a first message with one of these words or phrases gets no first reply. */
  /**
   * `toNewLeads` (2026-12-13, "for AI Academy when leads are created it will send their first reply … even if the lead
   * has not messaged us"): also to a new lead from a sheet or form who never wrote, from their salesperson's WhatsApp —
   * once per number, 09:00–21:00 Dubai, and no follow-ups after it. `toNewLeadsAt`: when it was switched on.
   */
  firstReply: { enabled: boolean; startedAt: Date | null; items: IFirstReplyItem[]; skipWords?: string[]; toNewLeads?: boolean; toNewLeadsAt?: Date | null };
  /**
   * The team's saved messages, in groups (2026-11-08: "message can save also here … group as like"): anyone in the team
   * sends one — or a whole group, in order — from a chat at any time. Each a title, words and/or a file.
   */
  savedGroups: ISavedGroup[];
  /**
   * Keyword replies (2026-11-08): a message with one of a rule's words or phrases in it gets that rule's saved message
   * (or whole group) a minute later, any hour, unless a person answered — once per chat per rule in `onceDays`.
   */
  keywordReplies: { enabled: boolean; startedAt: Date | null; rules: IKeywordRule[] };
  /**
   * Status from their reply (2026-12-07: "if they're not interested … the lead's status will change by itself"): a
   * message from a lead still being worked with one of a rule's words or phrases in it sets that rule's status at once.
   */
  statusRules?: { enabled: boolean; startedAt: Date | null; rules: IStatusRule[] };
  updatedByName: string;
  updatedAt: Date;
}

const fileSchema = new Schema({
  file: { type: String, required: true },
  name: { type: String, default: "" },
  mime: { type: String, default: "" },
  size: { type: Number, default: 0 },
}, { _id: false });

const settingsSchema = new Schema<IWhatsAppTeamSettings>(
  {
    team: { type: Schema.Types.ObjectId, ref: "Team", required: true, unique: true },
    enabled: { type: Boolean, default: false },
    startedAt: { type: Date, default: null },
    dailyLimit: { type: Number, default: 60 },
    steps: {
      type: [new Schema<IFollowupStep>({
        waitMinutes: { type: Number, required: true },
        text: { type: String, required: true, maxlength: 1000 },
        file: { type: fileSchema, default: null },
        to: { type: String, default: "all" },
      }, { _id: false })],
      default: [],
    },
    firstReply: {
      enabled: { type: Boolean, default: false },
      startedAt: { type: Date, default: null },
      items: {
        type: [new Schema<IFirstReplyItem>({
          text: { type: String, default: "", maxlength: 1000 },
          file: { type: fileSchema, default: null },
          voice: { type: Boolean, default: false },
          to: { type: String, default: "all" },
        }, { _id: false })],
        default: [],
      },
      skipWords: { type: [String], default: [] },
      toNewLeads: { type: Boolean, default: false },
      toNewLeadsAt: { type: Date, default: null },
    },
    savedGroups: {
      type: [new Schema<ISavedGroup>({
        name: { type: String, required: true, maxlength: 60 },
        items: {
          type: [new Schema<ISavedItem>({
            title: { type: String, default: "", maxlength: 80 },
            text: { type: String, default: "", maxlength: 1000 },
            file: { type: fileSchema, default: null },
            voice: { type: Boolean, default: false },
            to: { type: String, default: "all" },
          })],
          default: [],
        },
      })],
      default: [],
    },
    keywordReplies: {
      enabled: { type: Boolean, default: false },
      startedAt: { type: Date, default: null },
      rules: {
        type: [new Schema<IKeywordRule>({
          keywords: { type: [String], default: [] },
          reply: { type: String, required: true },
          onceDays: { type: Number, default: 7 },
        })],
        default: [],
      },
    },
    statusRules: {
      enabled: { type: Boolean, default: false },
      startedAt: { type: Date, default: null },
      rules: {
        type: [new Schema<IStatusRule>({
          keywords: { type: [String], default: [] },
          status: { type: String, required: true },
          lostReason: { type: String, default: "" },
        })],
        default: [],
      },
    },
    updatedByName: { type: String, default: "" },
  },
  { timestamps: { createdAt: false, updatedAt: true }, versionKey: false, collection: "whatsapp_team_settings" },
);

export const WhatsAppTeamSettings = mongoose.model<IWhatsAppTeamSettings>("WhatsAppTeamSettings", settingsSchema);
