import { NextRequest, NextResponse } from "next/server";
import { rateLimit } from "@/lib/rate-limit";
import { prisma } from "@/lib/prisma";
import { sendMessage } from "@/lib/messaging";
import { resolveBusiness } from "@/lib/tenant";
import { outboundOtpEnabled, loginOtpEnabled } from "@/lib/otp-session";

const OTP_TTL_MINUTES = 10;

function generateCode(): string {
  return String(Math.floor(1000 + Math.random() * 9000)); // 4-digit code
}

// POST /api/otp/send
// Body: { phone: string, businessId?: string }
// Creates a 4-digit OTP, stores it in DB, sends via WhatsApp, returns { ok: true }.
// Only for a business with settings.outboundOtp (the web pages use /api/otp/wa/*).
export async function POST(req: NextRequest) {
  // Per-IP: 6 codes / 10 min (per-phone limit below still applies).
  const limited = rateLimit(req, "otp-send", { max: 6, windowMs: 10 * 60_000 });
  if (limited) return limited;
  const { phone, businessId: reqBusinessId, purpose } = await req.json();
  if (!phone) return NextResponse.json({ error: "phone required" }, { status: 400 });

  // Normalize phone — strip non-digits, handle leading 0 → Israeli 972 prefix
  const normalized = phone.replace(/\D/g, "").replace(/^0/, "972");

  // Prefer explicit businessId from the body; otherwise resolve from the
  // request URL (?slug= / ?businessId=, falling back to findFirst for DOMINANT).
  const business = reqBusinessId
    ? await prisma.business.findUnique({ where: { id: reqBusinessId } })
    : await resolveBusiness(req);
  if (!business) return NextResponse.json({ error: "business not found" }, { status: 400 });
  // Codes to numbers that never wrote to us got DOMINANT restricted (1.12.2026):
  // the customer sends the code instead (/api/otp/wa/start). Kept as a fallback flag.
  // "התורים שלי" (purpose "login") may have its own switch, settings.waLoginOtp.
  if (!(purpose === "login" ? loginOtpEnabled(business) : outboundOtpEnabled(business))) {
    return NextResponse.json({ error: "האימות עובר עכשיו דרך הודעה שלך אלינו בוואטסאפ. רענן את הדף ונסה שוב.", reason: "outbound_otp_off" }, { status: 410 });
  }

  // Rate-limit: no more than 3 OTPs per phone per 10 minutes
  const recentCount = await prisma.otpCode.count({
    where: {
      businessId: business.id,
      phone: normalized,
      createdAt: { gte: new Date(Date.now() - OTP_TTL_MINUTES * 60 * 1000) },
    },
  });
  if (recentCount >= 3) {
    return NextResponse.json({ error: "יותר מדי ניסיונות — נסה שוב בעוד מספר דקות" }, { status: 429 });
  }

  const code = generateCode();
  const expiresAt = new Date(Date.now() + OTP_TTL_MINUTES * 60 * 1000);

  const created = await prisma.otpCode.create({
    data: { businessId: business.id, phone: normalized, code, expiresAt },
  });

  // Send WhatsApp message — check the result so a disconnected WhatsApp
  // surfaces an error to the customer instead of silently "succeeding".
  const body = `קוד האימות שלך: *${code}*\nבתוקף ${OTP_TTL_MINUTES} דקות.`;
  const result = await sendMessage({
    businessId: business.id,
    customerPhone: normalized,
    kind: "otp",
    body,
  });

  if (!result.ok) {
    // Roll back the unused code so it doesn't count against the rate limit
    await prisma.otpCode.delete({ where: { id: created.id } }).catch(() => {});
    const isConfig = result.error === "provider_not_configured";
    return NextResponse.json(
      {
        error: isConfig
          ? "שירות ה-WhatsApp אינו מחובר כרגע. אנא נסה שוב מאוחר יותר או פנה לעסק."
          : "שליחת קוד האימות נכשלה. בדוק את מספר הטלפון ונסה שוב.",
        reason: result.error || "send_failed",
      },
      { status: 502 }
    );
  }

  return NextResponse.json({ ok: true });
}
