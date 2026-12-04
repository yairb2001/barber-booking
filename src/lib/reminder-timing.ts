/**
 * When the day-before reminder goes out. Default: exactly 24h before the slot.
 * With Business.settings.reminderEveningBefore (Yair 4.12.2026): the evening
 * before, 18:00 to 19:30 Israel time, spread by the slot's hour (an 08:00 slot
 * at 18:00, a 22:00 slot at 19:30), so 50 reminders never leave as one burst.
 */
import { appointmentInstant } from "@/lib/utils";

const DAY_MS = 86_400_000;
const EVENING_START = "18:00";
const SPREAD_MIN = 90;
const FIRST_SLOT_MIN = 8 * 60, LAST_SLOT_MIN = 22 * 60;

export function eveningBefore(settingsRaw: string | null | undefined): boolean {
  try { return JSON.parse(settingsRaw || "{}").reminderEveningBefore === true; } catch { return false; }
}

/** The instant the day-before reminder of this slot is due. */
export function reminder24hAt(date: Date, startTime: string, settingsRaw: string | null | undefined): Date {
  if (!eveningBefore(settingsRaw)) return new Date(appointmentInstant(date, startTime).getTime() - DAY_MS);
  const [h, m] = startTime.split(":").map(Number);
  const slotMin = Math.min(Math.max((h || 0) * 60 + (m || 0), FIRST_SLOT_MIN), LAST_SLOT_MIN);
  const offsetMin = Math.round(((slotMin - FIRST_SLOT_MIN) / (LAST_SLOT_MIN - FIRST_SLOT_MIN)) * SPREAD_MIN);
  const evening = appointmentInstant(new Date(date.getTime() - DAY_MS), EVENING_START);
  return new Date(evening.getTime() + offsetMin * 60_000);
}
