import { NextRequest, NextResponse } from "next/server";
import { writeChecked, SlotRefused, isSlotTaken } from "@/lib/availability/guard";
import { shapeOf, bookingRecord, bookedBusy } from "@/lib/availability/shape";
import { staffBlocks } from "@/lib/availability/engine";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getRequestSession, getEffectivePermissions, getSessionBusiness } from "@/lib/session";
import { sendMessage, confirmationText, hasFeature, applyTemplate, firstName, cancelLine, formatBusinessName, DEFAULT_WALK_IN_TEMPLATE, DEFAULT_FIRST_BOOKING_TEMPLATE, mirrorToConversation } from "@/lib/messaging";
import { confirmationsEnabled, withConfirmAsk, CONFIRM_ASK_LINE } from "@/lib/confirmations";
import { reminderWillAsk } from "@/lib/day-before-reminder";
import { customerManageLink } from "@/lib/customer-link";
import { timeToMinutes, appointmentInstant } from "@/lib/utils";
import { normalizeIsraeliPhone } from "@/lib/messaging/phone";
import { isUnofficialLine } from "@/lib/messaging/line";
import { withStaffBookedAsk, oneAsk } from "@/lib/messaging/line-policy";

export async function GET(req: NextRequest) {
  const t0 = Date.now(); const marks: string[] = []; const mark = (l: string) => marks.push(`${l};dur=${Date.now() - t0}`);
  const session = getRequestSession(req);
  // Tenant isolation: every admin read MUST be bound to the logged-in business.
  // Without this, findMany() below returns appointments from ALL businesses.
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const date = searchParams.get("date");
  const staffIdParam = searchParams.get("staffId");

  const from = searchParams.get("from");
  const to   = searchParams.get("to");

  const where: Record<string, unknown> = { businessId: session.businessId };
  if (from && to) {
    // Date range query — used by dashboard for monthly views
    where.date = {
      gte: new Date(from + "T00:00:00.000Z"),
      lte: new Date(to   + "T23:59:59.999Z"),
    };
  } else if (date) {
    // Single-day query — used by the calendar
    const start = new Date(date + "T00:00:00.000Z");
    const end   = new Date(date + "T23:59:59.999Z");
    where.date = { gte: start, lte: end };
  }

  // Permission enforcement: a barber WITHOUT "view all calendars" is locked to
  // their own column — they can never read other barbers' appointments, even if
  // a staffId param for someone else is supplied. Owners and permitted barbers
  // may filter freely by staffId.
  const perms = await getEffectivePermissions(req);
  mark("perms");
  if (!perms.isOwner && !perms.canViewAllCalendars && perms.staffId) {
    where.staffId = perms.staffId;
  } else if (staffIdParam) {
    where.staffId = staffIdParam;
  }

  // Hidden appointments are dropped from the calendar grid for EVERY barber
  // (?includeHidden=1 brings them back for the 👁 review mode). Nothing else
  // filters on hiddenAt — revenue, stats, rhythm, history and availability all
  // keep counting these appointments exactly as before.
  const includeHidden = searchParams.get("includeHidden") === "1";
  if (!includeHidden) where.hiddenAt = null;

  // Narrow relations: the calendar reads a handful of fields, and full rows
  // (staff.settings, staff.passwordHash, customer.notes…) made a week ~470KB.
  const appointments = await prisma.appointment.findMany({
    where,
    include: {
      customer: { select: { id: true, name: true, phone: true, referralSource: true, notificationPrefs: true, knownBefore: true } },
      staff: { select: { id: true, name: true } },
      service: { select: { id: true, name: true, durationMinutes: true, price: true } },
      room: { select: { name: true } }, // rooms (16.10.2026): shown on the booking
    },
    orderBy: [{ date: "asc" }, { startTime: "asc" }],
  });
  mark("list");

  // Flag customers who have no-showed ("הבריז") before, so the calendar can warn
  // the barber. One extra grouped query over the customers already in this
  // result. A restricted barber only counts their OWN no-shows.
  const customerIds = Array.from(new Set(appointments.map(a => a.customerId)));
  const noShowWhere: Record<string, unknown> = {
    businessId: session.businessId,
    status: "no_show",
    customerId: { in: customerIds },
  };
  if (!perms.isOwner && !perms.canViewAllCalendars && perms.staffId) {
    noShowWhere.staffId = perms.staffId;
  }
  const noShowGroups = customerIds.length
    ? await prisma.appointment.groupBy({ by: ["customerId"], where: noShowWhere, _count: { _all: true } })
    : [];
  const noShowByCustomer = new Map(noShowGroups.map(g => [g.customerId, g._count._all]));
  // ★ first visit: this is the customer's earliest non-cancelled appointment
  // with the business — unless the owner marked them "known before" (a regular
  // from before this system).
  const firstGroups = customerIds.length
    ? await prisma.appointment.groupBy({ by: ["customerId"], where: { businessId: session.businessId, customerId: { in: customerIds }, status: { notIn: ["cancelled_by_customer", "cancelled_by_staff"] } }, _min: { date: true } })
    : [];
  const firstByCustomer = new Map(firstGroups.map(g => [g.customerId, g._min.date?.getTime()]));
  const withNoShow = appointments.map(a => {
    let acked = false;
    try { acked = a.customer?.notificationPrefs ? !!JSON.parse(a.customer.notificationPrefs).noShowAck : false; } catch { /* ignore */ }
    // Same-day back-to-back bookings (father + son on one card): star only the first block.
    const isFirstVisit = !a.customer?.knownBefore && !a.status.startsWith("cancelled") && firstByCustomer.get(a.customerId) === a.date.getTime()
      && !appointments.some(o => o.customerId === a.customerId && o.date.getTime() === a.date.getTime() && !o.status.startsWith("cancelled") && o.startTime < a.startTime);
    return { ...a, hiddenAt: a.hiddenAt, customerNoShows: acked ? 0 : (noShowByCustomer.get(a.customerId) || 0), isFirstVisit };
  });
  mark("flags");
  // Server-Timing lets us read where the time goes from the browser / curl.
  return NextResponse.json(withNoShow, { headers: { "Server-Timing": marks.join(", ") } });
}

export async function POST(req: NextRequest) {
  const session = getRequestSession(req);
  const body = await req.json();
  const business = await getSessionBusiness(req);
  if (!business) return NextResponse.json({ error: "No business" }, { status: 400 });

  // Whose calendar does this appointment land on?
  //  - Owner → the requested staffId (books for anyone).
  //  - Sub-manager (barber with "view all calendars") → the requested staffId
  //    too, so booking into another barber's column actually lands there.
  //  - Regular barber → forced to their own staffId (can only book for self).
  const perms = await getEffectivePermissions(req);
  const canBookForOthers = perms.isOwner || perms.canViewAllCalendars;
  const staffId = (!canBookForOthers && session?.staffId) ? session.staffId : body.staffId;

  // The chosen staff must belong to THIS business (prevents referencing another
  // tenant's staff via a body-supplied id).
  const staffOwned = await prisma.staff.findFirst({
    where: { id: staffId, businessId: business.id },
    select: { id: true },
  });
  if (!staffOwned) return NextResponse.json({ error: "Staff not found" }, { status: 400 });

  // Find or create customer. Normalize the phone to E.164 (972...) so a number
  // pasted from the phone's contacts (with "+", spaces, dashes, or invisible
  // Unicode directional marks) is stored cleanly — otherwise later phone-based
  // lookups (swap replies, agent recognition, chat linking) silently miss it.
  const customerPhone = normalizeIsraeliPhone(body.phone) || String(body.phone || "").trim();
  let customer = await prisma.customer.findUnique({
    where: { businessId_phone: { businessId: business.id, phone: customerPhone } },
  });
  if (!customer) {
    // For new customers, capture referral attribution (parity with /book/confirm flow)
    let referredById: string | null = null;
    if (body.referrerPhone && typeof body.referrerPhone === "string") {
      const cleanPhone = normalizeIsraeliPhone(body.referrerPhone) || body.referrerPhone.replace(/\s/g, "");
      const referrer = await prisma.customer.findUnique({
        where: { businessId_phone: { businessId: business.id, phone: cleanPhone } },
        select: { id: true },
      });
      if (referrer) referredById = referrer.id;
    }
    customer = await prisma.customer.create({
      data: {
        businessId: business.id,
        phone: customerPhone,
        name: body.customerName,
        referralSource: body.referralSource || null,
        referredById,
      },
    });
  }

  // ── Temporary / ad-hoc service (שירות זמני) ────────────────────────────────
  // The barber typed a free-text service name + price + duration on the fly.
  // The Appointment.serviceId FK is required, so we reuse (or lazily create) a
  // single hidden placeholder Service per business to satisfy the relation, and
  // store the real name on Appointment.customServiceName.
  const customServiceName = typeof body.customServiceName === "string" && body.customServiceName.trim()
    ? body.customServiceName.trim()
    : null;

  let serviceId: string = body.serviceId;
  if (customServiceName) {
    const PLACEHOLDER_NAME = "שירות זמני";
    let placeholder = await prisma.service.findFirst({
      where: { businessId: business.id, name: PLACEHOLDER_NAME, isVisible: false },
      select: { id: true },
    });
    if (!placeholder) {
      placeholder = await prisma.service.create({
        data: {
          businessId: business.id,
          name: PLACEHOLDER_NAME,
          price: 0,
          durationMinutes: 30,
          isVisible: false,
          sortOrder: 9999,
        },
        select: { id: true },
      });
    }
    serviceId = placeholder.id;
  }

  // Scope by businessId so a body-supplied serviceId can't reference another
  // tenant's service (the placeholder path above is already business-scoped).
  const service = await prisma.service.findFirst({ where: { id: serviceId, businessId: business.id } });
  if (!service) return NextResponse.json({ error: "Service not found" }, { status: 400 });

  // Duration can come from request (custom) or fall back to the service default
  const duration = Number(body.durationMinutes) > 0 ? Number(body.durationMinutes) : service.durationMinutes;

  const [sh, sm] = body.startTime.split(":").map(Number);
  const startMins    = sh * 60 + sm;
  const endTotalMins = startMins + duration;
  // The treatment's shape at this length (processing, cleaning — stage B).
  const shape = shapeOf(service, duration);
  const endTime = `${String(Math.floor(endTotalMins / 60)).padStart(2, "0")}:${String(endTotalMins % 60).padStart(2, "0")}`;

  const dateObj = new Date(body.date.split("T")[0] + "T00:00:00.000Z");
  // Match the whole UTC day as a RANGE so legacy rows that stored the start time
  // inside `date` are still caught by the conflict check (avoids double-booking).
  const dayEnd = new Date(dateObj.getTime() + 24 * 60 * 60 * 1000);

  // Duplicate check: the customer already has a live appointment within a week
  // of this one. Usually the barber meant to MOVE it ("תזיז לי") — offer that
  // instead of silently creating a second booking (a common source of
  // cancelled-by-staff rows). Bypassed with allowDuplicate: true.
  if (!body.override && !body.allowDuplicate) {
    const weekMs = 7 * 24 * 60 * 60 * 1000;
    // Only LIVE appointments count as a possible duplicate: from today onward,
    // within a week of the new date. A past appointment is a visit, not a clash.
    const todayUTC = new Date(new Date().toISOString().slice(0, 10) + "T00:00:00.000Z");
    const dup = await prisma.appointment.findFirst({
      where: {
        businessId: business.id,
        customerId: customer.id,
        status: { in: ["pending", "confirmed"] },
        date: { gte: new Date(Math.max(todayUTC.getTime(), dateObj.getTime() - weekMs)), lte: new Date(dateObj.getTime() + weekMs) },
      },
      orderBy: [{ date: "asc" }, { startTime: "asc" }],
      select: { id: true, date: true, startTime: true, staff: { select: { name: true } } },
    });
    if (dup) {
      const dupLabel = dup.date.toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "numeric", timeZone: "UTC" });
      return NextResponse.json({
        error: `ל${customer.name} כבר יש תור ב${dupLabel} בשעה ${dup.startTime} אצל ${dup.staff.name}.`,
        duplicate: true,
        existing: { id: dup.id, date: dup.date.toISOString().slice(0, 10), startTime: dup.startTime, staffName: dup.staff.name },
      }, { status: 409 });
    }
  }

  // Conflict check (unless explicitly bypassed with override: true)
  if (!body.override) {
    const existing = await prisma.appointment.findMany({
      where: {
        staffId,
        date: { gte: dateObj, lt: dayEnd },
        status: { in: ["pending", "confirmed"] },
      },
      select: { id: true, startTime: true, endTime: true, busySegments: true, bufferAfterMin: true, customer: { select: { name: true } } },
    });
    // By busy parts, not start-to-end: a stylist is free while a color processes,
    // and busy while she cleans after a treatment.
    const mine = staffBlocks(shape, startMins);
    const conflict = existing.find(apt => bookedBusy(apt).some(b => mine.some(m => m.s < b.e && m.e > b.s)));
    if (conflict) {
      return NextResponse.json(
        {
          error: `השעה הזו כבר תפוסה ע״י ${conflict.customer.name} (${conflict.startTime}–${conflict.endTime}). להמשיך בכל זאת?`,
          conflict: true,
        },
        { status: 409 }
      );
    }
  }

  const createIt = (db: Prisma.TransactionClient | typeof prisma, roomId: string | null = null) => db.appointment.create({
    data: {
      businessId: business.id,
      customerId: customer.id,
      staffId,
      serviceId,
      customServiceName,
      date: dateObj,
      startTime: body.startTime,
      endTime,
      status: "confirmed",
      price: body.price ?? service.price,
      note: body.note || null,
      walkIn: !!body.walkIn,
      source: "admin", // staff added it in the calendar — don't notify
      ...bookingRecord(shape),
      roomId,
    },
    include: { customer: true, staff: true, service: true },
  });
  // Without "override": under the staff-day lock and checked once more, so a
  // customer booking that landed a second ago can't be overwritten. Holds don't
  // stop the owner (as before).
  let appointment;
  try {
    appointment = body.override
      ? await createIt(prisma)
      : await writeChecked([{ staffId, dateISO: dateObj.toISOString().slice(0, 10), startTime: body.startTime, shape, holds: false, room: { businessId: business.id, serviceId } }], (tx, rooms) => createIt(tx, rooms[0]));
  } catch (e) {
    if (e instanceof SlotRefused) return NextResponse.json({ error: "השעה הזו נתפסה הרגע. להמשיך בכל זאת?", conflict: true }, { status: 409 });
    if (isSlotTaken(e)) return NextResponse.json({ error: "כבר יש תור שמתחיל בדיוק בשעה הזו אצל אותו איש צוות.", conflict: true }, { status: 409 });
    throw e;
  }

  // Keep re-engagement eligibility in sync — see the same update in the
  // WhatsApp agent's booking path (Yair, 2026-08-17). A new appointment also
  // clears a prior messaging opt-out — being back on the books counts as
  // opting back in, whether the customer booked it or staff did.
  await prisma.customer.update({
    where: { id: customer.id },
    data: { lastVisitAt: new Date(), messagingOptOut: false, messagingOptOutAt: null },
  });

  // Send WhatsApp confirmation only when the appointment is genuinely in the future.
  // Walk-in: the customer is physically present — no need for a "your appointment is booked" message.
  // Past/same-time: admin is recording an appointment that already happened — don't spam the customer.
  //
  // We approximate Israel time as UTC+2 (conservative; 1h off in summer — acceptable for this check).
  const dateStr = body.date.split("T")[0]; // "YYYY-MM-DD"
  const apptTimestamp = new Date(
    `${dateStr}T${String(sh).padStart(2, "0")}:${String(sm).padStart(2, "0")}:00+02:00`
  ).getTime();
  const isUpcoming = apptTimestamp > Date.now();

  // ── Confirmation ─────────────────────────────────────────────────────────────
  // Sent when the booker asked to notify the customer (default true from the
  // admin modal) OR — for programmatic callers without the flag — when the
  // appointment is genuinely upcoming. `notifyCustomer: false` lets a barber
  // record a past/quiet appointment without messaging the customer.
  // Collect notifications and await before returning — on Vercel serverless a
  // fire-and-forget send is often killed once the response is sent (messages
  // were getting stuck in "queued"). The GreenAPI send is timeout-capped.
  const notifyTasks: Promise<unknown>[] = [];
  const wantsNotify = body.notifyCustomer !== false && (body.notifyCustomer === true || isUpcoming);
  if (!body.walkIn && wantsNotify && hasFeature(business.features, "reminders")) {
    const dateLabel = appointment.date.toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "long" });

    // First-booking detection — even when the ADMIN books for a new customer,
    // send the special new-customer welcome (parity with the /book self-booking flow).
    const apptCount = await prisma.appointment.count({
      where: { customerId: customer.id, businessId: business.id },
    });
    const isFirstBooking = apptCount === 1;

    let msgBody: string;
    let msgKind: "confirmation" | "first_booking";

    const baseUrl = process.env.NEXT_PUBLIC_APP_URL || "https://barber-booking-indol.vercel.app";
    const cancelLink = await customerManageLink(business.id, appointment.customer.phone, business.slug);

    if (isFirstBooking) {
      const tmpl = business.firstBookingTemplate || DEFAULT_FIRST_BOOKING_TEMPLATE;
      msgBody = applyTemplate(tmpl, {
        name:         firstName(appointment.customer.name),
        business:     formatBusinessName(business.name),
        date:         dateLabel,
        time:         appointment.startTime,
        end_time:     appointment.endTime,
        staff:        appointment.staff.name,
        service:      appointment.customServiceName || appointment.service.name,
        price:        String(appointment.price),
        address_line: business.address ? `\n📍 ${business.address}` : "",
        cancel_link:  cancelLink,
        cancel_line:  cancelLine(cancelLink),
      });
      msgKind = "first_booking";
    } else {
      msgBody = confirmationText({
        customerName: appointment.customer.name,
        businessName: business.name,
        staffName: appointment.staff.name,
        serviceName: appointment.customServiceName || appointment.service.name,
        dateLabel,
        startTime: appointment.startTime,
        endTime: appointment.endTime,
        price: appointment.price,
        address: business.address,
        cancelLink,
        dateISO: appointment.date.toISOString().slice(0, 10),
        durationMinutes: timeToMinutes(appointment.endTime) - timeToMinutes(appointment.startTime),
      }, business.confirmationTemplate);
      msgKind = "confirmation";
    }

    // Booked by the staff, on an unofficial line: no management link, the
    // customer is asked to answer here instead (and to mark 👍).
    if (isUnofficialLine(business)) msgBody = withStaffBookedAsk(msgBody, cancelLink, cancelLine(cancelLink));

    // Appointment confirmations: a booking the asking reminder won't reach
    // (day-before-reminder.ts) asks here; the others leave it to the reminder.
    if (confirmationsEnabled(business.settings) && !reminderWillAsk(appointment, business)) {
      if (appointmentInstant(appointment.date, appointment.startTime).getTime() > Date.now()) msgBody = oneAsk(withConfirmAsk(msgBody), CONFIRM_ASK_LINE);
    }

    notifyTasks.push(sendMessage({
      businessId: business.id,
      appointmentId: appointment.id,
      customerPhone: appointment.customer.phone,
      kind: msgKind,
      body: msgBody,
    }).catch(err => console.error("confirmation send failed", err)));
    // Booked from the chat screen → the confirmation belongs in that thread too.
    if (body.mirrorToChat === true) {
      notifyTasks.push(mirrorToConversation(business.id, normalizeIsraeliPhone(appointment.customer.phone) || appointment.customer.phone, msgBody));
    }
  }

  // ── Walk-in thank-you — always sent, regardless of whether time has passed ────
  // Sent immediately so the customer gets it right away.
  // Uses the custom walk_in template if the owner configured one, otherwise the default.
  if (!!body.walkIn) {
    const baseUrl = process.env.NEXT_PUBLIC_APP_URL || "https://barber-booking-indol.vercel.app";
    const bookingLink = `${baseUrl}/book`;
    const tmpl = business.walkInTemplate || DEFAULT_WALK_IN_TEMPLATE;
    const walkInBody = applyTemplate(tmpl, {
      name:         firstName(appointment.customer.name),
      business:     formatBusinessName(business.name),
      booking_link: bookingLink,
    });
    console.log("[walk-in] sending thank-you to", appointment.customer.phone);
    notifyTasks.push(sendMessage({
      businessId: business.id,
      appointmentId: appointment.id,
      customerPhone: appointment.customer.phone,
      kind: "walk_in",
      body: walkInBody,
    }).then(r => {
      if (!r.ok) console.error("[walk-in] send failed:", r.error);
      else console.log("[walk-in] sent ok");
    }).catch(err => console.error("[walk-in] exception:", err)));
  }

  // Await all sends so they complete before the function is frozen.
  await Promise.allSettled(notifyTasks);

  return NextResponse.json(appointment, { status: 201 });
}
