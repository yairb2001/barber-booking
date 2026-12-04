/**
 * What a verified phone earns the browser: a short-lived OTP token for the
 * booking API and the 180-day `bk_session` cookie. Shared by the outbound code
 * (/api/otp/verify) and the code the customer sends us (/api/otp/wa/status).
 */
import { NextResponse } from "next/server";
import { SignJWT } from "jose";
import { authSecret } from "@/lib/jwt-secret";
import { prisma } from "@/lib/prisma";
import { waVerifyEveryBooking, waLoginOtp } from "@/lib/messaging/wa-safety-settings";

/** The old flow: we WhatsApp a code to the typed phone. Only with
 *  Business.settings.outboundOtp (1.12.2026). On official WhatsApp too the
 *  customer sends the code: no paid authentication message, and his message
 *  opens the free 24h window for the confirmation that follows (Yair, 1.12). */
export function outboundOtpEnabled(b: { settings: string | null; messagingProvider: string | null }): boolean {
  if (waVerifyEveryBooking(b)) return false; // the customer always writes first
  try { return JSON.parse(b.settings || "{}").outboundOtp === true; } catch { return false; }
}

/** "התורים שלי" may get a code by WhatsApp (settings.waLoginOtp, 4.12.2026). The token it
 *  earns signs in to manage appointments; with waVerifyEveryBooking it never books. */
export function loginOtpEnabled(b: { settings: string | null; messagingProvider: string | null }): boolean {
  return outboundOtpEnabled(b) || waLoginOtp(b);
}

/** Booking without any phone check: the customer types a name and a phone and books
 *  (Business.settings.noPhoneVerify, Yair 3.12.2026: no code and no call). */
export function phoneVerifyOff(b: { settings: string | null }): boolean {
  if (waVerifyEveryBooking(b)) return false; // every booking needs his WhatsApp message
  try { return JSON.parse(b.settings || "{}").noPhoneVerify === true; } catch { return false; }
}

const OTP_TOKEN_TTL = 60 * 30; // 30 minutes: enough to finish the booking

/** wv: the WhatsApp verification (WaVerification.id) this token came from; with
 *  settings.waVerifyEveryBooking only such a token books, and only once. */
export function mintOtpToken(phone: string, businessId: string, wv?: string): Promise<string> {
  return new SignJWT({ phone, businessId, type: "otp", ...(wv ? { wv } : {}) })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${OTP_TOKEN_TTL}s`)
    .sign(authSecret());
}

export async function setCustomerSession(res: NextResponse, phone: string, businessId: string): Promise<void> {
  const session = await new SignJWT({ phone, businessId, type: "customer_session" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("180d")
    .sign(authSecret());
  res.cookies.set("bk_session", session, {
    httpOnly: true,
    // "lax" (not "strict") so the cookie is sent on top-level navigations from
    // external contexts, e.g. the shop link opened from WhatsApp's in-app
    // browser. "lax" still blocks cross-site POST.
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * 180, // a 6-week rhythm must not force re-verification
    path: "/",
    secure: process.env.NODE_ENV === "production",
  });
}

/** The phone is the identity: an existing customer keeps the name they first registered. */
export async function registeredName(businessId: string, phone972: string): Promise<string | null> {
  const local = phone972.startsWith("972") ? "0" + phone972.slice(3) : phone972;
  const c = await prisma.customer.findFirst({
    where: { businessId, phone: { in: Array.from(new Set([phone972, local])) } },
    select: { name: true },
  });
  return c?.name ?? null;
}
