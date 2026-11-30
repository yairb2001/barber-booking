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

const EN_DAY = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const EN_MON = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** Any day word or date, to find which one an hour belongs to. */
const ANY_DAY = /(?<![א-ת])(?:ו?[בל]?|ה)?(?:ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת|היום|מחרתיים|מחר)(?![א-ת])|(?<![\d./])\d{1,2}[./]\d{1,2}(?![\d./])|\b(?:sun|mon|tues|wednes|thurs|fri|satur)day\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2}\b|\b\d{1,2}(?:st|nd|rd|th)? (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*/gi;
const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** Said already: its hour beside its own day ("חמישי 3.12 ב-11:30", "מחר ב-11:30", "Thursday Dec 3 at 11:30"). */
export function mentioned(text: string, a: Existing, today: string): boolean {
  const d = new Date(a.date + "T00:00:00Z"), day = d.getUTCDate(), mon = d.getUTCMonth();
  const rel = a.date === today ? ["היום"] : a.date === addDays(today, 1) ? ["מחר"] : a.date === addDays(today, 2) ? ["מחרתיים"] : [];
  const he = [weekday(a.date), ...rel].map(w => new RegExp(`(?<![א-ת])(?:ו?[בל]?|ה)?${w}(?![א-ת])`));
  const num = [dm(a.date), `${day}/${mon + 1}`].map(w => new RegExp(`(?<![\\d./])${esc(w)}(?![\\d./])`));
  const en = [new RegExp(`\\b${EN_DAY[d.getUTCDay()]}\\b`, "i"), new RegExp(`\\b${EN_MON[mon]}[a-z]*\\.? ${day}\\b|\\b${day}(?:st|nd|rd|th)? ${EN_MON[mon]}`, "i")];
  const ours = [...he, ...num, ...en];
  const hour = new RegExp(`(?<!\\d)(?:${hourForms(a.startTime).map(esc).join("|")})(?!\\d)`, "g");
  // The day closest to his hour is the one it belongs to: "רביעי ב-11:30, חמישי ב-12:00" is Wednesday's 11:30.
  return text.split(/\n| או | or /i).some(seg => Array.from(seg.matchAll(hour)).some(h => {
    const at = h.index ?? 0;
    const near = Array.from(seg.matchAll(ANY_DAY)).sort((x, y) => Math.abs((x.index ?? 0) - at) - Math.abs((y.index ?? 0) - at))[0];
    return !!near && ours.some(r => r.test(near[0]));
  }));
}

/** He is talking about the appointment he has (move, cancel, late, when is it), not a new one. */
const ABOUT_HIS = /(?<![א-ת])[וש]?(?:ל?הזיז|תזיז|ל?העביר|תעביר|לדחות|תדחה|להקדים|תקדים|לבטל|תבטל|לשנות|תשנה|להחליף|תחליף|במקום|מאחר|מאחרת|איחור|התור שלי|מה שיש לי|מתי התור|מתי יש לי)(?![א-ת])|\b(?:move|cancel|reschedule|change|late)\b/i;
/** He already said he wants one more. */
const WANTS_EXTRA = /(?<![א-ת])ו?(?:נוסף|נוספת|עוד תור|עוד אחד|גם וגם|another|one more|extra)(?![א-ת])/i;
/** For someone else: "לבן שלי", "בשביל אחי". */
const FOR_OTHER = /(?<![א-ת])ו?(?:ל|בשביל |עבור )ה?(?:בן|בת|אח|אחות|אחי|אבא|אמא|ילד|ילדה|ילדים|חבר|חברה|אשתי|בעלי|נכד|הבן|הבת)(?![א-ת])/;
/** Tools that already handle the existing appointment. */
const HIS_TOOLS = new Set(["request_appointment_move", "move_appointment", "cancel_appointment", "request_appointment_change", "swap_appointments", "report_running_late", "check_appointment"]);

const CONFIRM_Q = /(?:^|\n)[^\n]*(?:מאשר|מאשרת|לאשר|Confirm)\?\s*$/i;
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
  if (ABOUT_HIS.test(p.incoming) || FOR_OTHER.test(p.incoming) || WANTS_EXTRA.test(p.incoming)) return null;
  if ([...p.history, p.incoming, p.reply].some(t => mentioned(t, a, p.today))) return null;
  if (CONFIRM_Q.test(p.reply.trim())) return `${existingLine(a)} זה יהיה תור נוסף.\n\n${p.reply}`;
  if (offers(p.reply, p.turnTools)) return `${existingLine(a)}\n\nרוצה תור נוסף, או להזיז את הקיים?`;
  return null;
}
