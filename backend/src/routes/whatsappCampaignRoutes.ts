import { Router, type NextFunction, type Response } from "express";
import { authenticate } from "../middleware/auth.js";
import { User } from "../models/User.js";
import { isSuperAdmin } from "../services/whatsapp/access.js";
import {
  audience, campaignById, campaignOptions, CampaignError, createCampaign, describe, listCampaigns, listSends, pauseCampaign, sendOneNow, sendTest, startCampaign, updateCampaign,
} from "../services/whatsapp/campaigns.js";
import { WhatsAppError } from "../services/whatsapp/service.js";
import type { AuthenticatedRequest } from "../types/index.js";
import { sendError, sendSuccess } from "../utils/response.js";

/*
 * WhatsApp campaigns (2026-11-29) — one person's linked WhatsApp sends one offer to one team's open leads, slowly
 * (services/whatsapp/campaigns.ts). A Super Admin only, every route: a campaign writes to many people from somebody's
 * own number, and a sent message cannot be taken back.
 */

const router = Router();

router.use(authenticate);
router.use((req: AuthenticatedRequest, res, next) => {
  if (!isSuperAdmin(req.user!.role ?? null)) { sendError(res, "Only a Super Admin runs WhatsApp campaigns", 403); return; }
  next();
});

function fail(res: Response, next: NextFunction, err: unknown) {
  if (err instanceof CampaignError) { sendError(res, err.message, err.status); return; }
  if (err instanceof WhatsAppError) { sendError(res, err.message, err.statusCode); return; }
  next(err);
}

/** GET /whatsapp/campaigns — the campaigns, newest first, each with where it has got to. */
router.get("/", async (_req, res, next) => {
  try { sendSuccess(res, "Campaigns", await listCampaigns()); } catch (err) { fail(res, next, err); }
});

/** GET /whatsapp/campaigns/options — who can send (a WhatsApp linked in the CRM) and the teams. */
router.get("/options", async (_req, res, next) => {
  try { sendSuccess(res, "Options", await campaignOptions()); } catch (err) { fail(res, next, err); }
});

/** POST /whatsapp/campaigns — a new one, as a draft: nothing is sent. */
router.post("/", async (req: AuthenticatedRequest, res, next) => {
  try {
    const by = await User.findById(req.user!.userId).select("name").lean<{ name?: string } | null>();
    sendSuccess(res, "Campaign saved", await describe(await createCampaign(req.body ?? {}, by?.name ?? "")), 201);
  } catch (err) { fail(res, next, err); }
});

/** GET /whatsapp/campaigns/:id — one campaign. */
router.get("/:id", async (req, res, next) => {
  try { sendSuccess(res, "Campaign", await describe(await campaignById(req.params.id))); } catch (err) { fail(res, next, err); }
});

/** PUT /whatsapp/campaigns/:id — changed, while it is a draft or paused (paused with nobody sent yet: back to a draft). */
router.put("/:id", async (req, res, next) => {
  try { sendSuccess(res, "Campaign saved", await describe(await updateCampaign(req.params.id, req.body ?? {}))); } catch (err) { fail(res, next, err); }
});

/** GET /whatsapp/campaigns/:id/preview — who it would go to and who it leaves out and why. Counts only; nothing saved or sent. */
router.get("/:id/preview", async (req, res, next) => {
  try {
    const { rows, left, byCurrency } = await audience(await campaignById(req.params.id));
    sendSuccess(res, "Preview", { total: rows.length, byCurrency, left, sample: rows.slice(0, 10).map((r) => ({ name: r.leadName, chat: r.chat, currency: r.currency })) });
  } catch (err) { fail(res, next, err); }
});

/** POST /whatsapp/campaigns/:id/test { phone } — the campaign's message to one number of your choosing, now. */
router.post("/:id/test", async (req, res, next) => {
  try { sendSuccess(res, "Test sent", await sendTest(req.params.id, String(req.body?.phone ?? ""))); } catch (err) { fail(res, next, err); }
});

/** POST /whatsapp/campaigns/:id/start — the list is made and the sending begins (or carries on after a pause). */
router.post("/:id/start", async (req, res, next) => {
  try { sendSuccess(res, "Campaign started", await describe(await startCampaign(req.params.id))); } catch (err) { fail(res, next, err); }
});

/** POST /whatsapp/campaigns/:id/pause — no more go until it is started again. */
router.post("/:id/pause", async (req, res, next) => {
  try { sendSuccess(res, "Campaign paused", await describe(await pauseCampaign(req.params.id))); } catch (err) { fail(res, next, err); }
});

/** GET /whatsapp/campaigns/:id/sends?status=&q=&code=&from=&to=&page=&limit= — the list it works through: searched, by country code, by when they first wrote. */
router.get("/:id/sends", async (req, res, next) => {
  try {
    const s = (k: string) => String(req.query[k] ?? "");
    sendSuccess(res, "Sends", await listSends(req.params.id, { status: s("status"), q: s("q"), code: s("code"), from: s("from"), to: s("to"), page: Number(req.query.page), limit: Number(req.query.limit) }));
  } catch (err) { fail(res, next, err); }
});

/** POST /whatsapp/campaigns/:id/sends/:sendId/send — that one person, now, by hand: outside the pace, the hours and the day's limit. */
router.post("/:id/sends/:sendId/send", async (req, res, next) => {
  try { sendSuccess(res, "Sent", await sendOneNow(req.params.id, req.params.sendId)); } catch (err) { fail(res, next, err); }
});

export default router;
