import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import AdminLayoutClient from "./AdminLayoutClient";
import { verifySession, COOKIE_NAME } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { signedInAppIdentity } from "@/lib/app-icon-server";

// Server wrapper whose only job is admin-specific metadata — a "use client"
// component (AdminLayoutClient) can't export `metadata` itself. Points
// "Add to Home Screen" at the admin manifest (src/app/admin/manifest.ts)
// and gives it a distinct iOS home-screen title, instead of inheriting the
// customer-oriented ones from the root layout.
const CHATOR: Metadata = {
  // Not the root "DOMINANT Barbershop": every shop's admin (and setup) is Chator.
  title: "Chator",
  manifest: "/admin/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "Chator",
    statusBarStyle: "default",
  },
  // Management app = the Chator product icon. The customer storefront keeps
  // the root /icon-*.png icons (the business's own), so only /admin changes.
  icons: {
    icon: [
      { url: "/chator/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/chator/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: "/chator/apple-touch-icon.png",
  },
};

// A business that chose its logo as the app icon (app-icon.ts) installs as
// itself: its name under its logo. The manifest gets the business in its URL
// (browsers fetch it without cookies).
export async function generateMetadata(): Promise<Metadata> {
  const app = await signedInAppIdentity().catch(() => null);
  if (!app) return CHATOR;
  const manifest = `/admin/manifest.webmanifest?b=${app.businessId}`;
  if (!app.icon) return { ...CHATOR, manifest };
  return {
    ...CHATOR,
    manifest,
    appleWebApp: { capable: true, title: app.name, statusBarStyle: "default" },
    icons: {
      icon: [
        { url: app.icon(192), sizes: "192x192", type: "image/png" },
        { url: app.icon(512), sizes: "512x512", type: "image/png" },
      ],
      apple: app.icon(180),
    },
  };
}

// A staff session's JWT stays valid for 30 days regardless of DB state (so
// active staff never have to re-login constantly) — but a barber removed
// from the business (isActive:false) shouldn't get to keep using an already
// open session until that token expires. This runs on every /admin page
// load (Node runtime, unlike middleware.ts which is Edge and can't reach
// Prisma) and kicks a removed barber back to login on their very next
// navigation/reload. It does NOT touch owner sessions (no staffId) or other
// active staff — zero effect on how often anyone else needs to log in.
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const pathname = headers().get("x-pathname") || "";
  if (pathname !== "/admin/login") {
    const token = cookies().get(COOKIE_NAME)?.value;
    const session = await verifySession(token);
    if (session?.staffId) {
      const staff = await prisma.staff.findUnique({ where: { id: session.staffId }, select: { isActive: true } });
      if (!staff || !staff.isActive) {
        redirect("/admin/login");
      }
    }
  }
  return <AdminLayoutClient>{children}</AdminLayoutClient>;
}
