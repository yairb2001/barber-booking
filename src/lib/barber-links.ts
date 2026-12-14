// קישור אישי לכל ספר (14.12.2026): app.dominantbarber.com/r/<slug> ולמודעה /r/<slug>-<מודעה>.
// הנתיב רושם כניסה ומפנה להזמנה אצל הספר עם ?ref=<code>, והתור נרשם עם אותו ref (lib/attribution.ts).

const CODE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Lowercase, English letters and digits only, words joined by "-". "" when nothing usable is left. */
export function cleanCode(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

/** A slug for a barber: one word, no dashes (the dash separates the ad name). */
export function cleanSlug(raw: string): string {
  return cleanCode(raw).replace(/-/g, "").slice(0, 20);
}

/** The barber part of a link code: "liam-story" → "liam". null when the code is not a valid link code. */
export function slugOfCode(code: string): string | null {
  const c = code.toLowerCase();
  return CODE_RE.test(c) && c.length <= 60 ? c.split("-")[0] : null;
}

/** Link previews (WhatsApp, Instagram, Facebook) and crawlers open the link without a person behind them. */
export function isBot(userAgent: string | null): boolean {
  if (!userAgent) return true;
  return /bot|crawl|spider|preview|facebookexternalhit|facebookcatalog|whatsapp|telegram|slack|discord|twitter|skype|headless|curl|wget/i.test(userAgent);
}

export type LinkRow = { code: string; visits: number; bookings: number };

/**
 * Per-link counts for one barber. The bare link always has a row, so a new barber sees it with zeros.
 * Codes are compared lowercase; only the barber's own slug and "<slug>-*" count.
 */
export function linkRows(slug: string, visitRefs: string[], bookingRefs: string[]): LinkRow[] {
  const rows = new Map<string, LinkRow>([[slug, { code: slug, visits: 0, bookings: 0 }]]);
  const mine = (ref: string) => {
    const c = ref.trim().toLowerCase();
    return slugOfCode(c) === slug ? c : null;
  };
  const bump = (ref: string, key: "visits" | "bookings") => {
    const code = mine(ref);
    if (!code) return;
    const row = rows.get(code) ?? { code, visits: 0, bookings: 0 };
    row[key] += 1;
    rows.set(code, row);
  };
  visitRefs.forEach(r => bump(r, "visits"));
  bookingRefs.forEach(r => bump(r, "bookings"));
  return Array.from(rows.values()).sort((a, b) =>
    a.code === slug ? -1 : b.code === slug ? 1 : b.visits + b.bookings - (a.visits + a.bookings));
}

/** The ref saved on an appointment (Appointment.attribution JSON), or null. */
export function refOfAttribution(json: string | null): string | null {
  if (!json) return null;
  try {
    const ref = (JSON.parse(json) as { ref?: unknown }).ref;
    return typeof ref === "string" && ref.trim() ? ref.trim() : null;
  } catch {
    return null;
  }
}

/** The barber's own Meta pixel id (Staff.settings.metaPixelId), digits only, or null. */
export function staffPixelOf(settings: string | null): string | null {
  try {
    const id = String((JSON.parse(settings || "{}") as { metaPixelId?: unknown }).metaPixelId ?? "").trim();
    return /^\d{5,20}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}
