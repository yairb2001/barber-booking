import { prisma } from "@/lib/prisma";
import { checkSlot, writeChecked, SlotRefused } from "@/lib/availability/guard";
import { strictServices } from "@/lib/agent/availability";
import { shapeOf, bookingRecord } from "@/lib/availability/shape";
import { enqueueMessage, sendMessage, applyTemplate, firstName, formatBusinessName, DEFAULT_WAITLIST_NOTIFY_TEMPLATE } from "@/lib/messaging";
import { normalizeIsraeliPhone } from "@/lib/messaging/phone";
import { parseYesNo } from "@/lib/agent/appointment-swap";
import { computeDayAvailability } from "@/lib/agent/availability";
import { pushToStaff, pushToOwner } from "@/lib/native/push";
import { notifyOwnerWeb, notifyStaffWeb } from "@/lib/native/web-push";
import { timeToMinutes, minutesToTime, getBusinessNow } from "@/lib/utils";
import { phoneVariants } from "@/lib/messaging/phone";
import { cascadeSettings, newHoldToken, cascadeSlotLink, startCascadeTurn, type CascadeStep } from "@/lib/waitlist-cascade";

// How long after pinging an implicit-waitlist customer ("a slot opened up,
// interested?") a plain כן/לא reply is still treated as answering THAT
// message, not an unrelated new conversation.
const DECLINE_REPLY_WINDOW_MS = 3 * 60 * 60 * 1000; // 3 hours

// A waitlisted customer stays "waiting" after we notify them of a freed slot —
// the slot might not have suited them and they may want a LATER one. To avoid
// spamming them when several appointments are cancelled in quick succession, we
// don't re-notify the same entry within this window.
const RENOTIFY_THROTTLE_MS = 20 * 60 * 1000; // 20 minutes

/** sendMessage/enqueueMessage only deliver over WhatsApp + log to
 *  MessageLog — they never touch ConversationMessage, so the booking agent
 *  (which builds its context from ConversationMessage, not MessageLog) has no
 *  idea these went out. Found 2026-08-14 (Yair, re-engagement cron) and it
 *  turned out every message in this file had the same blind spot — a
 *  customer replying "כן" to a waitlist ping looked like it came from
 *  nowhere. Same find-or-create + log pattern as notifyRequester in
 *  appointment-swap.ts. Best-effort: never let a logging failure block the
 *  actual WhatsApp send. */
export async function logToConversationHistory(businessId: string, phone: string, body: string): Promise<void> {
  try {
    let conversation = await prisma.conversation.findFirst({
      where: { businessId, phone, agentType: { not: "owner" } },
      orderBy: { createdAt: "desc" },
    });
    if (!conversation) {
      conversation = await prisma.conversation.create({
        data: { businessId, phone, agentType: "customer", status: "active" },
      });
    }
    await prisma.conversationMessage.create({
      data: { conversationId: conversation.id, role: "assistant", content: body },
    });
    await prisma.conversation.update({
      where: { id: conversation.id },
      data: { lastMessageAt: new Date() },
    });
  } catch (err) {
    console.error("[waitlist-notify] failed to log to conversation history", err);
  }
}

// ── Is he still waiting? (DOMINANT complaint, 1.12.2026) ─────────────────────
// A customer booked another day, answered "already have one" twice, and still
// got four "a slot opened" messages that day. Before any waitlist message:
//   • booked any appointment since joining the list → the entry is done (expired);
//   • wrote to us after our last waitlist message without booking → done too
//     (taking the slot is a booking, so anything else means "no thanks");
//   • already had a waitlist message today → not again today.

/** Expire the entry when he no longer waits; false also when he already heard from the list today. */
export async function waitlistEntryLive(entry: { id: string; businessId: string; customerId: string; createdAt: Date; notifiedAt: Date | null }): Promise<boolean> {
  const customer = await prisma.customer.findUnique({ where: { id: entry.customerId }, select: { phone: true } });
  const phones = customer ? phoneVariants(customer.phone) : [];
  const [bookedSince, wroteAfter] = await Promise.all([
    prisma.appointment.findFirst({ where: { businessId: entry.businessId, customerId: entry.customerId, createdAt: { gt: entry.createdAt }, status: { in: ["pending", "confirmed"] } }, select: { id: true } }),
    entry.notifiedAt && phones.length
      ? prisma.conversationMessage.findFirst({ where: { role: "user", createdAt: { gt: entry.notifiedAt }, conversation: { businessId: entry.businessId, phone: { in: phones } } }, select: { id: true } })
      : null,
  ]);
  if (bookedSince || wroteAfter) {
    await prisma.waitlist.updateMany({ where: { id: entry.id, status: "waiting" }, data: { status: "expired" } });
    return false;
  }
  if (!phones.length) return true;
  const dayStart = new Date(`${getBusinessNow().date}T00:00:00+02:00`); // Israel midnight (winter; a summer hour early is harmless)
  const today = await prisma.messageLog.findFirst({
    where: { businessId: entry.businessId, customerPhone: { in: phones }, kind: "waitlist_notify", createdAt: { gte: dayStart }, status: { notIn: ["failed", "skipped"] } },
    select: { id: true },
  });
  return !today;
}

/** Waiting rows for a day that has passed (every business). */
export async function expirePastWaitlist(): Promise<number> {
  const today = new Date(getBusinessNow().date + "T00:00:00.000Z");
  const r = await prisma.waitlist.updateMany({ where: { status: "waiting", date: { lt: today } }, data: { status: "expired" } });
  return r.count;
}

// ── Time preference helpers ───────────────────────────────────────────────────

const TIME_PREF_RANGES: Record<string, [number, number]> = {
  morning:   [8, 12],   // 08:00–12:00
  afternoon: [12, 16],  // 12:00–16:00
  evening:   [16, 21],  // 16:00–21:00
  any:       [0, 24],
};

const TIME_PREF_LABELS: Record<string, string> = {
  morning:   "בבוקר",
  afternoon: "בצהריים",
  evening:   "בערב",
  any:       "",
};

/**
 * Returns true when the appointment startTime ("HH:MM") falls inside the
 * customer's preferred time window.
 */
export function matchesTimePreference(startTime: string, pref: string): boolean {
  const hour = parseInt(startTime.split(":")[0], 10);
  const [start, end] = TIME_PREF_RANGES[pref] ?? TIME_PREF_RANGES.any;
  return hour >= start && hour < end;
}

/** He named an hour ("יש ב-18:30?") — only ping him for slots near it. */
export const PREFERRED_TIME_TOLERANCE_MIN = 90; // owner, 14.10.2026: "סביב השעה וחצי"
export function matchesEntryTime(startTime: string, entry: { preferredTimeOfDay: string | null; preferredTime: string | null }): boolean {
  if (entry.preferredTime) {
    const mins = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
    return Math.abs(mins(startTime) - mins(entry.preferredTime)) <= PREFERRED_TIME_TOLERANCE_MIN;
  }
  return matchesTimePreference(startTime, entry.preferredTimeOfDay || "any");
}

// ── Notification triggers ─────────────────────────────────────────────────────

/**
 * Called when an appointment is cancelled.
 * Notifies waitlist members whose time preference matches the cancelled slot.
 */
export async function notifyWaitlistForCancellation(opts: {
  businessId: string;
  staffId: string;
  date: Date;
  startTime: string; // "HH:MM" of the cancelled appointment
}) {
  await triggerWaitlist({
    ...opts,
    triggerType: "cancellation",
  });
}

/**
 * Called when a previously-closed day is reopened by the admin.
 * Notifies ALL waitlist members for that day (regardless of time preference).
 */
export async function notifyWaitlistForDayOpen(opts: {
  businessId: string;
  staffId: string;
  date: Date;
}) {
  await triggerWaitlist({
    ...opts,
    triggerType: "day_open",
  });
}

// ── Internal ──────────────────────────────────────────────────────────────────

async function triggerWaitlist(opts: {
  businessId: string;
  staffId: string;
  date: Date;
  triggerType: "cancellation" | "day_open";
  startTime?: string;
}) {
  const { businessId, staffId, date, triggerType, startTime } = opts;

  // NOTE: waitlist notifications are NOT gated behind the "reminders" feature.
  // A freed-up slot is time-sensitive and a core part of the waitlist promise.
  // sendMessage() already no-ops gracefully when no provider is configured.
  const business = await prisma.business.findUnique({ where: { id: businessId } });
  if (!business) return;

  // Match the whole day as a RANGE, not an exact timestamp. Waitlist rows are
  // stored at UTC midnight, but an appointment's `date` can carry a time-of-day
  // (legacy rows) or drift by timezone — an exact-equality match would silently
  // miss the waiting customers and no one would be notified.
  const dayStart = new Date(date);
  dayStart.setUTCHours(0, 0, 0, 0);
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);

  // Find all "waiting" entries for this date that match either this specific
  // staff member OR an "any barber" registration (staffId === null). We also
  // skip anyone we already pinged within the throttle window, so a burst of
  // cancellations doesn't fire several messages at the same person — they stay
  // "waiting" and will be eligible again once the window passes.
  const throttleSince = new Date(Date.now() - RENOTIFY_THROTTLE_MS);
  const entries = await prisma.waitlist.findMany({
    where: {
      businessId,
      date: { gte: dayStart, lt: dayEnd },
      status: "waiting",
      AND: [
        { OR: [{ staffId }, { staffId: null }] },
        { OR: [{ notifiedAt: null }, { notifiedAt: { lt: throttleSince } }] },
      ],
    },
    include: {
      customer: true,
      service: true,
      staff: true,
    },
  });

  if (entries.length === 0) return;

  // A cancellation frees ONE slot and is time-sensitive, so we SEND those
  // immediately (and await them) rather than dropping them into the drip-queue
  // — the queue is drained by a separate every-minute cron, so a queued
  // freed-slot message would be delayed (or never sent if that cron is idle).
  // Day-reopen can match many people at once, so it stays on the safe queue.
  const immediate = triggerType === "cancellation";
  const tasks: Promise<unknown>[] = [];

  // ── Auto-book mode (Business.settings.waitlistMode === "auto") ─────────────
  // On a cancellation, the first matching explicit entry gets the freed slot
  // right away instead of a "hurry and book" message. The customer is told
  // they can cancel if it doesn't suit them (which frees the slot again and
  // re-runs this for the next person). Falls back to notify mode when the
  // slot can't be created (conflict, missing data).
  let waitlistMode: "notify" | "auto" = "notify";
  try { waitlistMode = JSON.parse(business.settings || "{}").waitlistMode === "auto" ? "auto" : "notify"; } catch { /* default */ }
  if (waitlistMode === "auto" && triggerType === "cancellation" && startTime) {
    const candidates = entries
      .filter(e => e.source === "explicit" && matchesTimePreference(startTime, e.preferredTimeOfDay || "any") && e.customer.phone)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    for (const entry of candidates) {
      const booked = await autoBookWaitlistEntry(business, entry, staffId, dayStart, startTime).catch(err => { console.error("[waitlist auto-book]", err); return false; });
      if (booked) return; // slot taken — nobody else to notify
    }
    // Nobody could be auto-booked → fall through to normal notifications.
  }

  // For cancellations: the freed slot may no longer actually be bookable — the
  // owner can shorten a day's hours (per-day StaffScheduleOverride) AFTER an
  // appointment inside the now-closed window was booked. If that appointment
  // is then cancelled, the slot it frees is outside the current schedule, so
  // pinging the waitlist would send people a slot they can't actually take.
  // computeDayAvailability is the same source of truth the booking agent uses
  // (schedule + overrides + existing bookings), so re-check against it here.
  // Cached per serviceId since staffId/date are fixed for this whole call but
  // different waitlist entries can be waiting for different services.
  const dateIso = dayStart.toISOString().slice(0, 10);
  // Stage B: checked by the freed time itself, not by membership in the day's
  // generated list — a cancelled 10:00 between a 9:00–9:40 booking and the rest
  // of the day sits off that list's grid (9:40, 10:10…) and was never offered.
  const openByService = new Map<string, Promise<boolean>>();
  const isSlotStillOpen = async (serviceId: string): Promise<boolean> => {
    let pending = openByService.get(serviceId);
    if (!pending) {
      pending = (async () => {
        const [ss, svc, biz] = await Promise.all([
          prisma.staffService.findUnique({ where: { staffId_serviceId: { staffId, serviceId } }, select: { customDuration: true } }),
          prisma.service.findUnique({ where: { id: serviceId }, select: { durationMinutes: true, segments: true, bufferAfterMin: true } }),
          prisma.business.findUnique({ where: { id: businessId }, select: { businessType: true } }),
        ]);
        if (!svc) return false;
        if (!ss && strictServices(biz?.businessType)) return false; // she doesn't do this treatment
        const v = await checkSlot(prisma, { staffId, dateISO: dateIso, startTime: startTime!, shape: shapeOf(svc, ss?.customDuration ?? svc.durationMinutes), customer: {} });
        return v.ok;
      })();
      openByService.set(serviceId, pending);
    }
    return pending;
  };

  // "In turns" (settings.waitlistCascade): one person at a time in sign-up
  // order, N minutes apart, each with a link to this exact slot held for him.
  const cascade = cascadeSettings(business.settings);
  // Freed hours (a break removed, hours extended, a day reopened) go in turns
  // too (owner, 14.10.2026 — they used to go to everyone at once): each person,
  // in order, is offered the free slot that best fits what he asked for.
  const isDayOpen = triggerType === "day_open";
  const useCascade = cascade.enabled && ((triggerType === "cancellation" && !!startTime) || isDayOpen);
  const turns: { entry: (typeof entries)[number]; existingAppointment?: string }[] = [];

  for (const entry of entries) {
    const pref = entry.preferredTimeOfDay || "any";
    if (!(await waitlistEntryLive(entry))) continue;

    // For cancellations: only notify if the cancelled slot matches their preference
    if (triggerType === "cancellation" && startTime) {
      if (!matchesEntryTime(startTime, entry)) continue;
      if (!(await isSlotStillOpen(entry.service.id))) continue;
    }

    // Agent-registered interest: does he already hold an appointment? Then the
    // freed slot is a SWAP offer ("רוצה שאחליף?"), never a second booking.
    let existingAppointment: string | undefined;
    if (entry.source === "declined_offer") {
      // Silent list rules (owner, 14.10.2026): only ≥1h ahead, and not if he
      // already booked himself within ±90 min of what he wanted on that day.
      if (startTime && new Date(`${dateIso}T${startTime}:00+03:00`).getTime() - Date.now() < 60 * 60_000) continue;
      const sameDay = await prisma.appointment.findMany({
        where: { businessId, customerId: (entry as { customerId?: string }).customerId, date: dayStart, status: { in: ["pending", "confirmed"] } },
        select: { startTime: true },
      }).catch(() => [] as { startTime: string }[]);
      const wantedMin = entry.preferredTime ? timeToMinutes(entry.preferredTime) : null;
      if (sameDay.some(a => wantedMin === null || Math.abs(timeToMinutes(a.startTime) - wantedMin) <= PREFERRED_TIME_TOLERANCE_MIN)) continue;
      const upcoming = await prisma.appointment.findFirst({
        where: { businessId, customerId: (entry as { customerId?: string }).customerId, status: { in: ["pending", "confirmed"] }, date: { gte: new Date(new Date().toISOString().slice(0, 10) + "T00:00:00.000Z") } },
        orderBy: [{ date: "asc" }, { startTime: "asc" }],
        select: { date: true, startTime: true },
      }).catch(() => null);
      if (upcoming) existingAppointment = `${upcoming.date.toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "numeric" })} ב-${upcoming.startTime}`;
    }

    if (useCascade) { turns.push({ entry, existingAppointment }); continue; }

    tasks.push(
      sendWaitlistEntryNotification(
        business.name,
        entry,
        triggerType,
        business.slug,
        business.waitlistNotifyTemplate,
        { freedTime: triggerType === "cancellation" ? startTime : undefined, immediate, existingAppointment },
      ),
    );
  }

  if (useCascade && turns.length) {
    // Regular waitlist first (sign-up order, one every N min); the silent list
    // only after everyone there had a turn + 30 min (owner, 14.10.2026), again
    // one at a time so two people never chase the same slot.
    const byAge = (a: (typeof turns)[number], b: (typeof turns)[number]) => a.entry.createdAt.getTime() - b.entry.createdAt.getTime();
    let pool: ((typeof turns)[number] & { slot: string })[];
    if (isDayOpen) {
      // Pick each person's slot now, in order: closest to the hour he wanted
      // (earliest if he named none), a different slot per person when possible.
      const ordered0 = [...turns.filter(t => t.entry.source !== "declined_offer").sort(byAge), ...turns.filter(t => t.entry.source === "declined_offer").sort(byAge)];
      const freeBySvc = new Map<string, string[]>();
      const taken = new Set<string>();
      pool = [];
      for (const t of ordered0) {
        let free = freeBySvc.get(t.entry.service.id);
        if (!free) {
          free = (await computeDayAvailability(businessId, dateIso, staffId, t.entry.service.id).catch(() => [])).find(a => a.staffId === staffId)?.slots ?? [];
          freeBySvc.set(t.entry.service.id, free);
        }
        const fits = free.filter(x => matchesEntryTime(x, t.entry));
        if (!fits.length) continue;
        const want = t.entry.preferredTime ? timeToMinutes(t.entry.preferredTime) : null;
        const ranked = want === null ? fits : [...fits].sort((a, b) => Math.abs(timeToMinutes(a) - want) - Math.abs(timeToMinutes(b) - want));
        const slot = ranked.find(x => !taken.has(x)) ?? ranked[0];
        taken.add(slot);
        pool.push({ ...t, slot });
      }
    } else {
      pool = turns.map(t => ({ ...t, slot: startTime! }));
    }
    const explicitTurns = pool.filter(t => t.entry.source !== "declined_offer").sort(byAge);
    const silentTurns = pool.filter(t => t.entry.source === "declined_offer").sort(byAge);
    const silentStart = explicitTurns.length ? explicitTurns.length * cascade.minutes + 30 : 0;
    const ordered = [
      ...explicitTurns.map((t, k) => ({ ...t, at: k * cascade.minutes, silent: false })),
      ...silentTurns.map((t, j) => ({ ...t, at: silentStart + j * cascade.minutes, silent: true })),
    ];
    const cascadeId = newHoldToken();
    const now = Date.now();
    for (let i = 0; i < ordered.length; i++) {
      const { entry, existingAppointment, at, silent, slot } = ordered[i];
      const step: CascadeStep = {
        cascadeId, entryId: entry.id, businessId, staffId, date: dateIso, startTime: slot,
        serviceId: entry.service.id, customerId: (entry as { customerId?: string }).customerId ?? null,
        holdToken: newHoldToken(), minutes: cascade.minutes, ...(silent ? { minLeadMin: 60 } : {}),
      };
      const common = {
        freedTime: slot, existingAppointment,
        slotLink: cascadeSlotLink(business.slug, step),
      };
      if (at === 0) {
        // First in line: his turn starts now (hold + immediate send).
        if (!(await startCascadeTurn(step).catch(() => false))) { if (isDayOpen) continue; break; }
        // A freed-hours turn is a specific slot now → worded like a cancellation.
        tasks.push(sendWaitlistEntryNotification(business.name, entry, "cancellation", business.slug, business.waitlistNotifyTemplate, { ...common, immediate: true }));
      } else {
        // Later turns wait in the drip queue; the queue re-checks the slot and
        // moves the hold to this person right before sending (see drip-queue).
        tasks.push(sendWaitlistEntryNotification(business.name, entry, "cancellation", business.slug, business.waitlistNotifyTemplate, {
          ...common, immediate: false, scheduledFor: new Date(now + at * 60_000), meta: { wl: step },
        }));
      }
    }
  }

  // Await so immediate sends actually complete before the (serverless) caller
  // is frozen. Enqueue-only sends resolve instantly, so this is cheap.
  await Promise.allSettled(tasks);
}

/**
 * Create the appointment for one waitlist entry in the freed slot. Returns
 * false (and changes nothing) when the slot no longer fits.
 */
async function autoBookWaitlistEntry(
  business: { id: string; name: string; slug: string | null; address: string | null },
  entry: WaitlistEntryForNotify & { customerId: string; serviceId: string },
  staffId: string,
  dayStart: Date,
  startTime: string,
): Promise<boolean> {
  const ss = await prisma.staffService.findFirst({ where: { staffId, serviceId: entry.serviceId }, select: { customDuration: true, customPrice: true } });
  const svc = await prisma.service.findUnique({ where: { id: entry.serviceId }, select: { durationMinutes: true, price: true, name: true, segments: true, bufferAfterMin: true } });
  if (!svc) return false;
  const duration = ss?.customDuration ?? svc.durationMinutes;
  const price = ss?.customPrice ?? svc.price;
  const startMin = timeToMinutes(startTime);
  const endTime = minutesToTime(startMin + duration);
  const shape = shapeOf(svc, duration);

  // The freed slot must still be open for the WHOLE treatment — checked under
  // the staff-day lock (stage B), by its busy parts, with the customer's rules.
  const dateIso = dayStart.toISOString().slice(0, 10);
  let appt;
  try {
    appt = await writeChecked([{ staffId, dateISO: dateIso, startTime, shape, holds: { exemptCustomerId: entry.customerId }, customer: {}, room: { businessId: business.id, serviceId: entry.serviceId } }], (tx, rooms) => tx.appointment.create({
      data: {
        businessId: business.id, customerId: entry.customerId, staffId, serviceId: entry.serviceId,
        date: dayStart, startTime, endTime, status: "confirmed", price, source: "waitlist",
        ...bookingRecord(shape),
        roomId: rooms[0],
      },
      include: { staff: { select: { name: true } } },
    }));
  } catch (e) {
    if (e instanceof SlotRefused) return false;
    throw e;
  }
  await prisma.waitlist.update({ where: { id: entry.id }, data: { status: "booked", notifiedAt: new Date() } });

  const dateLabel = dayStart.toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "long" });
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL || "https://barber-booking-indol.vercel.app";
  const body =
    `היי ${firstName(entry.customer.name)}, התפנה מקום ותפסנו אותו בשבילך 🎉\n` +
    `📅 ${dateLabel}\n🕒 ${startTime}\n💈 ${svc.name} אצל ${appt.staff.name}${business.address ? `\n📍 ${business.address}` : ""}\n\n` +
    `אם זה לא מתאים לך — אפשר לבטל כאן והמקום יעבור לבא בתור:\n${baseUrl}/book/my-appointments`;
  void logToConversationHistory(business.id, entry.customer.phone, body);
  await sendMessage({ businessId: business.id, appointmentId: appt.id, customerPhone: entry.customer.phone, kind: "waitlist_notify", body }).catch(console.error);

  const title = "תור נתפס מרשימת ההמתנה ✅";
  const pushBody = `${entry.customer.name} · ${dateLabel} בשעה ${startTime}`;
  pushToStaff(staffId, { title, body: pushBody, data: { type: "appointment_created", appointmentId: appt.id } }).catch(() => {});
  pushToOwner(business.id, { title, body: pushBody, data: { type: "appointment_created", appointmentId: appt.id } }, staffId).catch(() => {});
  notifyOwnerWeb(business.id, "appointment", { title, body: pushBody, url: "/admin", tag: `wl-${appt.id}` }, staffId).catch(() => {});
  notifyStaffWeb(staffId, "appointment", { title, body: pushBody, url: "/admin", tag: `wl-${appt.id}` }).catch(() => {});
  return true;
}

/** A waitlist row joined with the relations the message template needs. */
export type WaitlistEntryForNotify = {
  id: string;
  businessId: string;
  date: Date;
  preferredTimeOfDay: string | null;
  /** Exact hour he asked about, when he named one. */
  preferredTime?: string | null;
  customer: { name: string; phone: string };
  service: { name: string };
  staff: { name: string } | null;
  /** "explicit" (default) uses the owner's editable template. "declined_offer"
   *  (silently noted after the agent said there was no room — see
   *  noteImplicitWaitlistInterest in customer-agent.ts) always gets the
   *  casual hardcoded message below instead, regardless of the owner's
   *  template — these customers never signed up, so a formal "great news, you
   *  registered!" tone would be confusing. */
  source?: string;
};

/**
 * Sends/enqueues ONE waitlist member a "slot freed up" message and stamps
 * notifiedAt. The entry STAYS "waiting" — the slot may not have suited them, so
 * they remain on the list and eligible for the next opening (throttled by
 * RENOTIFY_THROTTLE_MS so a burst of cancellations doesn't spam them).
 * BAN-SAFETY for bulk (day_open) sends: we don't send immediately — a reopened
 * day can match many waiting customers at once, which would blast the WhatsApp
 * number. Instead we enqueue with scheduledFor=now (high priority over staggered
 * broadcasts) and let the drip-queue cron (`/api/cron/drip-queue`) send ~1/min.
 * Fire-and-forget (does not block the caller). Reused by both the live triggers
 * above and the daily booking-horizon cron.
 */
export function sendWaitlistEntryNotification(
  businessName: string,
  entry: WaitlistEntryForNotify,
  triggerType: "cancellation" | "day_open",
  slug?: string | null,
  customTemplate?: string | null,
  opts?: {
    /** Exact "HH:MM" of the freed slot (cancellations) → shown in the message. */
    freedTime?: string;
    /** true → send right now; false/undefined → enqueue for the drip-queue. */
    immediate?: boolean;
    /** "מחר ב-14:00" — he already has one, so offer a swap instead of a second booking. */
    existingAppointment?: string;
    /** Waitlist in turns: link straight to the slot, and how long it's held for him. */
    slotLink?: string;
    /** Queued turn: when to send, and the step the drip queue acts on. */
    scheduledFor?: Date;
    meta?: Record<string, unknown>;
  },
) {
  const { freedTime, immediate } = opts ?? {};
  const pref = entry.preferredTimeOfDay || "any";
  const prefLabel = TIME_PREF_LABELS[pref] ?? "";
  const staffName = entry.staff?.name ?? "";
  const dateLabel = entry.date.toLocaleDateString("he-IL", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });

  // Direct booking link for this business so the customer can grab the slot in
  // one tap (the message previously said "hurry to book" with no link).
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL || "https://barber-booking-indol.vercel.app";
  const bookingLink = opts?.slotLink || `${baseUrl}${slug ? `/${slug}` : ""}/book`;

  // The opening phrase. For a cancellation we now know the EXACT freed time, so
  // say it ("תור פנוי בשעה 14:30") instead of the vague window ("תור פנוי בבוקר").
  // Day-reopen has no single time, so it keeps the window label.
  const timeLabel = freedTime ? `בשעה ${freedTime}` : prefLabel;
  const slotLabel = `${triggerType === "day_open" ? "יום נפתח" : "תור פנוי"}${timeLabel ? ` ${timeLabel}` : ""}`;

  // Implicit entries (customer never actually asked to be waitlisted — see
  // noteImplicitWaitlistInterest) always get this casual message, ignoring the
  // owner's formal template entirely — "you registered, great news!" would be
  // confusing for someone who never signed up for anything.
  let body: string;
  if (entry.source === "declined_offer") {
    const staffLine = staffName ? ` אצל ${staffName}` : "";
    const openLabel = triggerType === "day_open" ? "התפנה יום" : `התפנה תור${timeLabel ? ` ${timeLabel}` : ""}`;
    // He settled for another time and already holds an appointment → this is a
    // swap offer, not a second booking. Written in code (never by the model) so
    // the wording can't drift, and only for entries the agent registered.
    body = opts?.existingAppointment
      ? `היי ${firstName(entry.customer.name)}, שאלת על ${dateLabel}${staffLine} ולא היה מקום אז — ${openLabel}. ` +
        `יש לך תור ${opts.existingAppointment} — רוצה שאחליף לזה?`
      : `היי ${firstName(entry.customer.name)}, שאלת אצלנו על ${entry.service.name}${staffLine} ב${dateLabel} ולא היה מקום — ` +
        `${openLabel}. רוצה שאתפוס לך?`;
  } else {
    // Render the owner's editable template (or the built-in default).
    body = applyTemplate(customTemplate || DEFAULT_WAITLIST_NOTIFY_TEMPLATE, {
      name:         firstName(entry.customer.name),
      business:     formatBusinessName(businessName),
      slot:         slotLabel,
      time:         freedTime ?? "",
      date:         dateLabel,
      staff_line:   staffName ? `💈 אצל ${staffName}\n` : "",
      service:      entry.service.name,
      booking_link: bookingLink,
    });
  }

  // Always guarantee a booking link. If the owner edited the template and
  // removed the link, append it so the customer can still tap through and grab
  // the slot — a waitlist message without a booking link is useless.
  if (bookingLink && !body.includes(bookingLink) && !opts?.existingAppointment) {
    body = `${body.trimEnd()}\n\n👇 קביעת תור:\n${bookingLink}`;
  }

  // Stamp notifiedAt (used to throttle repeat pings) but KEEP the entry
  // "waiting": the freed slot may not have suited them, so they stay on the
  // waitlist and remain eligible for the next slot that opens up.
  const markNotified = () =>
    prisma.waitlist.update({
      where: { id: entry.id },
      data: { notifiedAt: new Date() },
    }).catch(console.error);

  // A queued turn may never go out (slot taken first) — the drip queue writes
  // it into the chat history at the moment it's actually sent.
  if (!opts?.meta) void logToConversationHistory(entry.businessId, entry.customer.phone, body);

  if (immediate) {
    // Time-sensitive freed slot → send now (awaited by the caller).
    return sendMessage({
      businessId: entry.businessId,
      customerPhone: entry.customer.phone,
      kind: "waitlist_notify",
      body,
    })
      .then(markNotified)
      .catch(console.error);
  }

  return enqueueMessage({
    businessId: entry.businessId,
    customerPhone: entry.customer.phone,
    kind: "waitlist_notify",
    body,
    scheduledFor: opts?.scheduledFor ?? new Date(), // due now → drip cron sends it ahead of staggered broadcasts
    meta: opts?.meta ?? null,
  })
    .then(markNotified)
    .catch(console.error);
}

// ─────────────────────────────────────────────────────────────────────────────
// Webhook: a customer replied after being pinged about a freed slot on their
// IMPLICIT waitlist entry (source="declined_offer" — see
// noteImplicitWaitlistInterest in customer-agent.ts). Called from the webhook
// route BEFORE the general booking agent, same pattern as
// handleStaffApprovalReply/handleCandidateReply.
//
// Only "לא" is intercepted here — Yair, 2026-08-14: a flat "no" shouldn't
// silently drop them, ask once more whether they want to keep hearing about
// OTHER openings before removing them. A "כן" (or anything else) is left to
// fall through to the normal agent, which already has the booking link and
// full conversation context to just help them book.
//
// Explicit (source="explicit") entries are untouched by this — they're a
// separate, already-established flow the owner didn't ask to change here.
// ─────────────────────────────────────────────────────────────────────────────

export async function handleWaitlistDeclineReply(
  businessId: string,
  fromPhone: string,
  text: string,
): Promise<boolean> {
  const phone = normalizeIsraeliPhone(fromPhone);
  const local = phone.replace(/^972/, "0");
  const customer = await prisma.customer.findFirst({
    where: { businessId, OR: [{ phone }, { phone: local }] },
    select: { id: true },
  });
  if (!customer) return false;

  // Case 1: they already said "לא" once and we asked the follow-up — this
  // message is the answer to THAT question.
  const awaiting = await prisma.waitlist.findFirst({
    where: { businessId, customerId: customer.id, source: "declined_offer", status: "awaiting_declined_confirm" },
    orderBy: { notifiedAt: "desc" },
  });
  if (awaiting) {
    const ans = parseYesNo(text);
    if (ans === "unclear") {
      const clarify = `לא הבנתי — רוצה שאעדכן אותך אם יתפנה משהו אחר? ענה כן או לא בבקשה.`;
      void logToConversationHistory(businessId, phone, clarify);
      await sendMessage({ businessId, customerPhone: phone, kind: "waitlist_notify", body: clarify }).catch(() => {});
      return true;
    }
    await prisma.waitlist.update({
      where: { id: awaiting.id },
      data: { status: ans === "yes" ? "waiting" : "expired" },
    });
    const ack = ans === "yes" ? `מעולה, אעדכן אותך אם יתפנה משהו 🙏` : `סבבה, הבנתי 🙏`;
    void logToConversationHistory(businessId, phone, ack);
    await sendMessage({ businessId, customerPhone: phone, kind: "waitlist_notify", body: ack }).catch(() => {});
    return true;
  }

  // Case 2: a plain "לא" shortly after we pinged them about a freed slot —
  // treat it as declining THAT slot, and ask if they still want future ones.
  const recentlyNotified = await prisma.waitlist.findFirst({
    where: {
      businessId,
      customerId: customer.id,
      source: "declined_offer",
      status: "waiting",
      notifiedAt: { gte: new Date(Date.now() - DECLINE_REPLY_WINDOW_MS) },
    },
    orderBy: { notifiedAt: "desc" },
  });
  if (!recentlyNotified) return false;
  if (parseYesNo(text) !== "no") return false; // "כן"/unclear → let the normal agent handle it

  await prisma.waitlist.update({
    where: { id: recentlyNotified.id },
    data: { status: "awaiting_declined_confirm" },
  });
  const followup = `בסדר גמור. רוצה בכל זאת שאעדכן אותך אם יתפנה משהו אחר?`;
  void logToConversationHistory(businessId, phone, followup);
  await sendMessage({ businessId, customerPhone: phone, kind: "waitlist_notify", body: followup }).catch(() => {});
  return true;
}
