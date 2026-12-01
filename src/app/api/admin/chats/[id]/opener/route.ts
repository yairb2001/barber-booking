import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getRequestSession, getEffectivePermissions, getSessionBusiness } from "@/lib/session";
import { canAccessConversation } from "@/lib/chat-access";
import { OPENERS, sendOpener, type Opener } from "@/lib/messaging/meta-templates";
import { phoneVariants } from "@/lib/messaging/phone";
import { firstName } from "@/lib/messaging";

// POST /api/admin/chats/[id]/opener   Body: { name: Opener }
// Official WhatsApp, window closed: send one of the approved opener templates.
// The customer's tap or reply opens the free 24h window. Mutes the agent like
// any message the shop sends from the inbox.
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = getRequestSession(req);
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const business = await getSessionBusiness(req, { id: true, name: true, slug: true, chatsEnabled: true, messagingProvider: true });
  if (!business?.chatsEnabled) return NextResponse.json({ error: "feature_disabled" }, { status: 403 });
  if (business.messagingProvider !== "meta_cloud") return NextResponse.json({ error: "not_official" }, { status: 400 });
  const { name } = (await req.json().catch(() => ({}))) as { name?: string };
  if (!OPENERS.includes(name as Opener)) return NextResponse.json({ error: "unknown opener" }, { status: 400 });

  const perms = await getEffectivePermissions(req);
  if (!(await canAccessConversation(perms, business.id, params.id))) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const conv = await prisma.conversation.findFirst({ where: { id: params.id, businessId: business.id }, select: { id: true, phone: true, whatsappName: true } });
  if (!conv) return NextResponse.json({ error: "not found" }, { status: 404 });

  const [customer, sender, next] = await Promise.all([
    prisma.customer.findFirst({ where: { businessId: business.id, phone: { in: phoneVariants(conv.phone) } }, select: { name: true } }),
    prisma.staff.findFirst({ where: session.staffId ? { id: session.staffId } : { businessId: business.id, role: "owner" }, select: { name: true } }),
    prisma.appointment.findFirst({
      where: { businessId: business.id, status: "confirmed", date: { gte: new Date(new Date().toISOString().slice(0, 10)) }, customer: { phone: { in: phoneVariants(conv.phone) } } },
      orderBy: [{ date: "asc" }, { startTime: "asc" }], select: { date: true, startTime: true },
    }),
  ]);
  const when = next ? `ב${next.date.toLocaleDateString("he-IL", { weekday: "short", day: "numeric", month: "numeric", timeZone: "UTC" })} בשעה ${next.startTime}` : undefined;
  if (name === "chator_open_appt" && !when) return NextResponse.json({ error: "no_upcoming_appointment" }, { status: 400 });

  const r = await sendOpener(business, conv.phone, name as Opener, {
    customer: firstName(customer?.name || conv.whatsappName || "") || "שלום",
    sender: firstName(sender?.name || business.name),
    when,
  });
  if (!r.ok) return NextResponse.json({ ok: false, error: r.error }, { status: 502 });

  const now = new Date();
  await prisma.$transaction([
    prisma.conversationMessage.create({ data: { conversationId: conv.id, role: "assistant", source: "admin", sentByStaffId: session.staffId ?? null, content: r.text } }),
    prisma.conversation.update({ where: { id: conv.id }, data: { escalatedAt: now, lastMessageAt: now, lastReadAt: now, snoozedUntil: null } }),
    prisma.messageLog.create({ data: { businessId: business.id, customerPhone: conv.phone, kind: "manual", body: r.text, status: "sent", providerId: r.providerId, sentAt: now } }),
  ]);
  return NextResponse.json({ ok: true });
}
