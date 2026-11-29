/**
 * Swaps, moves and customer changes on a THROWAWAY business (messagingProvider "none": nothing leaves).
 * After each step the calendar and the queued reminders are checked: every reminder goes to the customer who is on
 * the appointment now, names him, and fires 2h before the slot it has now. Yair, 29.11.2026: reminders reached the
 * wrong person after swaps and after another customer was put on an appointment, and "בודק אם זה מתאפשר לי" moved
 * Yonatan's appointment as if he had said yes. Deletes everything it made and checks that nothing is left.
 *
 *   npx tsx --env-file=.env scripts/test-swap-game.ts
 */
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { addDaysISO, appointmentInstant, getBusinessNow } from "../src/lib/utils";
import { sweepReminders, phoneKey } from "../src/lib/reminders-sweep";
import { parseYesNo, handleAdminProposalReply } from "../src/lib/agent/appointment-swap";
import { PATCH as patchAppointment } from "../src/app/api/admin/appointments/[id]/route";
import { PATCH as patchCustomer } from "../src/app/api/admin/customers/[id]/route";
import { POST as proposeSwap } from "../src/app/api/admin/appointments/[id]/swap/route";

let failed = 0;
const eq = (what: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "✓" : "✗"} ${what}${ok ? "" : `: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`}`);
};

eq("yes / no / not yet", ["כן", "בודק אם זה מתאפשר לי", "אפשר", "לא", "אין בעיה", "לא מתאים", "כן אחי", "מתאפשר?", "סבבה תזיז", "רגע אני בודק", "לכן", "בסדר גמור", "👍", "כן?", "ok", "ממש לא", "וכן", "אולי",
  "לא בטוח, אבדוק", "כן, באיזה שעה?", "כןן", "אוקייי", "יאללה סגור", "מעולה", "למה לא", "לא משנה לי", "לא תודה", "אפשר?"].map(parseYesNo),
  ["yes", "unclear", "yes", "no", "yes", "no", "yes", "unclear", "yes", "unclear", "unclear", "yes", "yes", "unclear", "yes", "no", "yes", "unclear",
  "unclear", "yes", "yes", "yes", "yes", "yes", "yes", "yes", "no", "unclear"]);

async function main() {
  const biz = await prisma.business.create({ data: { name: "בדיקת החלפות", slug: `e2e-swap-${Date.now()}`, tier: "premium", messagingProvider: "none", features: JSON.stringify({ reminders: true, reminder_24h: true, reminder_2h: true }) } });
  const headers = { "x-session-business-id": biz.id, "x-session-role": "owner", "content-type": "application/json" };
  const call = (fn: (req: NextRequest, ctx: { params: { id: string } }) => Promise<Response>, id: string, method: string, body: unknown) =>
    fn(new NextRequest(`http://test/${id}`, { method, headers, body: JSON.stringify(body) }), { params: { id } }).then(async r => ({ status: r.status, json: await r.json().catch(() => null) }));
  try {
    const svc = await prisma.service.create({ data: { businessId: biz.id, name: "תספורת", price: 80, durationMinutes: 30 } });
    const [s1, s2] = await Promise.all([
      prisma.staff.create({ data: { businessId: biz.id, name: "ספר ראשון", phone: "0500000011", role: "owner" } }),
      prisma.staff.create({ data: { businessId: biz.id, name: "ספר שני", phone: "0500000012", role: "barber" } }),
    ]);
    for (const st of [s1, s2]) {
      await prisma.staffService.create({ data: { staffId: st.id, serviceId: svc.id } });
      for (let d = 0; d < 7; d++) await prisma.staffSchedule.create({ data: { staffId: st.id, dayOfWeek: d, isWorking: true, slots: JSON.stringify([{ start: "08:00", end: "23:00" }]) } });
    }
    const mkCust = (name: string, phone: string) => prisma.customer.create({ data: { businessId: biz.id, name, phone } });
    const [A, B, C, D, E] = await Promise.all([mkCust("אבי אלון", "972521110001"), mkCust("בני ברק", "972521110002"), mkCust("גדי גל", "972521110003"), mkCust("דני דור", "972521110004"), mkCust("אלי אמר", "972521110005")]);
    const day = addDaysISO(getBusinessNow().date, 1), date = new Date(day + "T00:00:00.000Z");
    const old = new Date(Date.now() - 3 * 86_400_000);
    const mk = (cid: string, sid: string, t: string, e: string) => prisma.appointment.create({ data: { businessId: biz.id, customerId: cid, staffId: sid, serviceId: svc.id, date, startTime: t, endTime: e, status: "confirmed", price: 80, createdAt: old } });
    const a1 = await mk(A.id, s1.id, "18:00", "18:30"), a2 = await mk(B.id, s1.id, "18:30", "19:00"), a3 = await mk(C.id, s1.id, "19:00", "19:30"), a4 = await mk(D.id, s2.id, "18:00", "18:30");
    const ids = [a1.id, a2.id, a3.id, a4.id];

    /** Each appointment as the calendar shows it, and the reminders waiting for it. */
    const check = async (step: string, want: Record<string, { who: { name: string; phone: string }; staff: string; time: string }>) => {
      for (const [label, w] of Object.entries(want)) {
        const id = { a1: a1.id, a2: a2.id, a3: a3.id, a4: a4.id }[label]!;
        const a = await prisma.appointment.findUniqueOrThrow({ where: { id }, include: { customer: true } });
        eq(`${step}: ${label} in the calendar`, [a.customer.name, a.staffId, a.startTime], [w.who.name, w.staff, w.time]);
        const rows = await prisma.messageLog.findMany({ where: { appointmentId: id, status: "scheduled" } });
        const expected = appointmentInstant(a.date, a.startTime).getTime() - 2 * 3_600_000;
        eq(`${step}: ${label} reminders go to him, name him, at his time`, rows.map(r => [phoneKey(r.customerPhone) === phoneKey(w.who.phone), r.body.includes(w.who.name.split(" ")[0]), r.kind !== "reminder_2h" || Math.abs((r.scheduledFor?.getTime() ?? 0) - expected) < 60_000]),
          rows.map(() => [true, true, true]));
        eq(`${step}: ${label} has a 2h reminder`, rows.some(r => r.kind === "reminder_2h"), true);
      }
    };

    await sweepReminders(new Date(), { appointmentIds: ids });
    await check("start", { a1: { who: A, staff: s1.id, time: "18:00" }, a2: { who: B, staff: s1.id, time: "18:30" }, a3: { who: C, staff: s1.id, time: "19:00" }, a4: { who: D, staff: s2.id, time: "18:00" } });

    // 1. Another customer put on an appointment in the calendar.
    eq("1. put אלי on 18:00", (await call(patchAppointment, a1.id, "PATCH", { customerId: E.id })).status, 200);
    await check("1", { a1: { who: E, staff: s1.id, time: "18:00" } });

    // 2. A customer's name edited.
    eq("2. rename בני", (await call(patchCustomer, B.id, "PATCH", { name: "בנימין ברק" })).status, 200);
    await check("2", { a2: { who: { name: "בנימין ברק", phone: B.phone }, staff: s1.id, time: "18:30" } });

    // 3. Dragged to another barber and hour.
    eq("3. move 18:00 to the second barber at 19:30", (await call(patchAppointment, a1.id, "PATCH", { staffId: s2.id, startTime: "19:30", endTime: "20:00" })).status, 200);
    await check("3", { a1: { who: E, staff: s2.id, time: "19:30" } });

    // 4. A swap offered from the calendar: גדי (19:00) is asked to trade with בנימין (18:30).
    eq("4. offer a swap", (await call(proposeSwap, a2.id, "POST", { candidates: [{ type: "swap", appointmentId: a3.id }] })).status, 201);
    await handleAdminProposalReply(biz.id, C.phone, "רגע, אני בודק");
    await check("4. not yet", { a2: { who: { name: "בנימין ברק", phone: B.phone }, staff: s1.id, time: "18:30" }, a3: { who: C, staff: s1.id, time: "19:00" } });
    await handleAdminProposalReply(biz.id, C.phone, "כן");
    await check("4. yes", { a2: { who: { name: "בנימין ברק", phone: B.phone }, staff: s1.id, time: "19:00" }, a3: { who: C, staff: s1.id, time: "18:30" } });

    // 5. Yonatan: a move offered, "בודק אם זה מתאפשר לי" is not a yes.
    eq("5. offer דני a move to 20:30", (await call(proposeSwap, a4.id, "POST", { candidates: [{ type: "move", staffId: s1.id, date: day, startTime: "20:30" }] })).status, 201);
    await handleAdminProposalReply(biz.id, D.phone, "בודק אם זה מתאפשר לי");
    await check("5. checking", { a4: { who: D, staff: s2.id, time: "18:00" } });
    await handleAdminProposalReply(biz.id, D.phone, "תזיז, אני אסתדר");
    await check("5. unclear again", { a4: { who: D, staff: s2.id, time: "18:00" } });
    await handleAdminProposalReply(biz.id, D.phone, "כן");
    await check("5. yes", { a4: { who: D, staff: s1.id, time: "20:30" } });

    // 6. Two customers traded by hand in the calendar (each put on the other's appointment).
    eq("6a. put אבי on 18:30", (await call(patchAppointment, a3.id, "PATCH", { customerId: A.id })).status, 200);
    eq("6b. put גדי on 19:00", (await call(patchAppointment, a2.id, "PATCH", { customerId: C.id })).status, 200);
    await check("6", { a3: { who: A, staff: s1.id, time: "18:30" }, a2: { who: C, staff: s1.id, time: "19:00" } });

    const sent = await prisma.messageLog.findMany({ where: { businessId: biz.id, status: { notIn: ["scheduled"] } }, select: { kind: true, customerPhone: true, status: true } });
    console.log(`messages that would have gone out: ${sent.length} (${Array.from(new Set(sent.map(m => m.kind))).join(", ")}); provider none, so none left`);
  } finally {
    await prisma.swapProposal.deleteMany({ where: { businessId: biz.id } });
    await prisma.slotHold.deleteMany({ where: { businessId: biz.id } });
    await prisma.messageLog.deleteMany({ where: { businessId: biz.id } });
    await prisma.conversationMessage.deleteMany({ where: { conversation: { businessId: biz.id } } });
    await prisma.conversation.deleteMany({ where: { businessId: biz.id } });
    await prisma.appointment.deleteMany({ where: { businessId: biz.id } });
    const staff = await prisma.staff.findMany({ where: { businessId: biz.id }, select: { id: true } });
    await prisma.staffSchedule.deleteMany({ where: { staffId: { in: staff.map(s => s.id) } } });
    await prisma.staffService.deleteMany({ where: { staffId: { in: staff.map(s => s.id) } } });
    await prisma.customer.deleteMany({ where: { businessId: biz.id } });
    await prisma.staff.deleteMany({ where: { businessId: biz.id } });
    await prisma.service.deleteMany({ where: { businessId: biz.id } });
    await prisma.business.delete({ where: { id: biz.id } });
    eq("cleanup: nothing left", await prisma.business.count({ where: { id: biz.id } }), 0);
  }
}

main().catch(e => { console.error(e); failed++; }).finally(async () => { await prisma.$disconnect(); process.exit(failed ? 1 : 0); });
