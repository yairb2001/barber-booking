import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getRequestSession, requireOwner, barbersCanSeeAllCustomers } from "@/lib/session";
import { normalizeIsraeliPhone } from "@/lib/messaging/phone";
import { refreshReminders } from "@/lib/reminders-sweep";
import { computeCustomerInsights } from "@/lib/customer-insights";

// GET — full customer record + upcoming appointments + past appointments summary
export async function GET(req: NextRequest, ctx: { params: { id: string } }) {
  const { id } = ctx.params;
  const customer = await prisma.customer.findUnique({
    where: { id },
    include: {
      appointments: {
        orderBy: [{ date: "desc" }, { startTime: "desc" }],
        include: { staff: true, service: true },
      },
      // Customers this person referred
      referrals: {
        select: { id: true, name: true, phone: true, createdAt: true, appointments: { where: { status: "completed" }, select: { id: true } } },
      },
      staffBlocks: { select: { staffId: true } },
    },
  });
  if (!customer) return NextResponse.json({ error: "not found" }, { status: 404 });

  // Tenant isolation: never expose a customer from another business.
  const session = getRequestSession(req);
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (customer.businessId !== session.businessId) {
    return NextResponse.json({ error: "אין הרשאה ללקוח זה" }, { status: 403 });
  }

  // Staff scoping: barbers can view only customers they've served UNLESS the
  // owner enabled "barbers can view all customers" (default ON).
  if (session && !session.isOwner && session.staffId) {
    const biz = await prisma.business.findUnique({ where: { id: session.businessId }, select: { settings: true } });
    if (!barbersCanSeeAllCustomers(biz?.settings)) {
      const hasAppt = await prisma.appointment.count({
        where: { customerId: id, staffId: session.staffId },
      });
      if (hasAppt === 0) {
        return NextResponse.json({ error: "אין הרשאה ללקוח זה" }, { status: 403 });
      }
    }
  }

  const now = new Date();
  const todayUTC = new Date(now.toISOString().slice(0, 10) + "T00:00:00.000Z");
  const upcoming = customer.appointments.filter(
    a => a.date >= todayUTC && ["pending", "confirmed"].includes(a.status)
  );
  const past = customer.appointments.filter(
    a => a.date < todayUTC || a.status === "completed" || a.status.startsWith("cancelled")
  );

  const insights = computeCustomerInsights(customer.appointments, now);

  // Count referrals that have actually made at least one completed appointment
  const confirmedReferrals = customer.referrals.filter(r => r.appointments.length > 0).length;

  // Rewards: 2 confirmed referrals = product gift, 3 = free haircut
  const rewards = {
    confirmedReferrals,
    totalReferrals: customer.referrals.length,
    productGiftEarned: confirmedReferrals >= 2,
    freeHaircutEarned: confirmedReferrals >= 3,
    nextMilestone: confirmedReferrals < 2 ? { target: 2, reward: "מוצר במתנה 🎁", remaining: 2 - confirmedReferrals }
      : confirmedReferrals < 3 ? { target: 3, reward: "תספורת חינם ✂️", remaining: 3 - confirmedReferrals }
      : null,
  };

  return NextResponse.json({
    ...customer,
    appointments: undefined,
    referrals: customer.referrals.map(r => ({ ...r, appointments: undefined, completedVisits: r.appointments.length })),
    upcoming,
    past,
    totalVisits: insights.visits,
    insights,
    rewards,
    blockedStaffIds: customer.staffBlocks.map(b => b.staffId),
    staffBlocks: undefined,
  });
}

// PATCH — edit name, toggle block, update notes/referral
export async function PATCH(req: NextRequest, ctx: { params: { id: string } }) {
  const { id } = ctx.params;

  // Tenant isolation: verify the customer belongs to the caller's business.
  const session = getRequestSession(req);
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const target = await prisma.customer.findUnique({ where: { id }, select: { businessId: true } });
  if (!target) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (target.businessId !== session.businessId) {
    return NextResponse.json({ error: "אין הרשאה ללקוח זה" }, { status: 403 });
  }

  // Staff scoping: barbers can only edit customers they've served
  if (session && !session.isOwner && session.staffId) {
    const hasAppt = await prisma.appointment.count({
      where: { customerId: id, staffId: session.staffId },
    });
    if (hasAppt === 0) {
      return NextResponse.json({ error: "אין הרשאה ללקוח זה" }, { status: 403 });
    }
  }

  const body = await req.json();

  const data: Record<string, unknown> = {};
  if (typeof body.name === "string" && body.name.trim()) data.name = body.name.trim();
  if (typeof body.phone === "string" && body.phone.trim()) data.phone = normalizeIsraeliPhone(body.phone) || body.phone.replace(/\s/g, "");
  if (typeof body.isBlocked === "boolean") data.isBlocked = body.isBlocked;
  if (typeof body.knownBefore === "boolean") data.knownBefore = body.knownBefore;
  if (typeof body.messagingOptOut === "boolean") {
    data.messagingOptOut = body.messagingOptOut;
    data.messagingOptOutAt = body.messagingOptOut ? new Date() : null;
  }
  if (body.referralSource !== undefined) data.referralSource = body.referralSource || null;
  if (body.notes !== undefined) data.notes = body.notes ? String(body.notes) : null;
  if (body.noShowAck !== undefined) {
    const cur = await prisma.customer.findUnique({ where: { id }, select: { notificationPrefs: true } });
    let prefs: Record<string, unknown> = {};
    try { prefs = cur?.notificationPrefs ? JSON.parse(cur.notificationPrefs) : {}; } catch { prefs = {}; }
    { if (body.noShowAck) prefs.noShowAck = true; else delete prefs.noShowAck; }
    data.notificationPrefs = Object.keys(prefs).length ? JSON.stringify(prefs) : null;
  }

  const customer = await prisma.customer.update({ where: { id }, data });
  // Queued reminders carry his old name and phone in them: rebuilt from the new ones.
  if (data.name !== undefined || data.phone !== undefined) {
    const upcoming = await prisma.appointment.findMany({ where: { customerId: id, status: "confirmed", date: { gte: new Date(Date.now() - 86_400_000) } }, select: { id: true } });
    await refreshReminders(upcoming.map(a => a.id));
  }

  // Sync per-barber blocks — full replace of the set to match the checkbox UI
  // (send the complete desired list of blocked staff IDs each time).
  if (Array.isArray(body.blockedStaffIds)) {
    const nextIds: string[] = body.blockedStaffIds.filter((x: unknown) => typeof x === "string");
    const existing = await prisma.customerStaffBlock.findMany({ where: { customerId: id }, select: { staffId: true } });
    const existingIds = new Set(existing.map(b => b.staffId));
    const toAdd = nextIds.filter(sid => !existingIds.has(sid));
    const toRemove = Array.from(existingIds).filter(sid => !nextIds.includes(sid));
    await prisma.$transaction([
      ...(toAdd.length
        ? [prisma.customerStaffBlock.createMany({ data: toAdd.map(staffId => ({ customerId: id, staffId })) })]
        : []),
      ...(toRemove.length
        ? [prisma.customerStaffBlock.deleteMany({ where: { customerId: id, staffId: { in: toRemove } } })]
        : []),
    ]);
  }

  return NextResponse.json(customer);
}

// DELETE — remove customer from the system while preserving appointment history.
// If the customer has no appointments we hard-delete; otherwise we soft-delete
// (mark deletedAt) so the past appointments keep their customer name via relation.
export async function DELETE(req: NextRequest, ctx: { params: { id: string } }) {
  const guard = requireOwner(req);
  if (guard) return guard;

  const { id } = ctx.params;

  // Tenant isolation: never delete a customer from another business.
  const session = getRequestSession(req)!;
  const target = await prisma.customer.findUnique({ where: { id }, select: { businessId: true } });
  if (!target) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (target.businessId !== session.businessId) {
    return NextResponse.json({ error: "אין הרשאה ללקוח זה" }, { status: 403 });
  }

  // Detach anything that would block a clean removal / keep them resurfacing.
  // Other customers who were referred by this person → clear the link.
  await prisma.customer.updateMany({ where: { referredById: id }, data: { referredById: null } });
  // Drop waitlist entries and deactivate any recurring appointments.
  await prisma.waitlist.deleteMany({ where: { customerId: id } });
  await prisma.recurringAppointment.updateMany({ where: { customerId: id }, data: { active: false } });

  const apptCount = await prisma.appointment.count({ where: { customerId: id } });
  if (apptCount > 0) {
    // History exists — soft delete. The customer disappears from every list but
    // the appointments (and their customer name) stay intact.
    await prisma.customer.update({
      where: { id },
      data: { deletedAt: new Date(), isBlocked: true },
    });
    return NextResponse.json({ ok: true, soft: true });
  }

  // No history — safe to hard delete.
  await prisma.customer.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
