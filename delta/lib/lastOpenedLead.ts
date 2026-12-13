/** The lead last opened from the Leads list, kept for the tab (its page notes itself too) — marked when you come back (2026-12-13). */
export const LAST_OPENED_LEAD = "leads:last-opened";

export function noteOpenedLead(id: string): void {
  try { sessionStorage.setItem(LAST_OPENED_LEAD, id); } catch { /* private mode */ }
}

export function lastOpenedLead(): string {
  try { return sessionStorage.getItem(LAST_OPENED_LEAD) ?? ""; } catch { return ""; }
}
