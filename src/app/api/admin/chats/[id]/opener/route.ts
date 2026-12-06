import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getRequestSession, getEffectivePermissions, getSessionBusiness } from "@/lib/session";
import { senderStaffId } from "@/lib/native/owner-scope";
import { canAccessConversation } from "@/lib/chat-access";
import { OPENERS, TEMPLATES, approvedOpeners, fillOpener, sendOpener, type Opener, type OpenerVars } from "@/lib/messaging/meta-templates";
import { phoneVariants } from "@/lib/messaging/phone";
import { firstName } from "@/lib/messaging";

// Official WhatsApp, window closed: the shop opens the conversation with an
// approved opener template. The customer's tap or reply opens the free 24h window.
//   GET  /api/admin/chats/[id]/opener   → the openers, filled for this customer
//   POST /api/admin/chats/[id]/opener   Body: { name: Opener } → send one
// The appointment opener (utility) needs an appointment ahead or in the last 7 days.

const RECENT_DAYS = 7;

type Ctx = { business: { id: string; name: string; slug: string }; conv: { id: string; phone: string }; staffId: string | null; vars: OpenerVars };

async function context(req: NextRequest, id: string): Promise<Ctx | NextResponse> {
  const session = getRequestSession(req);
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const business = await getSessionBusiness(req, { id: true, name: true, slug: true, chatsEnabled: true, messagingProvider: true });
  if (!business?.chatsEnabled) return NextResponse.json({ error: "feature_disabled" }, { status: 403 });
  if (business.messagingProvider !== "meta_cloud") return NextResponse.json({ error: "not_official" }, { status: 400 });
  const perms = await getEffectivePermissions(req);
  if (!(await canAccessConversation(perms, business.id, id))) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const conv = await prisma.conversation.findFirst({ where: { id, businessId: business.id }, select: { id: true, phone: true, whatsappName: true } });
  if (!conv) return NextResponse.json({ error: "not found" }, { status: 404 });

  const phones = phoneVariants(conv.phone);
  const today = new Date(new Date().toISOString().slice(0, 10));
  const since = new Date(today.getTime() - RECENT_DAYS * 86_400_000);
  const apptWhere = { businessId: business.id, status: { in: ["confirmed", "completed"] }, customer: { phone: { in: phones } } };
  const [customer, sender, next, recent] = await Promise.all([
    prisma.customer.findFirst({ where: { businessId: business.id, phone: { in: phones } }, select: { name: true } }),
    prisma.staff.findFirst({ where: session.staffId ? { id: session.staffId } : { businessId: business.id, role: "owner" }, select: { name: true } }),
    prisma.appointment.findFirst({ where: { ...apptWhere, date: { gte: today } }, orderBy: [{ date: "asc" }, { startTime: "asc" }], select: { date: true, startTime: true } }),
    prisma.appointment.findFirst({ where: { ...apptWhere, date: { gte: since, lt: today } }, orderBy: [{ date: "desc" }, { startTime: "desc" }], select: { date: true, startTime: true } }),
  ]);
  const appt = next ?? recent;
  const when = appt ? `ב${appt.date.toLocaleDateString("he-IL", { weekday: "short", day: "numeric", month: "numeric", timeZone: "UTC" })} בשעה ${appt.startTime}` : undefined;
  return {
    business,
    conv,
    staffId: await senderStaffId(session),
    vars: { customer: firstName(customer?.name || conv.whatsappName || "") || "שלום", sender: firstName(sender?.name || business.name), when },
  };
}

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const c = await context(req, params.id);
  if (c instanceof NextResponse) return c;
  const ok = await approvedOpeners(c.business.id);
  const openers = OPENERS
    .filter(n => n !== "chator_open_appt" || c.vars.when)
    .map(n => ({ name: n, label: TEMPLATES[n].label.replace(/^פתיח: /, ""), category: TEMPLATES[n].category, text: fillOpener(c.business, n, c.vars), approved: ok.has(n) }));
  return NextResponse.json({ openers });
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const c = await context(req, params.id);
  if (c instanceof NextResponse) return c;
  const { name } = (await req.json().catch(() => ({}))) as { name?: string };
  if (!OPENERS.includes(name as Opener)) return NextResponse.json({ error: "unknown opener" }, { status: 400 });
  if (name === "chator_open_appt" && !c.vars.when) return NextResponse.json({ error: "no_upcoming_appointment" }, { status: 400 });

  const r = await sendOpener(c.business, c.conv.phone, name as Opener, c.vars);
  if (!r.ok) return NextResponse.json({ ok: false, error: r.error }, { status: 502 });

  const now = new Date();
  await prisma.$transaction([
    prisma.conversationMessage.create({ data: { conversationId: c.conv.id, role: "assistant", source: "admin", sentByStaffId: c.staffId, content: r.text } }),
    prisma.conversation.update({ where: { id: c.conv.id }, data: { escalatedAt: now, lastMessageAt: now, lastReadAt: now, snoozedUntil: null } }),
    prisma.messageLog.create({ data: { businessId: c.business.id, customerPhone: c.conv.phone, kind: "manual", body: r.text, status: "sent", providerId: r.providerId, sentAt: now } }),
  ]);
  return NextResponse.json({ ok: true });
}
