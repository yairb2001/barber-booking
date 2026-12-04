import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { mintOtpToken, setCustomerSession, registeredName } from "@/lib/otp-session";

export const dynamic = "force-dynamic";

// GET /api/otp/wa/status?id=&nonce=
// The page that started a verification polls here. Once the customer's message
// arrived: the OTP token, the phone it came from, the bk_session cookie, and
// (for a booking) what the booking route answered.
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id") || "";
  const nonce = req.nextUrl.searchParams.get("nonce") || "";
  const row = id && nonce ? await prisma.waVerification.findUnique({ where: { id } }) : null;
  if (!row || row.nonce !== nonce) return NextResponse.json({ error: "not found" }, { status: 404 });
  // A booking that never finished (the function died mid-way) counts as verified:
  // the page then finishes it itself.
  const stuck = row.status === "booking" && !!row.verifiedAt && Date.now() - row.verifiedAt.getTime() > 90_000;
  if ((row.status !== "verified" && row.status !== "booked" && !stuck) || !row.phone) { // pending, or the booking still running
    return NextResponse.json({ status: row.expiresAt < new Date() ? "expired" : "pending" });
  }
  // The answer is only good for a while after the message (one booking flow).
  if (!row.verifiedAt || Date.now() - row.verifiedAt.getTime() > 30 * 60_000) return NextResponse.json({ status: "expired" });
  const token = await mintOtpToken(row.phone, row.businessId, row.id);
  const res = NextResponse.json({
    status: stuck ? "verified" : row.status, // "verified" | "booked"
    token,
    phone: row.phone.startsWith("972") ? "0" + row.phone.slice(3) : row.phone,
    customerName: (await registeredName(row.businessId, row.phone)) || row.name,
    result: row.result,
  });
  await setCustomerSession(res, row.phone, row.businessId);
  return res;
}
