import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { mintOtpToken, setCustomerSession, registeredName } from "@/lib/otp-session";
import { resolveBusiness } from "@/lib/tenant";

// POST /api/otp/verify
// Body: { phone: string, code: string, businessId?: string }
// Returns: { ok: true, token: string } — a short-lived JWT for booking
export async function POST(req: NextRequest) {
  const { phone, code, businessId: reqBusinessId } = await req.json();
  if (!phone || !code) {
    return NextResponse.json({ error: "phone and code required" }, { status: 400 });
  }

  const normalized = phone.replace(/\D/g, "").replace(/^0/, "972");

  const business = reqBusinessId
    ? await prisma.business.findUnique({ where: { id: reqBusinessId } })
    : await resolveBusiness(req);
  if (!business) return NextResponse.json({ error: "business not found" }, { status: 400 });

  // ── Anti-brute-force ────────────────────────────────────────────────────────
  // The attempt cap MUST be enforced ATOMICALLY. A read-then-check-then-increment
  // is a TOCTOU race: on serverless, thousands of parallel verify requests all
  // read attempts=0, all pass the check, and the whole code space is guessable in
  // one burst. Instead we CLAIM an attempt with a conditional updateMany (the DB
  // serializes it per-row) BEFORE comparing the guess.
  const MAX_ATTEMPTS = 5;

  // The newest still-valid, unused code is the row we meter attempts on.
  const active = await prisma.otpCode.findFirst({
    where: { businessId: business.id, phone: normalized, usedAt: null, expiresAt: { gte: new Date() } },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  if (!active) {
    return NextResponse.json({ error: "קוד שגוי או שפג תוקפו" }, { status: 401 });
  }

  // Atomically consume one attempt, but ONLY while under the cap. count===0 means
  // we're at/over the limit. Race-safe: at most MAX_ATTEMPTS requests ever win.
  const claim = await prisma.otpCode.updateMany({
    where: { id: active.id, attempts: { lt: MAX_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (claim.count === 0) {
    // Locked — burn every active code so the attacker can't keep trying.
    await prisma.otpCode.updateMany({
      where: { businessId: business.id, phone: normalized, usedAt: null },
      data: { usedAt: new Date() },
    });
    return NextResponse.json({ error: "יותר מדי ניסיונות — בקש קוד חדש" }, { status: 429 });
  }

  // Attempt counted — now check the guess against any still-valid code.
  const otp = await prisma.otpCode.findFirst({
    where: { businessId: business.id, phone: normalized, code, usedAt: null, expiresAt: { gte: new Date() } },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  if (!otp) {
    return NextResponse.json({ error: "קוד שגוי או שפג תוקפו" }, { status: 401 });
  }

  // Correct — consume the code atomically (usedAt:null guard) so two concurrent
  // correct submissions can't both mint a token off the same single-use code.
  const consumed = await prisma.otpCode.updateMany({
    where: { id: otp.id, usedAt: null },
    data: { usedAt: new Date() },
  });
  if (consumed.count === 0) {
    return NextResponse.json({ error: "קוד שגוי או שפג תוקפו" }, { status: 401 });
  }

  // Phone is the identity: an existing customer keeps the name they registered.
  const customerName = await registeredName(business.id, normalized);
  const token = await mintOtpToken(normalized, business.id);
  const response = NextResponse.json({ ok: true, token, customerName });
  await setCustomerSession(response, normalized, business.id);
  return response;
}
