import type { Metadata, Viewport } from "next";
import {
  Frank_Ruhl_Libre,
  Bellefair,
  Suez_One,
  Rubik,
  Heebo,
  Assistant,
} from "next/font/google";
import "./globals.css";
import { ThemeProvider } from "@/components/ThemeProvider";
import ClientErrorListener from "@/components/ClientErrorListener";
import { VocabProvider } from "@/components/VocabProvider";
import { getServerTheme, getServerBusinessProfile } from "@/lib/server-theme";
import { fallbackBusiness } from "@/lib/tenant";
import { appIconOn, storefrontIcons } from "@/lib/app-icon";

// ─── Theme fonts (each theme picks one for display + one for body) ──
const frank = Frank_Ruhl_Libre({
  subsets: ["latin", "hebrew"],
  weight: ["300", "400", "500", "700", "900"],
  variable: "--font-frank",
  display: "swap",
});

const bellefair = Bellefair({
  subsets: ["latin", "hebrew"],
  weight: ["400"],
  variable: "--font-bellefair",
  display: "swap",
});

const suez = Suez_One({
  subsets: ["latin", "hebrew"],
  weight: ["400"],
  variable: "--font-suez",
  display: "swap",
});

const rubik = Rubik({
  subsets: ["latin", "hebrew"],
  weight: ["300", "400", "500", "600", "700"],
  variable: "--font-rubik",
  display: "swap",
});

const heebo = Heebo({
  subsets: ["latin", "hebrew"],
  weight: ["300", "400", "500", "600", "700"],
  variable: "--font-heebo",
  display: "swap",
});

const assistant = Assistant({
  subsets: ["latin", "hebrew"],
  weight: ["300", "400", "500", "600", "700"],
  variable: "--font-assistant",
  display: "swap",
});

const BASE: Metadata = {
  title: "DOMINANT Barbershop",
  description: "זימון תורים - DOMINANT Barbershop",
  // PWA: makes "Add to Home Screen" open standalone (no Safari chrome) with a
  // real app icon + name. iOS reads appleWebApp.capable; others read the manifest.
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "DOMINANT",
    statusBarStyle: "default",
  },
  icons: {
    icon: [
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: "/apple-touch-icon.png",
  },
};

// The root business's own logo on the customers' home screen, when its owner
// chose it (src/lib/app-icon.ts). /admin and /<slug> set their own icons.
export async function generateMetadata(): Promise<Metadata> {
  const b = await fallbackBusiness({ select: { id: true, name: true, logoUrl: true, settings: true } }).catch(() => null);
  if (!b?.logoUrl || !appIconOn(b.settings)) return BASE;
  return { ...BASE, appleWebApp: { capable: true, title: b.name, statusBarStyle: "default" }, icons: storefrontIcons(b) };
}

// iOS/Android native-app behaviour:
// - maximumScale 1 + userScalable false  → no pinch-zoom, and no auto-zoom when
//   focusing an input (combined with the 16px input font-size in globals.css).
// - viewportFit "cover"                   → content extends under the notch /
//   home-indicator so safe-area insets work.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#0d9488",
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // All font CSS variables are exposed on <body>; themes.ts picks one via --font-display / --font-body
  const fontVars = `${frank.variable} ${bellefair.variable} ${suez.variable} ${rubik.variable} ${heebo.variable} ${assistant.variable}`;
  // Resolve the theme on the server so the first paint is already correct
  // (prevents the flash of the default gold theme before the client fetch).
  const [theme, profile] = await Promise.all([getServerTheme(), getServerBusinessProfile()]);
  return (
    <html lang="he" dir="rtl">
      <body className={`antialiased min-h-screen ${fontVars}`}>
        <ClientErrorListener />
        <ThemeProvider theme={theme}>
          <VocabProvider type={profile.type} vocab={profile.vocab} order={profile.order} staffChoice={profile.staffChoice}>
            {children}
          </VocabProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
