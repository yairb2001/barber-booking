import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { redirectTo } from "@/lib/redirect";
import { getRootBusinessId } from "@/lib/tenant";
import { rateLimit } from "@/lib/rate-limit";
import { isBot, slugOfCode } from "@/lib/barber-links";

export const dynamic = "force-dynamic";

const SEEN_MINUTES = 30;

/**
 * GET /r/<code> — the personal link of a barber (lib/barber-links.ts), on the root business.
 * Records the visit (once per browser per link in 30 min, never for link previews, at most 30 per IP
 * in 10 min — the redirect itself is never blocked) and sends the
 * visitor to that barber's service step with ?ref=<code>, so the booking carries the same ref.
 */
export async function GET(req: NextRequest, { params }: { params: { code: string } }) {
  const code = (params.code || "").trim().toLowerCase();
  const slug = slugOfCode(code);
  if (!slug) return redirectTo("/book");

  const businessId = await getRootBusinessId();
  const staff = businessId
    ? await prisma.staff.findFirst({ where: { businessId, refSlug: slug, isActive: true }, select: { id: true } })
    : null;

  const ref = `ref=${encodeURIComponent(code)}`;
  const res = redirectTo(staff ? `/book/service?staffId=${staff.id}&${ref}` : `/book?${ref}`);

  const cookie = `rv_${code}`;
  if (businessId && !req.cookies.get(cookie) && !isBot(req.headers.get("user-agent"))
      && !rateLimit(req, "link-visit", { max: 30, windowMs: 10 * 60_000 })) {
    await prisma.linkVisit.create({ data: { businessId, ref: code, staffId: staff?.id ?? null } });
    res.cookies.set(cookie, "1", { maxAge: SEEN_MINUTES * 60, path: "/r", httpOnly: true, sameSite: "lax", secure: true });
  }
  return res;
}
