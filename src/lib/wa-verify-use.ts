/**
 * One WhatsApp message, one booking (settings.waVerifyEveryBooking, 4.12.2026).
 * The booking route accepts only an OTP token minted from a WaVerification
 * (its `wv` claim) whose message arrived in the last 30 minutes from this
 * phone, and marks it used once the appointment exists. A bk_session cookie
 * or a personal link never books on its own.
 */
import { prisma } from "@/lib/prisma";
import { phoneVariants } from "@/lib/messaging/phone";

const FRESH_MS = 30 * 60_000;

export async function waVerificationUsable(wv: string | null, businessId: string, phone972: string, now = Date.now()): Promise<boolean> {
  if (!wv) return false;
  const row = await prisma.waVerification.findUnique({ where: { id: wv }, select: { businessId: true, phone: true, status: true, verifiedAt: true } });
  return usable(row, businessId, phone972, now);
}

/** The rule itself (no DB), for the tests. */
export function usable(
  row: { businessId: string; phone: string | null; status: string; verifiedAt: Date | null } | null,
  businessId: string, phone972: string, now: number,
): boolean {
  if (!row || row.businessId !== businessId || row.phone !== phone972) return false;
  if (row.status !== "booking" && row.status !== "verified") return false; // pending, or already booked
  return !!row.verifiedAt && now - row.verifiedAt.getTime() <= FRESH_MS;
}

/** The appointment was made: this message books nothing else, and it records which appointment it made. */
export async function markWaVerificationUsed(wv: string, appointmentId: string): Promise<void> {
  await prisma.waVerification.updateMany({ where: { id: wv, status: { in: ["booking", "verified"] } }, data: { status: "booked", result: { id: appointmentId } } });
}

/** He wrote to us at most this long before the appointment was made. */
const WROTE_BEFORE_MS = 24 * 3_600_000;

/**
 * Was this appointment booked from the customer's own WhatsApp message? Either
 * WaVerify on the site, or he wrote to us in the 24h before it was made (the
 * agent booked him in the chat, or he asked and then booked; 16.12.2026).
 */
export async function bookedFromHisMessage(businessId: string, appointmentId: string): Promise<boolean> {
  const row = await prisma.waVerification.findFirst({ where: { businessId, status: "booked", result: { path: ["id"], equals: appointmentId } }, select: { id: true } });
  if (row) return true;
  const appt = await prisma.appointment.findFirst({ where: { id: appointmentId, businessId }, select: { createdAt: true, customer: { select: { phone: true } } } });
  if (!appt?.customer?.phone) return false;
  const made = appt.createdAt.getTime();
  const wrote = await prisma.conversationMessage.findFirst({
    where: {
      role: "user", createdAt: { gte: new Date(made - WROTE_BEFORE_MS), lte: new Date(made + 60_000) },
      conversation: { businessId, phone: { in: phoneVariants(appt.customer.phone) } },
    },
    select: { id: true },
  });
  return !!wrote;
}
