/**
 * The management app's home-screen icon from the business's own logo (Yair,
 * 6.12.2026: "אופציה לעדכן לוגו, ולשאול האם הם רוצים את הלוגו גם לאפליקציה").
 * settings.appIconFromLogo turns it on; off, or no logo, keeps the Chator icon.
 * iPhone takes the icon once, when the app is added to the home screen.
 * Pure: the settings screen imports it for the preview.
 */
export const ICON_SIZES = [180, 192, 512] as const;

export function appIconOn(settings: string | Record<string, unknown> | null | undefined): boolean {
  if (settings && typeof settings === "object") return settings.appIconFromLogo === true;
  try { return JSON.parse(settings || "{}").appIconFromLogo === true; } catch { return false; }
}

/** The icon's address. Its version follows the logo, so a new logo is never served from cache. */
export function appIconUrl(businessId: string, logoUrl: string, size: number): string {
  let h = 5381;
  for (let i = 0; i < logoUrl.length; i++) h = ((h << 5) + h + logoUrl.charCodeAt(i)) | 0;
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

/** The customers' app (the storefront on the home screen): the logo when the owner chose it, else the default icon. */
export function storefrontIcons(b: IconBiz) {
  if (!b.logoUrl || !appIconOn(b.settings)) return DEFAULT_ICONS;
  return {
    icon: [
      { url: appIconUrl(b.id, b.logoUrl, 192), sizes: "192x192", type: "image/png" },
      { url: appIconUrl(b.id, b.logoUrl, 512), sizes: "512x512", type: "image/png" },
    ],
    apple: appIconUrl(b.id, b.logoUrl, 180),
  };
}

/** The same choice, for a storefront's manifest. */
export function storefrontManifestIcons(b: IconBiz | null) {
  if (!b?.logoUrl || !appIconOn(b.settings)) return [
    { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ];
  return [
    { src: appIconUrl(b.id, b.logoUrl, 192), sizes: "192x192", type: "image/png" },
    { src: appIconUrl(b.id, b.logoUrl, 512), sizes: "512x512", type: "image/png" },
  ];
}
