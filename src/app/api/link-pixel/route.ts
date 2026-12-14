import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getRootBusinessId } from "@/lib/tenant";
import { slugOfCode, staffPixelOf } from "@/lib/barber-links";

export const dynamic = "force-dynamic";

/** GET /api/link-pixel?ref=<code> — the Meta pixel of the barber whose link brought the visitor, or null. */
export async function GET(req: NextRequest) {
  const slug = slugOfCode(req.nextUrl.searchParams.get("ref") ?? "");
  const businessId = slug ? await getRootBusinessId() : null;
  const staff = businessId
    ? await prisma.staff.findFirst({ where: { businessId, refSlug: slug, isActive: true }, select: { settings: true } })
    : null;
  return NextResponse.json({ pixelId: staff ? staffPixelOf(staff.settings) : null });
}
