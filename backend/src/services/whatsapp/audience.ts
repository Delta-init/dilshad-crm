import { Types } from "mongoose";
import { WhatsAppMessage } from "../../models/WhatsAppMessage.js";

/*
 * Who a team message is for (the owner, 2026-12-09: "indian number getting message and uae number getting message"):
 * each follow-up step, first-reply part and saved message says Everyone, India (+91), UAE (+971) or Other countries,
 * and a chat gets only the ones that fit its number. A message with nothing said is for everyone.
 */
export const AUDIENCES = ["all", "in", "ae", "other"] as const;
export type Audience = (typeof AUDIENCES)[number];
export type Country = Exclude<Audience, "all">;

export const audienceOf = (v: unknown): Audience => ((AUDIENCES as readonly unknown[]).includes(v) ? (v as Audience) : "all");

/** The country a number is in, by how it starts: +971 (or a UAE mobile written 05…) → UAE, +91 → India, anything else → other. */
export function countryOfNumber(raw: unknown): Country {
  const d = String(raw ?? "").split("@")[0]!.split(":")[0]!.replace(/\D/g, "").replace(/^00/, "");
  if (/^971\d{8,9}$/.test(d) || /^05\d{8}$/.test(d)) return "ae";
  if (/^91\d{10}$/.test(d)) return "in";
  return "other";
}

/** Whether a message set for `to` goes to a chat in `country`; no country known (null): everything fits. */
export const fits = (to: unknown, country: Country | null) => !country || audienceOf(to) === "all" || audienceOf(to) === country;

/** Whether any of these is for one country only — when none is, nobody's country needs looking up. */
export const anyAudience = (items: { to?: unknown }[]) => items.some((i) => audienceOf(i.to) !== "all");

/**
 * A chat's country: from its own address when that is a number, else the number WhatsApp gave for it on a message
 * kept here (a hidden-ID chat), else the lead's phone; none of them: "other".
 */
export async function countryOfChat(owner: unknown, chat: string, key: string, leadPhone?: unknown): Promise<Country> {
  if (chat && !/@lid$/.test(chat) && /^\+?\d[\d\s-]{6,}(@|$)/.test(chat)) return countryOfNumber(chat);
  // By the chat itself first (a hidden-ID chat's digits are no phone number), then by the number's key.
  for (const by of [chat ? { chat } : null, key && !/@lid$/.test(chat) ? { key } : null]) {
    if (!by || !owner) continue;
    const m = await WhatsAppMessage.findOne({ owner: new Types.ObjectId(String(owner)), ...by, phone: { $gt: "" } })
      .sort({ at: -1 }).select("phone").lean<{ phone?: string } | null>();
    if (m?.phone) return countryOfNumber(m.phone);
  }
  for (const part of String(leadPhone ?? "").split(/[\n\r/,;|]+| - /)) {
    const c = countryOfNumber(part);
    if (c !== "other") return c;
  }
  return "other";
}
