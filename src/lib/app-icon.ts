/**
 * The management app's home-screen icon from the business's own logo (Yair,
 * 6.12.2026: "אופציה לעדכן לוגו, ולשאול האם הם רוצים את הלוגו גם לאפליקציה").
 * settings.appIconFromLogo turns it on; off, or no logo, keeps the Chator icon.
 * settings.appIconUrl, when set, is a dedicated square icon drawn instead of the logo
 * (DOMINANT's D, Yair 6.12.2026).
 * iPhone takes the icon once, when the app is added to the home screen.
 * Pure: the settings screen imports it for the preview.
 */
export const ICON_SIZES = [180, 192, 512] as const;

function parse(settings: string | Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (settings && typeof settings === "object") return settings;
  try { return JSON.parse(settings || "{}"); } catch { return {}; }
}

export function appIconOn(settings: string | Record<string, unknown> | null | undefined): boolean {
  return parse(settings).appIconFromLogo === true;
}

/** The picture the icon is drawn from: the dedicated icon when set, else the logo. */
export function iconSource(b: { logoUrl: string | null; settings: string | Record<string, unknown> | null }): string | null {
  const own = parse(b.settings).appIconUrl;
  return typeof own === "string" && own ? own : b.logoUrl;
}

/** The icon's address. Its version follows the picture, so a new one is never served from cache. */
export function appIconUrl(businessId: string, source: string, size: number): string {
  let h = 5381;
  for (let i = 0; i < source.length; i++) h = ((h << 5) + h + source.charCodeAt(i)) | 0;
  return `/api/app-icon/${businessId}/${size}?v=${(h >>> 0).toString(36)}`;
}

type IconBiz = { id: string; logoUrl: string | null; settings: string | null };
const DEFAULT_ICONS = {
  icon: [
    { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
    { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
  ],
  apple: "/apple-touch-icon.png",
};

/** The business's icon picture when the owner chose the option, else null. */
export function chosenIcon(b: { logoUrl: string | null; settings: string | null }): string | null {
  return appIconOn(b.settings) ? iconSource(b) : null;
}

/** The customers' app (the storefront on the home screen): the logo when the owner chose it, else the default icon. */
export function storefrontIcons(b: IconBiz) {
  const src = chosenIcon(b);
  if (!src) return DEFAULT_ICONS;
  return {
    icon: [
      { url: appIconUrl(b.id, src, 192), sizes: "192x192", type: "image/png" },
      { url: appIconUrl(b.id, src, 512), sizes: "512x512", type: "image/png" },
    ],
    apple: appIconUrl(b.id, src, 180),
  };
}

/** The same choice, for a storefront's manifest. */
export function storefrontManifestIcons(b: IconBiz | null) {
  const src = b && chosenIcon(b);
  if (!b || !src) return [
    { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ];
  return [
    { src: appIconUrl(b.id, src, 192), sizes: "192x192", type: "image/png" },
    { src: appIconUrl(b.id, src, 512), sizes: "512x512", type: "image/png" },
  ];
}
