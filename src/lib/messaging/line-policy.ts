/**
 * How an unofficial WhatsApp line sends what WE start (Yair, 1.12.2026, after
 * WhatsApp restricted DOMINANT's number for automated messaging):
 *   • 60 seconds at least between two initiated messages of the same business,
 *     across every type (reminders, confirmations, waitlist, nudges, …);
 *   • a message that can wait is held while the customer is mid-conversation
 *     (wrote in the last 10 minutes), so it never cuts into his thread;
 *   • the same content in one of a few phrasings, so no two sends look identical.
 * Replies (the agent, a verification answer) are never held or spaced. The
 * official API (meta_cloud) is untouched. Deferring = the row goes back to the
 * drip queue ("scheduled"), which retries every minute.
 */
import { prisma } from "@/lib/prisma";
import { phoneVariants } from "@/lib/messaging/phone";
import { isUnofficialLine } from "@/lib/messaging/line";

/** Answers to a customer who just wrote: never spaced, never held. */
export const REPLY_KINDS = new Set([
  "agent_reply", "sales_reply", "otp", "owner_answer", "agent_unavailable", "greeting_link", "agent_error",
]);
/** Can wait until the customer's conversation goes quiet. */
const HOLD_KINDS = new Set([
  "reminder_24h", "reminder_2h", "rhythm_nudge", "rhythm_nudge_new", "rhythm_nudge_2", "post_first_visit", "post_every_visit",
  "referral_thankyou", "reengage", "broadcast", "agent_broadcast", "link_nudge", "agent_followup", "agent_question_followup", "walk_in",
]);

/** Only to a customer who wrote to us at least once (like the rhythm nudge). */
const WROTE_ONLY_KINDS = new Set(["post_every_visit", "referral_thankyou"]);

/** A slot offer from the waitlist only 09:00 to 21:00 Israel time (one went out at 04:00, 1.12.2026). */
export function waitlistNight(kind: string, israelMinutes: number): boolean {
  return kind === "waitlist_notify" && (israelMinutes < 9 * 60 || israelMinutes >= 21 * 60);
}

export const GAP_MS = 60_000;
const ACTIVE_MS = 10 * 60_000;      // "mid-conversation": he wrote within this
const JUST_WROTE_MS = 2 * 60_000;   // then a confirmation or notice is effectively a reply
const MAX_HOLD_MS = 20 * 60_000;    // a held message goes out anyway after this

/** One sender per business line at a time (the app runs as one process). */
const chains = new Map<string, Promise<unknown>>();
export function withLineLock<T>(businessId: string, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(businessId) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  chains.set(businessId, run.catch(() => {}));
  return run;
}

async function lastInboundAt(businessId: string, phone: string): Promise<Date | null> {
  const m = await prisma.conversationMessage.findFirst({
    where: { role: "user", conversation: { businessId, phone: { in: phoneVariants(phone) } } },
    orderBy: { createdAt: "desc" }, select: { createdAt: true },
  });
  return m?.createdAt ?? null;
}

/** "send" now, "defer" (back to the queue) or "skip" (not to him at all). Call inside withLineLock. */
export async function lineGate(business: { id: string; messagingProvider: string | null }, log: { id: string; kind: string; customerPhone: string }): Promise<"send" | "defer" | "skip"> {
  if (!isUnofficialLine(business) || REPLY_KINDS.has(log.kind)) return "send";
  const now = Date.now();
  const row = await prisma.messageLog.findUnique({ where: { id: log.id }, select: { createdAt: true, scheduledFor: true } });
  const due = (row?.scheduledFor ?? row?.createdAt ?? new Date()).getTime();
  const inboundAt = await lastInboundAt(business.id, log.customerPhone);
  if (!inboundAt && WROTE_ONLY_KINDS.has(log.kind)) return "skip";
  const inbound = inboundAt?.getTime() ?? 0;

  if (HOLD_KINDS.has(log.kind)) {
    if (now - inbound < ACTIVE_MS && now - due < MAX_HOLD_MS) return "defer";
  } else if (now - inbound < JUST_WROTE_MS) {
    return "send"; // a confirmation / notice right after he wrote is an answer
  }
  const recent = await prisma.messageLog.findFirst({
    where: { businessId: business.id, id: { not: log.id }, kind: { notIn: Array.from(REPLY_KINDS) }, sentAt: { gte: new Date(now - GAP_MS) } },
    select: { id: true },
  });
  return recent ? "defer" : "send";
}

/** Back to the drip queue; it retries every minute. A reminder keeps its scheduledFor (its staleness check relies on it). */
export async function deferToQueue(logId: string): Promise<void> {
  const row = await prisma.messageLog.findUnique({ where: { id: logId }, select: { scheduledFor: true } });
  await prisma.messageLog.update({ where: { id: logId }, data: { status: "scheduled", scheduledFor: row?.scheduledFor ?? new Date() } });
}

// ── Phrasings ────────────────────────────────────────────────────────────────
// The owner's own templates are kept; only fixed phrases inside them rotate
// between equivalents (no dashes, same meaning), and the greeting line too.

const VARY_KINDS = new Set([
  "reminder_24h", "reminder_2h", "confirmation", "first_booking", "rhythm_nudge", "rhythm_nudge_2", "rhythm_nudge_new",
  "waitlist_notify", "post_first_visit", "post_every_visit", "referral_thankyou",
]);

const PHRASES: string[][] = [
  ["תור נקבע בהצלחה", "התור שלך נקבע", "קבענו לך תור", "התור נרשם בהצלחה"],
  ["יש לך תור מחר", "מחר יש לך תור", "מחכים לך מחר"],
  ["יש לך תור בעוד שעתיים", "בעוד שעתיים יש לך תור", "עוד שעתיים התור שלך"],
  ["בשורות טובות!", "חדשות טובות!", "יש בשורה!"],
  ["ראיתי שלא קבעת עדיין את התור הבא שלך", "שמתי לב שעוד לא קבעת את התור הבא", "עוד לא קבעת את התור הבא שלך"],
  ["תודה שביקרת", "כיף שבאת", "תודה שהגעת"],
  ["נתראה!", "נתראה בקרוב!", "מחכים לך!"],
];
const GREETINGS = ["שלום {n} 👋", "היי {n} 👋", "היי {n}, מה נשמע? 👋", "{n}, שלום 👋"];

const pick = <T,>(a: T[]): T => a[Math.floor(Math.random() * a.length)];

/** The same message in one of its phrasings. Only on unofficial lines, only the listed kinds. */
export function varyPhrasing(body: string, kind: string, business: { messagingProvider: string | null }): string {
  if (!isUnofficialLine(business) || !VARY_KINDS.has(kind)) return body;
  let out = body.replace(/^(?:שלום|היי|הי) ([^\s,!👋]+)[ ,!]*👋?[ \t]*(?=\n|$)/, (_, n: string) => pick(GREETINGS).replace("{n}", n));
  for (const group of PHRASES) {
    const hit = group.find(p => out.includes(p));
    if (hit) out = out.replace(hit, pick(group));
  }
  return out;
}

// ── What the agent should know we sent ───────────────────────────────────────

/**
 * The system's own recent messages to this customer (reminders, confirmations,
 * nudges, waitlist…), as background for the agent. They are not shown in the
 * chats screen; the agent reads them from the message log.
 */
export async function automatedContext(businessId: string, phone: string, sinceMs = 48 * 3_600_000): Promise<string> {
  const rows = await prisma.messageLog.findMany({
    where: {
      businessId, customerPhone: { in: phoneVariants(phone) }, status: { in: ["sent", "delivered", "read"] },
      sentAt: { gte: new Date(Date.now() - sinceMs) },
      // In the chat already: the agent's own replies, owner-typed and broadcast messages.
      kind: { notIn: [...Array.from(REPLY_KINDS), "manual", "agent_broadcast", "reengage", "crm_message", "agent_escalation", "agent_question"] },
    },
    orderBy: { sentAt: "asc" }, take: 6, select: { body: true, sentAt: true },
  });
  if (!rows.length) return "";
  const when = (d: Date) => d.toLocaleString("he-IL", { weekday: "long", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jerusalem" });
  const list = rows.map(r => `[${when(r.sentAt!)}] ${r.body.replace(/\s*\n+\s*/g, " / ").slice(0, 400)}`).join("\n");
  return `הודעות אוטומטיות שהמערכת שלחה ללקוח לאחרונה (לא אתה כתבת אותן, והן לא חלק מהשיחה):\n${list}\n`
    + `אם ההודעה שלו היא תשובה ישירה לאחת מהן (למשל "2", "👍", "אני מאחר", "אפשר להזיז?"), הבן אותה לפיה. אם הוא באמצע נושא אחר, המשך את הנושא שלו ואל תעבור להודעות האלה ואל תענה עליהן.`;
}

// ── A confirmation for an appointment the staff booked ───────────────────────
// No management link (a cold link from a number he may never have written to);
// instead an invitation to answer, so the line gets a reply (Yair, 1.12.2026).
export const STAFF_BOOKED_ASK = "רוצה לבטל או לשנות? פשוט תכתוב לי כאן. תסמן לי 👍 שקיבלת.";

/** The confirmation body with the ask in place of the management link. */
export function withStaffBookedAsk(body: string, link: string, cancelLineText: string): string {
  if (cancelLineText && body.includes(cancelLineText)) return body.replace(cancelLineText, STAFF_BOOKED_ASK);
  return (link ? body.split(link).join("") : body).trimEnd() + "\n\n" + STAFF_BOOKED_ASK;
}

/** Only 👍 (any skin tone, any count). */
const isBareLike = (t: string) => { const x = t.replace(/\s/g, "").replace(/\uD83C[\uDFFB-\uDFFF]/g, ""); return x.length > 0 && x.split("👍").join("") === ""; };

/**
 * A bare 👍 answering our staff-booked confirmation or the 24h reminder: the
 * appointment is marked as acknowledged (confirmedAt) and nobody answers it.
 * Anywhere else a 👍 goes to the agent as before. Returns true when consumed.
 */
export async function handleLikeReply(businessId: string, phone: string, text: string): Promise<boolean> {
  if (!isBareLike(text)) return false;
  const last = await prisma.messageLog.findFirst({
    where: { businessId, customerPhone: { in: phoneVariants(phone) }, status: { in: ["sent", "delivered", "read"] }, kind: { notIn: ["agent_error"] } },
    orderBy: [{ sentAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
    select: { kind: true, body: true, appointmentId: true, sentAt: true },
  });
  if (!last?.appointmentId || !last.sentAt || Date.now() - last.sentAt.getTime() > 72 * 3_600_000) return false;
  const asked = last.body.includes("👍") || last.kind === "reminder_24h";
  if (!asked) return false;
  await prisma.appointment.updateMany({ where: { id: last.appointmentId, confirmedAt: null, status: { in: ["pending", "confirmed"] } }, data: { confirmedAt: new Date() } });
  return true;
}
