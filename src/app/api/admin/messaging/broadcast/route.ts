import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { applyTemplate, firstName, formatBusinessName } from "@/lib/messaging";
import { getRequestSession, getSessionBusiness, scopedStaffId } from "@/lib/session";
import { isOfficial } from "@/lib/msg-flow";

// ── Shared customer-filter helper (mirrors customers/route.ts logic) ──────────
async function fetchFilteredCustomers(business: { id: string }, qs: string) {
  const params = new URLSearchParams(qs);
  const staffId      = params.get("staffId") || "";
  const upcoming     = params.get("upcoming") || "";
  const activeDays   = params.get("active_days") || "";
  const inactiveDays = params.get("inactive_days") || "";
  const newDays      = params.get("new_days") || "";
  // Legacy
  const inactiveWeeks = params.get("inactive_weeks") || "";
  const recentDays    = params.get("recent_days") || "";

  // Upcoming: find customers with appointments in a date range
  if (upcoming) {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    let rangeEnd = new Date(today);
    if (upcoming === "today")      rangeEnd.setDate(today.getDate() + 1);
    else if (upcoming === "tomorrow") { today.setDate(today.getDate() + 1); rangeEnd.setDate(today.getDate() + 1); }
    else if (upcoming === "3days") rangeEnd.setDate(today.getDate() + 3);
    else if (upcoming === "week")  rangeEnd.setDate(today.getDate() + 7);
    else                           rangeEnd.setDate(today.getDate() + 1);

    const appts = await prisma.appointment.findMany({
      where: {
        businessId: business.id,
        date: { gte: today, lt: rangeEnd },
        status: { notIn: ["cancelled_by_customer", "cancelled_by_staff"] },
        ...(staffId ? { staffId } : {}),
      },
      select: { customerId: true },
      distinct: ["customerId"],
    });
    const ids = appts.map(a => a.customerId);
    if (ids.length === 0) return [];

    return prisma.customer.findMany({
      where: { businessId: business.id, isBlocked: false, messagingOptOut: false, deletedAt: null, id: { in: ids } },
      select: { id: true, name: true, phone: true },
    });
  }

  // Standard customer filter
  type WhereClause = {
    businessId: string;
    isBlocked: boolean;
    messagingOptOut: boolean;
    deletedAt: null;
    appointments?: { some: { staffId: string } };
    lastVisitAt?: { gte?: Date; lte?: Date } | null;
    createdAt?: { gte: Date };
  };

  const where: WhereClause = { businessId: business.id, isBlocked: false, messagingOptOut: false, deletedAt: null };

  if (staffId) where.appointments = { some: { staffId } };

  if (activeDays) {
    const cutoff = new Date(); cutoff.setDate(cutoff.getDate() - Number(activeDays));
    where.lastVisitAt = { gte: cutoff };
  } else if (inactiveDays) {
    const cutoff = new Date(); cutoff.setDate(cutoff.getDate() - Number(inactiveDays));
    where.lastVisitAt = { lte: cutoff };
  } else if (inactiveWeeks) {
    const cutoff = new Date(); cutoff.setDate(cutoff.getDate() - Number(inactiveWeeks) * 7);
    where.lastVisitAt = { lte: cutoff };
  } else if (recentDays) {
    const cutoff = new Date(); cutoff.setDate(cutoff.getDate() - Number(recentDays));
    where.lastVisitAt = { gte: cutoff };
  }

  if (newDays) {
    const cutoff = new Date(); cutoff.setDate(cutoff.getDate() - Number(newDays));
    where.createdAt = { gte: cutoff };
  }

  return prisma.customer.findMany({
    where,
    select: { id: true, name: true, phone: true },
  });
}

// POST /api/admin/messaging/broadcast
export async function POST(req: NextRequest) {
  const session = getRequestSession(req);
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const barberScopeId = scopedStaffId(req); // undefined = owner (all), string = barber's own id, null = unauth
  if (barberScopeId === null) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = await req.json();
  const { message, filterQuery, filter = "all", filterValue } = body;

  if (!message || !message.trim()) {
    return NextResponse.json({ error: "message required" }, { status: 400 });
  }

  const business = await getSessionBusiness(req);
  if (!business) return NextResponse.json({ error: "no business" }, { status: 400 });

  // Use new filterQuery if provided; fall back to legacy params
  let qs = filterQuery || "";
  if (!qs && filter !== "all") {
    // Build legacy-style query string
    if (filter === "inactive_weeks" && filterValue) qs = `inactive_weeks=${filterValue}`;
    else if (filter === "recent_days" && filterValue) qs = `recent_days=${filterValue}`;
  }

  // Barbers can only message their own customers — force staffId in filter
  if (barberScopeId) {
    const params = new URLSearchParams(qs);
    params.set("staffId", barberScopeId);
    qs = params.toString();
  }

  const customers = await fetchFilteredCustomers(business, qs);

  if (customers.length === 0) {
    return NextResponse.json({ ok: true, queued: 0, total: 0, etaMinutes: 0 });
  }

  // Booking link for the {{booking_link}} variable (per-business slug path).
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL || "https://barber-booking-indol.vercel.app";
  const bookingLink = `${baseUrl}${business.slug ? `/${business.slug}` : ""}/book`;

  // Appointment variables ({{date}} / {{time}} / {{service}} / {{staff}}) are
  // only meaningful when EVERY recipient has an appointment "in the air" — i.e.
  // the audience is the "ממתינים לתור" (upcoming) filter. For any other audience
  // we leave them blank, so a message can't reference a non-existent appointment.
  const isUpcomingAudience = new URLSearchParams(qs).has("upcoming");
  const apptByCustomer = new Map<string, { date: string; time: string; service: string; staff: string }>();
  if (isUpcomingAudience) {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const appts = await prisma.appointment.findMany({
      where: {
        businessId: business.id,
        customerId: { in: customers.map(c => c.id) },
        date: { gte: today },
        status: { notIn: ["cancelled_by_customer", "cancelled_by_staff"] },
      },
      orderBy: [{ date: "asc" }, { startTime: "asc" }],
      include: { service: true, staff: true },
    });
    // Keep the EARLIEST upcoming appointment per customer.
    for (const a of appts) {
      if (apptByCustomer.has(a.customerId)) continue;
      apptByCustomer.set(a.customerId, {
        date:    a.date.toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "long" }),
        time:    a.startTime,
        service: a.service?.name ?? "",
        staff:   a.staff?.name ?? "",
      });
    }
  }

  // BAN-SAFETY: don't blast all messages at once (that gets the WhatsApp number
  // banned). Instead enqueue them into MessageLog with staggered `scheduledFor`
  // timestamps; the drip-queue cron (`/api/cron/drip-queue`) drains them at
  // ~1/min per number. Staggering into the future also lets time-sensitive
  // waitlist notifications (scheduledFor=now) jump ahead of a long broadcast.
  // Official WhatsApp needs no spacing (Meta's limits apply); the queue still keeps quiet hours.
  const BROADCAST_INTERVAL_SEC = isOfficial(business) ? 0 : 60; // ~1 message per minute
  const now = Date.now();

  const rows = customers.map((customer, i) => {
    const jitterMs = BROADCAST_INTERVAL_SEC ? Math.floor((Math.random() * 20 - 10) * 1000) : 0; // ±10s
    const scheduledFor = new Date(now + i * BROADCAST_INTERVAL_SEC * 1000 + jitterMs);
    const ap = apptByCustomer.get(customer.id);
    return {
      businessId: business.id,
      customerPhone: customer.phone,
      kind: "broadcast",
      body: applyTemplate(message, {
        name:         firstName(customer.name),
        business:     formatBusinessName(business.name),
        booking_link: bookingLink,
        date:         ap?.date ?? "",
        time:         ap?.time ?? "",
        service:      ap?.service ?? "",
        staff:        ap?.staff ?? "",
      }),
      status: "scheduled",
      scheduledFor,
    };
  });

  await prisma.messageLog.createMany({ data: rows });

  const etaMinutes = Math.ceil((customers.length * BROADCAST_INTERVAL_SEC) / 60);
  return NextResponse.json({ ok: true, queued: customers.length, total: customers.length, etaMinutes });
}

// GET /api/admin/messaging/broadcast — broadcast history
export async function GET(req: NextRequest) {
  const session = getRequestSession(req);
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const barberScopeId = scopedStaffId(req);
  if (barberScopeId === null) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const business = await getSessionBusiness(req);
  if (!business) return NextResponse.json([]);

  // For barbers: only return broadcast history for their own customers
  // We filter by whether the customerPhone belongs to a customer who has an appointment with this staff
  let logs;
  if (barberScopeId) {
    // Get phone numbers of this barber's customers
    const myCustomers = await prisma.customer.findMany({
      where: {
        businessId: business.id,
        deletedAt: null,
        appointments: { some: { staffId: barberScopeId } },
      },
      select: { phone: true },
    });
    const myPhones = myCustomers.map(c => c.phone).filter(Boolean);
    logs = await prisma.messageLog.findMany({
      where: { businessId: business.id, kind: "broadcast", customerPhone: { in: myPhones } },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
  } else {
    logs = await prisma.messageLog.findMany({
      where: { businessId: business.id, kind: "broadcast" },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
  }

  return NextResponse.json(logs);
}
