/**
 * Who may get a message we start, and how fast (Yair 4.12.2026; settings in
 * wa-safety-settings.ts). Called from lineGate (line-policy.ts), so only on an
 * unofficial line and never for a reply.
 *   • waInboundOnly: only a phone that wrote to us in the last 30 days, or whose
 *     appointment was booked from his own message (WaVerify or a chat with the
 *     agent: he wrote within 15 minutes before it was made). Others are skipped
 *     and the row says why ("no_inbound_30d").
 *   • waPacing: a 20 to 90 second gap (fixed per row, so a retry keeps it) and a
 *     daily cap per business ("daily_cap"). Both only for what is really
 *     proactive: a message to a phone that wrote in the last 24h is an answer
 *     (a confirmation after WaVerify, the reply to "1" / "2"), it waits only a
 *     few seconds and is not counted. Counted rows carry {"proactive":true} in
 *     MessageLog.meta.
 */
import { prisma } from "@/lib/prisma";
import { getBusinessNow } from "@/lib/utils";
import { waInboundOnly, waPacing, waDailyCap, waStrictLine } from "@/lib/messaging/wa-safety-settings";
import { bookedFromHisMessage } from "@/lib/wa-verify-use";

/** To the owner or the team, or typed by a person: no inbound check, no cap. */
export const EXEMPT_KINDS = new Set([
  "manual", "report_daily", "report_weekly", "report_monthly", "barber_daily_summary", "agent_escalation", "agent_question",
  "swap_staff_request", "closure_escalation", "closure_summary", "qa_report", "crm_rep_alert", "wa_down_alert", "wa_up_alert",
  "wa_link_stuck", "token_alert_80", "token_alert_90", "token_alert_98", "token_alert_100",
  "free_alert_80", "free_alert_90", "free_alert_98", "free_alert_100",
]);

export const INBOUND_DAYS = 30;
const BOOKED_FROM_MESSAGE_MS = 15 * 60_000;
const PACE_MIN_S = 20, PACE_MAX_S = 90;
const IN_WINDOW_GAP_MS = 5_000;
export const WINDOW_MS = 24 * 3_600_000;
export const PROACTIVE_MARK = '"proactive":true';

/** He wrote in the last 24h: what we send now answers him. */
export const inWindow = (lastInboundAt: Date | null, now = Date.now()): boolean => !!lastInboundAt && now - lastInboundAt.getTime() < WINDOW_MS;

/** 20 to 90 seconds, the same for the same row. */
export function paceGapMs(logId: string): number {
  let h = 0;
  for (let i = 0; i < logId.length; i++) h = (h * 31 + logId.charCodeAt(i)) >>> 0;
  return (PACE_MIN_S + (h % (PACE_MAX_S - PACE_MIN_S + 1))) * 1000;
}

/** waStrictLine: the only kinds we start to a customer, and only for an appointment he booked by his own message. */
const STRICT_APPT_KINDS = new Set(["reminder_24h", "reminder_2h", "confirmation", "first_booking"]);

/** The strict rule itself (no DB), for the tests. null = may go on. */
export function strictVerdict(kind: string, justWrote: boolean, fromHisMessage: boolean): string | null {
  if (EXEMPT_KINDS.has(kind) || justWrote) return null; // the team, a person typing, or an answer to what he just wrote
  if (!STRICT_APPT_KINDS.has(kind)) return "strict_line_blocked";
  return fromHisMessage ? null : "not_booked_via_wa";
}

/** waStrictLine (wa-safety-settings.ts). null = may go on; otherwise the reason it is skipped. */
export async function strictGate(biz: Settings, log: Log, businessId: string, justWrote: boolean): Promise<string | null> {
  if (!waStrictLine(biz)) return null;
  const fromHisMessage = STRICT_APPT_KINDS.has(log.kind) && !!log.appointmentId && await bookedFromHisMessage(businessId, log.appointmentId);
  const reason = strictVerdict(log.kind, justWrote, fromHisMessage);
  if (reason) console.warn(`[wa-gate] skipped ${log.kind} ${log.id}: ${reason}`);
  return reason;
}

/** The 30-day rule itself (no DB), for the tests. */
export function mayReach(p: { now: number; lastInboundAt: Date | null; bookedAt: Date | null; inboundBeforeBooking: boolean }): boolean {
  if (p.lastInboundAt && p.now - p.lastInboundAt.getTime() <= INBOUND_DAYS * 86_400_000) return true;
  return !!p.bookedAt && p.inboundBeforeBooking;
}

type Settings = { settings: string | null };
type Log = { id: string; kind: string; appointmentId?: string | null };

/** null = may go on; otherwise the reason the row is skipped. */
export async function inboundGate(biz: Settings, log: Log, phones: string[], businessId: string, lastInboundAt: Date | null): Promise<string | null> {
  if (!waInboundOnly(biz) || EXEMPT_KINDS.has(log.kind)) return null;
  const appt = log.appointmentId ? await prisma.appointment.findUnique({ where: { id: log.appointmentId }, select: { createdAt: true } }) : null;
  const inboundBeforeBooking = !!appt && !!(await prisma.conversationMessage.findFirst({
    where: {
      role: "user", createdAt: { gte: new Date(appt.createdAt.getTime() - BOOKED_FROM_MESSAGE_MS), lte: new Date(appt.createdAt.getTime() + 60_000) },
      conversation: { businessId, phone: { in: phones } },
    },
    select: { id: true },
  }));
  if (mayReach({ now: Date.now(), lastInboundAt, bookedAt: appt?.createdAt ?? null, inboundBeforeBooking })) return null;
  console.warn(`[wa-gate] skipped ${log.kind} ${log.id}: no inbound in ${INBOUND_DAYS} days`);
  return "no_inbound_30d";
}

/** The gap before the next message we start: with waPacing a few seconds inside his 24h window, else 20 to 90 s; without it the line's fixed gap. */
export function gapFor(biz: Settings, logId: string, fixedMs: number, answersHim: boolean): number {
  if (!waPacing(biz)) return fixedMs;
  return answersHim ? IN_WINDOW_GAP_MS : paceGapMs(logId);
}

/** Counted toward the daily cap: proactive (outside his 24h window), with waPacing. */
export const countsTowardCap = (biz: Settings, kind: string, answersHim: boolean): boolean => waPacing(biz) && !answersHim && !EXEMPT_KINDS.has(kind);

/** "daily_cap" once today's proactive messages reach the business's cap. */
export async function dailyCapGate(biz: Settings, log: Log, businessId: string, answersHim: boolean): Promise<string | null> {
  if (!countsTowardCap(biz, log.kind, answersHim)) return null;
  const dayStart = new Date(Date.now() - getBusinessNow().minutes * 60_000);
  const sent = await prisma.messageLog.count({
    where: { businessId, sentAt: { gte: dayStart }, meta: { contains: PROACTIVE_MARK } },
  });
  if (sent < waDailyCap(biz)) return null;
  console.warn(`[wa-gate] skipped ${log.kind} ${log.id}: daily cap ${waDailyCap(biz)} reached`);
  return "daily_cap";
}

/** Marks a row as proactive, keeping whatever else its meta holds (the waitlist cascade). */
export async function markProactive(logId: string): Promise<void> {
  const row = await prisma.messageLog.findUnique({ where: { id: logId }, select: { meta: true } });
  let meta: Record<string, unknown> = {};
  try { meta = row?.meta ? JSON.parse(row.meta) : {}; } catch { /* not JSON: replaced */ }
  await prisma.messageLog.update({ where: { id: logId }, data: { meta: JSON.stringify({ ...meta, proactive: true }) } });
}
