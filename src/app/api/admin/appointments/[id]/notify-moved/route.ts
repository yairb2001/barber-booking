import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getRequestSession } from "@/lib/session";
import { sendProactiveMessage, appointmentMovedText } from "@/lib/messaging";
import { senderStaffId } from "@/lib/native/owner-scope";

/**
 * POST /api/admin/appointments/[id]/notify-moved
 *
 * Sends a WhatsApp to the customer telling them their appointment was moved.
 * Used after a successful drag-to-move when the admin opts in to notify.
 * No body required — pulls the appointment's current state and renders the
 * `appointment_moved` template.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  // Notifying a customer that their appointment moved is available to EVERYONE
  // (any authenticated staff). The move itself is already permission-gated, so a
  // barber who legitimately moved an appointment may always notify the customer.
  const session = getRequestSession(req);
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const appt = await prisma.appointment.findUnique({
    where: { id: params.id },
    include: { customer: true, staff: true, service: true },
  });
  if (!appt) return NextResponse.json({ error: "התור לא נמצא" }, { status: 404 });
  // Tenant isolation: never message a customer / send on another business's account.
  if (appt.businessId !== session.businessId) {
    return NextResponse.json({ error: "אין הרשאה לתור זה" }, { status: 403 });
  }

  const business = await prisma.business.findUnique({ where: { id: appt.businessId } });
  if (!business) return NextResponse.json({ error: "no business" }, { status: 500 });

  const dateLabel = appt.date.toLocaleDateString("he-IL", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });

  const body = appointmentMovedText({
    customerName: appt.customer.name,
    businessName: business.name,
    newDateLabel: dateLabel,
    newTime: appt.startTime,
    newStaffName: appt.staff.name,
    serviceName: appt.service.name,
  }, business.appointmentMovedTemplate);

  const result = await sendProactiveMessage({
    sentByStaffId: await senderStaffId(session),
    businessId: business.id,
    appointmentId: appt.id,
    customerPhone: appt.customer.phone,
    kind: "appointment_moved",
    body,
    customerName: appt.customer.name,
  });

  return NextResponse.json(result);
}
