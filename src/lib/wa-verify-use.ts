/**
 * One WhatsApp message, one booking (settings.waVerifyEveryBooking, 4.12.2026).
 * The booking route accepts only an OTP token minted from a WaVerification
 * (its `wv` claim) whose message arrived in the last 30 minutes from this
 * phone, and marks it used once the appointment exists. A bk_session cookie
 * or a personal link never books on its own.
 */
import { prisma } from "@/lib/prisma";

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

/** Was this appointment booked from the customer's own WhatsApp message? */
export async function bookedViaWaVerify(businessId: string, appointmentId: string): Promise<boolean> {
  const row = await prisma.waVerification.findFirst({ where: { businessId, status: "booked", result: { path: ["id"], equals: appointmentId } }, select: { id: true } });
  return !!row;
}
