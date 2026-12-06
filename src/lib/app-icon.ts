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
