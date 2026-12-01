import { NextRequest, NextResponse } from "next/server";
import { windowOpenUntil } from "@/lib/messaging/meta-templates";
import { prisma } from "@/lib/prisma";
import { getRequestSession, getEffectivePermissions, getSessionBusiness } from "@/lib/session";
import { canAccessConversation } from "@/lib/chat-access";
import { normalizeIsraeliPhone } from "@/lib/messaging/phone";

const ESCALATION_TTL_MS = 24 * 60 * 60 * 1000;

// GET /api/admin/chats/[id] — single conversation with messages
//
// Marks the conversation as read (sets lastReadAt = now) so that the unread
// badge clears for all admins.
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const session = getRequestSession(req);
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const business = await getSessionBusiness(req, { id: true, chatsEnabled: true, messagingProvider: true });
  if (!business?.chatsEnabled) return NextResponse.json({ error: "feature_disabled" }, { status: 403 });

  // Permission enforcement: a barber may only open a conversation when granted
  // "view all chats" (per-staff flag OR business-wide flag).
  const perms = await getEffectivePermissions(req);
  if (!(await canAccessConversation(perms, business.id, params.id))) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const conv = await prisma.conversation.findFirst({
    where: { id: params.id, businessId: business.id },
    include: {
      customer: { select: { id: true, name: true, phone: true, isBlocked: true, staffBlocks: { select: { staff: { select: { name: true } } } } } },
      messages: {
        where: { role: { not: "tool" } },
        orderBy: { createdAt: "asc" },
        take: 200,
      },
    },
  });
  if (!conv) return NextResponse.json({ error: "not found" }, { status: 404 });

  // Mark as read (best-effort, don't await)
  prisma.conversation.update({
    where: { id: conv.id },
    data: { lastReadAt: new Date() },
  }).catch(() => {});

  const escalated = conv.agentOff || (!!conv.escalatedAt && (Date.now() - conv.escalatedAt.getTime()) < ESCALATION_TTL_MS);

  // Display name resolution:
  //   1. Linked customer (DB) → 2. Phone match in customers → 3. WhatsApp name → 4. null
  // Customer.phone might be stored as "972..." or "0..." — try both formats.
  let customerName = conv.customer?.name ?? null;
  let customerId   = conv.customer?.id ?? null;
  let blocked      = conv.customer?.isBlocked ?? false;
  let staffBlocks: string[] = conv.customer?.staffBlocks.map(b => b.staff.name) ?? [];
  if (!customerName) {
    const normalized = normalizeIsraeliPhone(conv.phone);
    const local      = normalized.startsWith("972") ? "0" + normalized.slice(3) : normalized;
    const matched = await prisma.customer.findFirst({
      where: {
        businessId: business.id,
        OR: [{ phone: normalized }, { phone: local }, { phone: conv.phone }],
      },
      select: { id: true, name: true, isBlocked: true, staffBlocks: { select: { staff: { select: { name: true } } } } },
    });
    if (matched) { customerName = matched.name; customerId = matched.id; blocked = matched.isBlocked; staffBlocks = matched.staffBlocks.map(b => b.staff.name); }
  }
  if (!customerName) customerName = conv.whatsappName ?? null;

  // Official WhatsApp: free text only inside the customer's 24h window.
  const waWindow = business.messagingProvider === "meta_cloud" ? { openUntil: await windowOpenUntil(business.id, conv.phone) } : null;

  return NextResponse.json({
    id: conv.id,
    phone: conv.phone,
    customerName,
    customerId,
    status: conv.status,
    escalated,
    agentOff: conv.agentOff,
    blocked,
    staffBlocks,
    escalatedAt: conv.escalatedAt,
    lastMessageAt: conv.lastMessageAt,
    window: waWindow,
    messages: conv.messages.map(m => ({
      id: m.id,
      role: m.role,
      source: m.source,
      content: m.content,
      createdAt: m.createdAt,
      mediaUrl: m.mediaUrl ?? null,
      mediaType: m.mediaType ?? null,
      mediaMime: m.mediaMime ?? null,
      mediaName: m.mediaName ?? null,
    })),
  });
}
