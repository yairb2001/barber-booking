/**
 * No links in what we start (settings.waNoProactiveLinks, Yair 4.12.2026): a
 * cold link is what gets an unofficial number blocked. A message we start to a
 * phone that did not write in the last 24h goes out without its links; where
 * the link managed the appointment, the customer is asked to answer "1" or "2"
 * instead (confirmations.ts acts on the answer), anywhere else to just reply.
 * Links go only in replies, after he writes. Pure text work, no DB.
 */

const URL_RE = /(?:https?:\/\/|www\.)\S+/gi;
const hasUrl = (s: string) => new RegExp(URL_RE.source, "i").test(s);

/** The appointment asks, in a few phrasings (any of them is answered by "1" / "2"). */
export const APPT_ASKS = [
  "השב 1 לאישור, 2 לביטול או שינוי",
  "לאישור השב 1, לביטול או שינוי השב 2",
  "1 לאישור · 2 לביטול או שינוי",
];
const REPLY_ASKS = ["לפרטים פשוט תשיב לי כאן 🙏", "רוצה פרטים? תשיב לי כאן 🙏", "אפשר לענות לי כאן ונסדר הכל 🙏"];

/** Messages about a live appointment: the removed link becomes the "1 / 2" ask.
 *  Not the 2h reminder: that close to the slot there is no cancelling (6.12.2026). */
const APPT_ASK_KINDS = new Set(["confirmation", "first_booking", "reminder_24h", "appointment_moved", "swap_confirmation"]);

export const hasApptAsk = (body: string): boolean => APPT_ASKS.some(a => body.includes(a));

// Already asks for an answer: "לאישור התור השב 1 · לביטול השב 2", "השב 2 לביטול", "פשוט תכתוב לי כאן", "ענה *כן*".
const ASKS_ALREADY = /השב|תשיב|תכתוב לי|כתבו לנו|ענה|ענו/;

/** The body without links. A line that was only a link, or a label ending in ":" before one, goes too. */
export function stripLinks(body: string): string {
  const out: string[] = [];
  // "[סרטון הסבר https://…]" or "[סרטון הסבר](https://…)" is the link itself: its label goes with it.
  const flat = body
    .replace(/\[[^\]\n]*\]\(((?:https?:\/\/|www\.)[^)\s]*)\)/gi, "$1")
    .replace(/\[[^\]\n]*?((?:https?:\/\/|www\.)[^\]\s]*)\s*\]/gi, "$1");
  for (const line of flat.split("\n")) {
    if (!hasUrl(line)) { out.push(line); continue; }
    const rest = line.replace(URL_RE, "").replace(/[ \t]{2,}/g, " ").trim();
    if (rest && !/[:：][*_]*$/.test(rest)) { out.push(rest); continue; }
    // "לצפייה או ביטול תור:" / "👇 קביעת תור:" above a bare link
    if (!rest && out.length && /[:：][*_]*\s*$/.test(out[out.length - 1])) out.pop();
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

const pick = (a: string[]) => a[Math.floor(Math.random() * a.length)];

/** What a message we start says instead, when it had links. Unchanged when it had none.
 *  apptAsk=false: a booking confirmation whose reminder will ask (day-before-reminder.ts) loses the link without an ask. */
export function withoutProactiveLinks(body: string, kind: string, apptAsk = true): string {
  if (!hasUrl(body)) return body;
  const out = stripLinks(body);
  if (APPT_ASK_KINDS.has(kind)) return !apptAsk || hasApptAsk(out) || /השב 1|השב 2/.test(out) ? out : `${out}\n\n${pick(APPT_ASKS)}`;
  return ASKS_ALREADY.test(out) ? out : `${out}\n\n${pick(REPLY_ASKS)}`;
}
