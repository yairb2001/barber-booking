import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireOwnerOrSubManager, getRequestSession } from "@/lib/session";
import { senderStaffId } from "@/lib/native/owner-scope";
import { executeApprovedProposal } from "@/lib/appointments/swap-exec";

const OPEN_STATUSES = ["pending_response", "accepted_by_customer", "pending_staff_approval", "queued_next"];

/**
 * POST /api/admin/appointments/[id]/swap-direct   body: { otherAppointmentId }
 *
 * The owner swaps two customers who already agreed between themselves outside
 * the system: no proposal round, no customer approval. The swap runs at once
 * and sends NOTHING; the caller then asks the owner whether to message both
 * (notify-moved, once per appointment).
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const guard = await requireOwnerOrSubManager(req);
  if (guard) return guard;
  const session = getRequestSession(req)!;

  const { otherAppointmentId } = await req.json().catch(() => ({}));
  if (typeof otherAppointmentId !== "string" || otherAppointmentId === params.id) {
    return NextResponse.json({ error: "יש לבחור שני תורים שונים" }, { status: 400 });
  }

  const appts = await prisma.appointment.findMany({
    where: { id: { in: [params.id, otherAppointmentId] }, businessId: session.businessId },
    select: { id: true, status: true, customer: { select: { name: true } } },
  });
  if (appts.length !== 2) return NextResponse.json({ error: "התורים לא נמצאו" }, { status: 404 });
  const inactive = appts.find(a => !["confirmed", "pending"].includes(a.status));
  if (inactive) {
    return NextResponse.json({ error: `התור של ${inactive.customer.name} אינו פעיל` }, { status: 400 });
  }

  const busy = await prisma.swapProposal.findFirst({
    where: {
      status: { in: OPEN_STATUSES },
      OR: [
        { primaryAppointmentId: { in: [params.id, otherAppointmentId] } },
        { candidateAppointmentId: { in: [params.id, otherAppointmentId] } },
      ],
    },
    select: { id: true },
  });
  if (busy) {
    return NextResponse.json({ error: "לאחד התורים יש הצעת החלפה פתוחה. יש לסגור אותה קודם" }, { status: 409 });
  }

  const proposal = await prisma.swapProposal.create({
    data: {
      businessId: session.businessId,
      primaryAppointmentId: params.id,
      candidateAppointmentId: otherAppointmentId,
      kind: "swap",
      initiatedBy: "admin",
      status: "accepted_by_customer",
      createdByStaffId: await senderStaffId(session),
      expiresAt: new Date(Date.now() + 60_000),
      rawResponse: "החלפה ישירה על ידי הבעלים",
    },
    select: { id: true },
  });

  const result = await executeApprovedProposal(proposal.id, { silent: true });
  if (!result.ok) {
    await prisma.swapProposal.update({ where: { id: proposal.id }, data: { status: "cancelled" } });
    return NextResponse.json({ error: result.error }, { status: result.status ?? 400 });
  }
  return NextResponse.json({ ok: true, primary: result.primary, candidate: result.candidate });
}
