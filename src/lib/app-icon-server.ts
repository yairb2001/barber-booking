import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { verifySession, COOKIE_NAME } from "@/lib/auth";
import { appIconOn, appIconUrl } from "@/lib/app-icon";

export type AppIdentity = { businessId: string; name: string; icon: ((size: number) => string) | null };

/** A business's app: its name, and its logo icon when the owner chose it (app-icon.ts). */
export async function appIdentity(businessId: string): Promise<AppIdentity | null> {
  const b = await prisma.business.findUnique({ where: { id: businessId }, select: { id: true, name: true, logoUrl: true, settings: true } });
  if (!b) return null;
  const logo = b.logoUrl;
  return { businessId: b.id, name: b.name, icon: logo && appIconOn(b.settings) ? size => appIconUrl(b.id, logo, size) : null };
}

/** The signed-in business's app, or null (logged out: the Chator default). */
export async function signedInAppIdentity(): Promise<AppIdentity | null> {
  const session = await verifySession(cookies().get(COOKIE_NAME)?.value);
  return session ? appIdentity(session.businessId) : null;
}
