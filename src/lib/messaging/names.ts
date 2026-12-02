// Customer names in messages (client-safe: no server imports).

export function firstName(fullName: string): string {
  const first = (fullName || "").trim().split(/\s+/)[0] || "";
  // No real name (a customer saved under his number, an emoji): no name at all,
  // so the greeting reads "שלום 👋" and not "שלום 972549572522 👋" (2.12.2026).
  return /[A-Za-z\u00C0-\u024F\u0400-\u04FF\u0590-\u05FF\u0600-\u06FF]/.test(first) && !/\d{5,}/.test(first) ? first : "";
}

/** "היי דני", or just "היי" when the customer has no real name. */
export function hey(fullName: string): string {
  const n = firstName(fullName);
  return n ? `היי ${n}` : "היי";
}
