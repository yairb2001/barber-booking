/**
 * Anti-ban settings for a WhatsApp line (Yair, 4.12.2026, after DOMINANT's
 * unofficial line was blocked on 2.12). All off unless set in Business.settings:
 *   • waVerifyEveryBooking: every web booking needs a fresh WhatsApp message
 *     from the customer (WaVerify). No cookie, no link, no outbound code.
 *   • waNoProactiveLinks: what we start carries no link unless he wrote in the
 *     last 24h; a manage link becomes "1 / 2" (wa-links.ts).
 *   • waInboundOnly: what we start goes only to a phone that wrote in the last
 *     30 days (or whose booking came from his own message).
 *   • waPacing: 20 to 90 seconds between two messages we start, and a daily cap
 *     (waDailyCap, default 150).
 *   • waStrictLine (a new number, 4.12.2026): to customers only the reminders and
 *     confirmation of an appointment booked from his own WhatsApp message, and
 *     answers to what he just wrote; everything else we start is skipped. No
 *     links in any of it.
 *   • waLoginOtp: "התורים שלי" may send a short code (never the booking).
 * They act on unofficial lines only; on the official API they change nothing.
 */
type WithSettings = { settings: string | null };

function read(b: WithSettings): Record<string, unknown> {
  try { return JSON.parse(b.settings || "{}") as Record<string, unknown>; } catch { return {}; }
}

export const waVerifyEveryBooking = (b: WithSettings): boolean => read(b).waVerifyEveryBooking === true;
export const waNoProactiveLinks = (b: WithSettings): boolean => read(b).waNoProactiveLinks === true;
export const waInboundOnly = (b: WithSettings): boolean => read(b).waInboundOnly === true;
export const waPacing = (b: WithSettings): boolean => read(b).waPacing === true;
export const waStrictLine = (b: WithSettings): boolean => read(b).waStrictLine === true;
export const waLoginOtp = (b: WithSettings): boolean => read(b).waLoginOtp === true;

export const DEFAULT_DAILY_CAP = 150;
export function waDailyCap(b: WithSettings): number {
  const v = read(b).waDailyCap;
  return typeof v === "number" && v > 0 ? Math.floor(v) : DEFAULT_DAILY_CAP;
}
