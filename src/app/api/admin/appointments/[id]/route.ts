import { NextRequest, NextResponse } from "next/server";
import { writeChecked, SlotRefused, isSlotTaken } from "@/lib/availability/guard";
import { shapeOf, shapeOfBooking, resizeShape, bookingRecord, bookedBusy } from "@/lib/availability/shape";
import { staffBlocks } from "@/lib/availability/engine";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { refreshReminders } from "@/lib/reminders-sweep";
import { notifyWaitlistForCancellation } from "@/lib/waitlist-notify";
import { timeToMinutes, getBusinessNow } from "@/lib/utils";
import { getRequestSession, getEffectivePermissions } from "@/lib/session";
import { senderStaffId } from "@/lib/native/owner-scope";
import { sendProactiveMessage, cancellationText, noShowText } from "@/lib/messaging";
import { pushToOwner } from "@/lib/native/push";

const CANCEL_STATUSES = new Set(["cancelled_by_staff", "cancelled_by_customer"]);

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const body = await req.json();

  // Fetch current appointment before update
  const before = await prisma.appointment.findUnique({
    where: { id: params.id },
    select: {
      status: true, date: true, staffId: true, startTime: true, businessId: true,
      serviceId: true, endTime: true, price: true, hiddenAt: true, customerId: true,
    },
  });
  if (!before) return NextResponse.json({ error: "not found" }, { status: 404 });

  // Staff scoping: a regular barber can only modify appointments that are
  // currently theirs. A "sub-manager" (barber with the "view all calendars"
  // permission opened by the owner) may modify and move ANY barber's
  // appointment — same as the owner. Without that permission, a barber is
  // locked to their own bookings.
  const session = getRequestSession(req);
  // Tenant isolation: the appointment MUST belong to the caller's business.
  // Without this, anyone could modify another business's appointment by id.
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (before.businessId !== session.businessId) {
    return NextResponse.json({ error: "אין הרשאה לתור זה" }, { status: 403 });
  }
  if (!session.isOwner && session.staffId && before.staffId !== session.staffId) {
    const perms = await getEffectivePermissions(req);
    if (!perms.canViewAllCalendars) {
      return NextResponse.json({ error: "אין הרשאה לתור זה" }, { status: 403 });
    }
  }

  // ── Hide / unhide on the calendar (visual only) ───────────────────────────
  // Opt-in per business (settings.hideAppointments). Allowed only once the
  // appointment's time has arrived — a future booking can never be hidden — and
  // only by the barber it belongs to (the owner may hide any). Nothing here
  // touches status, revenue or availability: the row is untouched apart from
  // the two hidden_* columns.
  if (body.hidden !== undefined) {
    const biz = await prisma.business.findUnique({ where: { id: before.businessId }, select: { settings: true } });
    let enabled = false;
    try { enabled = JSON.parse(biz?.settings || "{}").hideAppointments === true; } catch { /* off */ }
    if (!enabled) return NextResponse.json({ error: "הסתרת תורים לא מופעלת לעסק הזה" }, { status: 400 });
    if (!session.isOwner && session.staffId !== before.staffId) {
      return NextResponse.json({ error: "אפשר להסתיר רק תורים שלך" }, { status: 403 });
    }
    if (body.hidden === true) {
      const now = getBusinessNow();
      const dateISO = before.date.toISOString().slice(0, 10);
      const started = dateISO < now.date || (dateISO === now.date && timeToMinutes(before.startTime) <= now.minutes);
      if (!started) return NextResponse.json({ error: "אפשר להסתיר רק תור שזמנו כבר הגיע" }, { status: 400 });
    }
    await prisma.appointment.update({
      where: { id: params.id },
      data: body.hidden === true
        ? { hiddenAt: new Date(), hiddenByStaffId: session.staffId ?? null }
        : { hiddenAt: null, hiddenByStaffId: null },
    });
    return NextResponse.json({ ok: true, hidden: body.hidden === true });
  }

  // Build update data
  const data: Record<string, unknown> = {};
  if (body.status    !== undefined) data.status    = body.status;
  // Stamp cancelledAt when the appointment first moves to a cancelled status, so
  // the notifications feed (which keys on cancelledAt) and any time-since logic work.
  if (body.status !== undefined && CANCEL_STATUSES.has(body.status) && !CANCEL_STATUSES.has(before.status)) {
    data.cancelledAt = new Date();
  }
  if (body.staffNote !== undefined) data.staffNote = body.staffNote;
  if (body.note      !== undefined) data.note      = body.note;
  if (body.staffId   !== undefined) data.staffId   = body.staffId;
  if (body.serviceId !== undefined) data.serviceId = body.serviceId;
  if (body.price     !== undefined) data.price     = Number(body.price);
  // Tip for this visit. Empty string / null clears it. Never touches `price` —
  // tips are reported separately and are excluded from turnover and commissions.
  if (body.tipAmount !== undefined) {
    const t = body.tipAmount === null || body.tipAmount === "" ? null : Number(body.tipAmount);
    data.tipAmount = t === null || !isFinite(t) || t <= 0 ? null : t;
  }

  // ── Temporary / ad-hoc service (שירות זמני) ────────────────────────────────
  // Same placeholder pattern as creating a new appointment (POST /appointments):
  // the Appointment.serviceId FK is required, so a free-text service reuses (or
  // lazily creates) a single hidden placeholder Service per business, and the
  // real name is stored on Appointment.customServiceName.
  if (typeof body.customServiceName === "string") {
    const trimmed = body.customServiceName.trim();
    if (trimmed) {
      const PLACEHOLDER_NAME = "שירות זמני";
      let placeholder = await prisma.service.findFirst({
        where: { businessId: before.businessId, name: PLACEHOLDER_NAME, isVisible: false },
        select: { id: true },
      });
      if (!placeholder) {
        placeholder = await prisma.service.create({
          data: {
            businessId: before.businessId, name: PLACEHOLDER_NAME,
            price: 0, durationMinutes: 30, isVisible: false, sortOrder: 9999,
          },
          select: { id: true },
        });
      }
      data.serviceId = placeholder.id;
      data.customServiceName = trimmed;
    } else {
      // Explicitly cleared — switching back to a real, named service.
      data.customServiceName = null;
    }
  }

  // Reassign the appointment to a DIFFERENT existing customer (chosen from the
  // customer pool in the edit modal). We move the appointment's customerId — we
  // do NOT rename the current customer. The target must belong to this business.
  if (typeof body.customerId === "string" && body.customerId) {
    const target = await prisma.customer.findUnique({
      where: { id: body.customerId },
      select: { businessId: true },
    });
    if (!target || target.businessId !== before.businessId) {
      return NextResponse.json({ error: "לקוח לא נמצא" }, { status: 400 });
    }
    data.customerId = body.customerId;
  }

  // Date change (YYYY-MM-DD)
  let nextDate: Date = before.date;
  if (body.date !== undefined) {
    nextDate = new Date(String(body.date).split("T")[0] + "T00:00:00.000Z");
    data.date = nextDate;
  }

  // Time / duration change — recompute endTime
  let nextStartTime = before.startTime;
  let nextEndTime   = before.endTime;
  let nextStaffId   = (body.staffId as string) ?? before.staffId;
  let nextServiceId = (body.serviceId as string) ?? before.serviceId;

  // ── Adapt the service to the TARGET barber when moving between barbers ──────
  // Each barber can charge a different price and take a different amount of time
  // for the SAME service (StaffService.customPrice / customDuration). When a
  // drag moves the appointment to another barber, the service stays the same but
  // its price + length switch to that barber's own settings (fallback: service
  // base values). The caller may still override price/duration explicitly.
  const staffChanged = body.staffId !== undefined && body.staffId !== before.staffId;
  let staffAdaptedDuration: number | null = null;
  if (staffChanged && nextServiceId) {
    const svc = await prisma.service.findUnique({
      where: { id: nextServiceId },
      select: { durationMinutes: true, price: true },
    });
    const ss = await prisma.staffService.findUnique({
      where: { staffId_serviceId: { staffId: nextStaffId, serviceId: nextServiceId } },
      select: { customPrice: true, customDuration: true },
    }).catch(() => null);
    if (svc) {
      staffAdaptedDuration = ss?.customDuration || svc.durationMinutes;
      // Only auto-set the price if the caller didn't pass one explicitly.
      if (body.price === undefined) data.price = ss?.customPrice || svc.price;
    }
  }

  if (staffChanged || body.startTime !== undefined || body.endTime !== undefined || body.durationMinutes !== undefined || body.serviceId !== undefined) {
    const startStr = body.startTime !== undefined ? String(body.startTime) : before.startTime;
    const [sh, sm] = startStr.split(":").map(Number);
    const startMins = sh * 60 + sm;

    let endMins: number;
    if (body.endTime !== undefined) {
      // Explicit end time — the user edited it directly.
      endMins = timeToMinutes(String(body.endTime));
    } else {
      let durMin: number;
      if (body.durationMinutes !== undefined && Number(body.durationMinutes) > 0) {
        durMin = Number(body.durationMinutes);
      } else if (staffAdaptedDuration !== null) {
        // Moved to another barber → use that barber's duration for this service.
        durMin = staffAdaptedDuration;
      } else {
        // derive from current endTime or from service default
        const prevStart = timeToMinutes(before.startTime);
        const prevEnd   = timeToMinutes(before.endTime);
        durMin = prevEnd - prevStart;
        if (body.serviceId !== undefined) {
          const svc = await prisma.service.findUnique({ where: { id: body.serviceId } });
          if (svc) durMin = svc.durationMinutes;
        }
      }
      endMins = startMins + durMin;
    }

    // End must be after start.
    if (endMins <= startMins) {
      return NextResponse.json(
        { error: "שעת הסיום חייבת להיות אחרי שעת ההתחלה" },
        { status: 400 }
      );
    }

    nextStartTime = startStr;
    nextEndTime   = `${String(Math.floor(endMins / 60)).padStart(2, "0")}:${String(endMins % 60).padStart(2, "0")}`;
    data.startTime = nextStartTime;
    data.endTime   = nextEndTime;
  }

  // Conflict check when time/date/staff changes (unless override)
  const timingChanged =
    body.startTime !== undefined || body.endTime !== undefined || body.durationMinutes !== undefined ||
    body.date !== undefined || body.staffId !== undefined || body.serviceId !== undefined;

  // The shape the edited booking will occupy (stage B): a new service or
  // another barber takes that treatment's shape; the same treatment keeps what
  // it recorded, stretched if the owner changed its length.
  const nextLen = timeToMinutes(nextEndTime) - timeToMinutes(nextStartTime);
  let nextShape = resizeShape(shapeOfBooking(before), nextLen);
  if (timingChanged && (body.serviceId !== undefined || staffChanged) && nextServiceId) {
    const svc = await prisma.service.findUnique({ where: { id: nextServiceId }, select: { segments: true, bufferAfterMin: true } });
    nextShape = shapeOf(svc, nextLen);
  }
  if (timingChanged) Object.assign(data, bookingRecord(nextShape));

  if (timingChanged && !body.override) {
    const startMins = timeToMinutes(nextStartTime);
    const others = await prisma.appointment.findMany({
      where: {
        id: { not: params.id },
        staffId: nextStaffId,
        date: nextDate,
        status: { in: ["pending", "confirmed"] },
      },
      select: { startTime: true, endTime: true, busySegments: true, bufferAfterMin: true, customer: { select: { name: true } } },
    });
    const mine = staffBlocks(nextShape, startMins);
    const conflict = others.find(apt => bookedBusy(apt).some(b => mine.some(m => m.s < b.e && m.e > b.s)));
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

  let appointment;
  try {
    const updateIt = (db: Prisma.TransactionClient | typeof prisma, roomId?: string | null) => db.appointment.update({
      where: { id: params.id },
      data: roomId === undefined ? data : { ...data, roomId },
      include: { customer: true, staff: true, service: true },
    });
    // A move without "override": under the staff-day lock, checked once more.
    appointment = timingChanged && !body.override
      ? await writeChecked([{ staffId: nextStaffId, dateISO: nextDate.toISOString().slice(0, 10), startTime: nextStartTime, shape: nextShape, ignoreAppointmentIds: [params.id], holds: false, room: { businessId: before.businessId, serviceId: nextServiceId } }], (tx, rooms) => updateIt(tx, rooms[0]))
      : await updateIt(prisma);
  } catch (err) {
    if (err instanceof SlotRefused) return NextResponse.json({ error: "השעה הזו נתפסה הרגע. להמשיך בכל זאת?", conflict: true }, { status: 409 });
    if (isSlotTaken(err)) return NextResponse.json({ error: "כבר יש תור שמתחיל בדיוק בשעה הזו אצל אותו איש צוות.", conflict: true }, { status: 409 });
    console.error("[PATCH /appointments/:id] prisma error:", err);
    const msg = err instanceof Error ? err.message : "שגיאת מסד נתונים";
    return NextResponse.json({ error: msg }, { status: 500 });
  }

  // Moved (date / time / barber) → the queued reminders named the old slot. Another customer on it → they went to the
  // one who had it before (two customers, 11-12.11.2026).
  const moved = before.date.getTime() !== appointment.date.getTime()
    || before.startTime !== appointment.startTime || before.staffId !== appointment.staffId || before.customerId !== appointment.customerId;
  if (moved) await refreshReminders([appointment.id]);

  // If status just changed to completed → update customer's lastVisitAt
  // (Post-visit automations are now fired by /api/cron/automations-post-visit
  // so the configured delayMinutes is honored.)
  const justCompleted =
    before.status !== "completed" && appointment.status === "completed";
  if (justCompleted) {
    prisma.customer.update({
      where: { id: appointment.customerId },
      data:  { lastVisitAt: appointment.date },
    }).catch(console.error);
  }

  // If status just changed to cancelled → optionally notify customer + waitlist.
  // The admin chooses each via `notifyCustomer` / `notifyWaitlist` (both default
  // true to preserve prior behaviour for callers that don't send the flags).
  const justCancelled =
    !CANCEL_STATUSES.has(before.status) &&
    CANCEL_STATUSES.has(appointment.status);

  if (justCancelled) {
    // 0) Notify the business owner/manager (native app) — always.
    {
      const dateLabel = appointment.date.toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "long" });
      pushToOwner(before.businessId, {
        title: "תור בוטל ❌",
        body: `${appointment.customer.name} אצל ${appointment.staff.name}\n${dateLabel} בשעה ${appointment.startTime}`,
        data: { type: "appointment_cancelled", appointmentId: appointment.id },
      }, appointment.staffId).catch(() => {});
    }

    // 1) Tell the waitlist a slot opened up. Awaited — a freed-slot message is
    // sent immediately (not queued), so the serverless function must wait for it
    // to finish before returning, or it gets frozen mid-send.
    if (body.notifyWaitlist !== false) {
      await notifyWaitlistForCancellation({
        businessId: before.businessId,
        staffId:    before.staffId,
        date:       before.date,
        startTime:  before.startTime,
      }).catch(console.error);
    }

    // 2) Tell the customer their appointment was cancelled.
    if (body.notifyCustomer === true) {
      const business = await prisma.business.findUnique({ where: { id: before.businessId } });
      if (business) {
        const dateLabel = appointment.date.toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "long" });
        const cancelBody = cancellationText({
          customerName: appointment.customer.name,
          businessName: business.name,
          dateLabel,
          startTime:    appointment.startTime,
        }, business.appointmentCancelledTemplate);
        sendProactiveMessage({
          sentByStaffId: await senderStaffId(getRequestSession(req)),
          businessId:    before.businessId,
          appointmentId: appointment.id,
          customerPhone: appointment.customer.phone,
          kind:          "appointment_cancelled",
          body:          cancelBody,
          customerName:  appointment.customer.name,
        }).catch(err => console.error("cancellation send failed", err));
      }
    }
  }

  // If status just changed to no_show → optionally notify the customer, and
  // always alert the owner (mirrors the cancellation flow above). No waitlist
  // notify here — a no-show is discovered after the slot has already passed.
  const justMarkedNoShow =
    before.status !== "no_show" && appointment.status === "no_show";

  if (justMarkedNoShow) {
    const dateLabel = appointment.date.toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "long" });
    pushToOwner(before.businessId, {
      title: "לא הגיע לתור 🚫",
      body: `${appointment.customer.name} אצל ${appointment.staff.name}\n${dateLabel} בשעה ${appointment.startTime}`,
      data: { type: "appointment_no_show", appointmentId: appointment.id },
    }, appointment.staffId).catch(() => {});

    // The admin picks one of three options in the confirm dialog: don't send,
    // send the first-time wording, or send the firmer repeat/payment-required
    // wording — never auto-guessed from the customer's actual no-show count,
    // since the barber may know context the count doesn't capture.
    const noShowMessage: "none" | "first" | "repeat" =
      body.noShowMessage === "first" || body.noShowMessage === "repeat" ? body.noShowMessage : "none";

    if (noShowMessage !== "none") {
      const business = await prisma.business.findUnique({ where: { id: before.businessId } });
      if (business) {
        const noShowBody = noShowText({
          customerName: appointment.customer.name,
          businessName: business.name,
          dateLabel,
          startTime:    appointment.startTime,
          repeat:       noShowMessage === "repeat",
        }, noShowMessage === "repeat" ? business.appointmentNoShowRepeatTemplate : business.appointmentNoShowTemplate);
        sendProactiveMessage({
          sentByStaffId: await senderStaffId(getRequestSession(req)),
          businessId:    before.businessId,
          appointmentId: appointment.id,
          customerPhone: appointment.customer.phone,
          kind:          "appointment_no_show",
          body:          noShowBody,
          customerName:  appointment.customer.name,
        }).catch(err => console.error("no-show send failed", err));
      }
    }
  }

  return NextResponse.json(appointment);
}
