/**
 * Verification the customer sends (Yair, 1.12.2026, after WhatsApp restricted
 * DOMINANT's number for automated messages).
 *
 * The web page shows a 4-digit code inside a ready WhatsApp message to the
 * business ("היי, זה דני כהן. קוד אישור לתור: 4821"). The customer sends it; the
 * webhook matches the code, takes the phone from the message itself, and:
 *   • purpose "book"  → makes the booking right here, so the WhatsApp
 *     confirmation is the reply, even if the browser tab is asleep;
 *   • purpose "login" → marks the phone verified and says so.
 * The page polls /api/otp/wa/status and moves on by itself. Nothing is sent to a
 * number that never wrote to us. The old outbound code stays behind
 * Business.settings.outboundOtp (off unless set).
 */
import { randomBytes, randomInt } from "node:crypto";
import { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { sendMessage, mirrorToConversation, firstName } from "@/lib/messaging";
import { normalizeIsraeliPhone } from "@/lib/messaging/phone";
import { deviceNumber } from "@/lib/messaging/evolution";
import { mintOtpToken } from "@/lib/otp-session";
import { POST as bookAppointment } from "@/app/api/appointments/route";

export const WA_VERIFY_TTL_MS = 15 * 60_000;
export type WaPurpose = "book" | "login";

/** The fields of a web booking we keep until the message arrives (never phone or token). */
const DRAFT_KEYS = ["staffId", "serviceId", "date", "startTime", "referralSource", "referrerId", "referrerPhone", "note", "holdToken", "attribution", "visitAttribution"] as const;
export function cleanDraft(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of DRAFT_KEYS) if (r[k] !== undefined && r[k] !== null && r[k] !== "") out[k] = r[k];
  if (!out.staffId || !out.serviceId || !out.date || !out.startTime) return null;
  return JSON.stringify(out).length <= 4000 ? out : null;
}

export function prefilledText(purpose: WaPurpose, name: string | null, code: string): string {
  return purpose === "book"
    ? `היי, זה ${name}. קוד אישור לתור: ${code}`
    : `היי, קוד אימות לאתר: ${code}`;
}
/** The code in our own wording only: a number in any other message is never a code. */
const CODE_RE = /קוד (?:אישור לתור|אימות לאתר):\s*(\d{6})(?!\d)/;

// ── The business's number (the one actually linked now) ──────────────────────
const numberCache = new Map<string, { n: string | null; at: number }>();
export async function businessWhatsappNumber(biz: { id: string; messagingProvider: string | null; evolutionInstance: string | null; whatsappNumber: string | null }): Promise<string | null> {
  const hit = numberCache.get(biz.id);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.n;
  // A temporary line swap (DOMINANT, 1.12) changes the linked number without
  // touching whatsappNumber, so the live device wins.
  // Official WhatsApp: the number Meta reports for the connected line.
  const official = biz.messagingProvider === "meta_cloud"
    ? (await prisma.business.findUnique({ where: { id: biz.id }, select: { metaDisplayPhone: true } }))?.metaDisplayPhone?.replace(/\D/g, "") || null
    : null;
  const live = official || (biz.messagingProvider === "evolution" && biz.evolutionInstance ? await deviceNumber(biz.evolutionInstance).catch(() => null) : null);
  const n = live || (biz.whatsappNumber ? normalizeIsraeliPhone(biz.whatsappNumber) : null) || null;
  numberCache.set(biz.id, { n, at: Date.now() });
  return n;
}

/** A code no other open verification of this business holds. */
async function freshCode(businessId: string): Promise<string> {
  for (let i = 0; i < 20; i++) {
    // Six digits: typed by nobody (the message is ready), and not guessable.
    const code = String(randomInt(100000, 1000000));
    const taken = await prisma.waVerification.findFirst({ where: { businessId, code, status: "pending", expiresAt: { gt: new Date() } }, select: { id: true } });
    if (!taken) return code;
  }
  throw new Error("no free code");
}

export async function startVerification(p: { businessId: string; purpose: WaPurpose; name: string | null; draft: Record<string, unknown> | null; replaces?: { id: string; nonce: string } | null }) {
  // The page prepared a new message (name or slot changed): the old code is void,
  // so it can never book the slot he moved away from.
  if (p.replaces?.id) await prisma.waVerification.updateMany({ where: { id: p.replaces.id, nonce: p.replaces.nonce, businessId: p.businessId, status: "pending" }, data: { status: "replaced" } });
  const code = await freshCode(p.businessId);
  const nonce = randomBytes(16).toString("hex");
  const row = await prisma.waVerification.create({
    data: {
      businessId: p.businessId, code, nonce, purpose: p.purpose, name: p.name,
      draft: (p.draft ?? undefined) as Prisma.InputJsonValue | undefined,
      expiresAt: new Date(Date.now() + WA_VERIFY_TTL_MS),
    },
    select: { id: true },
  });
  return { id: row.id, nonce, code, text: prefilledText(p.purpose, p.name, code) };
}

// ── Inbound (called from the WhatsApp webhook, before any agent) ──────────────

const reply = async (businessId: string, phone: string, body: string) => {
  await sendMessage({ businessId, customerPhone: phone, kind: "agent_reply", body }).catch(e => console.error("[wa-verify] reply", e));
  await mirrorToConversation(businessId, phone, body, "agent");
};

/**
 * Is this our prefilled verification message? Then it is consumed here, always
 * (the agent never runs on it): verify, book when that was the purpose, answer.
 * Returns true when it was one.
 */
export async function handleVerificationMessage(businessId: string, phone: string, text: string): Promise<boolean> {
  const code = (text || "").match(CODE_RE)?.[1];
  if (!code) return false;
  const phone972 = normalizeIsraeliPhone(phone) || phone;
  try { await consume(businessId, phone972, code); }
  catch (e) { console.error("[wa-verify]", e); }
  return true;
}

async function consume(businessId: string, phone972: string, code: string): Promise<void> {
  const row = await prisma.waVerification.findFirst({ where: { businessId, code }, orderBy: { createdAt: "desc" } });
  if (!row || row.status !== "pending" || row.expiresAt < new Date()) {
    // The same message again (a resend): already handled, stay quiet. Otherwise old or unknown.
    if (row && row.phone === phone972) return;
    await reply(businessId, phone972, "הקוד הזה כבר לא בתוקף.\nחזור לאתר ולחץ שוב על אישור בוואטסאפ.");
    return;
  }
  // Claim it once: two webhooks for the same message must not book twice. A
  // booking in progress is "booking", so the polling page keeps waiting for it.
  const booking = row.purpose === "book" && !!row.draft;
  const claimed = await prisma.waVerification.updateMany({
    where: { id: row.id, status: "pending" },
    data: { status: booking ? "booking" : "verified", phone: phone972, verifiedAt: new Date() },
  });
  if (claimed.count === 0) return;

  if (!booking) {
    await reply(businessId, phone972, "מעולה, אימתנו אותך ✓\nאפשר לחזור לאתר.");
    return;
  }

  const res = await bookFromDraft(businessId, row.id, row.draft as Record<string, unknown>, row.name || "", phone972)
    .catch((e): Awaited<ReturnType<typeof bookFromDraft>> => { console.error("[wa-verify] booking", e); return { ok: false, status: 500, body: {} }; });
  if (res.ok) {
    await prisma.waVerification.update({ where: { id: row.id }, data: { status: "booked", result: res.body as Prisma.InputJsonValue } });
    // The confirmation the booking route sent is the answer to his message: it
    // belongs in the thread, so a next message reaches the agent with it.
    const apptId = (res.body as { id?: string }).id;
    const sent = apptId ? await prisma.messageLog.findFirst({ where: { appointmentId: apptId, kind: { in: ["confirmation", "first_booking"] } }, orderBy: { createdAt: "desc" }, select: { body: true } }) : null;
    if (sent?.body) await mirrorToConversation(businessId, phone972, sent.body, "agent");
    return;
  }
  // Already holds an appointment, slot gone, etc.: the page shows the choice or
  // the error with the token it now gets; the customer hears where to finish.
  await prisma.waVerification.update({ where: { id: row.id }, data: { status: "verified", result: { status: res.status, ...res.body } as Prisma.InputJsonValue } });
  const who = row.name ? ` ${firstName(row.name)}` : "";
  await reply(businessId, phone972, `תודה${who}, אימתנו את המספר ✓\nחזור למסך באתר כדי לסיים את קביעת התור.`);
}

/** The same booking the page would have made, through the same route and checks. */
async function bookFromDraft(businessId: string, verificationId: string, draft: Record<string, unknown>, name: string, phone972: string): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  // Minted for THIS business: a draft naming another shop's barber is refused by the route.
  const otpToken = await mintOtpToken(phone972, businessId, verificationId);
  const req = new NextRequest("http://internal/api/appointments", {
    method: "POST",
    // Per-phone rate-limit bucket: these all arrive from our own server.
    headers: { "content-type": "application/json", "x-forwarded-for": `wa-${phone972}` },
    body: JSON.stringify({ ...draft, customerPhone: phone972, customerName: name, otpToken }),
  });
  const res = await bookAppointment(req);
  const body = await res.json().catch(() => ({})) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, body };
}

