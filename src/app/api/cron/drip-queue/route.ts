/**
 * Drip-queue cron — drains scheduled WhatsApp messages at a human-safe pace.
 *
 * Both bulk paths (broadcast + waitlist) and the reminder scans only ENQUEUE
 * messages into MessageLog with status "scheduled" + a `scheduledFor` time. This
 * endpoint, hit frequently by an external cron service, sends each one at (or
 * after) its target time — but never faster than one message per business per
 * MIN_SEND_GAP, so the WhatsApp number is never flagged for blasting.
 *
 * ── Why a TIME gate, not just a per-run cap ─────────────────────────────────
 * On Vercel Hobby only DAILY crons are allowed, so the every-minute trigger is
 * an EXTERNAL scheduler (cron-job.org). External schedulers can misbehave: if
 * the service is down for a while it may fire a *burst* of catch-up calls all at
 * once. A per-run cap ("1 message per invocation") is defeated by a burst — 60
 * rapid invocations would send 60 messages in seconds (exactly the flood we're
 * preventing). So instead we gate on the *wall-clock time of the last actual
 * send* per business: a business becomes eligible again only once MIN_SEND_GAP
 * has elapsed since its last "sent" message. This caps the true send rate no
 * matter how often — or how bunched — the endpoint is called.
 *
 * ── Reminders only fire if the appointment still exists ─────────────────────
 * A reminder is enqueued up to 24h before it's due. If the customer cancels in
 * between, the scheduled row must NOT be sent. Before delivering any
 * appointment-bound reminder we re-check the appointment: if it's missing or in
 * a cancelled state we mark the row "skipped" and send nothing.
 *
 * Secure with CRON_SECRET: GET /api/cron/drip-queue?secret=<CRON_SECRET>
 * (or header `x-cron-secret`, or `Authorization: Bearer <CRON_SECRET>`).
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getBusinessNow, appointmentInstant } from "@/lib/utils";
import { deliverMessageLog } from "@/lib/messaging";
import { runAgentQuestionFollowup } from "@/lib/agent/question-followup";
import { runLinkNudges } from "@/lib/link-first";
import { checkAndRecordLlmHealth } from "@/lib/platform-health";
import { runDemoSalesAgent } from "@/lib/agent/demo-sales-agent";
import { remindStaleLeads, remindSignupLinks, followUpDemos } from "@/lib/agent/sales-agent";
import { runWaFunnel } from "@/lib/agent/wa-funnel-run";
import { runClosureSweep } from "@/lib/closures/status";
import { keepAgentCachesWarm } from "@/lib/agent/cache-warm";
import { phoneKey, sweepReminders } from "@/lib/reminders-sweep";
import { parseCascadeMeta, startCascadeTurn } from "@/lib/waitlist-cascade";
import { waitlistEntryLive } from "@/lib/waitlist-notify";
import { runPostVisitAutomations } from "@/lib/automations/post-visit";
import { runRhythmNudge } from "@/lib/automations/rhythm-nudge";
import { tickAutomations, scanTimeTriggers } from "@/lib/crm/automations";
import { remindUpcomingCalls } from "@/lib/crm/notify";
import { getDayOfWeekISO } from "@/lib/utils";
import { twoHourOnlyIfNoReply, answered24hReminder } from "@/lib/confirmations";
import { waitlistNight } from "@/lib/messaging/line-policy";
import { reminder24hAt } from "@/lib/reminder-timing";
import { waStrictLine } from "@/lib/messaging/wa-safety-settings";

// "הגיע הזמן לתור" — once a day inside the 10:00–10:59 window (Israel), never
// on Saturday. Keyed by date so a warm instance runs it once; a second
// instance in the same window is harmless (per-customer de-dup in the run).
let lastRhythmRunDate = "";
// The daily agent review (src/lib/agent/daily-review.ts): 08:00–08:59 Israel,
// once a day; the date is also kept in crm_settings so two warm instances
// do not both run it.
let lastAgentReviewDate = "";
import { notifyOwnerWeb } from "@/lib/native/web-push";

// Quiet hours (Israel time): nothing in this queue is urgent enough to wake a
// customer. Rows that come due at night simply wait for the morning. OTP and
// booking confirmations never pass through this queue, so they are unaffected.
const QUIET_START_MIN = 21 * 60 + 30; // 21:30
const QUIET_END_MIN   = 8 * 60;       // 08:00
const inQuietHours = (israelMinutes: number) => israelMinutes >= QUIET_START_MIN || israelMinutes < QUIET_END_MIN;

// Post-visit automations (delayMinutes after the appointment) — needs a
// frequent tick; vercel.json is limited to daily schedules on this plan.
const POST_VISIT_EVERY_MS = 15 * 60 * 1000;
let lastPostVisitRun = 0;

// Rolling reminder sweep (catches bookings made after the nightly scan).
const REMINDER_SWEEP_EVERY_MS = 10 * 60 * 1000;
let lastReminderSweep = 0;

// Stuck-queue watchdog: work is due but nobody is sending → the external
// minute-cron probably stopped. Alerts each affected business's owner once
// per hour at most.
const STUCK_CHECK_EVERY_MS = 30 * 60 * 1000;

// CRM automations (src/lib/crm/automations.ts): due steps every tick (they only
// enqueue — this same queue sends them, with quiet hours and Shabbat); the
// time-based triggers (trial ending, follow-up date, churn risk) once an hour.
const CRM_TRIGGER_SCAN_EVERY_MS = 60 * 60 * 1000;
let lastCrmTriggerScan = 0;
let lastStuckCheck = 0;
const stuckAlertedAt = new Map<string, number>();

export const dynamic = "force-dynamic";

/** Minimum wall-clock gap between two sends for the SAME business. ~1/30s keeps
 *  the number safely under WhatsApp's blasting radar while still moving twice
 *  as fast as the original 1/min. Enforced against the last message actually
 *  marked "sent", so it holds even under a burst of calls.
 *
 *  NOTE: this is a ceiling, not a guarantee — the actual send rate is capped
 *  by however often the external cron-job.org trigger actually invokes this
 *  endpoint. Measured 2026-08-11 on a live broadcast: gaps between sends
 *  averaged ~115s even at the old 60s ceiling (cron-job.org was firing far
 *  less than once a minute), so this change alone won't speed anything up
 *  unless cron-job.org's own schedule is also tightened/fixed. */
const MIN_SEND_GAP_MS = 30 * 1000;

/** Messages per business per run (kept at 1 — the real throttle is the time
 *  gate above; this just avoids sending two in a single invocation). */
const RATE_PER_BUSINESS = 1;
/** Rows claimed per unofficial business per run: still one send, but a row the
 *  line holds back (customer mid-conversation) no longer blocks the ones behind
 *  it (2.12.2026: a held row kept a 2h reminder an hour late). */
const CANDIDATES_PER_BUSINESS = 3;
/** Official WhatsApp businesses send this many per run (bounded only by the run time). */
const OFFICIAL_RATE_PER_BUSINESS = 20;

/** How many due rows to scan per run (across all businesses). */
const SCAN_LIMIT = 800;

/** The every-minute drip trigger also drives the "agent asked a question and got
 *  no reply" follow-up, so it needs no separate external cron. Scanning on every
 *  single tick is wasteful, so gate it to at most once per this interval. The
 *  timestamp lives in warm-instance memory — a best-effort throttle; a cold
 *  start just scans a little sooner, which is harmless (the scan is idempotent). */
const QUESTION_FOLLOWUP_EVERY_MS = 5 * 60 * 1000;
let lastQuestionFollowupRun = 0;

// Link-first 30-min nudge scan — cheap query, run every ~2 min.
const LINK_NUDGE_EVERY_MS = 2 * 60 * 1000;
let lastLinkNudgeRun = 0;

/** Canary-check the shared Claude key (platform-level) at most this often. */
const LLM_HEALTH_EVERY_MS = 15 * 60 * 1000;
let lastLlmHealthCheck = 0;

/** Public /for-business demo widget sales follow-up — scoped only to
 *  DEMO_BUSINESS_ID (see demo-sales-agent.ts), never touches a real business. */
const DEMO_SALES_AGENT_EVERY_MS = 5 * 60 * 1000;
let lastDemoSalesAgentRun = 0;

/** Appointment-bound reminder kinds that must be re-validated before sending —
 *  a reminder for a cancelled/removed appointment must never go out. */
const APPOINTMENT_REMINDER_KINDS = new Set(["reminder_24h", "reminder_2h"]);
const REMINDER_OFFSET_MS: Record<string, number> = { reminder_24h: 24 * 3_600_000, reminder_2h: 2 * 3_600_000 };

/** A reminder is built for one slot: scheduledFor = slot − 24h/2h (or the
 *  evening before, reminder-timing.ts). If the
 *  appointment's slot no longer gives that time (±10 min) the appointment moved.
 *  Exception: a reminder enqueued late (slot already < 24h/2h away) is clamped
 *  to "now" — recognised by scheduledFor ≈ its own createdAt — and is fine. */
function reminderIsStale(row: { kind: string; scheduledFor: Date | null; createdAt: Date }, appt: { date: Date; startTime: string }, settingsRaw: string | null): boolean {
  const offset = REMINDER_OFFSET_MS[row.kind];
  if (!offset || !row.scheduledFor) return false;
  const expected = row.kind === "reminder_24h"
    ? reminder24hAt(appt.date, appt.startTime, settingsRaw).getTime()
    : appointmentInstant(appt.date, appt.startTime).getTime() - offset;
  const at = row.scheduledFor.getTime();
  if (Math.abs(at - expected) <= 10 * 60_000) return false;
  const clampedToNow = Math.abs(at - row.createdAt.getTime()) < 2 * 60_000 && expected < at;
  return !clampedToNow;
}

/** Appointment statuses that mean "no longer a live appointment". */
const CANCELLED_STATUSES = new Set([
  "cancelled_by_customer",
  "cancelled_by_staff",
  "no_show",
]);

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  // Accept every auth style our cron endpoints use, so this can be wired into an
  // existing external cron service regardless of how its other jobs authenticate:
  //   • ?secret=<CRON_SECRET>            (query string)
  //   • x-cron-secret: <CRON_SECRET>     (custom header)
  //   • Authorization: Bearer <CRON_SECRET>  (what reminders-2h / automations use)
  const secret =
    searchParams.get("secret") ||
    req.headers.get("x-cron-secret") ||
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ||
    "";

  if (!process.env.CRON_SECRET || secret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const now = new Date();

  // Deep-night throttle (00:00–06:00 Israel): only run the real drain every
  // 15 minutes so the DB can auto-suspend between runs and stop billing overnight
  // compute. OTP + booking confirmations are sent IMMEDIATELY at booking time (not
  // through this queue), so they are never delayed by this. Returns BEFORE any DB
  // query, so a skipped minute does not wake the database.
  const { minutes: israelMinutes } = getBusinessNow();
  if (israelMinutes < 6 * 60 && israelMinutes % 15 !== 0) {
    return NextResponse.json({ ok: true, skipped: "night-throttle" });
  }
  if (inQuietHours(israelMinutes)) {
    // Still run the piggybacked scans (they only enqueue / check health), but
    // do not deliver anything until 08:00.
    // Keep the database awake in the evening (21:30–24:00) and early morning
    // (06:00–08:00): barbers open the calendar then, and a suspended Neon
    // compute costs them a 3–5s cold start on the first screen. The piggyback
    // scans only touch the DB every ~10 min, which is longer than the
    // auto-suspend timeout. Deep night (00:00–06:00) is still allowed to sleep.
    if (israelMinutes >= 6 * 60) await prisma.$queryRaw`SELECT 1`.catch(() => {});
    await runPiggybackTasks(now);
    return NextResponse.json({ ok: true, skipped: "quiet-hours" });
  }
  // Shabbat: no outgoing messages at all (owner's rule). Everything queued
  // waits for Sunday 08:00. OTP/booking confirmations bypass this queue.
  if (getDayOfWeekISO(getBusinessNow().date) === 6) {
    await runPiggybackTasks(now);
    return NextResponse.json({ ok: true, skipped: "shabbat" });
  }

  // Run the piggybacked scans (question follow-up, link-nudge, LLM health) here,
  // BEFORE the drip queue's own early returns below. Bug found 2026-07-29: these
  // used to run only at the very bottom of this handler, after several early
  // `return`s (no due messages / nothing claimed / nothing to deliver) — which is
  // the common case on most minute-ticks. That silently starved the "fast ~1h"
  // question follow-up down to whenever a scheduled drip message happened to be
  // due in the same tick, sometimes hours late (real incident: a same-day booking
  // stalled waiting on the customer's name, the follow-up meant to nudge within
  // ~1h only fired 6h later, by which point the slot was gone). Running them here
  // means every non-throttled tick reaches them, and their own internal
  // timestamps (lastQuestionFollowupRun etc.) still cap the real frequency.
  await runPiggybackTasks(now);

  // Pull due scheduled messages, oldest scheduledFor first (FIFO + priority:
  // waitlist enqueues with scheduledFor=now, broadcast staggers into the future,
  // so freed-slot notifications naturally jump ahead of a long broadcast).
  const due = await prisma.messageLog.findMany({
    where: { status: "scheduled", scheduledFor: { lte: now } },
    orderBy: { scheduledFor: "asc" },
    take: SCAN_LIMIT,
    select: {
      id: true,
      businessId: true,
      customerPhone: true,
      body: true,
      kind: true,
      appointmentId: true,
    },
  });

  if (due.length === 0) {
    return NextResponse.json({ ok: true, processed: 0, sent: 0, failed: 0, skipped: 0, throttled: 0 });
  }

  // ── Time gate: find each business's last actual send, exclude any business
  // that sent within MIN_SEND_GAP_MS. This is what makes the throttle immune to
  // bursty external-cron behaviour (the cause of the mass-send incident). ──────
  const businessIds = Array.from(new Set(due.map((d) => d.businessId)));
  const lastSends = await prisma.messageLog.findMany({
    where: { businessId: { in: businessIds }, sentAt: { not: null } },
    orderBy: { sentAt: "desc" },
    distinct: ["businessId"],
    select: { businessId: true, sentAt: true },
  });
  const lastSentByBusiness = new Map(
    lastSends.map((r) => [r.businessId, r.sentAt as Date]),
  );
  // Official WhatsApp has no ban radar: Meta's own limits apply, so no gap.
  const official = new Set((await prisma.business.findMany({ where: { id: { in: businessIds }, messagingProvider: "meta_cloud" }, select: { id: true } })).map(b => b.id));
  const businessAllowed = (id: string) => {
    if (official.has(id)) return true;
    const last = lastSentByBusiness.get(id);
    return !last || now.getTime() - last.getTime() >= MIN_SEND_GAP_MS;
  };

  // Select at most RATE_PER_BUSINESS rows for each business that passed the gate.
  const perBusinessCount = new Map<string, number>();
  let throttled = 0;
  const selected = due.filter((row) => {
    // Waitlist offers wait for 09:00: not even a candidate before then.
    if (waitlistNight(row.kind, israelMinutes)) return false;
    if (!businessAllowed(row.businessId)) { throttled++; return false; }
    const c = perBusinessCount.get(row.businessId) || 0;
    if (c >= (official.has(row.businessId) ? OFFICIAL_RATE_PER_BUSINESS : CANDIDATES_PER_BUSINESS)) { throttled++; return false; }
    perBusinessCount.set(row.businessId, c + 1);
    return true;
  });

  if (selected.length === 0) {
    return NextResponse.json({ ok: true, processed: 0, sent: 0, failed: 0, skipped: 0, throttled });
  }

  // Claim the selected rows so overlapping runs can't double-send: flip
  // "scheduled" → "sending" atomically; only rows we actually claimed proceed.
  const selectedIds = selected.map((r) => r.id);
  const claim = await prisma.messageLog.updateMany({
    where: { id: { in: selectedIds }, status: "scheduled" },
    data: { status: "sending" },
  });

  // If nothing was claimed (another run beat us), exit cleanly.
  if (claim.count === 0) {
    return NextResponse.json({ ok: true, processed: 0, sent: 0, failed: 0, skipped: 0, throttled });
  }

  // Re-fetch the rows we now own (status "sending") to be safe.
  const claimed = await prisma.messageLog.findMany({
    where: { id: { in: selectedIds }, status: "sending" },
    select: {
      id: true,
      businessId: true,
      customerPhone: true,
      body: true,
      kind: true,
      appointmentId: true,
      scheduledFor: true,
      createdAt: true,
      meta: true,
    },
  });

  // ── Re-validate appointment-bound reminders: only send if the appointment is
  // still live. A cancellation between enqueue and send must suppress it. ──────
  const reminderApptIds = Array.from(
    new Set(
      claimed
        .filter((r) => APPOINTMENT_REMINDER_KINDS.has(r.kind) && r.appointmentId)
        .map((r) => r.appointmentId as string),
    ),
  );
  const apptById = new Map<string, { status: string; date: Date; startTime: string; confirmedAt: Date | null; customer: { phone: string } }>();
  if (reminderApptIds.length > 0) {
    const appts = await prisma.appointment.findMany({
      where: { id: { in: reminderApptIds } },
      select: { id: true, status: true, date: true, startTime: true, confirmedAt: true, customer: { select: { phone: true } } },
    });
    for (const a of appts) apptById.set(a.id, a);
  }

  const settingsCache = new Map<string, string | null>();
  const settingsOf = async (businessId: string) => {
    if (!settingsCache.has(businessId)) settingsCache.set(businessId, (await prisma.business.findUnique({ where: { id: businessId }, select: { settings: true } }))?.settings ?? null);
    return settingsCache.get(businessId) ?? null;
  };
  let skipped = 0;
  const staleApptIds: string[] = [];
  const toDeliver: typeof claimed = [];
  for (const row of claimed) {
    if (APPOINTMENT_REMINDER_KINDS.has(row.kind) && row.appointmentId) {
      const appt = apptById.get(row.appointmentId);
      // Missing appointment (deleted) or a cancelled/no-show status → suppress.
      if (!appt || CANCELLED_STATUSES.has(appt.status)) {
        await prisma.messageLog.update({
          where: { id: row.id },
          data: { status: "skipped", error: "appointment_not_active" },
        });
        skipped++;
        continue;
      }
      // Moved since it was enqueued → the text names the old slot. Safety net
      // behind refreshReminders(): drop the row and enqueue a fresh one below.
      // ...or it is someone else's now (a swap or another customer put on it): never to the one who had it.
      if (reminderIsStale(row, appt, await settingsOf(row.businessId)) || phoneKey(row.customerPhone) !== phoneKey(appt.customer.phone)) {
        await prisma.messageLog.delete({ where: { id: row.id } }).catch(() => {});
        staleApptIds.push(row.appointmentId);
        skipped++;
        continue;
      }
      // "In two hours" must be true: a 2h reminder held up past 90 min before the slot is dropped.
      if (row.kind === "reminder_2h" && appointmentInstant(appt.date, appt.startTime).getTime() - now.getTime() < 90 * 60_000) {
        await prisma.messageLog.update({ where: { id: row.id }, data: { status: "skipped", error: "too_late_for_2h" } });
        skipped++;
        continue;
      }
      // Opt-in: the 2h reminder only for whoever didn't answer the 24h one
      // (an answer means he is in the conversation already; "1" stamps confirmedAt).
      if (row.kind === "reminder_2h" && twoHourOnlyIfNoReply(await settingsOf(row.businessId))
          && (appt.confirmedAt || await answered24hReminder(row.businessId, row.appointmentId, appt.customer.phone))) {
        await prisma.messageLog.update({ where: { id: row.id }, data: { status: "skipped", error: "answered_24h_reminder" } });
        skipped++;
        continue;
      }
    }
    // A strict new line offers no waitlist slots (line-policy would skip the
    // message anyway): skipped here, before the cascade hands him the hold.
    if (row.kind === "waitlist_notify" && !official.has(row.businessId) && waStrictLine({ settings: await settingsOf(row.businessId) })) {
      await prisma.messageLog.update({ where: { id: row.id }, data: { status: "skipped", error: "strict_line_blocked" } });
      skipped++;
      continue;
    }
    // Waitlist in turns: this person's turn only starts if the slot is still
    // free — then the hold moves to him; otherwise nobody else is messaged.
    const step = row.kind === "waitlist_notify" ? parseCascadeMeta(row.meta) : null;
    const entry = step ? await prisma.waitlist.findUnique({ where: { id: step.entryId }, select: { id: true, businessId: true, customerId: true, createdAt: true, notifiedAt: true, status: true } }) : null;
    if (step && (!entry || entry.status !== "waiting" || !(await waitlistEntryLive(entry, row.id)))) {
      await prisma.messageLog.update({ where: { id: row.id }, data: { status: "skipped", error: "waitlist_not_waiting" } });
      skipped++;
      continue;
    }
    if (step && toDeliver.some(r => r.businessId === row.businessId) && !official.has(row.businessId)) {
      await release(row.id);
      continue;
    }
    if (step) {
      const ok = await startCascadeTurn(step).catch(() => false);
      if (!ok) {
        await prisma.messageLog.update({ where: { id: row.id }, data: { status: "skipped", error: "slot_taken" } });
        skipped++;
        continue;
      }
    }
    toDeliver.push(row);
  }
  if (staleApptIds.length) await sweepReminders(now, { appointmentIds: staleApptIds, late: true }).catch(() => {});

  if (toDeliver.length === 0) {
    return NextResponse.json({ ok: true, processed: claimed.length, sent: 0, failed: 0, skipped, throttled });
  }

  // Cache businesses (usually one per run).
  const deliverBusinessIds = Array.from(new Set(toDeliver.map((r) => r.businessId)));
  const businesses = await prisma.business.findMany({
    where: { id: { in: deliverBusinessIds } },
    select: {
      id: true,
      messagingProvider: true,
      whatsappNumber: true,
      greenApiInstanceId: true,
      greenApiToken: true, evolutionInstance: true,
    },
  });
  const businessById = new Map(businesses.map((b) => [b.id, b]));

  let sent = 0, failed = 0;
  const sentFrom = new Map<string, number>(); // business → rows that went out (or failed) this run
  for (const row of toDeliver) {
    const limit = official.has(row.businessId) ? OFFICIAL_RATE_PER_BUSINESS : RATE_PER_BUSINESS;
    if ((sentFrom.get(row.businessId) ?? 0) >= limit) { await release(row.id); continue; }
    sentFrom.set(row.businessId, (sentFrom.get(row.businessId) ?? 0) + 1);
    const business = businessById.get(row.businessId);
    if (!business) {
      await prisma.messageLog.update({
        where: { id: row.id },
        data: { status: "failed", error: "business_not_found" },
      });
      failed++;
      continue;
    }
    try {
      const result = await deliverMessageLog(row, business);
      // Automated messages stay out of the chats screen; the agent reads them
      // from the message log (automatedContext, line-policy.ts).
      if (result.deferred) { throttled++; sentFrom.set(row.businessId, (sentFrom.get(row.businessId) ?? 1) - 1); }
      else if (result.ok) sent++; else failed++;
    } catch (err) {
      console.error("[drip-queue] send failed:", err);
      await prisma.messageLog.update({
        where: { id: row.id },
        data: { status: "failed", error: err instanceof Error ? err.message : "send_error" },
      }).catch(() => {});
      failed++;
    }
  }

  return NextResponse.json({ ok: true, processed: claimed.length, sent, failed, skipped, throttled });
}

/** A claimed row this run won't send: back to the queue, untouched. */
async function release(id: string): Promise<void> {
  await prisma.messageLog.updateMany({ where: { id, status: "sending" }, data: { status: "scheduled" } }).catch(() => {});
}

/** Piggyback scans driven by the every-minute drip trigger, so they run without a
 *  dedicated external cron. Each is throttled by its own module-level timestamp,
 *  and none may throw past this function — the drip queue's own delivery (called
 *  separately, higher up in GET) is the critical path and must never be blocked
 *  or delayed by these. Must be called on every non-night-throttled tick,
 *  regardless of whether the drip queue itself has anything due to send. */
/**
 * "Work is due, nothing is moving" detector. If the oldest scheduled row is
 * >30 min overdue during active hours AND no message at all was sent in the
 * last 15 min, the drainer is not running (external cron down, or every send
 * failing). Push the owner of each affected business so someone looks.
 */
async function checkStuckQueue(now: Date): Promise<void> {
  const { minutes, date } = getBusinessNow();
  if (inQuietHours(minutes) || minutes < QUIET_END_MIN + 45) return; // let the morning backlog drain first
  // Shabbat: the drain above holds everything on purpose, so "overdue" rows are
  // expected, not a fault. Without this the owner got 37 pushes in one Shabbat
  // (3.10.2026) — the per-instance dedupe map resets on every cold start.
  if (getDayOfWeekISO(date) === 6) return;
  const overdue = await prisma.messageLog.findMany({
    where: { status: "scheduled", scheduledFor: { lt: new Date(now.getTime() - 30 * 60_000) } },
    select: { businessId: true },
    distinct: ["businessId"],
    take: 20,
  });
  if (!overdue.length) return;
  const recentSend = await prisma.messageLog.findFirst({
    where: { sentAt: { gte: new Date(now.getTime() - 15 * 60_000) } },
    select: { id: true },
  });
  if (recentSend) return;
  for (const { businessId } of overdue) {
    const last = stuckAlertedAt.get(businessId) || 0;
    if (now.getTime() - last < 60 * 60_000) continue;
    stuckAlertedAt.set(businessId, now.getTime());
    await notifyOwnerWeb(businessId, "escalation", {
      title: "תור ההודעות תקוע",
      body: "יש הודעות שהיו אמורות לצאת ולא נשלחו כבר חצי שעה. כדאי לבדוק את החיבור לוואטסאפ ואת ה-cron החיצוני.",
      url: "/admin/settings/whatsapp",
      tag: "stuck-queue",
    });
  }
}

async function runPiggybackTasks(now: Date): Promise<void> {
  const nowMs = now.getTime();

  {
    const { date: ilDate, minutes: ilMin } = getBusinessNow();
    if (ilMin >= 8 * 60 && ilMin < 9 * 60 && lastAgentReviewDate !== ilDate) {
      lastAgentReviewDate = ilDate;
      try {
        const { getCrmText, setCrmText } = await import("@/lib/crm/core");
        if ((await getCrmText("agentReviewLastRun")).text !== ilDate) {
          await setCrmText("agentReviewLastRun", ilDate);
          const { runDailyReview } = await import("@/lib/agent/daily-review");
          await runDailyReview(now);
        }
      } catch (err) { console.error("[drip-queue] daily agent review failed:", err); }
    }
  }

  try { await tickAutomations(now); } catch (err) { console.error("[drip-queue] crm automations failed:", err); }
  // CRM: one small push 10 minutes before each sales call.
  try { await remindUpcomingCalls(now); } catch (err) { console.error("[drip-queue] call reminders failed:", err); }
  if (nowMs - lastCrmTriggerScan >= CRM_TRIGGER_SCAN_EVERY_MS) {
    lastCrmTriggerScan = nowMs;
    try { await scanTimeTriggers(now); } catch (err) { console.error("[drip-queue] crm trigger scan failed:", err); }
  }

  if (nowMs - lastQuestionFollowupRun >= QUESTION_FOLLOWUP_EVERY_MS) {
    lastQuestionFollowupRun = nowMs;
    try {
      await runAgentQuestionFollowup();
    } catch (err) {
      console.error("[drip-queue] question-followup failed:", err);
    }
  }

  if (nowMs - lastLinkNudgeRun >= LINK_NUDGE_EVERY_MS) {
    lastLinkNudgeRun = nowMs;
    try {
      await runLinkNudges();
    } catch (err) {
      console.error("[drip-queue] link-nudge failed:", err);
    }
  }

  if (nowMs - lastLlmHealthCheck >= LLM_HEALTH_EVERY_MS) {
    lastLlmHealthCheck = nowMs;
    try { await checkAndRecordLlmHealth(); } catch (err) { console.error("[drip-queue] llm-health failed:", err); }
  }

  if (nowMs - lastPostVisitRun >= POST_VISIT_EVERY_MS) {
    lastPostVisitRun = nowMs;
    try { await runPostVisitAutomations(); } catch (err) { console.error("[drip-queue] post-visit failed:", err); }
  }

  {
    const { date, minutes } = getBusinessNow();
    if (minutes >= 10 * 60 && minutes < 11 * 60 && lastRhythmRunDate !== date && getDayOfWeekISO(date) !== 6) {
      lastRhythmRunDate = date;
      try {
        const r = await runRhythmNudge(now);
        for (const b of r) console.log(`[rhythm-nudge] ${b.businessId}: scanned ${b.scanned}, planned ${b.planned.length}`, b.skipped);
      } catch (err) { console.error("[drip-queue] rhythm-nudge failed:", err); }
    }
  }

  if (nowMs - lastReminderSweep >= REMINDER_SWEEP_EVERY_MS) {
    lastReminderSweep = nowMs;
    try { await sweepReminders(now); } catch (err) { console.error("[drip-queue] reminder-sweep failed:", err); }
  }

  if (nowMs - lastStuckCheck >= STUCK_CHECK_EVERY_MS) {
    lastStuckCheck = nowMs;
    try { await checkStuckQueue(now); } catch (err) { console.error("[drip-queue] stuck-check failed:", err); }
  }

  if (nowMs - lastDemoSalesAgentRun >= DEMO_SALES_AGENT_EVERY_MS) {
    lastDemoSalesAgentRun = nowMs;
    try {
      await runDemoSalesAgent(now);
      await remindStaleLeads(now).catch(e => console.error("[drip-queue] stale leads", e));
      await remindSignupLinks(now).catch(e => console.error("[drip-queue] signup reminders", e));
      await followUpDemos(now).catch(e => console.error("[drip-queue] demo follow-ups", e));
      await runWaFunnel(now).catch(e => console.error("[drip-queue] whatsapp funnel", e));
    } catch (err) {
      console.error("[drip-queue] demo-sales-agent failed:", err);
    }
  }

  // Calendar-closure sweep: resend to silent customers, escalate to the closing
  // barber, summarize when done. Cheap when no closure is open.
  try { await runClosureSweep(now); } catch (err) { console.error("[drip-queue] closure sweep failed:", err); }

  // Keep the customer agent's 1h prompt cache alive across the gaps between
  // conversations (docs/PLAN-COST.md, stage A). A read every ~50 min beats a
  // cold write on the next customer.
  try {
    const w = await keepAgentCachesWarm(now);
    if (w.pinged.length || w.misses.length) console.log(`[cache-warm] pinged ${w.pinged.length}, misses ${w.misses.length}`);
  } catch (err) { console.error("[drip-queue] cache-warm failed:", err); }
}
