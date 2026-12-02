/**
 * Templates for official WhatsApp (Meta Cloud API).
 *
 * Inside the customer's 24h window we send the rendered text as is. Outside it,
 * Meta accepts only an approved template, so every MessageKind maps to one of
 * the few templates below. The structured ones are filled from the appointment;
 * every other kind goes out in a fallback (update or news) that carries the
 * rendered text as one parameter. The definitions live here; Meta's verdict for
 * each business (approved / pending / rejected) lives in WhatsAppTemplate rows.
 */
import { prisma } from "@/lib/prisma";
import { customerManageLink } from "@/lib/customer-link";
import { phoneVariants } from "./phone";
import { MetaCloudProvider, graph, metaCreds, type TemplateSend } from "./meta-cloud";
import type { SendResult } from "./types";

export type TemplateCategory = "UTILITY" | "MARKETING" | "AUTHENTICATION";

type Def = {
  name: string;
  category: TemplateCategory;
  label: string;          // Hebrew, for the admin screen
  body?: string;          // {{1}}..{{n}}; none for authentication (Meta writes it)
  example?: string[];
  /** Quick-reply buttons: a tap opens the customer's free 24h window. payload = what our reply routers read. */
  buttons?: { text: string; payload: string }[];
};

export const TEMPLATE_LANGUAGE = "he";

export const TEMPLATES: Record<string, Def> = {
  chator_reminder: {
    name: "chator_reminder", category: "UTILITY", label: "בקשת אישור לתור",
    body: "היי {{1}}, תזכורת לתור שלך ב{{2}}: {{3}} בשעה {{4}} אצל {{5}}.\nאפשר לאשר הגעה בכפתור למטה.\nלפרטים והזזה: {{6}}\nנתראה!",
    buttons: [{ text: "מאשר הגעה", payload: "1" }, { text: "ביטול התור", payload: "2" }],
    example: ["דני", "דומיננט", "מחר", "14:30", "אבי", "https://app.dominantbarber.com/s/abc123"],
  },
  chator_booked: {
    name: "chator_booked", category: "UTILITY", label: "אישור תור",
    body: "היי {{1}}, התור שלך ב{{2}} נקבע בהצלחה.\nמתי: {{3}} בשעה {{4}}\nאצל: {{5}}\nכאן אפשר לראות את הפרטים, להזיז או לבטל: {{6}}\nאם משהו משתנה, פשוט עדכנו אותנו. נתראה!",
    example: ["דני", "דומיננט", "יום ג׳ 3.12", "14:30", "אבי", "https://app.dominantbarber.com/s/abc123"],
  },
  chator_moved: {
    name: "chator_moved", category: "UTILITY", label: "תור הוזז",
    body: "היי {{1}}, התור שלך ב{{2}} הוזז ל{{3}} בשעה {{4}} אצל {{5}}.\nלפרטים: {{6}}\nנתראה!",
    example: ["דני", "דומיננט", "יום ג׳ 3.12", "15:00", "אבי", "https://app.dominantbarber.com/s/abc123"],
  },
  chator_cancelled: {
    name: "chator_cancelled", category: "UTILITY", label: "תור בוטל",
    body: "היי {{1}}, התור שלך ב{{2}} ב{{3}} בשעה {{4}} בוטל.\nאפשר לקבוע תור חדש כאן: {{5}}\nנשמח לראות אותך.",
    example: ["דני", "דומיננט", "יום ג׳ 3.12", "14:30", "https://app.dominantbarber.com/s/abc123"],
  },
  chator_code: { name: "chator_code", category: "AUTHENTICATION", label: "קוד אימות" },
  chator_visit_due: {
    name: "chator_visit_due", category: "MARKETING", label: "הגיע הזמן לתור",
    body: "היי {{1}}, עבר זמן מאז הביקור האחרון שלך ב{{2}}.\nרוצה לקבוע תור? {{3}}\nנשמח לראות אותך.",
    example: ["דני", "דומיננט", "https://app.dominantbarber.com/s/abc123"],
  },
  chator_update: {
    name: "chator_update", category: "UTILITY", label: "עדכון כללי",
    body: "עדכון מ{{1}}:\n{{2}}\n\nאפשר להשיב להודעה הזו.",
    example: ["דומיננט", "התפנה מקום מחר ב 12:00 אצל אבי, רוצה אותו?"],
  },
  chator_news: {
    name: "chator_news", category: "MARKETING", label: "הודעה שיווקית",
    body: "הודעה מ{{1}}:\n{{2}}\n\nלהסרה השב הסר.",
    example: ["דומיננט", "תודה שבאת! נשמח לראות אותך שוב"],
  },
  // Conversation openers (Yair, 1.12.2026): the owner sends one when the window is
  // closed; the customer's tap or reply opens the free 24h window for anything else.
  chator_open_hey: {
    name: "chator_open_hey", category: "MARKETING", label: "פתיח: מה קורה?",
    body: "היי {{1}}, זה {{2}} מ{{3}}, מה קורה?\nאפשר לענות לי כאן ישירות, אני רואה את ההודעות.",
    example: ["דני", "אוריה", "דומיננט"],
  },
  chator_open_hi: {
    name: "chator_open_hi", category: "MARKETING", label: "פתיח: יש לי משהו בשבילך",
    body: "היי {{1}}, כאן {{2}} מ{{3}} 👋\nיש לי משהו בשבילך, אפשר לשלוח?",
    example: ["דני", "אוריה", "דומיננט"],
    buttons: [{ text: "כן, שלח", payload: "כן, שלח" }, { text: "לא עכשיו", payload: "לא עכשיו" }],
  },
  chator_open_appt: {
    name: "chator_open_appt", category: "UTILITY", label: "פתיח: לגבי התור שלך",
    body: "היי {{1}}, כאן {{2}} מ{{3}}, לגבי התור שלך {{4}}.\nיש לך רגע?",
    example: ["דני", "אוריה", "דומיננט", "ביום ג׳ 3.12 בשעה 14:30"],
    buttons: [{ text: "כן", payload: "כן" }],
  },
  chator_open_back: {
    name: "chator_open_back", category: "MARKETING", label: "פתיח: מזמן לא ראינו אותך",
    body: "היי {{1}}, כאן {{2}} מ{{3}}.\nמזמן לא ראינו אותך, הכל טוב?",
    example: ["דני", "אוריה", "דומיננט"],
    buttons: [{ text: "הכל טוב", payload: "הכל טוב" }, { text: "רוצה לקבוע", payload: "רוצה לקבוע" }],
  },
};

export const OPENERS = ["chator_open_hey", "chator_open_hi", "chator_open_appt", "chator_open_back"] as const;
export type Opener = (typeof OPENERS)[number];

const APPT_TEMPLATE: Record<string, string> = {
  reminder_24h: "chator_reminder", reminder_2h: "chator_reminder",
  confirm_request: "chator_reminder", confirm_followup: "chator_reminder", appt_reminder: "chator_reminder",
  confirmation: "chator_booked", first_booking: "chator_booked",
  appointment_moved: "chator_moved",
  appointment_cancelled: "chator_cancelled",
};
const VISIT_DUE = new Set(["rhythm_nudge", "rhythm_nudge_2", "rhythm_nudge_new", "reengage"]);
const MARKETING = new Set(["broadcast", "agent_broadcast", "post_first_visit", "post_every_visit", "referral_thankyou", "walk_in", "demo_sales_pitch", "crm_message", "swap_proposal", "move_proposal"]);

/** The template a kind goes out in when the 24h window is closed (before data checks). */
export function templateForKind(kind: string): string {
  if (kind === "otp") return "chator_code";
  if (APPT_TEMPLATE[kind]) return APPT_TEMPLATE[kind];
  if (VISIT_DUE.has(kind)) return "chator_visit_due";
  return MARKETING.has(kind) ? "chator_news" : "chator_update";
}

/** Until when the customer's 24h window is open (minus a margin), or null when closed. */
export async function windowOpenUntil(businessId: string, phone: string): Promise<Date | null> {
  const span = 23.5 * 3600_000;
  const last = await prisma.conversationMessage.findFirst({
    where: { role: "user", createdAt: { gte: new Date(Date.now() - span) }, conversation: { businessId, phone: { in: phoneVariants(phone) } } },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  return last ? new Date(last.createdAt.getTime() + span) : null;
}
export const windowOpen = async (businessId: string, phone: string) => !!(await windowOpenUntil(businessId, phone));

const firstUrl = (s: string) => s.match(/https?:\/\/\S+/)?.[0]?.replace(/[)*.,]+$/, "") ?? null;
const dayLabel = (d: Date) =>
  d.toLocaleDateString("he-IL", { weekday: "short", day: "numeric", month: "numeric", timeZone: "UTC" });

type Log = { customerPhone: string; body: string; kind: string; appointmentId?: string | null };
type Biz = { id: string; name: string; slug: string };

/** The template and its parameters for one message. */
export async function buildTemplate(log: Log, biz: Biz): Promise<TemplateSend> {
  const name = templateForKind(log.kind);
  const t = (params: string[], n = name): TemplateSend => ({ name: n, language: TEMPLATE_LANGUAGE, params, buttons: TEMPLATES[n]?.buttons?.map(b => b.payload) });
  const fallback = () => t([biz.name, log.body], MARKETING.has(log.kind) || VISIT_DUE.has(log.kind) ? "chator_news" : "chator_update");
  const link = async () => firstUrl(log.body) ?? (await customerManageLink(biz.id, log.customerPhone, biz.slug));

  if (name === "chator_code") {
    const code = log.body.match(/\b\d{4,8}\b/)?.[0];
    return code ? { name, language: TEMPLATE_LANGUAGE, params: [], otpCode: code } : fallback();
  }
  if (name === "chator_visit_due") {
    const c = await prisma.customer.findFirst({ where: { businessId: biz.id, phone: { in: phoneVariants(log.customerPhone) } }, select: { name: true } });
    return t([c?.name?.trim().split(/\s+/)[0] || "שלום", biz.name, await link()]);
  }
  if (APPT_TEMPLATE[log.kind] && log.appointmentId) {
    const a = await prisma.appointment.findUnique({
      where: { id: log.appointmentId },
      select: { date: true, startTime: true, customer: { select: { name: true } }, staff: { select: { name: true } } },
    });
    if (!a) return fallback();
    const first = a.customer?.name?.trim().split(/\s+/)[0] || "שלום";
    const when = [first, biz.name, dayLabel(a.date), a.startTime];
    return name === "chator_cancelled" ? t([...when, await link()]) : t([...when, a.staff?.name || biz.name, await link()]);
  }
  return fallback();
}

/** Is this template approved for the business? */
async function approved(businessId: string, name: string): Promise<boolean> {
  const row = await prisma.whatsAppTemplate.findUnique({
    where: { businessId_name_language: { businessId, name, language: TEMPLATE_LANGUAGE } },
    select: { status: true },
  });
  return row?.status === "APPROVED";
}

/**
 * The message diet (msg-flow.ts): the booking notice goes out only when the shop
 * booked it. A customer who booked on the site saw it on screen, and in the chat
 * the agent's reply is the notice. Returns why to skip, or null to send.
 */
export async function dietSkip(log: Log): Promise<string | null> {
  if ((log.kind !== "confirmation" && log.kind !== "first_booking") || !log.appointmentId) return null;
  const a = await prisma.appointment.findUnique({ where: { id: log.appointmentId }, select: { source: true } });
  return a && a.source !== "admin" ? `diet:booked_by_${a.source}` : null;
}

/**
 * Send one message for an official business: free text inside the customer's
 * window, otherwise its approved template. Returns what to record on the log.
 */
export async function sendOfficial(log: Log, biz: Biz, parts: string[]): Promise<SendResult> {
  const p = new MetaCloudProvider(biz.id);
  if (await windowOpen(biz.id, log.customerPhone)) {
    let first: SendResult | null = null;
    for (const part of parts) {
      const r = await p.sendText(log.customerPhone, part);
      first ??= r;
      if (!r.ok) return r;
    }
    return first ?? { ok: false, error: "empty" };
  }
  // A message the owner typed has no template: outside the window he sends an opener.
  if (log.kind === "manual") return { ok: false, error: "window_closed" };
  const t = await buildTemplate(log, biz);
  if (!(await approved(biz.id, t.name))) return { ok: false, error: `template_not_approved:${t.name}` };
  return p.sendTemplate(log.customerPhone, t);
}

export type OpenerVars = { customer: string; sender: string; when?: string };
const openerParams = (biz: { name: string }, name: Opener, v: OpenerVars) => [v.customer, v.sender, biz.name, ...(name === "chator_open_appt" ? [v.when || "הקרוב"] : [])];

/** An opener's text as the customer will see it. */
export const fillOpener = (biz: { name: string }, name: Opener, v: OpenerVars) => {
  const params = openerParams(biz, name, v);
  return TEMPLATES[name].body!.replace(/\{\{(\d+)\}\}/g, (_, i) => params[Number(i) - 1] ?? "");
};

/** Which openers Meta has approved for the business. */
export async function approvedOpeners(businessId: string): Promise<Set<string>> {
  const rows = await prisma.whatsAppTemplate.findMany({ where: { businessId, name: { in: [...OPENERS] }, language: TEMPLATE_LANGUAGE, status: "APPROVED" }, select: { name: true } });
  return new Set(rows.map(r => r.name));
}

/** Fill an opener's text (for the chat thread) and send it. */
export async function sendOpener(biz: Biz, phone: string, name: Opener, v: OpenerVars): Promise<SendResult & { text: string }> {
  const params = openerParams(biz, name, v);
  const text = fillOpener(biz, name, v);
  if (!(await approved(biz.id, name))) return { ok: false, error: `template_not_approved:${name}`, text };
  const r = await new MetaCloudProvider(biz.id).sendTemplate(phone, { name, language: TEMPLATE_LANGUAGE, params, buttons: TEMPLATES[name].buttons?.map(b => b.payload) });
  return { ...r, text };
}

// ── Management (Graph API) ──────────────────────────────────────────────────

function submitPayload(d: Def) {
  if (d.category === "AUTHENTICATION") {
    return {
      name: d.name, language: TEMPLATE_LANGUAGE, category: d.category,
      components: [
        { type: "BODY", add_security_recommendation: true },
        { type: "FOOTER", code_expiration_minutes: 10 },
        { type: "BUTTONS", buttons: [{ type: "OTP", otp_type: "COPY_CODE" }] },
      ],
    };
  }
  return {
    name: d.name, language: TEMPLATE_LANGUAGE, category: d.category,
    components: [
      { type: "BODY", text: d.body, example: { body_text: [d.example ?? []] } },
      ...(d.buttons ? [{ type: "BUTTONS", buttons: d.buttons.map(b => ({ type: "QUICK_REPLY", text: b.text })) }] : []),
    ],
  };
}

/** Pull every template's status from Meta into WhatsAppTemplate. */
export async function syncTemplates(businessId: string): Promise<{ ok: boolean; error?: string }> {
  const c = await metaCreds(businessId);
  if (!c?.wabaId) return { ok: false, error: "not_connected" };
  const r = await graph<{ data?: { id: string; name: string; language: string; status: string; category: string; rejected_reason?: string }[] }>(
    c.token, "GET", `${c.wabaId}/message_templates?fields=id,name,language,status,category,rejected_reason&limit=200`,
  );
  if (!r.ok) return { ok: false, error: r.error };
  for (const t of r.data?.data ?? []) {
    if (!TEMPLATES[t.name]) continue;
    await upsertStatus(businessId, { name: t.name, language: t.language, metaId: t.id, status: t.status, category: t.category, reason: t.rejected_reason });
  }
  return { ok: true };
}

export async function upsertStatus(businessId: string, t: { name: string; language: string; metaId?: string; status: string; category?: string; reason?: string | null }) {
  const data = { metaId: t.metaId, status: t.status, category: t.category ?? TEMPLATES[t.name]?.category ?? "UTILITY", reason: t.reason && t.reason !== "NONE" ? t.reason : null };
  await prisma.whatsAppTemplate.upsert({
    where: { businessId_name_language: { businessId, name: t.name, language: t.language } },
    create: { businessId, name: t.name, language: t.language, ...data },
    update: data,
  });
}

/**
 * Submit every template Meta does not have yet (or rejected) for review.
 * Submitting is free; Meta reviews in minutes to a day.
 */
export async function submitMissingTemplates(businessId: string): Promise<{ submitted: string[]; errors: string[] }> {
  const c = await metaCreds(businessId);
  if (!c?.wabaId) return { submitted: [], errors: ["not_connected"] };
  await syncTemplates(businessId);
  const have = await prisma.whatsAppTemplate.findMany({ where: { businessId, language: TEMPLATE_LANGUAGE }, select: { name: true, status: true } });
  const status = new Map(have.map(h => [h.name, h.status]));
  const submitted: string[] = [];
  const errors: string[] = [];
  for (const d of Object.values(TEMPLATES)) {
    const s = status.get(d.name);
    if (s && s !== "REJECTED") continue;
    const r = await graph<{ id?: string; status?: string; category?: string }>(c.token, "POST", `${c.wabaId}/message_templates`, submitPayload(d));
    if (!r.ok) { errors.push(`${d.name}: ${r.error}`); continue; }
    await upsertStatus(businessId, { name: d.name, language: TEMPLATE_LANGUAGE, metaId: r.data?.id, status: r.data?.status || "PENDING", category: r.data?.category });
    submitted.push(d.name);
  }
  return { submitted, errors };
}
