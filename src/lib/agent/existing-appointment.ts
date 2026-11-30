/**
 * A customer who already holds an appointment hears about it before a new one
 * is offered or booked. Real miss (DOMINANT, 30.11.2026): "תור ליאיר ששכח לקבוע
 * לי" got two new hours and a Wednesday booking, a day before the Thursday
 * appointment Yair had already put him on. The context listed it; the model
 * ignored it. This check is code, so it does not depend on the model.
 */

const DAY = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];

export type Existing = { date: string; startTime: string; staffName: string };

const addDays = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const dm = (iso: string) => { const d = new Date(iso + "T00:00:00Z"); return `${d.getUTCDate()}.${d.getUTCMonth() + 1}`; };
const weekday = (iso: string) => DAY[new Date(iso + "T00:00:00Z").getUTCDay()];
const first = (name: string) => name.trim().split(/\s+/)[0] ?? name;
const hourForms = (t: string) => [t, t.replace(/^0/, "")];

/** "יש לך כבר תור ביום חמישי 3.12 ב-11:30 אצל יאיר." */
export const existingLine = (a: Existing): string =>
  `יש לך כבר תור ביום ${weekday(a.date)} ${dm(a.date)} ב-${a.startTime.replace(/^0/, "")} אצל ${first(a.staffName)}.`;

/** Said already: its hour together with its day ("חמישי", "3.12", or "מחר" when it is tomorrow). */
export function mentioned(text: string, a: Existing, today: string): boolean {
  if (!hourForms(a.startTime).some(h => new RegExp(`(?<!\\d)${h}(?!\\d)`).test(text))) return false;
  const rel = a.date === today ? ["היום"] : a.date === addDays(today, 1) ? ["מחר"] : a.date === addDays(today, 2) ? ["מחרתיים"] : [];
  const days = [weekday(a.date), dm(a.date), ...rel];
  return days.some(d => new RegExp(`(?<![\\d.])${d.replace(".", "\\.")}(?![\\d.])`).test(text) || (/[א-ת]/.test(d) && text.includes(d)));
}

/** He is talking about the appointment he has (move, cancel, late, when is it), not a new one. */
const ABOUT_HIS = /(?<![א-ת])(?:ל?הזיז|תזיז|ל?העביר|תעביר|לדחות|תדחה|להקדים|תקדים|לבטל|תבטל|במקום|מאחר|מאחרת|איחור|התור שלי|מתי התור|מתי יש לי)(?![א-ת])/;
/** For someone else: "לבן שלי", "בשביל אחי". */
const FOR_OTHER = /(?<![א-ת])(?:ל|בשביל |עבור )ה?(?:בן|בת|אח|אחות|אחי|אבא|אמא|ילד|ילדה|ילדים|חבר|חברה|אשתי|בעלי|נכד|הבן|הבת)(?![א-ת])/;
/** Tools that already handle the existing appointment. */
const HIS_TOOLS = new Set(["request_appointment_move", "move_appointment", "cancel_appointment", "request_appointment_change", "swap_appointments", "report_running_late", "check_appointment"]);

const CONFIRM_Q = /(?:^|\n)[^\n]*(?:מאשר|מאשרת|לאשר)\?\s*$/;
const HOUR = /(?<!\d)\d{1,2}:\d{2}(?!\d)/;
/** Hours offered for a new appointment, not "פתוחים עד 20:00". */
const OFFER = /מתאים|איזו שעה|איזה שעה|לקבוע|אקבע|פנוי|יש מקום|יש לי|יש ל|הכי קרוב|available|works for you/i;
const OPENING = /פתוח|פתוחים|סוגרים|נסגר|נסגרים|שעות (?:ה)?פעילות|עובדים עד|open until|clos(?:e|ing)/i;
const SLOT_TOOLS = new Set(["get_available_slots", "find_next_available", "find_parallel_slots"]);
const offers = (reply: string, tools: string[]) => HOUR.test(reply) && !OPENING.test(reply) && (OFFER.test(reply) || tools.some(t => SLOT_TOOLS.has(t)));

/**
 * The reply to send instead, or null to keep the model's. Offered hours become
 * "you already have one: an extra one, or move it?"; a confirmation question
 * keeps going, with the existing appointment said above it.
 */
export function existingFirst(p: { reply: string; incoming: string; history: string[]; existing: Existing | null; today: string; turnTools: string[] }): string | null {
  const a = p.existing;
  if (!a) return null;
  if (p.turnTools.some(t => HIS_TOOLS.has(t))) return null;
  if (ABOUT_HIS.test(p.incoming) || FOR_OTHER.test(p.incoming)) return null;
  if ([...p.history, p.incoming, p.reply].some(t => mentioned(t, a, p.today))) return null;
  if (CONFIRM_Q.test(p.reply.trim())) return `${existingLine(a)} זה יהיה תור נוסף.\n\n${p.reply}`;
  if (offers(p.reply, p.turnTools)) return `${existingLine(a)}\n\nרוצה תור נוסף, או להזיז את הקיים?`;
  return null;
}
