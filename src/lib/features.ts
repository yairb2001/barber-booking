/** Business.features flags (JSON). Pure, no DB: shared by messaging and the reminder rules. */

/** Check if business has a feature enabled. */
export function hasFeature(
  features: string | null,
  flag: "reminders" | "reminder_24h" | "reminder_2h" | "agent"
): boolean {
  if (!features) {
    // Defaults: reminders=on, 24h=on, 2h=off, agent=off
    return flag === "reminders" || flag === "reminder_24h";
  }
  try {
    const f = JSON.parse(features) as Record<string, boolean>;
    if (flag === "reminder_24h") {
      // Fall back to legacy "reminders" key for backward compat
      return f.reminder_24h ?? f.reminders ?? true;
    }
    if (flag === "reminder_2h") {
      return f.reminder_2h ?? false;
    }
    return f[flag] ?? (flag === "reminders");
  } catch {
    return flag === "reminders" || flag === "reminder_24h";
  }
}
