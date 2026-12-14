import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getRequestSession, scopedStaffId } from "@/lib/session";
import { linkRows, refOfAttribution, staffPixelOf } from "@/lib/barber-links";

export const dynamic = "force-dynamic";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * GET /api/admin/analytics/barber-links?from=YYYY-MM-DD&to=YYYY-MM-DD[&staffId=]
 * Per barber: his link code, his own Meta pixel and, per link, visits (/r/<code>) and appointments booked with that ref
 * in the period. A barber always gets only himself; the owner gets everyone with a link, or one.
 */
export async function GET(req: NextRequest) {
  const session = getRequestSession(req);
  const scope = scopedStaffId(req);
  if (!session || scope === null) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const sp = req.nextUrl.searchParams;
  const from = sp.get("from") ?? "";
  const to = sp.get("to") ?? "";
  if (!DAY_RE.test(from) || !DAY_RE.test(to)) return NextResponse.json({ error: "חסר טווח תאריכים" }, { status: 400 });
  const createdAt = { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T23:59:59.999Z`) };
  const staffId = scope ?? (sp.get("staffId") || undefined);
  const businessId = session.businessId;

  const [staff, visits, appts] = await Promise.all([
    prisma.staff.findMany({
      where: { businessId, isActive: true, ...(staffId ? { id: staffId } : {}) },
      select: { id: true, name: true, refSlug: true, settings: true },
      orderBy: { sortOrder: "asc" },
    }),
    prisma.linkVisit.findMany({ where: { businessId, createdAt }, select: { ref: true } }),
    prisma.appointment.findMany({
      where: { businessId, createdAt, attribution: { contains: '"ref"' } },
      select: { attribution: true },
    }),
  ]);

  const visitRefs = visits.map(v => v.ref);
  const bookingRefs = appts.map(a => refOfAttribution(a.attribution)).filter((r): r is string => !!r);

  return NextResponse.json({
    staff: staff.map(s => ({ id: s.id, name: s.name, slug: s.refSlug, pixelId: staffPixelOf(s.settings), rows: s.refSlug ? linkRows(s.refSlug, visitRefs, bookingRefs) : [] })),
  });
}
