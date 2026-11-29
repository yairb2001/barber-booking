// Moving an appointment in code (owner's decision 21.9.2026: "פחות פינג פונג").
// The real move conversations (2–21.9): "יש אפשרות להקדים?" ×4, "להקדים למחר?",
// "אפשרי לאחר את התור?" → "12" → taken → swap. Nine model calls for one request.
// Here: intent + ONE upcoming appointment → the code asks for / reads the target,
// checks the barber's day, confirms, executes — or offers the swap. Free text at
// any stage goes to the model with the state as context.
import { widerContext } from "@/lib/agent/wider-context";
import { asksToCancel, offeredHour, startsWithYes, yesToCancelAndRebook } from "@/lib/agent/mixed-messages";
import { prisma } from "@/lib/prisma";
import { normalizeIsraeliPhone } from "@/lib/messaging/phone";
import { getBusinessNow, addDaysISO, getDayOfWeekISO, timeToMinutes } from "@/lib/utils";
import { computeDayAvailability } from "@/lib/agent/availability";
import { checkSlot } from "@/lib/availability/guard";
import { shapeOfBooking } from "@/lib/availability/shape";
import { classifyReply, dayLabelHe, firstNameOf, type ExecTool, type ProposalOutcome } from "@/lib/agent/booking-proposals";

const MOVE_INTENT = /להזיז|תזיז|להעביר|תעביר|לדחות|תדחה|להקדים|תקדים|לאחר את התור|לשנות את התור|להחליף את התור|אפשר להחליף.*תור|reschedule|move my/i;
const NOT_MOVE = /לבטל|ביטול|תבטל|תור נוסף|עוד תור|מאחר|מתעכב|איחור|אאחר|late/i;
const EARLIER = /להקדים|תקדים|מוקדם יותר|יותר מוקדם|קודם/;
const LATER = /לאחר|לדחות|תדחה|מאוחר יותר|יותר מאוחר|אחר כך/;
const KEEP = /להשאיר|תשאיר|נשאר|לא להזיז|לא צריך|עזוב|סבבה ככה|בסדר ככה|נשאיר/;
const SWAP_WORD = /החלפה|להחליף|תחליף|תנסה|נסה|תבדוק|לבדוק|תבקש|לבקש/;
const SWAP_YES = new RegExp(SWAP_WORD.source + "|^1\\b");
// He takes the first way out; "אולי אצל ספר אחר" / "לא משנה לי אצל מי" is not "keep it".
// Whole words only: "היום אחרי 5" is a time today, not "יום אחר".
const OTHER_WAY = /(^|\s)[ולב]?(יום|ספר|ספרית|מישהו) אחרת?(?![א-ת])|לא משנה (לי )?(אצל )?מי/;
const DAY = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
const NEGATIVE = /(^|\s)(?:לא|אל|בלי|עזוב|אין)(?=\s|$)/;
const MOVE_TTL_MS = 2 * 60 * 60 * 1000;

type MoveMeta = {
  appointmentId: string; staffId: string; staffName: string; staffFem?: boolean; serviceId: string; serviceName: string;
  dateISO: string; startTime: string;                      // the existing appointment
  stage: "target" | "pick" | "confirm" | "swapOrPick" | "keepOrOther" | "swapTime";
  targetDate?: string; targetTime?: string; options?: string[]; direction?: "earlier" | "later" | null;
  /** keepOrOther on a full day: other customers hold appointments that day, so a swap can be asked for. */
  canSwap?: boolean;
};
const fmt = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const dayName = (iso: string, today: string) => { const off = Math.round((Date.parse(iso) - Date.parse(today)) / 864e5); return off === 0 ? "היום" : off === 1 ? "מחר" : DAY[getDayOfWeekISO(iso)]; };

/** Day in the customer's text: מחר / היום / יום X / 22.9. Null = not said. */
export function parseTargetDay(text: string, today: string): string | null {
  if (/מחרתיים/.test(text)) return addDaysISO(today, 2);
  if (/(^|[\s,])ל?מחר(?=$|[\s?,.!])/.test(text)) return addDaysISO(today, 1);
  if (/(^|[\s,])ל?היום(?=$|[\s?,.!])/.test(text)) return today;
  const num = text.match(/(?:^|[\s,\-])(\d{1,2})[./](\d{1,2})(?=$|[\s?,.!])/);
  if (num) { for (let d = 0; d < 21; d++) { const iso = addDaysISO(today, d); const dd = new Date(iso + "T00:00:00.000Z"); if (dd.getUTCDate() === Number(num[1]) && dd.getUTCMonth() + 1 === Number(num[2])) return iso; } return null; }
  const dm = Array.from(text.matchAll(/(?:^|[\s,])(?:ב|ביום |יום |ל|ליום )?(ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת)(?=$|[\s?,.!])/g));
  if (dm.length) { const dow = DAY.indexOf(dm[dm.length - 1][1]); for (let d = 0; d < 8; d++) { const iso = addDaysISO(today, d); if (getDayOfWeekISO(iso) === dow) return iso; } }
  return null;
}

/** The day a question moves to ("משני 30.11 לרביעי 2.12" with his appointment on 30.11 → 2.12; garage, 25.11.2026: it
 *  read the first one). No day but his own → that day; two other days → null, not for code to guess. */
export function targetDayIn(question: string, ownISO: string, today: string): string | null {
  const dated = Array.from(question.matchAll(/\d{1,2}[./]\d{1,2}(?![\d:])|מחרתיים|מחר|היום/g)).map(m => parseTargetDay(m[0], today));
  const days = dated.length ? dated : question.split(/[\s,?.!]+/).map(w => parseTargetDay(w, today));
  const others = Array.from(new Set(days.filter((d): d is string => !!d && d !== ownISO)));
  return others.length > 1 ? null : others[0] ?? ownISO;
}

/** Time in the customer's text ("12", "12:00", "1430", "ב-6:30"). Ambiguous hours
 *  ("6") are resolved toward the barber's working span that day; `exclude` = the
 *  appointment's own time ("יש לי תור ב-17:30, אפשר להקדים?"). */
export function parseTargetTime(text: string, span: { first: number; last: number } | null, exclude?: string | null): string | null {
  const t = text.replace(/[‎‏‪-‮⁦-⁩﻿]/g, "");
  // "2.10" is a date (day.month), "6.30" is a time — a dotted pair whose second
  // part is a plausible month and not a quarter-hour is dropped before time parsing.
  const t2 = t.replace(/(^|[\s,\-])\d{1,2}[./](0?[1-9]|1[0-2])(?=$|[\s?,.!])/g, (m0: string, pre: string, mo: string) => /^(00|15|30|45)$/.test(mo) ? m0 : pre);
  const cands: number[] = [];
  const m1 = t2.match(/(?:^|[^\d])(\d{1,2})[:.](\d{2})(?!\d)/); if (m1) cands.push(Number(m1[1]) * 60 + Number(m1[2]));
  const m2 = !m1 && t2.match(/(?:^|[^\d:])(\d{2})(\d{2})(?!\d)/); if (m2 && Number(m2[1]) <= 23 && Number(m2[2]) <= 59) cands.push(Number(m2[1]) * 60 + Number(m2[2]));
  const m3 = !m1 && !m2 && t2.match(/(?:^|[^\d.:/])ב?-?(\d{1,2})(?!\d|[./:]\d)/); if (m3) cands.push(Number(m3[1]) * 60);
  if (!cands.length) return null;
  let m = cands[0];
  if (m % 60 === 0 || cands.length) {
    const h = Math.floor(m / 60);
    if (h <= 8 && span) { const alt = m + 12 * 60; const inSpan = (x: number) => x >= span.first - 60 && x <= span.last + 60; if (!inSpan(m) && inSpan(alt)) m = alt; }
    else if (h <= 7 && !span) m += 12 * 60;
  }
  if (m < 6 * 60 || m > 23 * 60) return null;
  const hhmm = fmt(m);
  return exclude && hhmm === exclude ? null : hhmm;
}

async function upcomingOne(businessId: string, customerId: string) {
  const nowBiz = getBusinessNow();
  const todayStart = new Date(nowBiz.date + "T00:00:00.000Z");
  const list = (await prisma.appointment.findMany({
    where: { businessId, customerId, date: { gte: todayStart }, status: { in: ["pending", "confirmed"] } },
    orderBy: [{ date: "asc" }, { startTime: "asc" }], take: 3,
    select: { id: true, date: true, startTime: true, staffId: true, serviceId: true, staff: { select: { name: true, gender: true } }, service: { select: { name: true } } },
  })).filter(a => a.date.toISOString().slice(0, 10) !== nowBiz.date || timeToMinutes(a.startTime) >= nowBiz.minutes);
  return list.length === 1 ? list[0] : null;
}

async function freeSlots(businessId: string, staffId: string, serviceId: string, dateISO: string, customerId?: string): Promise<string[]> {
  const avail = await computeDayAvailability(businessId, dateISO, staffId, serviceId, customerId ? { exemptHoldsCustomerId: customerId } : undefined);
  return avail.find(a => a.staffId === staffId)?.slots ?? [];
}

/** His own appointment does not block a small shift of it the same day ("אפשר ברבע שעה מאוחר יותר?"); the move itself
 *  already knew that (appointment-swap.ts), the offer did not (25.11.2026). */
async function freeWithoutHis(businessId: string, meta: MoveMeta, dateISO: string, time: string, customerId?: string): Promise<boolean> {
  const own = await prisma.appointment.findFirst({ where: { id: meta.appointmentId, businessId } });
  if (!own || own.date.toISOString().slice(0, 10) !== dateISO) return false;
  return (await checkSlot(prisma, { staffId: meta.staffId, dateISO, startTime: time, shape: shapeOfBooking(own), ignoreAppointmentIds: [own.id], holds: { exemptCustomerId: customerId ?? null }, room: { businessId, serviceId: own.serviceId }, customer: {} })).ok;
}

/** What the shop allows: offering a swap at all, and whose approval it takes. */
async function swapRules(businessId: string, staffName: string): Promise<{ on: boolean; needs: string }> {
  const cfg = await prisma.agentConfig.findUnique({ where: { businessId }, select: { allowSwapOffers: true, requireSwapApproval: true } });
  return { on: cfg?.allowSwapOffers !== false, needs: (cfg?.requireSwapApproval ?? true) ? `אישור שלו ושל ${staffName}` : "אישור שלו" };
}

/** Start times other customers hold with this staff member that day (still ahead of now): what a swap can be asked for. */
async function heldTimes(businessId: string, staffId: string, dateISO: string, customerId?: string): Promise<string[]> {
  const now = getBusinessNow();
  const rows = await prisma.appointment.findMany({
    where: { businessId, staffId, date: new Date(dateISO + "T00:00:00.000Z"), status: { in: ["pending", "confirmed"] }, NOT: { customerId: customerId ?? "" } },
    select: { startTime: true }, orderBy: { startTime: "asc" },
  });
  return Array.from(new Set(rows.map(r => r.startTime))).filter(t => dateISO !== now.date || timeToMinutes(t) > now.minutes);
}

/** No free slot → always the same two ways out (owner, 25.11.2026): another day or staff member, or asking a customer to swap. */
const twoWays = (lead: string, swapWith: string, needs: string) => `${lead}, או שאבקש מ${swapWith} להחליף איתך. החלפה דורשת ${needs}.\nמה עדיף לך?`;

async function save(businessId: string, phone: string, conversationId: string, meta: MoveMeta, existingId?: string) {
  const ph = normalizeIsraeliPhone(phone);
  if (existingId) { await prisma.bookingProposal.update({ where: { id: existingId }, data: { note: JSON.stringify(meta), date: meta.targetDate ? new Date(meta.targetDate + "T00:00:00.000Z") : new Date(meta.dateISO + "T00:00:00.000Z"), startTime: meta.targetTime ?? meta.startTime } }); return; }
  await prisma.bookingProposal.updateMany({ where: { businessId, phone: ph, status: "pending" }, data: { status: "superseded", respondedAt: new Date() } });
  await prisma.bookingProposal.create({ data: { businessId, phone: ph, conversationId, kind: "move", staffId: meta.staffId, serviceId: meta.serviceId, date: new Date(meta.dateISO + "T00:00:00.000Z"), startTime: meta.startTime, note: JSON.stringify(meta), expiresAt: new Date(Date.now() + MOVE_TTL_MS) } });
}
const close = (id: string, status: "accepted" | "rejected") => prisma.bookingProposal.update({ where: { id }, data: { status, respondedAt: new Date() } });

/** "אפשר להקדים?" / "להזיז את התור ל-12" with exactly one upcoming appointment. */
export async function maybeStartMoveFlow(p: { businessId: string; phone: string; conversationId: string; text: string; customer: { id: string; name: string } | null; lastAssistant?: { content: string } | null }): Promise<ProposalOutcome> {
  let text = p.text.trim();
  const question = p.lastAssistant?.content ?? "";
  const maybeRebook = widerContext(p.businessId) && startsWithYes(text) && /לבטל/.test(question);
  if ((!maybeRebook && !MOVE_INTENT.test(text)) || NOT_MOVE.test(text) || text.split(/\s+/).length > 16 || !p.customer) return {};
  const a = await upcomingOne(p.businessId, p.customer.id);
  if (!a) return {};
  if (maybeRebook && !MOVE_INTENT.test(text)) {
    const hour = yesToCancelAndRebook(text, question, a.startTime);
    if (!hour) return {};
    // Another staff member or treatment in the question: the model moves it, still without cancelling first.
    const own = a.date.toISOString().slice(0, 10), day = targetDayIn(question, own, getBusinessNow().date);
    if (!day || !(await freeSlots(p.businessId, a.staffId, a.serviceId, day, p.customer.id)).includes(hour)) {
      return { context: `הוא אישר להחליף את התור ${dayLabelHe(own)} ב-${a.startTime} (מזהה ${a.id}) בתור ב-${hour}. אל תבטל: request_appointment_move, והתור הישן נשאר עד שהחדש נקבע.` };
    }
    text += ` ${day.slice(8, 10)}.${day.slice(5, 7)} ב-${hour}`;
  }
  // "כן תזיזי" answers "רוצה שאזיז אותו ל-11:30?" (25.11.2026: asked "לאיזו שעה?" again).
  // Also "טוב תזיזו" and "מוזר, אז תזיז", and the day that question moved it to.
  if (widerContext(p.businessId) && !/\d/.test(text) && /[?؟]/.test(question) && !NEGATIVE.test(text)) {
    const own = a.date.toISOString().slice(0, 10), today = getBusinessNow().date, day = targetDayIn(question.replace(/ב(?:נובמבר|דצמבר|ינואר)/g, ""), own, today);
    const offered = offeredHour(question, a.startTime) ?? (day === own ? null : offeredHour(question, "")) ?? (/באותה שעה/.test(text) ? a.startTime : null);
    if (offered && day) text += `${parseTargetDay(text, today) || day === own ? "" : ` ${day.slice(8, 10)}.${day.slice(5, 7)}`} ב-${offered}`;
  }
  const meta: MoveMeta = { appointmentId: a.id, staffId: a.staffId, staffName: a.staff.name, staffFem: a.staff.gender === "f", serviceId: a.serviceId, serviceName: a.service.name, dateISO: a.date.toISOString().slice(0, 10), startTime: a.startTime, stage: "target", direction: EARLIER.test(text) ? "earlier" : LATER.test(text) ? "later" : null };
  return advance(p, meta, text, null);
}

/** A reply while a move is in progress. */
export async function handleMoveReply(p: { businessId: string; phone: string; conversationId: string; text: string; customer: { id: string; name: string } | null; execTool: ExecTool; sandbox: boolean }, pending: { id: string; note: string | null }): Promise<ProposalOutcome> {
  const meta = (() => { try { return JSON.parse(pending.note ?? "{}") as MoveMeta; } catch { return null; } })();
  if (!meta?.appointmentId) return {};
  const text = p.text.trim();
  const today = getBusinessNow().date;
  const what = `התור ${dayLabelHe(meta.dateISO)} בשעה ${meta.startTime} אצל ${meta.staffName}`;
  const ctx = (extra: string) => ({ context: `הלקוח מזיז את ${what} (מזהה ${meta.appointmentId}). ${extra} תשובתו עכשיו: "${text.slice(0, 120)}". שעה/יום ברורים → request_appointment_move; רוצה להשאיר → אמור שהתור נשאר; אחרת עזור בקצרה.` });

  /** Ask for the swap at an hour another customer holds; nobody is told it is done. */
  const askSwap = async (date: string, time: string): Promise<ProposalOutcome> => {
    const result = await p.execTool("request_appointment_move", { appointmentId: meta.appointmentId, targetDate: date, targetStartTime: time, insistExactTime: "true" });
    // The tool's two "request is out" answers; its refusals also say "בקשה" ("אל תפתח בקשה").
    const ok = p.sandbox || /אז שלחתי ל|אז פניתי ישירות/.test(result);
    await close(pending.id, ok ? "accepted" : "rejected");
    if (ok) return { reply: `בודק מול ${meta.staffName} אפשרות להחלפה ל-${time}, אעדכן אותך ברגע שיש תשובה 👍` };
    return { context: `הלקוח ביקש לנסות החלפה ל-${date} ${time} אבל זה לא הצליח: "${result.slice(0, 200)}". הסבר והצע חלופה.` };
  };

  // "14 לבטל" while a move is open asks to cancel; read as a "no" it kept the appointment (26.11.2026, DOMINANT).
  if (asksToCancel(text)) {
    await close(pending.id, "rejected");
    return { context: `הלקוח ביקש להזיז את ${what} (מזהה ${meta.appointmentId}) ועכשיו כתב שהוא מבטל אותו: "${text.slice(0, 120)}". זה לא "להשאיר". אם כבר שאלת אם לבטל: cancel_appointment עכשיו. ביקש שיעדכנו אם יתפנה: join_waitlist אחרי הביטול.` };
  }
  // The first way out: the model finds the other day or staff member, and this flow steps aside,
  // so his next answer ("10:00" at the other one) is not read against the old day and staff member.
  if (["swapOrPick", "keepOrOther", "swapTime"].includes(meta.stage) && OTHER_WAY.test(text) && !SWAP_WORD.test(text) && !KEEP.test(text)) {
    await prisma.bookingProposal.update({ where: { id: pending.id }, data: { status: "superseded", respondedAt: new Date() } });
    return ctx("נאמר לו שאין מקום במה שביקש, והוא בוחר ביום אחר או ספר אחר: מצא לו (find_next_available / get_available_slots), ואחרי שאישר יעד קרא ל-request_appointment_move (לספר אחר עם allowOtherBarber=true).");
  }
  // A "no" beside a swap word ("לא רוצה ספר אחר, תבקש החלפה" / "לא רוצה החלפה") is for the model to read, not a regex.
  const swapOffered = meta.stage === "swapOrPick" || meta.stage === "swapTime" || (meta.stage === "keepOrOther" && !!meta.canSwap);
  if (swapOffered && SWAP_WORD.test(text) && classifyReply(text) === "no" && !KEEP.test(text)) {
    return ctx("הוצעו לו יום אחר או ספר אחר, או בקשת החלפה מלקוח אחר, ובתשובה שלו יש גם סירוב וגם החלפה. הבן מה הוא בוחר: רוצה החלפה → request_appointment_move עם insistExactTime=true (שאל לאיזו שעה אם חסרה); לא רוצה החלפה → הצע יום אחר או ספר אחר.");
  }
  // "אולי 12" / "לא משנה לי" to "which hour?" answers the question; it is not "keep it".
  const answersHour = meta.stage === "swapTime" && (!!parseTargetTime(text, null) || /לא משנה/.test(text));
  if (KEEP.test(text) || (meta.stage !== "confirm" && !answersHour && classifyReply(text) === "no")) { await close(pending.id, "rejected"); return { reply: `סבבה, ${what} נשאר כמו שהוא 👍` }; }

  if (meta.stage === "confirm" && meta.targetDate && meta.targetTime) {
    const cls = classifyReply(text, meta.targetTime);
    if (cls === "yes") {
      const result = await p.execTool("request_appointment_move", { appointmentId: meta.appointmentId, targetDate: meta.targetDate, targetStartTime: meta.targetTime });
      const ok = p.sandbox || result.startsWith("✅");
      await close(pending.id, ok ? "accepted" : "rejected");
      if (ok) return { reply: `סגור, התור עבר ל${dayLabelHe(meta.targetDate).replace(/^ב/, "")} בשעה ${meta.targetTime} אצל ${meta.staffName}. נתראה 💈` };
      return { context: `הלקוח אישר להעביר את ${what} ל-${meta.targetDate} ${meta.targetTime} אבל ההעברה נכשלה: "${result.slice(0, 200)}". הסבר בכנות והצע חלופה.` };
    }
    // "לא בעצם 14:30" is another hour, not "leave it" (25.11.2026: the request was closed and her appointment stayed).
    if (cls === "no" && widerContext(p.businessId) && parseTargetTime(text, null, meta.startTime)) return advance(p, meta, text, pending.id);
    if (cls === "no") { await close(pending.id, "rejected"); return { reply: `סבבה, ${what} נשאר כמו שהוא 👍` }; }
    // a different time/day → evaluate it instead
    return advance(p, meta, text, pending.id);
  }

  if (meta.stage === "swapOrPick" && meta.targetDate && meta.targetTime) {
    const picked = parseTargetTime(text, null, meta.startTime);
    if (picked && (meta.options ?? []).includes(picked)) return advance(p, { ...meta, stage: "pick" }, text, pending.id);
    if (SWAP_YES.test(text) && !picked) return askSwap(meta.targetDate, meta.targetTime);
    return advance(p, meta, text, pending.id);
  }

  // A full day, and he chose the swap: which hour to ask for, then the request.
  if ((meta.stage === "swapTime" || (meta.stage === "keepOrOther" && meta.canSwap && SWAP_WORD.test(text))) && meta.targetDate) {
    const day = meta.targetDate;
    const saidDay = parseTargetDay(text, today);
    if (saidDay && saidDay !== day) return advance(p, meta, text, pending.id);      // another day is a new request
    const held = await heldTimes(p.businessId, meta.staffId, day, p.customer?.id);
    // "7" is 19:00 when the day runs 10:00 to 19:30, the way advance() reads an hour.
    const span = held.length ? { first: timeToMinutes(held[0]), last: timeToMinutes(held[held.length - 1]) } : null;
    const hour = parseTargetTime(text, span, day === meta.dateISO ? meta.startTime : null);
    if (!hour && meta.stage === "swapTime" && !SWAP_WORD.test(text)) return advance(p, meta, text, pending.id);
    if (hour && held.includes(hour)) return askSwap(day, hour);
    if (hour && (await freeSlots(p.businessId, meta.staffId, meta.serviceId, day, p.customer?.id)).includes(hour)) return advance(p, meta, text, pending.id);
    await save(p.businessId, p.phone, p.conversationId, { ...meta, stage: "swapTime" }, pending.id);
    const when = `${dayName(day, today)} ${Number(day.slice(8, 10))}.${Number(day.slice(5, 7))}`;
    if (!hour) return { reply: `לאיזו שעה ${when} הכי נוח לך? אבקש מהלקוח שבשעה הזאת.` };
    const near = held.map(t => ({ t, d: Math.abs(timeToMinutes(t) - timeToMinutes(hour)) })).sort((a, b) => a.d - b.d).slice(0, 3).map(x => x.t).sort();
    if (!near.length) return ctx(`ביקש החלפה ל-${hour} אבל אין ${when} אצל ${meta.staffName} תור של לקוח אחר.`);
    return { reply: `ב-${hour} אין אצל ${meta.staffName} תור שאפשר להחליף איתו. הכי קרוב: ${near.join(" · ")}. איזו שעה?` };
  }

  return advance(p, meta, text, pending.id);
}

/** Read a target (day/time/direction) from `text` and move the flow forward. */
async function advance(p: { businessId: string; phone: string; conversationId: string; customer: { id: string; name: string } | null }, meta: MoveMeta, text: string, existingId: string | null): Promise<ProposalOutcome> {
  const today = getBusinessNow().date;
  const first = firstNameOf(p.customer?.name);
  const hi = first ? first + ", " : "";
  const what = `התור ${dayLabelHe(meta.dateISO)} בשעה ${meta.startTime} אצל ${meta.staffName}`;
  const ctx = (extra: string) => ({ context: `הלקוח מזיז את ${what} (מזהה ${meta.appointmentId}). ${extra} כתב: "${text.slice(0, 120)}". שעה/יום ברורים → request_appointment_move (insistExactTime רק אם מתעקש על שעה תפוסה); רוצה להשאיר → אמור שהתור נשאר; אחרת עזור בקצרה.` });
  const saidDirection = EARLIER.test(text) ? "earlier" : LATER.test(text) ? "later" : null;
  const direction = saidDirection ?? meta.direction ?? null;
  const saidDay = parseTargetDay(text, today);
  const day = saidDay ?? meta.targetDate ?? meta.dateISO;
  if (day < today) return ctx("היום שביקש כבר עבר.");
  // Nothing we can act on (no time, no day, no direction) after the first
  // message → the model answers, with the flow as context (proposal stays open).
  // Same goes for repeating a direction we already answered ("אין שעה מאוחרת
  // יותר" must not be sent twice — real replay, 21.9.2026).
  if (existingId && meta.stage === "keepOrOther" && !saidDay && saidDirection && saidDirection === meta.direction && !parseTargetTime(text, null, day === meta.dateISO ? meta.startTime : null)) {
    return ctx(`כבר נאמר לו שאין אצל ${meta.staffName} שעה ${meta.direction === "earlier" ? "מוקדמת" : "מאוחרת"} יותר ${day === meta.dateISO ? "באותו יום" : day}; הצע יום אחר / ספר אחר / להשאיר, בלי לחזור על אותו משפט.`);
  }
  if (existingId) {
    const probeSlots = await freeSlots(p.businessId, meta.staffId, meta.serviceId, day, p.customer?.id);
    const probeSpan = probeSlots.length ? { first: timeToMinutes(probeSlots[0]), last: timeToMinutes(probeSlots[probeSlots.length - 1]) } : null;
    if (!saidDirection && !saidDay && !parseTargetTime(text, probeSpan, day === meta.dateISO ? meta.startTime : null)) {
      const state = meta.stage === "swapOrPick" ? `הוצע לו: ${meta.targetTime} תפוס, פנוי ${(meta.options ?? []).join(", ")}, או החלפה.` : meta.stage === "pick" ? `הוצעו לו: ${(meta.options ?? []).join(", ")}.` : meta.stage === "confirm" ? `נשאל אם להעביר ל-${meta.targetDate} ${meta.targetTime}.` : meta.stage === "swapTime" ? `בחר בהחלפה ב-${meta.targetDate} ונשאל לאיזו שעה.` : meta.stage === "keepOrOther" && meta.canSwap ? `נאמר לו שאין מקום ב-${meta.targetDate}, והוצע: יום אחר או ספר אחר (find_next_available / get_available_slots), או בקשת החלפה מלקוח אחר.` : "נשאל לאיזו שעה/יום.";
      return ctx(state);
    }
  }
  const daySlots = await freeSlots(p.businessId, meta.staffId, meta.serviceId, day, p.customer?.id);
  const span = daySlots.length ? { first: timeToMinutes(daySlots[0]), last: timeToMinutes(daySlots[daySlots.length - 1]) } : null;
  const time = parseTargetTime(text, span, day === meta.dateISO ? meta.startTime : null);
  const sameDay = day === meta.dateISO;
  const label = `${dayName(day, today)} ${Number(day.slice(8, 10))}.${Number(day.slice(5, 7))}`;

  if (time) {
    if (daySlots.includes(time) || (widerContext(p.businessId) && await freeWithoutHis(p.businessId, meta, day, time, p.customer?.id))) {
      const next: MoveMeta = { ...meta, stage: "confirm", targetDate: day, targetTime: time, direction };
      await save(p.businessId, p.phone, p.conversationId, next, existingId ?? undefined);
      return { reply: `${hi}להעביר את התור ל${sameDay ? "שעה" : label + " בשעה"} ${time} אצל ${meta.staffName}?\nמאשר?` };
    }
    // taken → nearest free the same day, plus the swap option when someone holds that slot
    // Asked for later the same day: an hour before his own is no use to him, and "תפוס" may be past closing (25.11.2026).
    const wide = widerContext(p.businessId), later = wide && sameDay && timeToMinutes(time) > timeToMinutes(meta.startTime);
    const useful = later ? daySlots.filter(s => timeToMinutes(s) > timeToMinutes(meta.startTime)) : daySlots;
    const taken = `${time} ${wide ? "לא פנוי" : "תפוס"} אצל ${meta.staffName}`, other = later ? "מאוחרת יותר" : "אחרת פנויה";
    const to = meta.staffFem ? "לה" : "לו";
    const near = useful.map(s => ({ s, d: Math.abs(timeToMinutes(s) - timeToMinutes(time)) })).sort((a, b) => a.d - b.d).slice(0, 3).map(x => x.s).sort();
    const occupied = await prisma.appointment.findFirst({ where: { businessId: p.businessId, staffId: meta.staffId, date: new Date(day + "T00:00:00.000Z"), startTime: time, status: { in: ["pending", "confirmed"] }, NOT: { customerId: p.customer?.id ?? "" } }, select: { id: true } });
    const rules = await swapRules(p.businessId, meta.staffName);
    const swapOk = !!occupied && rules.on;
    if (!near.length && !swapOk) { await save(p.businessId, p.phone, p.conversationId, { ...meta, stage: "keepOrOther", targetDate: day, direction, canSwap: false }, existingId ?? undefined); return { reply: `${taken}, ואין ${to} שעה ${other} ${label}. להשאיר את התור ב-${meta.startTime}, או לבדוק יום אחר או ספר אחר?` }; }
    const next: MoveMeta = { ...meta, stage: "swapOrPick", targetDate: day, targetTime: time, options: near, direction };
    await save(p.businessId, p.phone, p.conversationId, next, existingId ?? undefined);
    const alt = near.length ? `${taken}. פנוי אצ${to} ${sameDay ? "באותו יום" : label}: ${near.join(" · ")}.` : `${taken}, ואין ${to} שעה ${other} ${label}.`;
    if (!swapOk) return { reply: `${alt} מה עדיף לך?` };
    return { reply: `${alt}\n${twoWays(near.length ? "אפשר גם יום אחר או ספר אחר" : "אפשר לקבוע ליום אחר או אצל ספר אחר", `הלקוח שב-${time}`, rules.needs)}` };
  }

  // no time — a direction ("להקדים") or a day → list what fits
  const cur = timeToMinutes(meta.startTime);
  const fit = daySlots.filter(s => !sameDay || (direction === "earlier" ? timeToMinutes(s) < cur : direction === "later" ? timeToMinutes(s) > cur : true));
  if (direction || saidDay || (existingId && meta.stage === "pick")) {
    if (fit.length) {
      const shown = direction === "later" ? fit.slice(0, 4) : fit.slice(-4);
      const next: MoveMeta = { ...meta, stage: "pick", targetDate: day, options: shown, direction };
      await save(p.businessId, p.phone, p.conversationId, next, existingId ?? undefined);
      const verb = direction === "earlier" ? "להקדים" : direction === "later" ? "לדחות" : "להעביר";
      return { reply: `${hi}אפשר ${verb} אצל ${meta.staffName} ${sameDay ? "באותו יום" : label}: ${shown.join(" · ")}. איזו שעה?` };
    }
    // Nothing free in what he asked for; a swap is on the table when other customers hold hours there.
    const rules = await swapRules(p.businessId, meta.staffName);
    const canSwap = rules.on && (await heldTimes(p.businessId, meta.staffId, day, p.customer?.id)).some(t => !sameDay || (direction === "earlier" ? timeToMinutes(t) < cur : direction === "later" ? timeToMinutes(t) > cur : true));
    const next: MoveMeta = { ...meta, stage: "keepOrOther", targetDate: day, direction, canSwap };
    await save(p.businessId, p.phone, p.conversationId, next, existingId ?? undefined);
    const none = direction === "earlier" ? `אין אצל ${meta.staffName} שעה מוקדמת יותר ${sameDay ? "באותו יום" : label}` : direction === "later" ? `אין אצל ${meta.staffName} שעה מאוחרת יותר ${sameDay ? "באותו יום" : label}` : `אין אצל ${meta.staffName} מקום ${label}`;
    if (canSwap) return { reply: `${hi}${none}.\n${twoWays("אפשר לקבוע ליום אחר או אצל ספר אחר", `אחד הלקוחות ${sameDay ? "של אותו יום" : "של " + label}`, rules.needs)}` };
    return { reply: `${hi}${none}. להשאיר את התור ${dayLabelHe(meta.dateISO)} ב-${meta.startTime}, או לבדוק יום אחר / ספר אחר?` };
  }
  // plain "להזיז את התור" — ask for the target
  await save(p.businessId, p.phone, p.conversationId, { ...meta, stage: "target" }, existingId ?? undefined);
  return { reply: `${hi}להזיז את ${what} — לאיזו שעה? (אפשר גם יום אחר)` };
}
