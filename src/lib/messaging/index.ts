import { dayDistance } from "@/lib/day-distance";
import { getBusinessNow } from "@/lib/utils";
import { prisma } from "@/lib/prisma";
import { shortenOwnLinks } from "@/lib/short-links";
import { isUnofficialLine } from "@/lib/messaging/line";
import { firstName } from "@/lib/messaging/names";
export { firstName, hey } from "@/lib/messaging/names";
import { REPLY_KINDS, withLineLock, lineGate, deferToQueue, varyPhrasing, waitlistNight } from "@/lib/messaging/line-policy";
import { markProactive } from "@/lib/messaging/wa-gate";
import { withoutProactiveLinks } from "@/lib/messaging/wa-links";
import { DEFAULT_RHYTHM_TEMPLATE, DEFAULT_RHYTHM_SECOND_TEMPLATE, DEFAULT_RHYTHM_SECOND_TAKEN_TEMPLATE, DEFAULT_RHYTHM_NEW_TEMPLATE } from "@/lib/automations/rhythm-templates";
import { DEFAULT_CALL_NEW_MISSED_TEMPLATE, DEFAULT_CALL_NEW_ANSWERED_TEMPLATE, DEFAULT_CALL_KNOWN_MISSED_UPCOMING_TEMPLATE, DEFAULT_CALL_KNOWN_MISSED_TEMPLATE } from "@/lib/automations/call-templates";
import type { MessageKind, MessagingProvider, SendResult } from "./types";
import { forType, adaptsKind } from "@/lib/type-wording";
import { vocabOf, type Vocab } from "@/lib/vocab";
import { GreenApiProvider } from "./green-api";
import { EvolutionProvider } from "./evolution";
import { MetaCloudProvider } from "./meta-cloud";
import { dietSkip, sendOfficial } from "./meta-templates";
import { isOfficial } from "@/lib/msg-flow";
import { normalizeIsraeliPhone } from "./phone";
import { deliverInstagramLog, isInstagramKey } from "./instagram";

/**
 * Extract the first name for use in the {{name}} variable.
 * Customers are stored with their full name ("אבי כהן"), but messages should
 * greet them by first name only ("אבי"). Trims and takes the first whitespace
 * token; falls back to the whole string if there's nothing to split.
 */

/**
 * Format a business name for display inside a message.
 * If the name is written in Latin letters (English) with no Hebrew, render it
 * UPPERCASE so it stands out (WhatsApp bold is subtle on lowercase Latin).
 * Hebrew names are returned unchanged.
 */
export function formatBusinessName(name: string): string {
  const n = (name || "").trim();
  // An all-lowercase English name ("dominant") reads as a brand in capitals;
  // a name the owner already cased ("DOMINANT Barbershop") is kept as typed.
  if (n && /[a-z]/.test(n) && !/[A-Z]/.test(n) && !/[\u0590-\u05FF]/.test(n)) return n.toUpperCase();
  return n;
}

/**
 * Fix WhatsApp bold that breaks when a Hebrew one/two-letter prefix is glued to
 * the opening asterisk. WhatsApp renders *bold* only when the opening `*` sits
 * at a word boundary, so "ב*דומיננט*" shows a literal `*` instead of bolding.
 * We move the prefix INSIDE the asterisks: "ב*דומיננט*" → "*בדומיננט*", which is
 * both grammatically correct Hebrew and renders as proper bold.
 *
 * Applied once at the send chokepoint so it fixes EVERY outgoing message
 * (templates, agent replies, broadcasts) uniformly.
 */
export function normalizeWhatsAppBold(text: string): string {
  return text.replace(
    /(^|\s)([\u0590-\u05FF]{1,2})\*([^*\n]+?)\*/g,
    (_m, pre: string, prefix: string, inner: string) => `${pre}*${prefix}${inner}*`,
  );
}

/** Build provider from business config. Returns null if provider is "none". */
export function providerForBusiness(business: {
  id?: string;
  messagingProvider: string | null;
  whatsappNumber: string | null;
  greenApiInstanceId: string | null;
  greenApiToken: string | null;
  evolutionInstance?: string | null;
}): MessagingProvider | null {
  // Green API was retired on 7.10.2026 (owner's decision, after DOMINANT's
  // Green subscription lapsed and every message failed for 6 hours): every
  // business sends through our own WhatsApp server. A leftover "green_api"
  // value is treated as ours.
  const kind = business.messagingProvider || "evolution";
  if (kind === "evolution" || kind === "green_api") {
    return new EvolutionProvider({ whatsappNumber: business.whatsappNumber, evolutionInstance: business.evolutionInstance ?? null });
  }
  if (kind === "meta_cloud" && business.id) return new MetaCloudProvider(business.id);
  return null;
}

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

// ── Template engine ────────────────────────────────────────────────────────────

/** Replace {{variable}} placeholders in a template string. */
export function applyTemplate(
  template: string,
  vars: Record<string, string>
): string {
  // An empty name takes its separator with it: "{{name}}, שלום" → "שלום", "שלום {{name}} 👋" → "שלום 👋".
  if (vars.name === "") template = template.replace(/^\{\{name\}\},?[ \t]*/gm, "").replace(/[ \t]+\{\{name\}\}/g, "");
  return template
    .replace(/\{\{(\w+)\}\}/g, (_, key) => vars[key] ?? "")
    // An instruction the owner never replaced ("[כתוב כאן הנחיות הגעה…]") is not
    // sent, nor the heading right above it ("📍 *איך מגיעים אלינו:*"): a new
    // shop's first customer used to get the bracket as is.
    .replace(/(?:^[^\n]*:\*?[ \t]*\n)?^\[כתוב כאן[^\]\n]*\][ \t]*$/gm, "")
    // An optional "_line" variable that rendered empty must not leave a hole:
    // collapse 3+ consecutive newlines back to one blank line.
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd();
}

/** Default template for 24-hour reminder. Uses {{variable}} placeholders. */
export const DEFAULT_24H_TEMPLATE =
`שלום {{name}} 👋

תזכורת — יש לך תור מחר ב*{{business}}* ✂️
📅 {{date}}
🕒 {{time}}
💈 אצל {{staff}}{{address_line}}

אם יש שינוי — נא להודיע מראש 🙏

{{cancel_line}}`;

/** Default 24h reminder for a FIRST-TIME customer — same as the regular reminder
 *  plus a warm welcome and room for arrival details. */
export const DEFAULT_24H_NEW_TEMPLATE =
`שלום {{name}} 👋

תזכורת — מחר הביקור הראשון שלך ב*{{business}}*! ✂️
📅 {{date}}
🕒 {{time}}
💈 אצל {{staff}}{{address_line}}

📍 *איך מגיעים אלינו:*
[כתוב כאן הנחיות הגעה — רחוב, קומה, חניה וכו׳]

מתרגשים לארח אותך 🙏 אם יש שינוי — נא להודיע מראש

{{cancel_line}}`;

/** Default 24h reminder for a customer on their SECOND visit — a "smart promotion"
 *  that nudges loyalty/upsell. Admin can tailor the offer. */
export const DEFAULT_24H_RETURNING_TEMPLATE =
`שלום {{name}} 👋

כיף שחזרת אלינו ל*{{business}}* ✂️
תזכורת לתור מחר:
📅 {{date}}
🕒 {{time}}
💈 אצל {{staff}}{{address_line}}

🎁 *מבצע במיוחד בשבילך:* בביקור הזה תוכל לשדרג את התספורת עם טיפול זקן/עיצוב בהנחה — שווה לנסות!

נתראה מחר 🙏

{{cancel_line}}`;

/** Default template for 2-hour reminder. */
export const DEFAULT_2H_TEMPLATE =
`שלום {{name}} 👋

תזכורת — יש לך תור בעוד שעתיים ב*{{business}}* ✂️
🕒 {{time}}
💈 אצל {{staff}}{{address_line}}

נתראה בקרוב! 💈`;

/** Build a "cancel/manage your appointment" line for message templates.
 *  Returns "" when no link is provided (so templates stay clean). */
export function cancelLine(cancelLink?: string | null): string {
  return cancelLink ? `לצפייה או ביטול תור:\n${cancelLink}` : "";
}

/**
 * Split a rendered message body into separate WhatsApp messages.
 * A line containing only "---" (optionally surrounded by spaces) is the split
 * marker, so a long template can be delivered as 2+ shorter chats. Surrounding
 * blank lines are trimmed from each part. Returns [body] when no marker exists.
 */
export function splitMessageParts(body: string): string[] {
  const parts = body
    .split(/^[ \t]*-{3,}[ \t]*$/m)
    .map(p => p.trim())
    .filter(p => p.length > 0);
  return parts.length > 1 ? parts : [body];
}

/** Build reminder vars from appointment data. */
export function reminderVars(params: {
  customerName: string;
  businessName: string;
  staffName: string;
  startTime: string;
  dateLabel: string;
  address?: string | null;
  cancelLink?: string | null;
}): Record<string, string> {
  return {
    name: firstName(params.customerName),
    business: formatBusinessName(params.businessName),
    staff: params.staffName,
    time: params.startTime,
    date: params.dateLabel,
    address_line: params.address ? `\n📍 ${params.address}` : "",
    cancel_link: params.cancelLink ?? "",
    cancel_line: cancelLine(params.cancelLink),
  };
}

/** Minimal shape of a MessageLog row needed to deliver it. */
type DeliverableLog = {
  id: string;
  customerPhone: string;
  body: string;
  kind: string;
  appointmentId?: string | null;
};

/** Minimal shape of a Business needed to build a provider. */
type ProviderBusiness = {
  id: string;
  messagingProvider: string | null;
  whatsappNumber: string | null;
  greenApiInstanceId: string | null;
  greenApiToken: string | null;
};

// GreenAPI states that mean the bot truly can't send/receive → flip the banner.
// Kept in sync with the watchdog cron (src/app/api/cron/whatsapp-health).
const WA_DOWN_STATES = new Set(["notAuthorized", "blocked", "yellowCard"]);

/**
 * Reconcile the persisted WhatsApp connection flags from a live send outcome,
 * so the admin "WhatsApp disconnected" banner reacts within seconds instead of
 * waiting up to 30m for the watchdog cron.
 *
 * - On a SUCCESSFUL send → clear any stale "down" flag (the line is clearly up).
 * - On a FAILED send → ask GreenAPI for the authoritative state; only flip the
 *   banner when it reports a genuine logged-out state (not a transient blip or a
 *   plain mis-config), so we don't cry wolf on a one-off network error.
 *
 * Best-effort: never throws into the send path.
 */
async function reconcileWaState(
  business: ProviderBusiness,
  result: SendResult,
): Promise<void> {
  try {
    if (result.ok) {
      // Clear a previously-flagged outage. updateMany is a no-op when nothing
      // is flagged, so there's no wasted write on the common healthy path.
      await prisma.business.updateMany({
        where: { id: business.id, waDownSince: { not: null } },
        data: { waLiveState: "authorized", waDownSince: null, waCheckedAt: new Date() },
      });
      return;
    }

    // A missing/blank provider isn't a "disconnect" — that's a config issue and
    // has its own messaging. Don't turn it into a red banner here.
    if (result.error === "provider_not_configured") return;

    const provider = providerForBusiness(business);
    if (!(provider instanceof GreenApiProvider) && !(provider instanceof EvolutionProvider)) return;
    const stateRes = await provider.getState();
    if (!stateRes.ok || !stateRes.state) return; // couldn't confirm → leave as-is
    if (!WA_DOWN_STATES.has(stateRes.state)) return; // not actually logged out

    const now = new Date();
    // Set waDownSince only on the first transition into a down state.
    await prisma.business.updateMany({
      where: { id: business.id, waDownSince: null },
      data: { waLiveState: stateRes.state, waDownSince: now, waCheckedAt: now },
    });
    // Always refresh the live state label even if downSince was already set.
    await prisma.business.update({
      where: { id: business.id },
      data: { waLiveState: stateRes.state, waCheckedAt: now },
    });
  } catch {
    // Reconciliation is advisory — swallow any error so a send never fails here.
  }
}

/**
 * Deliver an EXISTING MessageLog row: resolve the provider, send the text, and
 * update the row to "sent"/"failed". Shared by sendMessage() (immediate path)
 * and the drip-queue cron (deferred path). Does not create a new log row.
 */
/**
 * Mirror an agent/owner-initiated free message into the customer's conversation
 * thread (role="assistant", source="agent"), so the WhatsApp agent has context
 * when the customer replies (otherwise it sees a bare "כן" with no history and
 * stalls). Called from deliverMessageLog at ACTUAL delivery time — so the record
 * reflects what really went out and when, not what was merely scheduled.
 *
 * Uses the SAME conversation the webhook uses (agentType != "owner", matched by
 * normalized phone), creating it if the customer has never chatted. Best-effort:
 * never throws into the send path.
 */
async function mirrorAgentMessageToConversation(
  businessId: string,
  customerPhone: string,
  body: string,
): Promise<void> {
  try {
    const phone = normalizeIsraeliPhone(customerPhone);
    if (!phone) return;
    let conv = await prisma.conversation.findFirst({
      where: { businessId, phone, agentType: { not: "owner" } },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    if (!conv) {
      conv = await prisma.conversation.create({
        data: { businessId, phone, agentType: "customer", status: "active", lastMessageAt: new Date() },
        select: { id: true },
      });
    }
    await prisma.conversationMessage.create({
      data: { conversationId: conv.id, role: "assistant", source: "agent", content: body },
    });
    await prisma.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: new Date() } });
  } catch (e) {
    console.error("[mirrorAgentMessageToConversation]", e);
  }
}

export async function deliverMessageLog(
  log: DeliverableLog,
  business: ProviderBusiness,
): Promise<SendResult> {
  // Waitlist offers wait for the day, on every line (the queue retries each minute).
  if (waitlistNight(log.kind, getBusinessNow().minutes)) {
    await deferToQueue(log.id);
    return { ok: true, deferred: true };
  }
  // Unofficial line: what we start is spaced 60s apart, and waits while the
  // customer is mid-conversation (line-policy.ts). One sender per line at a time.
  if (!isInstagramKey(log.customerPhone) && isUnofficialLine(business) && !REPLY_KINDS.has(log.kind)) {
    return withLineLock(business.id, async () => {
      const gate = await lineGate(business, log);
      if (gate.action === "defer") {
        await deferToQueue(log.id);
        return { ok: true, deferred: true };
      }
      if (gate.action === "skip") {
        await prisma.messageLog.update({ where: { id: log.id }, data: { status: "skipped", error: gate.reason } });
        return { ok: false, error: gate.reason };
      }
      if (gate.proactive) await markProactive(log.id);
      // No links in what we start to a phone outside its 24h window (wa-links.ts),
      // and the log keeps the phrasing that really went out.
      const body = varyPhrasing(gate.noLinks ? withoutProactiveLinks(log.body, log.kind) : log.body, log.kind, business);
      if (body !== log.body) await prisma.messageLog.update({ where: { id: log.id }, data: { body } }).catch(() => {});
      return deliverNow({ ...log, body }, business);
    });
  }
  return deliverNow(log, business);
}

async function deliverNow(log: DeliverableLog, business: ProviderBusiness): Promise<SendResult> {
  // An Instagram conversation (key "ig:<IGSID>") answers on Instagram, never WhatsApp.
  if (isInstagramKey(log.customerPhone)) return deliverInstagramLog(log, business.id);

  const provider = providerForBusiness(business);
  if (!provider || !provider.isConfigured()) {
    await prisma.messageLog.update({
      where: { id: log.id },
      data: { status: "failed", error: "provider_not_configured" },
    });
    return { ok: false, error: "provider_not_configured" };
  }

  // A template may ask to be delivered as several WhatsApp messages (split on a
  // line of "---"). Send each part in order; stop at the first failure.
  // normalizeWhatsAppBold() fixes Hebrew-prefix-glued bold (ב*שם* → *בשם*) for
  // every outgoing message regardless of source.
  // Long links to our app → /s/<code> (owner, 16.10.2026). The log keeps what was really sent.
  const short = await shortenOwnLinks(log.body, business.id).catch(() => log.body);
  if (short !== log.body) {
    log = { ...log, body: short };
    await prisma.messageLog.update({ where: { id: log.id }, data: { body: short } }).catch(() => {});
  }
  const parts = splitMessageParts(normalizeWhatsAppBold(log.body));
  let result: SendResult;
  if (isOfficial(business)) {
    // Official WhatsApp: free text inside the customer's 24h window, else its template.
    const skip = await dietSkip(log);
    if (skip) {
      await prisma.messageLog.update({ where: { id: log.id }, data: { status: "skipped", error: skip } });
      return { ok: true };
    }
    const biz = await prisma.business.findUnique({ where: { id: business.id }, select: { id: true, name: true, slug: true } });
    result = biz ? await sendOfficial({ ...log, body: parts.join("\n\n") }, biz, parts) : { ok: false, error: "Business not found" };
  } else {
    // Unofficial line: one message, never 2 or 3 back to back (the "---" parts joined).
    result = await provider.sendText(log.customerPhone, parts.join("\n\n"));
  }

  await prisma.messageLog.update({
    where: { id: log.id },
    data: {
      status: result.ok ? "sent" : "failed",
      providerId: result.providerId,
      error: result.error,
      sentAt: result.ok ? new Date() : null,
    },
  });

  // Mirror agent/owner free messages into the conversation thread at real send
  // time, so a later customer reply reaches the agent WITH context (Part 1).
  // "reengage" included (2026-08-28): the reengage cron used to log this
  // itself at enqueue time regardless of whether the send actually succeeded;
  // doing it here means it only lands once the message truly went out.
  if (result.ok && (log.kind === "agent_broadcast" || log.kind === "reengage" || log.kind === "crm_message")) {
    await mirrorAgentMessageToConversation(business.id, log.customerPhone, log.body);
  }

  // Keep the admin "WhatsApp disconnected" banner in near-real-time sync.
  await reconcileWaState(business, result);

  return result;
}

/** The business's words (type + the owner's own words from settings.vocab). */
async function vocabById(id: string): Promise<Vocab> {
  return vocabOf(await prisma.business.findUnique({ where: { id }, select: { businessType: true, settings: true } }));
}

/**
 * Send a WhatsApp message and log it to MessageLog.
 * Silently no-ops if the business has no provider configured.
 */
export async function sendMessage(opts: {
  businessId: string;
  appointmentId?: string;
  customerPhone: string;
  kind: MessageKind;
  body: string;
}): Promise<SendResult> {
  const business = await prisma.business.findUnique({
    where: { id: opts.businessId },
  });
  if (!business) return { ok: false, error: "Business not found" };

  // Pre-create log entry (queued). The system's own texts in the business's
  // words (a nail studio never gets 💈, see type-wording.ts).
  const log = await prisma.messageLog.create({
    data: {
      businessId: opts.businessId,
      appointmentId: opts.appointmentId || null,
      customerPhone: opts.customerPhone,
      kind: opts.kind,
      body: adaptsKind(opts.kind) ? forType(opts.body, vocabOf(business)) : opts.body,
      status: "queued",
    },
  });

  return deliverMessageLog(log, business);
}

/**
 * Enqueue a WhatsApp message for deferred delivery by the drip-queue cron
 * (`/api/cron/drip-queue`). Creates a MessageLog row with status "scheduled"
 * and a `scheduledFor` timestamp; does NOT send. Used for the bulk paths
 * (broadcast, waitlist) so a single number never blasts many messages at once.
 */
export async function enqueueMessage(opts: {
  businessId: string;
  appointmentId?: string;
  customerPhone: string;
  kind: MessageKind;
  body: string;
  scheduledFor: Date;
  /** JSON side-data the drip queue acts on before sending (waitlist cascade). */
  meta?: Record<string, unknown> | null;
}): Promise<void> {
  const body = adaptsKind(opts.kind) ? forType(opts.body, await vocabById(opts.businessId)) : opts.body;
  await prisma.messageLog.create({
    data: {
      businessId: opts.businessId,
      appointmentId: opts.appointmentId || null,
      customerPhone: opts.customerPhone,
      kind: opts.kind,
      body,
      status: "scheduled",
      scheduledFor: opts.scheduledFor,
      meta: opts.meta ? JSON.stringify(opts.meta) : null,
    },
  });
}

/**
 * Send a WhatsApp message that a human (owner/barber) initiated proactively —
 * a one-off manual message from the customer database, a delay notice, an
 * "appointment moved" notice, etc.
 *
 * Unlike raw sendMessage(), this also:
 *   1. Records the message into the customer's Conversation (source "admin") so
 *      it SHOWS UP in the chats inbox, and
 *   2. Escalates the conversation (mutes the AI agent for 24h) so the agent
 *      doesn't butt into a thread a human just took over — unless escalate:false.
 *
 * Use this for every owner/barber-initiated outbound message to a customer.
 * Automated system messages (reminders, confirmations, OTP, broadcasts) keep
 * using sendMessage() directly.
 */
export async function sendProactiveMessage(opts: {
  businessId: string;
  customerPhone: string;
  body: string;
  kind: MessageKind;
  appointmentId?: string;
  customerName?: string;
  /** Team member who initiated this (routes the push when the customer replies). */
  sentByStaffId?: string | null;
  /** Mute the AI agent for 24h after sending. Default true. */
  escalate?: boolean;
}): Promise<SendResult> {
  const escalate = opts.escalate !== false;
  // The thread shows exactly what the customer gets (a delay or "moved" notice
  // in the business's words).
  if (adaptsKind(opts.kind)) opts = { ...opts, body: forType(opts.body, await vocabById(opts.businessId)) };
  // An Instagram key ("ig:<IGSID>") is not a phone number: keep it as is.
  const normalized = isInstagramKey(opts.customerPhone) ? opts.customerPhone : normalizeIsraeliPhone(opts.customerPhone);

  // Find (or create) the customer-facing conversation for this phone. Never glue
  // onto the hidden owner thread (agentType "owner").
  let conv = await prisma.conversation.findFirst({
    where: { businessId: opts.businessId, phone: normalized, agentType: { not: "owner" } },
    orderBy: { createdAt: "desc" },
  });
  if (!conv) {
    conv = await prisma.conversation.create({
      data: {
        businessId: opts.businessId,
        phone: normalized,
        agentType: "customer",
        status: "active",
        lastMessageAt: new Date(),
        ...(opts.customerName ? { whatsappName: opts.customerName } : {}),
      },
    });
  }

  await prisma.conversationMessage.create({
    data: {
      conversationId: conv.id,
      role: "assistant",
      source: "admin",
      content: opts.body,
      sentByStaffId: opts.sentByStaffId ?? null,
    },
  });
  await prisma.conversation.update({
    where: { id: conv.id },
    data: {
      lastMessageAt: new Date(),
      lastReadAt: new Date(),
      ...(escalate ? { escalatedAt: new Date() } : {}),
    },
  });

  return sendMessage({
    businessId: opts.businessId,
    appointmentId: opts.appointmentId,
    customerPhone: normalized,
    kind: opts.kind,
    body: opts.body,
  });
}

// ── Default templates ────────────────────────────────────────────────────────
// Each is a string with {{variable}} placeholders. Admins can override these
// per-business via the /admin/templates UI; if their override is null, the
// default is used.

export const DEFAULT_CONFIRMATION_TEMPLATE =
`שלום {{name}} 👋

תור נקבע בהצלחה ב*{{business}}* ✂️
📅 {{date}}{{days_line}}
🕒 {{time}} – {{end_time}}
💈 {{service}} אצל {{staff}}
💰 {{price}}₪{{address_line}}

נתראה!

{{calendar_line}}
{{cancel_line}}`;

export const DEFAULT_SWAP_PROPOSAL_TEMPLATE =
`שלום {{name}} 👋

*{{business}}* ✂️
מבקשים ממך לשקול החלפת תור.

התור הנוכחי שלך:
📅 {{current_date}}
🕒 {{current_time}}

התור המוצע במקומו:
📅 {{proposed_date}}
🕒 {{proposed_time}}
💈 {{proposed_staff}}

מסכים? ענה *כן* או *לא* 🙏`;

export const DEFAULT_MOVE_PROPOSAL_TEMPLATE =
`שלום {{name}} 👋

*{{business}}* ✂️
אנחנו צריכים להזיז את התור שלך.

התור הנוכחי שלך:
📅 {{current_date}}
🕒 {{current_time}}

יש לך אפשרות לעבור ל:
📅 {{proposed_date}}
🕒 {{proposed_time}}
💈 {{proposed_staff}}

מתאים? ענה *כן* או *לא* 🙏`;

export const DEFAULT_SWAP_CONFIRMATION_TEMPLATE =
`שלום {{name}} ✓

ההחלפה אושרה ב*{{business}}* 🤝

התור החדש שלך:
📅 {{date}}
🕒 {{time}}
💈 {{service}} אצל {{staff}}

תודה על הגמישות 🙏`;

export const DEFAULT_APPOINTMENT_MOVED_TEMPLATE =
`שלום {{name}} 👋

התור שלך ב*{{business}}* עודכן.

הזמן החדש:
📅 {{date}}
🕒 {{time}}
💈 {{service}} אצל {{staff}}

אם יש בעיה — נא להודיע. אחרת נתראה! 🙏`;

export const DEFAULT_DELAY_NOTIFICATION_TEMPLATE =
`שלום {{name}} 👋

עדכון מ*{{business}}* ✂️
התור שלך ב-{{time}} מתעכב בכ-*{{delay_minutes}} דקות*.

מצטערים על אי הנוחות 🙏`;

export const DEFAULT_APPOINTMENT_CANCELLED_TEMPLATE =
`שלום {{name}} 👋

התור שלך ב*{{business}}* בוטל.
📅 {{date}}
🕒 {{time}}

מצטערים על אי הנוחות 🙏
לקביעת תור חדש פשוט כתבו לנו כאן.`;

// Sent when the CUSTOMER cancels their own appointment (web / WhatsApp). It's a
// confirmation of an action they took — so the tone is "done ✅", not the
// apologetic "we cancelled on you" of the staff-initiated template above.
export const DEFAULT_APPOINTMENT_SELF_CANCELLED_TEMPLATE =
`שלום {{name}} 👋

התור שלך ב*{{business}}* בוטל בהצלחה ✅
📅 {{date}}
🕒 {{time}}

נשמח לראותך בפעם הבאה 💈
לקביעת תור חדש פשוט כתבו לנו כאן.`;

export const DEFAULT_APPOINTMENT_NO_SHOW_TEMPLATE =
`שלום {{name}} 👋

שמנו לב שלא הגעת לתור שלך ב*{{business}}*:
📅 {{date}}
🕒 {{time}}

זה תופס זמן שיכול היה להתפנות ללקוח אחר — הברזות חוזרות עלולות לחייב תשלום מראש/מלא בפעם הבאה.
נשמח לראותך בקרוב 🙏`;

// Sent for a REPEAT no-show (second time or more) — same warm tone, but the
// soft "may require payment" becomes an explicit "will be charged full price".
export const DEFAULT_APPOINTMENT_NO_SHOW_REPEAT_TEMPLATE =
`שלום {{name}} 👋

שמנו לב שזו כבר לא הפעם הראשונה שלא הגעת לתור שנקבע ב*{{business}}* בלי עדכון מראש:
📅 {{date}}
🕒 {{time}}

מכיוון שזה קרה שוב, בתור הבא תחויב/י במחיר המלא של התספורת מראש כדי לשריין את השעה.
מקווים שתביני/תבין, ונשמח לראותך בתור הבא 🙏`;

export const DEFAULT_FIRST_BOOKING_TEMPLATE =
`שלום {{name}} 👋

ברוך הבא ל*{{business}}* ✂️
שמחים שבחרת בנו לראשונה!

📅 {{date}}
🕒 {{time}} – {{end_time}}
💈 {{service}} אצל {{staff}}
💰 {{price}}₪{{address_line}}

📍 *איך מגיעים אלינו:*
[כתוב כאן הנחיות הגעה — רחוב, קומה, חניה וכו׳]

יש שאלות? פשוט כתוב לנו כאן 😊
מחכים לך! 💈

{{cancel_line}}`;

export const DEFAULT_WALK_IN_TEMPLATE =
`שלום {{name}} 👋

תודה שביקרת ב*{{business}}* ✂️
שמחנו לארח אותך ולגזור לך!

📅 לקביעת תור הבא:
{{booking_link}}

אפשר למצוא אותנו בוואצאפ עם המילים:
*מספרה* | *תספורת* | *ספר*

נתראה בפעם הבאה 💈`;

/** Default "a slot freed up" message sent to a waitlist member. The booking
 *  link is always guaranteed at send time (see waitlistNotifyText), so even if
 *  the owner removes it from a custom template it gets appended automatically. */
export const DEFAULT_WAITLIST_NOTIFY_TEMPLATE =
`שלום {{name}} 👋

בשורות טובות! {{slot}} ב*{{business}}* ✂️
📅 {{date}}
{{staff_line}}🔖 שירות: {{service}}

מהרו לקבוע תור לפני שיתפס 🏃
👇 קביעת תור:
{{booking_link}}`;

/** All editable template definitions (used by the /admin/templates UI). */
export const TEMPLATE_DEFS = {
  confirmation: {
    label: "אישור קביעת תור",
    description: "נשלח ללקוח מיד אחרי שתור נקבע (חדש או דרך האדמין).",
    field: "confirmationTemplate" as const,
    default: DEFAULT_CONFIRMATION_TEMPLATE,
    variables: [
      { key: "name",         label: "שם הלקוח" },
      { key: "business",     label: "שם העסק" },
      { key: "date",         label: "תאריך מלא" },
      { key: "time",         label: "שעת התחלה" },
      { key: "end_time",     label: "שעת סיום" },
      { key: "staff",        label: "שם הספר" },
      { key: "service",      label: "שם השירות" },
      { key: "price",        label: "מחיר" },
      { key: "address_line", label: "כתובת (שורה נפרדת אם קיימת)" },
      { key: "cancel_line",  label: "קישור לצפייה/ביטול תור" },
      { key: "days_line",    label: "שורת \"בעוד X ימים\" (ריקה להיום/מחר/מחרתיים)" },
      { key: "days_until",   label: "\"בעוד 8 ימים (יום חמישי *הבא*)\"" },
      { key: "calendar_line", label: "קישור להוספה ליומן" },
    ],
  },
  reminder_24h: {
    label: "תזכורת 24 שעות לפני",
    description: "תזכורת יום לפני התור.",
    field: "reminder24hTemplate" as const,
    default: DEFAULT_24H_TEMPLATE,
    variables: [
      { key: "name",         label: "שם הלקוח" },
      { key: "business",     label: "שם העסק" },
      { key: "date",         label: "תאריך" },
      { key: "time",         label: "שעת התחלה" },
      { key: "staff",        label: "שם הספר" },
      { key: "address_line", label: "כתובת" },
      { key: "cancel_line",  label: "קישור לצפייה/ביטול תור" },
      { key: "days_line",    label: "שורת \"בעוד X ימים\" (ריקה להיום/מחר/מחרתיים)" },
      { key: "days_until",   label: "\"בעוד 8 ימים (יום חמישי *הבא*)\"" },
    ],
  },
  reminder_24h_new: {
    label: "תזכורת 24 שעות — לקוח חדש (ביקור ראשון)",
    description: "נשלחת במקום התזכורת הרגילה ללקוח שזה הביקור הראשון שלו. כאן אפשר להוסיף הנחיות הגעה ופרטים נוספים.",
    field: "reminder24hNewTemplate" as const,
    default: DEFAULT_24H_NEW_TEMPLATE,
    variables: [
      { key: "name",         label: "שם הלקוח" },
      { key: "business",     label: "שם העסק" },
      { key: "date",         label: "תאריך" },
      { key: "time",         label: "שעת התחלה" },
      { key: "staff",        label: "שם הספר" },
      { key: "address_line", label: "כתובת" },
      { key: "cancel_line",  label: "קישור לצפייה/ביטול תור" },
      { key: "days_line",    label: "שורת \"בעוד X ימים\" (ריקה להיום/מחר/מחרתיים)" },
      { key: "days_until",   label: "\"בעוד 8 ימים (יום חמישי *הבא*)\"" },
    ],
  },
  reminder_24h_returning: {
    label: "תזכורת 24 שעות — ביקור שני (קידום חכם)",
    description: "נשלחת במקום התזכורת הרגילה ללקוח שזה הביקור השני שלו — מקום מצוין למבצע/קידום חכם שמעודד נאמנות.",
    field: "reminder24hReturningTemplate" as const,
    default: DEFAULT_24H_RETURNING_TEMPLATE,
    variables: [
      { key: "name",         label: "שם הלקוח" },
      { key: "business",     label: "שם העסק" },
      { key: "date",         label: "תאריך" },
      { key: "time",         label: "שעת התחלה" },
      { key: "staff",        label: "שם הספר" },
      { key: "address_line", label: "כתובת" },
      { key: "cancel_line",  label: "קישור לצפייה/ביטול תור" },
      { key: "days_line",    label: "שורת \"בעוד X ימים\" (ריקה להיום/מחר/מחרתיים)" },
      { key: "days_until",   label: "\"בעוד 8 ימים (יום חמישי *הבא*)\"" },
    ],
  },
  reminder_2h: {
    label: "תזכורת שעתיים לפני",
    description: "תזכורת קרובה לתור.",
    field: "reminder2hTemplate" as const,
    default: DEFAULT_2H_TEMPLATE,
    variables: [
      { key: "name",         label: "שם הלקוח" },
      { key: "business",     label: "שם העסק" },
      { key: "time",         label: "שעת התחלה" },
      { key: "staff",        label: "שם הספר" },
      { key: "address_line", label: "כתובת" },
    ],
  },
  swap_proposal: {
    label: "הצעת החלפת תור (ללקוח המועמד)",
    description: "נשלח ללקוח שאתה מציע לו להחליף תור עם לקוח אחר.",
    field: "swapProposalTemplate" as const,
    default: DEFAULT_SWAP_PROPOSAL_TEMPLATE,
    variables: [
      { key: "name",           label: "שם הלקוח המועמד" },
      { key: "business",       label: "שם העסק" },
      { key: "current_date",   label: "תאריך התור הנוכחי שלו" },
      { key: "current_time",   label: "שעת התור הנוכחי שלו" },
      { key: "proposed_date",  label: "תאריך התור המוצע במקום" },
      { key: "proposed_time",  label: "שעת התור המוצע" },
      { key: "proposed_staff", label: "ספר של התור המוצע" },
    ],
  },
  move_proposal: {
    label: "הצעת מעבר לשעה ריקה (לא החלפה עם לקוח אחר)",
    description: "נשלח ללקוח כשאתה מציע לו לעבור לזמן פנוי אחר ביומן (לא דורש החלפה עם לקוח אחר).",
    field: "moveProposalTemplate" as const,
    default: DEFAULT_MOVE_PROPOSAL_TEMPLATE,
    variables: [
      { key: "name",           label: "שם הלקוח" },
      { key: "business",       label: "שם העסק" },
      { key: "current_date",   label: "תאריך התור הנוכחי שלו" },
      { key: "current_time",   label: "שעת התור הנוכחי שלו" },
      { key: "proposed_date",  label: "תאריך השעה הריקה" },
      { key: "proposed_time",  label: "שעה הריקה" },
      { key: "proposed_staff", label: "ספר של השעה הריקה" },
    ],
  },
  swap_confirmation: {
    label: "אישור החלפת תור",
    description: "נשלח לשני הלקוחות אחרי שאישרת את ההחלפה — כל אחד מקבל את הפרטים החדשים שלו.",
    field: "swapConfirmationTemplate" as const,
    default: DEFAULT_SWAP_CONFIRMATION_TEMPLATE,
    variables: [
      { key: "name",     label: "שם הלקוח" },
      { key: "business", label: "שם העסק" },
      { key: "date",     label: "תאריך החדש" },
      { key: "time",     label: "שעה החדשה" },
      { key: "staff",    label: "ספר חדש" },
      { key: "service",  label: "שם השירות" },
    ],
  },
  appointment_moved: {
    label: "עדכון על שינוי תור (גרירה)",
    description: "נשלח ללקוח כשגוררת את התור שלו לשעה/יום אחרים והסכמת לעדכן אותו.",
    field: "appointmentMovedTemplate" as const,
    default: DEFAULT_APPOINTMENT_MOVED_TEMPLATE,
    variables: [
      { key: "name",     label: "שם הלקוח" },
      { key: "business", label: "שם העסק" },
      { key: "date",     label: "תאריך החדש" },
      { key: "time",     label: "שעה החדשה" },
      { key: "staff",    label: "שם הספר" },
      { key: "service",  label: "שם השירות" },
    ],
  },
  delay_notification: {
    label: "עדכון עיכוב",
    description: "נשלח ללקוח כשהספר מתעכב ורוצה לעדכן אותו כמה דקות לפני.",
    field: "delayNotificationTemplate" as const,
    default: DEFAULT_DELAY_NOTIFICATION_TEMPLATE,
    variables: [
      { key: "name",          label: "שם הלקוח" },
      { key: "business",      label: "שם העסק" },
      { key: "time",          label: "שעת התור המקורית" },
      { key: "delay_minutes", label: "מספר דקות עיכוב" },
    ],
  },
  first_booking: {
    label: "ברכת לקוח חדש (הזמנה ראשונה)",
    description: "נשלחת ללקוח שקובע תור בפעם הראשונה דרך האתר — במקום אישור הרגיל. כאן כדאי להסביר איך מגיעים, מה לצפות וכו׳.",
    field: "firstBookingTemplate" as const,
    default: DEFAULT_FIRST_BOOKING_TEMPLATE,
    variables: [
      { key: "name",         label: "שם הלקוח" },
      { key: "business",     label: "שם העסק" },
      { key: "date",         label: "תאריך" },
      { key: "time",         label: "שעת התחלה" },
      { key: "end_time",     label: "שעת סיום" },
      { key: "staff",        label: "שם הספר" },
      { key: "service",      label: "שם השירות" },
      { key: "price",        label: "מחיר" },
      { key: "address_line", label: "כתובת (שורה נפרדת אם קיימת)" },
      { key: "cancel_line",  label: "קישור לצפייה/ביטול תור" },
      { key: "days_line",    label: "שורת \"בעוד X ימים\" (ריקה להיום/מחר/מחרתיים)" },
      { key: "days_until",   label: "\"בעוד 8 ימים (יום חמישי *הבא*)\"" },
    ],
  },
  rhythm_nudge: {
    label: "הגיע הזמן לתור — לקוח קבוע",
    description: "נשלחת מיוזמתנו כשלפי הקצב של הלקוח הגיע הזמן לתספורת ואין לו תור. {{at_staff}} = \"לשימי \" (\"לנו \" ללקוח מעורב), {{options}} = עד 3 שעות פנויות, שורה לכל יום.",
    field: "rhythmNudgeTemplate" as const,
    default: DEFAULT_RHYTHM_TEMPLATE,
    variables: [
      { key: "name",     label: "שם הלקוח" },
      { key: "at_staff", label: "\"ל<ספר> \" (\"לנו \" ללקוח מעורב)" },
      { key: "staff",    label: "שם הספר הקבוע" },
      { key: "options",  label: "השעות המוצעות" },
    ],
  },
  rhythm_nudge_second: {
    label: "הגיע הזמן לתור — הודעה שנייה",
    description: "נשלחת פעם אחת, 5 ימים אחרי הראשונה, אם לא ענה ולא קבע.",
    field: "rhythmNudgeSecondTemplate" as const,
    default: DEFAULT_RHYTHM_SECOND_TEMPLATE,
    variables: [
      { key: "name",     label: "שם הלקוח" },
      { key: "at_staff", label: "\"ל<ספר> \" (\"לנו \" ללקוח מעורב)" },
      { key: "options",  label: "השעות המוצעות" },
    ],
  },
  rhythm_nudge_second_taken: {
    label: "הגיע הזמן לתור — הודעה שנייה כשהשעות נתפסו",
    description: "במקום ההודעה השנייה הרגילה, כשאף אחת מהשעות שהוצעו בראשונה כבר לא פנויה. {{options}} = שעות חדשות.",
    field: "rhythmNudgeSecondTakenTemplate" as const,
    default: DEFAULT_RHYTHM_SECOND_TAKEN_TEMPLATE,
    variables: [
      { key: "name",     label: "שם הלקוח" },
      { key: "at_staff", label: "\"ל<ספר> \" (\"לנו \" ללקוח מעורב)" },
      { key: "options",  label: "השעות המוצעות" },
    ],
  },
  rhythm_nudge_new: {
    label: "הגיע הזמן לתור — לקוח אחרי ביקור ראשון",
    description: "שלב 2 (מתג נפרד באוטומציות): פעם אחת, אחרי הקצב הממוצע של המספרה.",
    field: "rhythmNudgeNewTemplate" as const,
    default: DEFAULT_RHYTHM_NEW_TEMPLATE,
    variables: [
      { key: "name",         label: "שם הלקוח" },
      { key: "options",      label: "השעות המוצעות (עם שם ספר)" },
      { key: "booking_link", label: "קישור לקביעת תור" },
    ],
  },
  call_new_missed: {
    label: "התקשרת? אני כאן — מספר חדש, לא ענינו",
    description: "מיד אחרי שיחה שלא נענתה ממספר שלא מוכר. {{options_line}} = משפט עם 3 השעות הכי קרובות אצל כולם (נשמט כשאין).",
    field: "callNewMissedTemplate" as const,
    default: DEFAULT_CALL_NEW_MISSED_TEMPLATE,
    variables: [
      { key: "business",     label: "שם העסק" },
      { key: "options_line", label: "משפט ההצעה עם 3 שעות (או ריק)" },
      { key: "options",      label: "השעות בלבד" },
      { key: "booking_link", label: "קישור לקביעת תור" },
    ],
  },
  call_new_answered: {
    label: "התקשרת? אני כאן — מספר חדש, ענינו",
    description: "מיד אחרי שיחה שנענתה ממספר שלא מוכר — הצגה ניטרלית של הסוכן; הספר קובע מהצ׳אט עם השם שקיבל בשיחה.",
    field: "callNewAnsweredTemplate" as const,
    default: DEFAULT_CALL_NEW_ANSWERED_TEMPLATE,
    variables: [
      { key: "business",     label: "שם העסק" },
      { key: "booking_link", label: "קישור לקביעת תור" },
    ],
  },
  call_known_missed_upcoming: {
    label: "התקשרת? אני כאן — לקוח קיים עם תור ב-24 שעות, לא ענינו",
    description: "מזכיר את התור הקרוב: מאחר / להזיז / לבטל.",
    field: "callKnownMissedUpcomingTemplate" as const,
    default: DEFAULT_CALL_KNOWN_MISSED_UPCOMING_TEMPLATE,
    variables: [
      { key: "name",      label: "שם הלקוח" },
      { key: "appt_when", label: "\"היום ב-14:30\" / \"מחר ב-10:00\"" },
      { key: "staff",     label: "הספר של התור" },
    ],
  },
  call_known_missed: {
    label: "התקשרת? אני כאן — לקוח קיים בלי תור קרוב, לא ענינו",
    description: "\"אני כאן לכל דבר\" + הצעה שיחזרו אליו. במקביל יוצא פוש לספר הקבוע (אין → לכולם).",
    field: "callKnownMissedTemplate" as const,
    default: DEFAULT_CALL_KNOWN_MISSED_TEMPLATE,
    variables: [
      { key: "name",          label: "שם הלקוח" },
      { key: "staff_or_team", label: "הספר הקבוע או \"מישהו מהצוות\"" },
    ],
  },
  walk_in: {
    label: "הודעת תודה — לקוח מזדמן",
    description: "נשלחת מיד לאחר הזנת לקוח מזדמן ביומן — מכילה תודה + קישור לקביעה + מילות חיפוש.",
    field: "walkInTemplate" as const,
    default: DEFAULT_WALK_IN_TEMPLATE,
    variables: [
      { key: "name",         label: "שם הלקוח" },
      { key: "business",     label: "שם העסק" },
      { key: "booking_link", label: "קישור לקביעת תור" },
    ],
  },
  waitlist_notify: {
    label: "הודעת רשימת המתנה (תור התפנה)",
    description: "נשלחת ללקוח שברשימת ההמתנה כשמתפנה תור מתאים או נפתח יום. הקישור לקביעת תור יתווסף אוטומטית גם אם תמחק אותו.",
    field: "waitlistNotifyTemplate" as const,
    default: DEFAULT_WAITLIST_NOTIFY_TEMPLATE,
    variables: [
      { key: "name",         label: "שם הלקוח" },
      { key: "business",     label: "שם העסק" },
      { key: "slot",         label: "סוג הפתיחה (למשל: תור פנוי בשעה 14:30 / יום נפתח)" },
      { key: "time",         label: "שעת התור שהתפנה (ריק כשנפתח יום שלם)" },
      { key: "date",         label: "תאריך" },
      { key: "staff_line",   label: "שורת הספר (💈 אצל X) — ריקה אם 'כל ספר'" },
      { key: "service",      label: "שם השירות" },
      { key: "booking_link", label: "קישור לקביעת תור" },
    ],
  },
  appointment_cancelled: {
    label: "ביטול תור (ע״י העסק)",
    description: "נשלחת ללקוח כשהעסק/הספר מבטל לו תור — בנימה מתנצלת.",
    field: "appointmentCancelledTemplate" as const,
    default: DEFAULT_APPOINTMENT_CANCELLED_TEMPLATE,
    variables: [
      { key: "name",     label: "שם הלקוח" },
      { key: "business", label: "שם העסק" },
      { key: "date",     label: "תאריך" },
      { key: "time",     label: "שעה" },
    ],
  },
  appointment_self_cancelled: {
    label: "ביטול תור (ע״י הלקוח)",
    description: "נשלחת ללקוח כשהוא מבטל לעצמו תור דרך 'התורים שלי' — בנימה של 'בוטל בהצלחה'.",
    field: "appointmentSelfCancelledTemplate" as const,
    default: DEFAULT_APPOINTMENT_SELF_CANCELLED_TEMPLATE,
    variables: [
      { key: "name",     label: "שם הלקוח" },
      { key: "business", label: "שם העסק" },
      { key: "date",     label: "תאריך" },
      { key: "time",     label: "שעה" },
    ],
  },
  appointment_no_show: {
    label: "לא הגיע לתור (פעם ראשונה)",
    description: "נשלחת ללקוח כשמסמנים אותו כ'הבריז' בכרטיס התור, ובוחרים 'פעם ראשונה' — נימה מבינה, בלי דרישת תשלום.",
    field: "appointmentNoShowTemplate" as const,
    default: DEFAULT_APPOINTMENT_NO_SHOW_TEMPLATE,
    variables: [
      { key: "name",     label: "שם הלקוח" },
      { key: "business", label: "שם העסק" },
      { key: "date",     label: "תאריך" },
      { key: "time",     label: "שעה" },
    ],
  },
  appointment_no_show_repeat: {
    label: "לא הגיע לתור (פעם שנייה+)",
    description: "נשלחת ללקוח כשמסמנים אותו כ'הבריז' ובוחרים 'פעם שנייה+' — אותה נימה חמה, אבל עם דרישת תשלום מלא מראש בתור הבא.",
    field: "appointmentNoShowRepeatTemplate" as const,
    default: DEFAULT_APPOINTMENT_NO_SHOW_REPEAT_TEMPLATE,
    variables: [
      { key: "name",     label: "שם הלקוח" },
      { key: "business", label: "שם העסק" },
      { key: "date",     label: "תאריך" },
      { key: "time",     label: "שעה" },
    ],
  },
} as const;

export type TemplateKey = keyof typeof TEMPLATE_DEFS;

// ── Renderer helpers — all accept an optional custom template ────────────────
// If `customTemplate` is null/undefined, the built-in default is used.

export function confirmationText(
  params: {
    customerName: string;
    businessName: string;
    staffName: string;
    serviceName: string;
    dateLabel: string;
    startTime: string;
    endTime: string;
    price: number;
    address?: string | null;
    cancelLink?: string | null;
    /** ISO date (YYYY-MM-DD) + duration → builds the add-to-calendar link. */
    dateISO?: string;
    durationMinutes?: number;
  },
  customTemplate?: string | null,
): string {
  const tmpl = customTemplate || DEFAULT_CONFIRMATION_TEMPLATE;
  const calendarLink = params.dateISO ? calendarIcsLink({
    title: `${params.serviceName} — ${formatBusinessName(params.businessName)}`,
    date: params.dateISO, time: params.startTime, duration: params.durationMinutes || 30,
    details: `אצל ${params.staffName}`, location: params.address || "",
  }) : "";
  // How far away it is, spelled out — a customer reading only this message must
  // not think "יום חמישי" is the one two days from now (see day-distance.ts).
  const dist = params.dateISO ? dayDistance(params.dateISO, getBusinessNow().date) : null;
  return applyTemplate(tmpl, {
    name:         firstName(params.customerName),
    business:     formatBusinessName(params.businessName),
    date:         params.dateLabel,
    days_until:   dist && dist.days > 2 ? (dist.isNext ? `${dist.label} (יום ${dist.weekday} *הבא*)` : dist.label) : (dist?.label ?? ""),
    days_line:    dist && dist.days > 2 ? `\n⏳ ${dist.isNext ? `${dist.label} — יום ${dist.weekday} *הבא*` : dist.label}` : "",
    time:         params.startTime,
    end_time:     params.endTime,
    staff:        params.staffName,
    service:      params.serviceName,
    price:        String(params.price),
    address_line: params.address ? `\n📍 ${params.address}` : "",
    cancel_link:  params.cancelLink ?? "",
    cancel_line:  cancelLine(params.cancelLink),
    calendar_link: calendarLink,
    calendar_line: calendarLink ? `📆 להוספה ליומן:\n${calendarLink}` : "",
  });
}

/** Add-to-calendar (.ics) link served by /api/calendar/ics. */
export function calendarIcsLink(p: { title: string; date: string; time: string; duration: number; details?: string; location?: string }): string {
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL || "https://barber-booking-indol.vercel.app";
  const q = new URLSearchParams({ title: p.title, date: p.date, time: p.time, duration: String(p.duration) });
  if (p.details) q.set("details", p.details);
  if (p.location) q.set("location", p.location);
  return `${baseUrl}/api/calendar/ics?${q.toString()}`;
}

/**
 * Sent to candidate customer asking if they'd trade their slot for the
 * primary customer's slot. The customer is expected to reply "כן" or "לא"
 * (free-text — admin reads the reply and marks the response in the UI).
 */
export function swapProposalText(
  params: {
    candidateName: string;
    businessName: string;
    candidateDateLabel: string;
    candidateTime: string;
    primaryDateLabel: string;
    primaryTime: string;
    primaryStaffName: string;
  },
  customTemplate?: string | null,
): string {
  const tmpl = customTemplate || DEFAULT_SWAP_PROPOSAL_TEMPLATE;
  return applyTemplate(tmpl, {
    name:           firstName(params.candidateName),
    business:       formatBusinessName(params.businessName),
    current_date:   params.candidateDateLabel,
    current_time:   params.candidateTime,
    proposed_date:  params.primaryDateLabel,
    proposed_time:  params.primaryTime,
    proposed_staff: params.primaryStaffName,
  });
}

/**
 * Sent to a customer asking if they'd move their appointment to a free slot
 * (no other customer involved — the slot is empty in the schedule). Used
 * when the barber needs to free up a specific time and the admin offers
 * the customer one or more alternative times.
 */
export function moveProposalText(
  params: {
    customerName: string;
    businessName: string;
    currentDateLabel: string;
    currentTime: string;
    proposedDateLabel: string;
    proposedTime: string;
    proposedStaffName: string;
  },
  customTemplate?: string | null,
): string {
  const tmpl = customTemplate || DEFAULT_MOVE_PROPOSAL_TEMPLATE;
  return applyTemplate(tmpl, {
    name:           firstName(params.customerName),
    business:       formatBusinessName(params.businessName),
    current_date:   params.currentDateLabel,
    current_time:   params.currentTime,
    proposed_date:  params.proposedDateLabel,
    proposed_time:  params.proposedTime,
    proposed_staff: params.proposedStaffName,
  });
}

/**
 * Sent to BOTH customers when admin approves the swap.
 * Confirms each customer's NEW slot details.
 */
export function swapConfirmationText(
  params: {
    customerName: string;
    businessName: string;
    newDateLabel: string;
    newTime: string;
    newStaffName: string;
    serviceName: string;
  },
  customTemplate?: string | null,
): string {
  const tmpl = customTemplate || DEFAULT_SWAP_CONFIRMATION_TEMPLATE;
  return applyTemplate(tmpl, {
    name:     firstName(params.customerName),
    business: formatBusinessName(params.businessName),
    date:     params.newDateLabel,
    time:     params.newTime,
    staff:    params.newStaffName,
    service:  params.serviceName,
  });
}

/**
 * Sent to a customer when admin moves their appointment to a new slot
 * (via drag-to-move) and chooses to notify them.
 */
export function appointmentMovedText(
  params: {
    customerName: string;
    businessName: string;
    newDateLabel: string;
    newTime: string;
    newStaffName: string;
    serviceName: string;
  },
  customTemplate?: string | null,
): string {
  const tmpl = customTemplate || DEFAULT_APPOINTMENT_MOVED_TEMPLATE;
  return applyTemplate(tmpl, {
    name:     firstName(params.customerName),
    business: formatBusinessName(params.businessName),
    date:     params.newDateLabel,
    time:     params.newTime,
    staff:    params.newStaffName,
    service:  params.serviceName,
  });
}

/**
 * Sent to a customer when the barber is running late and the admin
 * wants to let them know how many minutes the delay will be.
 */
export function delayNotificationText(
  params: {
    customerName: string;
    businessName: string;
    appointmentTime: string;
    delayMinutes: number;
  },
  customTemplate?: string | null,
): string {
  const tmpl = customTemplate || DEFAULT_DELAY_NOTIFICATION_TEMPLATE;
  return applyTemplate(tmpl, {
    name:          firstName(params.customerName),
    business:      formatBusinessName(params.businessName),
    time:          params.appointmentTime,
    delay_minutes: String(params.delayMinutes),
  });
}

export function cancellationText(
  params: {
    customerName: string;
    businessName: string;
    dateLabel: string;
    startTime: string;
    /** true → the customer cancelled themselves → "בוטל בהצלחה" tone. */
    bySelf?: boolean;
  },
  customTemplate?: string | null,
): string {
  const tmpl =
    customTemplate ||
    (params.bySelf
      ? DEFAULT_APPOINTMENT_SELF_CANCELLED_TEMPLATE
      : DEFAULT_APPOINTMENT_CANCELLED_TEMPLATE);
  return applyTemplate(tmpl, {
    name:     firstName(params.customerName),
    business: formatBusinessName(params.businessName),
    date:     params.dateLabel,
    time:     params.startTime,
  });
}

export function noShowText(
  params: {
    customerName: string;
    businessName: string;
    dateLabel: string;
    startTime: string;
    /** true → this isn't their first no-show → firm "payment required" tone. */
    repeat?: boolean;
  },
  customTemplate?: string | null,
): string {
  const tmpl =
    customTemplate ||
    (params.repeat ? DEFAULT_APPOINTMENT_NO_SHOW_REPEAT_TEMPLATE : DEFAULT_APPOINTMENT_NO_SHOW_TEMPLATE);
  return applyTemplate(tmpl, {
    name:     firstName(params.customerName),
    business: formatBusinessName(params.businessName),
    date:     params.dateLabel,
    time:     params.startTime,
  });
}

/**
 * How to name a barber in a customer-facing message: first name — unless
 * another team member shares it, then the full name ("יאיר בוחבוט" / "יאיר הרוש").
 */
export function staffDisplayName(name: string, teamNames: string[]): string {
  const first = firstName(name);
  const clash = teamNames.some(n => n.trim() !== name.trim() && firstName(n) === first);
  return clash ? name.trim() : first;
}

/**
 * Record an outgoing system message in the customer's WhatsApp conversation
 * thread (ConversationMessage) so it shows up in the admin inbox and in the
 * agent's context. sendMessage()/enqueueMessage() only write MessageLog —
 * use this alongside them when the message belongs in the chat history.
 * Never escalates. Best-effort: a logging failure never breaks the caller.
 */
export async function mirrorToConversation(businessId: string, phone: string, body: string, source: "admin" | "agent" = "admin"): Promise<void> {
  try {
    let conversation = await prisma.conversation.findFirst({
      where: { businessId, phone, agentType: { not: "owner" } },
      orderBy: { createdAt: "desc" },
    });
    if (!conversation) {
      conversation = await prisma.conversation.create({ data: { businessId, phone, agentType: "customer", status: "active" } });
    }
    await prisma.conversationMessage.create({ data: { conversationId: conversation.id, role: "assistant", source, content: body } });
    await prisma.conversation.update({ where: { id: conversation.id }, data: { lastMessageAt: new Date() } });
  } catch (err) {
    console.error("[messaging] mirrorToConversation failed", err);
  }
}

