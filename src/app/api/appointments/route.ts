import { prisma } from "@/lib/prisma";
import { isPrivateServiceBlocked } from "@/lib/private-services";
import { checkSlot, writeChecked, SlotRefused, verdictText } from "@/lib/availability/guard";
import { shapeOf, bookingRecord } from "@/lib/availability/shape";
import { shapeLength } from "@/lib/availability/engine";
import { holderKeyForWeb, releaseHolds } from "@/lib/slot-holds";
import { rateLimit } from "@/lib/rate-limit";
import { authSecret } from "@/lib/jwt-secret";
import { NextRequest, NextResponse } from "next/server";
import { minutesToTime, timeToMinutes, getBusinessNow, appointmentInstant } from "@/lib/utils";
import { sendMessage, confirmationText, hasFeature, applyTemplate, firstName, cancelLine, formatBusinessName, DEFAULT_FIRST_BOOKING_TEMPLATE } from "@/lib/messaging";
import { confirmationsEnabled, withConfirmAsk } from "@/lib/confirmations";
import { reminderWillAsk } from "@/lib/day-before-reminder";
import { customerManageLink } from "@/lib/customer-link";
import { pushToStaff, pushToOwner } from "@/lib/native/push";
import { notifyOwnerWeb, notifyStaffWeb } from "@/lib/native/web-push";
import { getReferralConfig, getReferralFriendSource, linkSource } from "@/lib/referral";
import { notifyWaitlistForCancellation } from "@/lib/waitlist-notify";
import { normalizeIsraeliPhone } from "@/lib/messaging/phone";
import { jwtVerify } from "jose";
import { phoneVerifyOff } from "@/lib/otp-session";
import { waVerifyEveryBooking } from "@/lib/messaging/wa-safety-settings";
import { waVerificationUsable, markWaVerificationUsed } from "@/lib/wa-verify-use";


// Returns the businessId the OTP was verified for, or null if the token is
// invalid / for a different phone. The caller MUST also check this businessId
// matches the staff being booked — otherwise one OTP (verified on the
// attacker's own phone at any shop) could book against any staff of any tenant.
async function verifyOtpToken(token: string, phone: string): Promise<{ businessId: string; wv: string | null } | null> {
  try {
    const { payload } = await jwtVerify(token, authSecret());
    if (payload.type !== "otp") return null;
    // The phone in the token must match (after normalizing)
    const normalizedPhone = phone.replace(/\D/g, "").replace(/^0/, "972");
    if (payload.phone !== normalizedPhone) return null;
    if (typeof payload.businessId !== "string") return null;
    return { businessId: payload.businessId, wv: typeof payload.wv === "string" ? payload.wv : null };
  } catch {
    return null;
  }
}

export async function POST(request: NextRequest) {
  // Per-IP: a person books a handful of appointments, not dozens.
  const limited = rateLimit(request, "book", { max: 12, windowMs: 10 * 60_000 });
  if (limited) return limited;
  const body = await request.json();
  const {
    staffId, serviceId, date, startTime,
    customerPhone, customerName,
    referralSource,
    referrerPhone, // legacy: phone of the friend who referred
    referrerId,    // preferred: customer ID of the friend who referred (from autocomplete)
    note,          // optional customer note for this appointment
    otpToken,      // short-lived JWT from /api/otp/verify
    attribution,   // marketing attribution captured from the booking-link URL
    visitAttribution, // המקור של הביקור שבו נקבע התור, נשמר על התור (28.10.2026)

    // When the customer already has an upcoming appointment we stop and ask them
    // (in the UI) whether they want this as an EXTRA appointment ("additional")
    // or to cancel the existing one(s) and book this instead ("cancel").
    existingDecision, // undefined | "additional" | "cancel"
    // With "cancel": WHICH existing appointment(s) to replace. A customer with
    // two upcoming appointments who moves one must not lose the other. Missing
    // → legacy behaviour (all upcoming) is NOT applied any more: we only cancel
    // the explicitly chosen ids, or — when there is exactly one — that one.
    replaceAppointmentIds,
  } = body as typeof body & { existingDecision?: "additional" | "cancel"; replaceAppointmentIds?: unknown };

  if (!staffId || !serviceId || !date || !startTime || !customerPhone || !customerName) {
    return NextResponse.json(
      { error: "Missing required fields" },
      { status: 400 }
    );
  }

  // Canonicalize the phone to E.164 (972...) BEFORE any lookup/create/send, so
  // we never open a second customer record for a number already stored in the
  // other format (0... vs 972...). This is the single write-side guard that keeps
  // the DB free of phone-format duplicates going forward.
  const canonicalPhone = normalizeIsraeliPhone(customerPhone) || customerPhone;

  // A shop that hasn't pressed "הפעל" is in test mode (14.10.2026, Yair: "עד
  // שלא לוחצים הפעל, אף אחד לא יכול לקבוע באמת תור אמיתי"): the flow runs to
  // the end, nothing is saved and nothing is sent, so no code is needed either.
  const testOf = await prisma.staff.findUnique({ where: { id: staffId }, select: { name: true, business: { select: { activatedAt: true } } } });
  if (testOf && !testOf.business.activatedAt) {
    const svc = await prisma.service.findUnique({ where: { id: serviceId }, select: { name: true } });
    return NextResponse.json({ id: "test", test: true, staff: { name: testOf.name }, service: { name: svc?.name ?? "" } });
  }

  // Verify OTP token: required, unless the business turned the phone check off
  // (settings.noPhoneVerify, 3.12.2026); then the staff's own business stands in.
  let tokenBusinessId: string | null = null;
  let tokenWv: string | null = null; // the WhatsApp message this token came from
  if (otpToken) {
    const t = await verifyOtpToken(otpToken, canonicalPhone);
    tokenBusinessId = t?.businessId ?? null;
    tokenWv = t?.wv ?? null;
  } else {
    const own = await prisma.staff.findUnique({ where: { id: staffId }, select: { business: { select: { id: true, settings: true } } } });
    if (!own || !phoneVerifyOff(own.business)) {
      return NextResponse.json({ error: "נדרש אימות זהות — שלח קוד אימות" }, { status: 401 });
    }
    tokenBusinessId = own.business.id;
  }
  if (!tokenBusinessId) {
    return NextResponse.json({ error: "קוד אימות לא תקף — בקש קוד חדש" }, { status: 401 });
  }

  // Get service details (with custom duration/price if exists)
  const staffService = await prisma.staffService.findUnique({
    where: { staffId_serviceId: { staffId, serviceId } },
    include: { service: true },
  });

  if (!staffService) {
    return NextResponse.json({ error: "Service not found" }, { status: 404 });
  }
  // A private service books only for the customers its owner chose.
  if (await isPrivateServiceBlocked(staffService.service.businessId, serviceId, canonicalPhone)) {
    return NextResponse.json({ error: "Service not found" }, { status: 404 });
  }

  const duration = staffService.customDuration || staffService.service.durationMinutes;
  const price = staffService.customPrice || staffService.service.price;
  // The treatment's shape (processing, cleaning): the booking records it, and the
  // guard checks every busy part of it (src/lib/availability/guard.ts).
  const shape = shapeOf(staffService.service, duration);
  const endTime = minutesToTime(timeToMinutes(startTime) + shapeLength(shape));

  // Get business (we need the business_id)
  const staff = await prisma.staff.findUnique({
    where: { id: staffId },
    select: { businessId: true },
  });

  if (!staff) {
    return NextResponse.json({ error: "Staff not found" }, { status: 404 });
  }

  // The OTP must have been verified for the SAME business the booking targets.
  // Blocks using one shop's OTP (or the attacker's own) to book at another shop.
  if (staff.businessId !== tokenBusinessId) {
    return NextResponse.json({ error: "האימות אינו תואם לעסק" }, { status: 403 });
  }

  // Load the business early — we need its settings to resolve which referral
  // source is the (owner-renamable) "friend" source.
  const business = await prisma.business.findUnique({ where: { id: staff.businessId } });
  const friendSource = getReferralFriendSource(business?.settings ?? null);
  // Every booking from his own fresh WhatsApp message (settings.waVerifyEveryBooking,
  // 4.12.2026): a token from the session cookie or a link is not enough.
  const everyBooking = !!business && waVerifyEveryBooking(business);
  if (everyBooking && !(await waVerificationUsable(tokenWv, staff.businessId, canonicalPhone))) {
    return NextResponse.json({ error: "כדי לקבוע תור צריך לאשר בוואטסאפ. רענן את הדף ולחץ על אישור בוואטסאפ.", waVerify: true }, { status: 401 });
  }

  // Find or create customer. Match BOTH stored formats (0... and 972...) so an
  // existing customer saved in the other format is found — never re-created as a
  // duplicate. New records are always written in canonical 972 form (below).
  const localPhone = canonicalPhone.startsWith("972")
    ? "0" + canonicalPhone.slice(3)
    : canonicalPhone;
  let customer = await prisma.customer.findFirst({
    where: {
      businessId: staff.businessId,
      OR: [{ phone: canonicalPhone }, { phone: localPhone }],
    },
  });

  // Block guard — an existing customer blocked from the whole business, or
  // specifically from this barber, may not self-book. A brand-new customer
  // (no record yet) can never be blocked, so this only applies when found.
  //
  // Deliberately phrased identically to an ordinary taken-slot rejection (see
  // the timing-conflict error below) — a blocked customer must never be able
  // to tell they were singled out, only that "this slot isn't available".
  // The calendar itself can't hide the slot in advance (availability is shown
  // before we know who's browsing — phone/identity is only captured here, at
  // the final submit), so this end-of-flow rejection is the only place to
  // enforce it, and it has to blend in with normal booking friction.
  if (customer && !customer.deletedAt) {
    if (customer.isBlocked) {
      return NextResponse.json({ error: "השעה הזו כבר לא זמינה. נסו שעה אחרת." }, { status: 409 });
    }
    const staffBlock = await prisma.customerStaffBlock.findUnique({
      where: { customerId_staffId: { customerId: customer.id, staffId } },
    });
    if (staffBlock) {
      return NextResponse.json({ error: "השעה הזו כבר לא זמינה. נסו שעה אחרת." }, { status: 409 });
    }
  }

  // If referred by a friend, look up the referrer customer record
  let referredById: string | undefined;
  let referrerRecord: { id: string; name: string; phone: string } | null = null;

  if (friendSource && referralSource === friendSource) {
    if (referrerId) {
      // Preferred path: look up by ID (from autocomplete selection).
      // Scope by businessId so a referrer ID can never resolve across tenants.
      referrerRecord = await prisma.customer.findFirst({
        where: { id: referrerId, businessId: staff.businessId },
        select: { id: true, name: true, phone: true },
      });
    } else if (referrerPhone) {
      // Legacy path: look up by phone (canonicalize so 0.../972... both match)
      referrerRecord = await prisma.customer.findUnique({
        where: { businessId_phone: { businessId: staff.businessId, phone: normalizeIsraeliPhone(referrerPhone) || referrerPhone } },
        select: { id: true, name: true, phone: true },
      });
    }
    if (referrerRecord) referredById = referrerRecord.id;
  }

  // ── Marketing attribution ────────────────────────────────────────────────────
  // Two signals for "where did this customer come from", applied only to
  // brand-new customers (first-touch):
  //   1. manualSource — what the customer explicitly picked in "מאיפה הכרת אותנו?"
  //      (empty when they didn't choose — the "בחר..." placeholder sends nothing).
  //   2. attrDisplaySource — captured from the booking-link URL (?ref / ?utm_*).
  // Per product decision the MANUAL pick WINS: a customer may have arrived via a
  // friend but booked through the Google/ad link, so their explicit answer is the
  // more truthful attribution. The URL ref is only the fallback when they didn't
  // pick anything. The raw URL params are still recorded separately in the utm*
  // columns below, so the ad-click data is never lost.
  const attr = (attribution && typeof attribution === "object")
    ? attribution as { ref?: string; source?: string; campaign?: string; content?: string }
    : {};
  const attrDisplaySource = linkSource(attr);
  const manualSource = (typeof referralSource === "string" ? referralSource.trim() : "") || null;
  const newCustomerSource = manualSource || attrDisplaySource;

  // לקוח חדש לגמרי = אין לו כרטיס בכלל לפני ההזמנה הזו, ולכן גם אין לו שום תור קודם.
  // בשבילו בלבד הפיקסל יורה Schedule (28.10.2026, יאיר).
  const brandNewCustomer = !customer;
  if (!customer) {
    customer = await prisma.customer.create({
      data: {
        businessId: staff.businessId,
        phone: canonicalPhone,
        name: customerName,
        referralSource: newCustomerSource,
        utmSource:   (attr.source   || "").toString().trim() || null,
        utmCampaign: (attr.campaign || "").toString().trim() || null,
        utmContent:  (attr.content  || "").toString().trim() || null,
        utmRef:      (attr.ref      || "").toString().trim() || null,
        referredById: referredById ?? null,
      },
    });
  } else if (customer.deletedAt) {
    // A previously deleted customer is rebooking — revive them so the booking
    // succeeds (the unique phone is still held by their soft-deleted record).
    customer = await prisma.customer.update({
      where: { id: customer.id },
      data: {
        deletedAt: null,
        isBlocked: false,
        name: customerName,
        ...(referredById && !customer.referredById ? { referredById } : {}),
      },
    });
  } else if (referredById && !customer.referredById) {
    // Update referredById if not already set
    customer = await prisma.customer.update({
      where: { id: customer.id },
      data: { referredById },
    });
  }

  // Always use UTC midnight so dates are consistent on all servers/timezones
  const dateObj = new Date(date + "T00:00:00.000Z");
  // Match the whole UTC day as a RANGE — some legacy rows stored the start time
  // inside `date` (e.g. T10:30:00Z); an exact-midnight match would miss them and
  // allow a double-booking onto an already-taken slot.
  const dayEnd = new Date(dateObj.getTime() + 24 * 60 * 60 * 1000);

  // Is the time still bookable? Every busy part of the treatment against the
  // day's bookings and live holds (the closure wizard's, another visitor's
  // confirm screen; the customer's own don't count), and — a request can skip
  // the page — inside working hours, off breaks, not past, within the horizon
  // and the lead time (15 minutes' grace for a slow confirm screen). Checked
  // again under the lock right before the write.
  const webHoldKey = typeof body.holdToken === "string" && /^[\w-]{8,64}$/.test(body.holdToken) ? holderKeyForWeb(body.holdToken) : null;
  const slotCheck = { staffId, dateISO: date, startTime, shape, holds: { exemptCustomerId: customer?.id ?? null, exemptHolderKeys: [webHoldKey] }, customer: { leadGraceMinutes: 15 }, room: { businessId: staff.businessId, serviceId } };
  const verdict = await checkSlot(prisma, slotCheck);
  if (!verdict.ok) return NextResponse.json({ error: verdictText(verdict) }, { status: 409 });

  // ── Existing-appointment guard ───────────────────────────────────────────────
  // If this customer already has upcoming appointment(s), don't silently create a
  // second one. The UI must ask: keep the existing AND add this ("additional"),
  // or cancel the existing one(s) and book this instead ("cancel"). A brand-new
  // customer (just created above) has none, so this is a no-op for them.
  const businessNow = getBusinessNow();
  const todayMidnightUtc = new Date(businessNow.date + "T00:00:00.000Z");
  const appointmentsFromToday = await prisma.appointment.findMany({
    where: {
      customerId: customer.id,
      businessId: staff.businessId,
      status: { in: ["pending", "confirmed"] },
      date: { gte: todayMidnightUtc },
    },
    orderBy: [{ date: "asc" }, { startTime: "asc" }],
    include: {
      staff:   { select: { name: true } },
      service: { select: { name: true } },
    },
  });
  // The date filter above is date-only (today-or-later) — a "today" row can
  // still be a slot that already passed (e.g. it's 23:00 and the appointment
  // was at 18:30). Drop those so we only flag TRULY upcoming appointments.
  const upcomingAppts = appointmentsFromToday.filter(a => {
    const aptDateStr = a.date.toISOString().slice(0, 10);
    if (aptDateStr > businessNow.date) return true;
    return timeToMinutes(a.startTime) >= businessNow.minutes;
  });

  if (upcomingAppts.length > 0 && existingDecision !== "additional" && existingDecision !== "cancel") {
    // Ask the customer what to do — the UI shows a choice dialog.
    return NextResponse.json({
      existingAppointment: true,
      appointments: upcomingAppts.map(a => ({
        id:          a.id,
        dateLabel:   a.date.toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "long" }),
        startTime:   a.startTime,
        staffName:   a.staff?.name ?? "",
        serviceName: a.service?.name ?? "",
      })),
    }, { status: 409 });
  }

  // Customer chose to cancel the existing appointment(s) and rebook → cancel them
  // now (stamp cancelledAt so they surface in the admin notifications feed) and
  // tell the waitlist their slots opened up.
  if (existingDecision === "cancel" && upcomingAppts.length > 0) {
    const chosen = Array.isArray(replaceAppointmentIds) ? new Set(replaceAppointmentIds.filter((x): x is string => typeof x === "string")) : null;
    const toCancel = chosen ? upcomingAppts.filter(a => chosen.has(a.id))
      : upcomingAppts.length === 1 ? upcomingAppts : [];
    if (toCancel.length === 0) {
      return NextResponse.json({ error: "יש לבחור איזה תור להחליף" }, { status: 400 });
    }
    for (const a of toCancel) {
      await prisma.appointment.update({
        where: { id: a.id },
        data:  { status: "cancelled_by_customer", cancelledAt: new Date() },
      });
      await notifyWaitlistForCancellation({
        businessId: staff.businessId,
        staffId:    a.staffId,
        date:       a.date,
        startTime:  a.startTime,
      }).catch(console.error);
    }
  }

  // Create appointment — under the staff-day lock, after one more check, so
  // two customers can never land on the same time (src/lib/availability/guard.ts).
  let appointment;
  try {
    appointment = await writeChecked([slotCheck], (tx, rooms) => tx.appointment.create({
      data: {
        businessId: staff.businessId,
        customerId: customer.id,
        staffId,
        serviceId,
        date: dateObj,
        startTime,
        endTime,
        price,
        status: "confirmed",
        referralSource,
        attribution: cleanVisitAttribution(visitAttribution),
        note: (typeof note === "string" && note.trim()) ? note.trim() : null,
        source: "customer", // customer booked via the public site
        ...bookingRecord(shape),
        roomId: rooms[0],
      },
      include: {
        staff: { select: { name: true } },
        service: { select: { name: true } },
      },
    }));
  } catch (e) {
    if (e instanceof SlotRefused) return NextResponse.json({ error: verdictText(e.verdict) }, { status: 409 });
    throw e;
  }
  if (everyBooking && tokenWv) await markWaVerificationUsed(tokenWv, appointment.id);
  // The visitor's confirm-screen hold has done its job.
  if (webHoldKey) await releaseHolds({ holderKey: webHoldKey });

  // Update customer last visit. Booking again = opting back in: clear a prior
  // messaging opt-out so reminders/automations resume for this customer.
  await prisma.customer.update({
    where: { id: customer.id },
    data: { lastVisitAt: new Date(), messagingOptOut: false, messagingOptOutAt: null },
  });

  // Side-effect notifications (push + WhatsApp). On Vercel serverless the
  // function is frozen once we return the response, so a true fire-and-forget
  // promise often gets killed mid-flight (we saw many messages stuck in
  // "queued"). Collect every notification here and await them all just before
  // returning so they actually complete. Each is individually guarded, and the
  // GreenAPI send is capped by a 12s timeout, so this can't hang the booking.
  const notifyTasks: Promise<unknown>[] = [];

  // Native push to the assigned barber — "you have a new appointment".
  // Also notify the business owner/manager (who has the app installed).
  {
    const pushDateLabel = dateObj.toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "long" });
    notifyTasks.push(pushToStaff(staffId, {
      title: "תור חדש נקבע 📅",
      body: `${customer.name} — ${appointment.service.name}\n${pushDateLabel} בשעה ${startTime}`,
      data: { type: "appointment", appointmentId: appointment.id, date },
    }).catch(() => {}));
    notifyTasks.push(pushToOwner(staff.businessId, {
      title: "תור חדש נקבע 📅",
      body: `${customer.name} אצל ${appointment.staff.name} — ${appointment.service.name}\n${pushDateLabel} בשעה ${startTime}`,
      data: { type: "appointment", appointmentId: appointment.id, date },
    }, staffId).catch(() => {}));
    notifyTasks.push(notifyOwnerWeb(staff.businessId, "appointment", {
      title: "תור חדש נקבע 📅",
      body: `${customer.name} אצל ${appointment.staff.name} — ${appointment.service.name}\n${pushDateLabel} בשעה ${startTime}`,
      url: "/admin",
      tag: `appt-${appointment.id}`,
    }, staffId));
    notifyTasks.push(notifyStaffWeb(staffId, "appointment", {
      title: "תור חדש נקבע 📅",
      body: `${customer.name} — ${appointment.service.name}\n${pushDateLabel} בשעה ${startTime}`,
      url: "/admin",
      tag: `appt-${appointment.id}`,
    }));
  }

  // Send WhatsApp confirmation (fire-and-forget)
  // For first-time customers: use the special first_booking welcome template.
  // For returning customers: use the regular confirmation template.
  // (business was loaded earlier — see friend-source resolution above)
  if (business && hasFeature(business.features, "reminders")) {
    const dateLabel = dateObj.toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "long" });

    // Count all their appointments at this business (the one we just created counts too,
    // so isFirstBooking = true when total == 1)
    const apptCount = await prisma.appointment.count({
      where: { customerId: customer.id, businessId: staff.businessId },
    });
    const isFirstBooking = apptCount === 1;

    let msgBody: string;
    let msgKind: "confirmation" | "first_booking";

    // Link to the customer's "my appointments" page, where they can view/cancel.
    const baseUrl = process.env.NEXT_PUBLIC_APP_URL || "https://barber-booking-indol.vercel.app";
    const cancelLink = await customerManageLink(staff.businessId, canonicalPhone, business.slug);

    if (isFirstBooking && business.firstBookingTemplate !== null) {
      // Owner has customised the first-booking template → use it
      const tmpl = business.firstBookingTemplate || DEFAULT_FIRST_BOOKING_TEMPLATE;
      msgBody = applyTemplate(tmpl, {
        name:         firstName(customer.name),
        business:     formatBusinessName(business.name),
        date:         dateLabel,
        time:         startTime,
        end_time:     endTime,
        staff:        appointment.staff.name,
        service:      appointment.service.name,
        price:        String(price),
        address_line: business.address ? `\n📍 ${business.address}` : "",
        cancel_link:  cancelLink,
        cancel_line:  cancelLine(cancelLink),
      });
      msgKind = "first_booking";
    } else if (isFirstBooking) {
      // No custom template yet → still send the default first-booking message
      msgBody = applyTemplate(DEFAULT_FIRST_BOOKING_TEMPLATE, {
        name:         firstName(customer.name),
        business:     formatBusinessName(business.name),
        date:         dateLabel,
        time:         startTime,
        end_time:     endTime,
        staff:        appointment.staff.name,
        service:      appointment.service.name,
        price:        String(price),
        address_line: business.address ? `\n📍 ${business.address}` : "",
        cancel_link:  cancelLink,
        cancel_line:  cancelLine(cancelLink),
      });
      msgKind = "first_booking";
    } else {
      // Returning customer — regular confirmation
      msgBody = confirmationText({
        customerName: customer.name,
        businessName: business.name,
        staffName: appointment.staff.name,
        serviceName: appointment.service.name,
        dateLabel,
        startTime,
        endTime,
        price,
        address: business.address,
        cancelLink,
        dateISO: appointment.date.toISOString().slice(0, 10),
        durationMinutes: timeToMinutes(endTime) - timeToMinutes(startTime),
      }, business.confirmationTemplate);
      msgKind = "confirmation";
    }

    // Appointment confirmations: a booking the asking reminder won't reach
    // (day-before-reminder.ts) asks here; the others leave it to the reminder.
    if (confirmationsEnabled(business.settings) && !reminderWillAsk({ date: appointment.date, startTime, createdAt: appointment.createdAt }, business)) {
      if (appointmentInstant(appointment.date, startTime).getTime() > Date.now()) msgBody = withConfirmAsk(msgBody);
    }

    notifyTasks.push(sendMessage({
      businessId: staff.businessId,
      appointmentId: appointment.id,
      customerPhone: canonicalPhone,
      kind: msgKind,
      body: msgBody,
    }).catch(err => console.error("confirmation send failed", err)));
  }

  // Send thank-you to the referrer (fire-and-forget) — only when the referral
  // program is switched on by the owner.
  const referralConfig = getReferralConfig(business?.settings ?? null, business?.businessType);
  if (referrerRecord && business && referralConfig.enabled) {
    // How many friends has the referrer now brought in (including this one)?
    const referralCount = await prisma.customer.count({
      where: { businessId: staff.businessId, referredById: referrerRecord.id },
    });
    const { goal, giftLabel } = referralConfig;
    const reached = referralCount >= goal;
    const remaining = Math.max(0, goal - referralCount);
    const progressLine = reached
      ? `🎉 הבאת ${referralCount} חברים — מגיעה לך ${giftLabel}! דבר/י איתנו 💈`
      : `הבאת *${referralCount}* מתוך *${goal}* — עוד ${remaining} ${remaining === 1 ? "חבר" : "חברים"} ו${giftLabel} עליך! 💈`;
    const thankYouBody =
      `${firstName(referrerRecord.name) ? `שלום ${firstName(referrerRecord.name)}` : "שלום"} 🙌\n\n` +
      `${customer.name} קבע תור ב*${business.name}* ✂️ והזכיר את שמך כמי שהמליץ!\n\n` +
      `תודה על ההמלצה — אנחנו מעריכים אותך 🤩\n` +
      progressLine;
    notifyTasks.push(sendMessage({
      businessId: staff.businessId,
      customerPhone: referrerRecord.phone,
      kind: "referral_thankyou",
      body: thankYouBody,
    }).catch(err => console.error("referral thank-you send failed", err)));
  }

  // Await all notifications so they finish before the serverless function is
  // frozen — otherwise the WhatsApp confirmation often never gets sent.
  await Promise.allSettled(notifyTasks);

  // If this customer is on the waitlist for the SAME day they just booked, that
  // entry is now redundant — they got their appointment. Surface it so the UI
  // can ask whether to remove them from the waitlist. (Waitlist entries for
  // OTHER days are left alone — they may still want those.)
  const sameDayWaitlist = await prisma.waitlist.findMany({
    where: {
      customerId: customer.id,
      businessId: staff.businessId,
      status: { in: ["waiting", "notified"] },
      date: { gte: dateObj, lt: dayEnd },
      // Implicit entries stay invisible everywhere, including this "remove
      // from waitlist?" prompt — surfacing one here would make it look like
      // the customer had signed up when they never did.
      source: "explicit",
    },
    select: { id: true, date: true },
  });

  return NextResponse.json({
    ...appointment,
    newCustomer: brandNewCustomer,
    waitlistEntries: sameDayWaitlist.map(w => ({
      id: w.id,
      dateLabel: w.date.toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "long" }),
    })),
  }, { status: 201 });
}

/** רק השדות המוכרים, מחרוזות קצרות, כ־JSON; null כשאין כלום (28.10.2026). */
function cleanVisitAttribution(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const out: Record<string, string | number> = {};
  for (const k of ["source", "medium", "campaign", "content", "ref", "fbclid"]) {
    const v = r[k];
    if (typeof v === "string" && v.trim()) out[k] = v.trim().slice(0, k === "fbclid" ? 300 : 120);
  }
  if (!Object.keys(out).length) return null;
  if (typeof r.ts === "number" && Number.isFinite(r.ts)) out.ts = r.ts;
  return JSON.stringify(out);
}
