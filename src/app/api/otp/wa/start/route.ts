import { NextRequest, NextResponse } from "next/server";
import qrcode from "qrcode-generator";
import type { Prisma } from "@prisma/client";
import { rateLimit } from "@/lib/rate-limit";
import { prisma } from "@/lib/prisma";
import { resolveBusiness } from "@/lib/tenant";
import { startVerification, businessWhatsappNumber, cleanDraft, type WaPurpose } from "@/lib/wa-verify";

const BIZ = { id: true, messagingProvider: true, evolutionInstance: true, whatsappNumber: true, waDownSince: true, phone: true } as const;

// POST /api/otp/wa/start
// Body: { purpose: "book" | "login", name?, draft?, businessId? }
// Returns the ready WhatsApp message to the business (link + QR) and the
// id/nonce the page polls /api/otp/wa/status with. Sends nothing.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({})) as { purpose?: string; name?: unknown; draft?: unknown; businessId?: unknown; replaces?: { id?: unknown; nonce?: unknown }; update?: { id?: unknown; nonce?: unknown } };
  const ref = (r?: { id?: unknown; nonce?: unknown }) => (r && typeof r.id === "string" && typeof r.nonce === "string" ? { id: r.id, nonce: r.nonce } : null);

  // On the tap: the final draft (note, how he heard of us) onto the message already prepared.
  const upd = ref(body.update);
  // Draft syncs (the note is typed under the button) get their own, looser limit.
  const limited = rateLimit(req, upd ? "wa-verify-draft" : "wa-verify", { max: upd ? 200 : 30, windowMs: 10 * 60_000 });
  if (limited) return limited;
  if (upd) {
    const draft = cleanDraft(body.draft);
    if (draft) await prisma.waVerification.updateMany({ where: { ...upd, status: "pending", purpose: "book" }, data: { draft: draft as Prisma.InputJsonValue } });
    return NextResponse.json({ ok: true });
  }
  const purpose: WaPurpose = body.purpose === "book" ? "book" : "login";
  const name = typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ").slice(0, 60) : "";
  const draft = purpose === "book" ? cleanDraft(body.draft) : null;
  if (purpose === "book" && (!name || !draft)) return NextResponse.json({ error: "חסרים פרטים לקביעת התור" }, { status: 400 });

  const business = typeof body.businessId === "string" && body.businessId
    ? await prisma.business.findUnique({ where: { id: body.businessId }, select: BIZ })
    : await resolveBusiness(req, BIZ);
  if (!business) return NextResponse.json({ error: "business not found" }, { status: 400 });
  const number = await businessWhatsappNumber(business);
  // The line is down (blocked or logged out): the customer's message would reach nobody, so the page offers a call instead.
  if (business.waDownSince || !number) return NextResponse.json({ error: "הוואטסאפ של העסק לא מחובר כרגע. אפשר להתקשר אלינו ונקבע יחד.", callPhone: business.phone || null }, { status: 503 });

  const v = await startVerification({ businessId: business.id, purpose, name: name || null, draft, replaces: ref(body.replaces) });
  const link = `https://wa.me/${number}?text=${encodeURIComponent(v.text)}`;
  const qr = qrcode(0, "L"); // low correction: the Hebrew text makes a long link, keep it scannable
  qr.addData(link);
  qr.make();
  return NextResponse.json({ id: v.id, nonce: v.nonce, link, qrSvg: qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true }) });
}
