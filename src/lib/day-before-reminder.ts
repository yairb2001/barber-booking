/**
 * Does a reminder that asks "1 / 2" still reach this appointment? (Yair 6.12.2026:
 * "1 לאישור 2 לביטול" only in the reminder.) When it does, the booking
 * confirmation doesn't ask: the booking itself is his yes. When it won't
 * (booked after the evening reminder left), the confirmation asks instead.
 */
import { prisma } from "@/lib/prisma";
import { hasFeature } from "@/lib/features";
import { reminder24hAt } from "@/lib/reminder-timing";
import { getMsgFlow } from "@/lib/msg-flow";
import { appointmentInstant } from "@/lib/utils";
import { waStrictLine } from "@/lib/messaging/wa-safety-settings";
import { bookedFromHisMessage } from "@/lib/wa-verify-use";

const H = 3_600_000;
type Appt = { date: Date; startTime: string; createdAt: Date };
type Biz = { features: string | null; settings: string | null; messagingProvider?: string | null };

/** The day-before reminder (reminders-sweep.ts) skips a booking made less than 3h before it is due. */
export function getsDayBeforeReminder(appt: Appt, biz: Biz): boolean {
  return hasFeature(biz.features, "reminders") && hasFeature(biz.features, "reminder_24h")
    && reminder24hAt(appt.date, appt.startTime, biz.settings).getTime() >= appt.createdAt.getTime() + 3 * H;
}

/** Any reminder that asks: on official WhatsApp the flow's one confirmation request, else the day-before reminder. */
export function reminderWillAsk(appt: Appt, biz: Biz): boolean {
  const flow = getMsgFlow(biz);
  if (!flow) return getsDayBeforeReminder(appt, biz);
  if (!hasFeature(biz.features, "reminders")) return false;
  const sendAt = appointmentInstant(appt.date, appt.startTime).getTime() - flow.confirm.hoursBefore * H;
  return sendAt >= appt.createdAt.getTime() + 30 * 60_000;
}

const BOOKED_KINDS = new Set(["confirmation", "first_booking"]);

/** At send time: may this message carry the "1 / 2" ask? Only a booking confirmation can lose it. */
export async function confirmationAsks(kind: string, appointmentId: string | null | undefined): Promise<boolean> {
  if (!BOOKED_KINDS.has(kind) || !appointmentId) return true;
  const a = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    select: { businessId: true, date: true, startTime: true, createdAt: true, business: { select: { features: true, settings: true, messagingProvider: true } } },
  });
  if (!a || !reminderWillAsk(a, a.business)) return true;
  // A strict line skips the reminders of an appointment not booked by his own message (wa-gate.ts).
  return waStrictLine(a.business) && !(await bookedFromHisMessage(a.businessId, appointmentId));
}
