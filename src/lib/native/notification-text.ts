/**
 * Notification titles without emoji (Yair, 6.12.2026: "נשאר לי האמוגי
 * בעדכונים"): the app's own icon stands beside every notification, so a
 * "💬" or "❌" in the title is noise. The body keeps what the customer wrote.
 */
const PICTO = new RegExp("[\\p{Extended_Pictographic}\\u{1F1E6}-\\u{1F1FF}\\uFE0F\\u200D\\u20E3]", "gu");

export function plainTitle(title: string): string {
  return title.replace(PICTO, "").replace(/\s{2,}/g, " ").trim() || title;
}
