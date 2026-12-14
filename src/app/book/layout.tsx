"use client";

import { useEffect, useState } from "react";
import MetaPixel from "@/components/MetaPixel";
import FooterCTA from "@/components/FooterCTA";
import { type Theme, darkSurfaceCss } from "@/lib/themes";
import { useServerTheme } from "@/components/ThemeProvider";
import { useSlug, apiWithSlug } from "@/lib/public-nav";
import { captureAttribution, getVisitAttribution } from "@/lib/attribution";

export default function BookLayout({ children }: { children: React.ReactNode }) {
  // Start from the server-resolved theme so the first paint is correct
  // (no flash of the default gold theme before the client fetch resolves).
  const slug = useSlug();
  const serverTheme = useServerTheme();
  const [theme, setTheme] = useState<Theme>(serverTheme);
  // Owner-configured Meta/Facebook Pixel ID (null = no tracking). Loaded from
  // the same /api/business fetch and injected once for the whole booking flow,
  // so PageView fires on every /book step (the "entered the site" audience).
  const [pixelId, setPixelId] = useState<string | null>(null);
  // The barber's own pixel when the visit came through his personal link (/r/<code>, 14.12.2026).
  // Both are known before the pixel script renders, so it inits both at once.
  const [staffPixelId, setStaffPixelId] = useState<string | null>(null);
  const [pixelsReady, setPixelsReady] = useState(false);

  useEffect(() => {
    // Capture marketing attribution (?ref / ?utm_*) as soon as the visitor
    // lands, before they navigate deeper into the flow (params drop off).
    captureAttribution();
    const ref = slug ? null : getVisitAttribution()?.ref;
    const business = fetch(apiWithSlug("/api/business", slug))
      .then(r => r.json())
      .then(biz => {
        if (biz?.theme) setTheme(biz.theme);
        if (biz?.facebookPixel) setPixelId(String(biz.facebookPixel));
      })
      .catch(() => {});
    const staffPixel = ref
      ? fetch(`/api/link-pixel?ref=${encodeURIComponent(ref)}`).then(r => r.json()).then(d => setStaffPixelId(d?.pixelId ?? null)).catch(() => {})
      : null;
    Promise.all([business, staffPixel]).then(() => setPixelsReady(true));
  }, []);

  // Honor the full theme palette so the booking flow background shifts per
  // preset (not just the buttons). All presets use light, readable surfaces.
  const cssVars = `
    :root {
      --brand:       ${theme.brand};
      --brand-soft:  ${theme.brandSoft};
      --bg:          ${theme.bg};
      --bg-alt:      ${theme.bgAlt};
      --card:        ${theme.card};
      --text-pri:    ${theme.textPri};
      --text-sec:    ${theme.textSec};
      --text-muted:  ${theme.textMuted};
      --divider:     ${theme.divider};
      --header-bg:   ${theme.headerBg};
      --line:        ${theme.divider};
    }
    ${theme.isDark ? darkSurfaceCss(".theme-dark") + " .theme-dark .footer-cta { background: var(--bg-alt) !important; } .theme-dark .book-header { background: var(--header-bg) !important; } .theme-dark .theme-card { background: var(--card) !important; } .theme-dark .bg-slate-50 { background-color: var(--bg) !important; }" : ""}
    *, *::before, *::after { box-sizing: border-box; }
    body {
      /* Use the same font as the customer home page on every booking screen
         so the whole flow feels consistent (home is hardcoded to Heebo). */
      font-family: var(--font-heebo), system-ui, -apple-system, sans-serif;
      background: ${theme.bg};
      color: ${theme.textPri};
      -webkit-font-smoothing: antialiased;
    }
  `;

  return (
    <>
      <style>{cssVars}</style>
      {pixelsReady && <MetaPixel pixelId={pixelId} staffPixelId={staffPixelId} />}
      <div className={theme.isDark ? "theme-dark" : undefined}>
        {children}
        <FooterCTA />
      </div>
    </>
  );
}
