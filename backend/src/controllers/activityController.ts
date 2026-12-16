import type { Response, NextFunction } from "express";
import type { AuthenticatedRequest } from "../types/index.js";
import { listIdleStretches, listLoginEvents, listPeople, listTimeSpent, recordHeartbeat } from "../services/activityService.js";
import { heartbeatSchema, idleStretchesQuery, loginEventsQuery, peopleQuery, timeSpentQuery } from "../validations/activityValidation.js";
import { sendSuccess, sendError } from "../utils/response.js";

// POST /api/v1/activity/heartbeat — anyone signed in; the web app sends it every minute it is open.
export async function heartbeatHandler(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const parsed = heartbeatSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "Validation failed", 400, parsed.error.flatten());
      return;
    }
    await recordHeartbeat(req.user!.userId, parsed.data.active);
    sendSuccess(res, "OK");
  } catch (err) {
    next(err);
  }
}

// GET /api/v1/activity/people
export async function peopleHandler(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const parsed = peopleQuery.safeParse(req.query);
    if (!parsed.success) {
      sendError(res, "Validation failed", 400, parsed.error.flatten());
      return;
    }
    sendSuccess(res, "People", await listPeople(parsed.data));
  } catch (err) {
    next(err);
  }
}

// GET /api/v1/activity/logins
export async function loginEventsHandler(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const parsed = loginEventsQuery.safeParse(req.query);
    if (!parsed.success) {
      sendError(res, "Validation failed", 400, parsed.error.flatten());
      return;
    }
    const { items, pagination } = await listLoginEvents(parsed.data);
    sendSuccess(res, "Sign-ins", items, 200, pagination);
  } catch (err) {
    next(err);
  }
}

// GET /api/v1/activity/idle
export async function idleStretchesHandler(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const parsed = idleStretchesQuery.safeParse(req.query);
    if (!parsed.success) {
      sendError(res, "Validation failed", 400, parsed.error.flatten());
      return;
    }
    const { items, pagination } = await listIdleStretches(parsed.data);
    sendSuccess(res, "Idle alerts", items, 200, pagination);
  } catch (err) {
    next(err);
  }
}

// GET /api/v1/activity/time-spent — active time per person over a range of days (2026-12-16).
export async function timeSpentHandler(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const parsed = timeSpentQuery.safeParse(req.query);
    if (!parsed.success) {
      sendError(res, "Validation failed", 400, parsed.error.flatten());
      return;
    }
    sendSuccess(res, "Time spent", await listTimeSpent(parsed.data));
  } catch (err) {
    next(err);
  }
}

/* ── The activity log (2026-12-12) ─────────────────────────────────────────────────────────────────────────────── */
import { recordTracked, timelineFor, type TrackedEvent } from "../services/activityLogService.js";
import { Types } from "mongoose";

// POST /api/v1/activity/track — anyone signed in: the pages they opened and the recordings they listened to.
export async function trackHandler(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    // A super admin viewing as someone is not that person.
    if (req.user?.impersonatedBy) { sendSuccess(res, "OK", { kept: 0 }); return; }
    const events = Array.isArray((req.body as { events?: unknown })?.events) ? ((req.body as { events: TrackedEvent[] }).events) : null;
    if (!events) { sendError(res, "events must be a list", 400); return; }
    sendSuccess(res, "OK", { kept: await recordTracked(req.user!.userId, events) });
  } catch (err) {
    next(err);
  }
}

// GET /api/v1/activity/timeline?userId=&day=YYYY-MM-DD — one person's day, everything they did. Super Admin only.
export async function timelineHandler(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const role = req.user?.role;
    if (!(role?.isSystemRole && role.roleName === "Super Admin")) { sendError(res, "Only a Super Admin sees the timeline", 403); return; }
    const userId = String(req.query.userId ?? "");
    const day = String(req.query.day ?? "");
    if (!Types.ObjectId.isValid(userId)) { sendError(res, "Pick a person", 400); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) { sendError(res, "day must be YYYY-MM-DD", 400); return; }
    sendSuccess(res, "Timeline", await timelineFor(userId, day));
  } catch (err) {
    next(err);
  }
}
