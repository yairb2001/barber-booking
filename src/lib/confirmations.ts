/**
 * Appointment confirmations ("reply 1 to confirm, 2 to cancel").
 *
 * OFF by default. The owner turns it on in settings (Business.settings
 * .apptConfirmations = true). When on:
 *   • the 24h reminder ends with a one-line ask (below);
 *   • a booking the asking reminder won't reach gets the same ask on its
 *     confirmation message (day-before-reminder.ts; the others don't ask there);
 *   • the WhatsApp webhook handles a bare "1" / "2" reply in pure code —
 *     no agent involved — and stamps Appointment.confirmedAt / cancels;
 *   • the calendar draws unconfirmed upcoming appointments with a dashed
 *     border so tomorrow's "sure / not sure" is visible at a glance.
 *
 * When off (1.12.2026, more replies and fewer cold messages after WhatsApp
 * restricted DOMINANT): the 24h reminder still asks for a reply, "השב 2 לביטול".
 * Everyone is already confirmed, so only "2" / "ביטול" does anything, and only
 * while that reminder is the last thing we sent this phone (≤24h): a "2" in any
 * other conversation stays the agent's.
 */

export const CONFIRM_ASK_LINE = "לאישור התור השב 1 · לביטול השב 2";

export const REMINDER_CANCEL_LINE = "השב 2 לביטול";

export function confirmationsEnabled(settingsRaw: string | null | undefined): boolean {
  try {
    const s = settingsRaw ? JSON.parse(settingsRaw) : {};
    return s.apptConfirmations === true;
  } catch { return false; }
}

/** Append the ask line unless the body already carries it. */
export function withConfirmAsk(body: string): string {
  if (body.includes(CONFIRM_ASK_LINE)) return body;
  return body.trimEnd() + "\n\n" + CONFIRM_ASK_LINE;
}

/** The ask at the end of a 24h reminder: confirm-or-cancel when confirmations are on, else cancel only. */
export function withReminderAsk(body: string, biz: { settings: string | null; messagingProvider: string | null }, confirmedAt: Date | null): string {
  // No links in what we start (4.12.2026): the ask also stands for the removed manage link.
  if (waNoProactiveLinks(biz) && isUnofficialLine(biz)) return hasApptAsk(body) ? body : body.trimEnd() + "\n\n" + APPT_ASKS[0];
  if (confirmationsEnabled(biz.settings)) return confirmedAt ? body : withConfirmAsk(body);
  // The reply-ask is there to turn reminders into conversations: unofficial lines only.
  if (!isUnofficialLine(biz) || body.includes(REMINDER_CANCEL_LINE)) return body;
  return body.trimEnd() + "\n\n" + REMINDER_CANCEL_LINE;
}

/** Parse a customer reply. Returns "confirm" | "cancel" | null. */
export function parseConfirmReply(text: string): "confirm" | "cancel" | null {
  const t = text.trim().replace(/[.\s!]+$/g, "");
  if (t === "1" || t === "מאשר" || t === "מאשרת" || t === "אישור") return "confirm";
  if (t === "2" || t === "ביטול") return "cancel";
  return null;
}

// ── Server-side reply handler (called from the WhatsApp webhook) ─────────────
import { prisma } from "@/lib/prisma";
import { sendMessage, mirrorToConversation } from "@/lib/messaging";
import { cancelByCustomer } from "@/lib/appointments/cancel-by-customer";
import { lateCancelReply, notifyLateCancel } from "@/lib/appointments/late-cancel";
import { phoneVariants } from "@/lib/messaging/phone";
import { isUnofficialLine } from "@/lib/messaging/line";
import { waNoProactiveLinks } from "@/lib/messaging/wa-safety-settings";
import { APPT_ASKS, hasApptAsk } from "@/lib/messaging/wa-links";

type ApptForReply = { id: string; staffId: string; date: Date; startTime: string; confirmedAt: Date | null; staff: { name: string }; customer: { phone: string; name: string } };
const APPT_INCLUDE = { staff: { select: { name: true } }, customer: { select: { phone: true, name: true } } } as const;
const dateLabelOf = (d: Date) => d.toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "long", timeZone: "Asia/Jerusalem" });

/**
 * A bare "1" / "2" (or "ביטול") answering the 24h reminder: act on that
 * appointment and reply. Returns true when the message was consumed (the agent
 * must not run).
 */
export async function handleConfirmReply(biz: { id: string; settings: string | null }, phone: string, text: string): Promise<boolean> {
  const action = parseConfirmReply(text);
  if (!action) return false;
  // "ביטול" is the reminder-ask word only; with confirmations on, "2" stays the one cancel answer.
  if (confirmationsEnabled(biz.settings) && text.trim().startsWith("ביטול")) return false;
  // The message he answers first (a reminder or confirmation that asked "1 / 2"),
  // then, with confirmations on, his next appointment.
  const appt = (await askJustAnswered(biz.id, phone))
    ?? (confirmationsEnabled(biz.settings) && !(await answersChatQuestion(biz.id, phone)) ? await nextAppointment(biz.id, phone) : null);
  if (!appt) return false; // nothing this answers → the agent answers normally

  if (action === "confirm") {
    if (!appt.confirmedAt) await prisma.appointment.update({ where: { id: appt.id }, data: { confirmedAt: new Date() } });
    const body = `תודה! התור שלך ב${dateLabelOf(appt.date)} בשעה ${appt.startTime} אצל ${appt.staff.name} מאושר ✔\nנתראה!`;
    await sendMessage({ businessId: biz.id, appointmentId: appt.id, customerPhone: appt.customer.phone, kind: "manual", body });
    await mirrorToConversation(biz.id, phone, body, "agent");
    return true;
  }

  const res = await cancelByCustomer(appt.id);
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL || "https://barber-booking-indol.vercel.app";
  // Too close to the slot: the appointment stays and the barber hears about it (6.12.2026).
  if (!res.ok && res.policyBlocked) notifyLateCancel({ ...appt, customerName: appt.customer.name }, res.minHours ?? 0);
  const body = res.ok
    ? `התור שלך ב${dateLabelOf(appt.date)} בשעה ${appt.startTime} בוטל.\nלקביעת תור חדש: ${baseUrl}/book`
    : res.policyBlocked ? lateCancelReply(appt.staff.name) : `${res.error}.\nאפשר לדבר איתנו כאן ונסדר את זה.`;
  await sendMessage({ businessId: biz.id, appointmentId: appt.id, customerPhone: appt.customer.phone, kind: res.ok ? "appointment_cancelled" : "manual", body });
  // In the chat too, so the owner sees what the customer was told (Yair 9.12.2026).
  await mirrorToConversation(biz.id, phone, body, "agent");
  return true;
}

/** A chat message that asks him something ("... 31.12 בשעה 11:30, מאשר?"). */
export const asksInChat = (content: string): boolean => /[?？]/.test(content.replace(/https?:\/\/\S+/g, ""));

/**
 * His "מאשר" / "1" / "2" answers a question we asked in the chat in the last 24h,
 * so it belongs to the agent. On 16.12.2026 a "מאשר" to a new booking confirmed
 * tomorrow's appointment instead, and the new one was never made.
 */
async function answersChatQuestion(businessId: string, phone: string): Promise<boolean> {
  const last = await prisma.conversationMessage.findFirst({
    where: { role: "assistant", createdAt: { gte: new Date(Date.now() - 24 * 3_600_000) }, conversation: { businessId, phone: { in: phoneVariants(phone) } } },
    orderBy: { createdAt: "desc" }, select: { content: true },
  });
  return !!last && asksInChat(last.content);
}

/** Confirmations on: the customer's next appointment in the coming 48h. */
async function nextAppointment(businessId: string, phone: string): Promise<ApptForReply | null> {
  const dayStart = new Date(new Date().toISOString().slice(0, 10) + "T00:00:00.000Z");
  const dayEnd = new Date(dayStart.getTime() + 2 * 86_400_000 - 1);
  return prisma.appointment.findFirst({
    where: { businessId, status: { in: ["pending", "confirmed"] }, date: { gte: dayStart, lte: dayEnd }, customer: { phone: { in: phoneVariants(phone) } } },
    orderBy: [{ date: "asc" }, { startTime: "asc" }],
    include: APPT_INCLUDE,
  });
}

/** Only when the last thing we sent this phone asked "1 / 2" about an appointment, in the last 24h. */
async function askJustAnswered(businessId: string, phone: string): Promise<ApptForReply | null> {
  const last = await prisma.messageLog.findFirst({
    where: { businessId, customerPhone: { in: phoneVariants(phone) }, status: { in: ["sent", "delivered", "read"] } },
    orderBy: [{ sentAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
    select: { kind: true, body: true, appointmentId: true, sentAt: true, createdAt: true },
  });
  if (!last?.appointmentId) return null;
  const body = last.body || "";
  if (!body.includes(REMINDER_CANCEL_LINE) && !body.includes(CONFIRM_ASK_LINE) && !hasApptAsk(body)) return null; // it never asked
  const sentAt = last.sentAt ?? last.createdAt;
  if (Date.now() - sentAt.getTime() > 24 * 3_600_000) return null;
  // Nothing else in the chat since the reminder but this reply: a list the owner
  // typed on his phone ("1) שלישי 2) רביעי") is never logged as ours, but it is in the chat.
  // The copy of our own message in the chat (the WhatsApp booking mirrors its confirmation) is not "something else".
  const since = (await prisma.conversationMessage.findMany({
    where: { createdAt: { gt: sentAt }, conversation: { businessId, phone: { in: phoneVariants(phone) } } },
    select: { role: true, content: true }, take: 4,
  })).filter(m => !(m.role === "assistant" && m.content === body));
  if (since.length > 1 || since.some(m => m.role !== "user")) return null;
  return prisma.appointment.findFirst({
    where: { id: last.appointmentId, status: { in: ["pending", "confirmed"] } },
    include: APPT_INCLUDE,
  });
}

// ── 2h reminder only when the 24h one got no answer (opt-in, default off) ────

/** Business.settings.reminder2hOnlyNoReply: skip the 2h reminder for whoever answered the 24h one. */
export function twoHourOnlyIfNoReply(settingsRaw: string | null | undefined): boolean {
  try { return JSON.parse(settingsRaw || "{}").reminder2hOnlyNoReply === true; } catch { return false; }
}

/** Did the customer write to us after this appointment's 24h reminder went out? */
export async function answered24hReminder(businessId: string, appointmentId: string, phone: string): Promise<boolean> {
  const r = await prisma.messageLog.findFirst({
    where: { appointmentId, kind: "reminder_24h", sentAt: { not: null } },
    orderBy: { sentAt: "desc" }, select: { sentAt: true },
  });
  if (!r?.sentAt) return false; // no 24h reminder went out: nothing to have answered
  const msg = await prisma.conversationMessage.findFirst({
    where: { role: "user", createdAt: { gt: r.sentAt }, conversation: { businessId, phone: { in: phoneVariants(phone) } } },
    select: { id: true },
  });
  return !!msg;
}
