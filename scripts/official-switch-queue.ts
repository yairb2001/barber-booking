/**
 * Moving a business to official WhatsApp: its queue was built for the old line
 * (24h + 2h reminders, retries of failed sends). Drop every scheduled reminder,
 * then rebuild one confirmation per upcoming appointment (msg-flow hour).
 * Nothing that is already late is resent.
 *   npx tsx scripts/official-switch-queue.ts <slug>          (dry run)
 *   npx tsx scripts/official-switch-queue.ts <slug> --apply
 */
import { prisma } from "../src/lib/prisma";
import { sweepReminders } from "../src/lib/reminders-sweep";

(async () => {
  const [slug, flag] = process.argv.slice(2);
  const b = await prisma.business.findUnique({ where: { slug }, select: { id: true, messagingProvider: true } });
  if (!b) throw new Error(`no business ${slug}`);
  const now = new Date();
  const queued = await prisma.messageLog.findMany({ where: { businessId: b.id, status: "scheduled" }, select: { id: true, kind: true, scheduledFor: true, appointmentId: true } });
  const late = queued.filter(q => q.scheduledFor && q.scheduledFor < now).length;
  const appts = new Set(queued.filter(q => q.appointmentId && q.scheduledFor && q.scheduledFor >= now).map(q => q.appointmentId!));
  console.log({ provider: b.messagingProvider, scheduled: queued.length, alreadyLate: late, upcomingAppointments: appts.size });
  if (flag !== "--apply") return console.log("dry run");
  if (b.messagingProvider !== "meta_cloud") throw new Error("switch the business to meta_cloud first");
  const del = await prisma.messageLog.deleteMany({ where: { businessId: b.id, status: "scheduled" } });
  const ids = (await prisma.appointment.findMany({ where: { businessId: b.id, status: "confirmed", date: { gte: new Date(now.toISOString().slice(0, 10)) } }, select: { id: true } })).map(a => a.id);
  const r = await sweepReminders(now, { appointmentIds: ids });
  console.log({ dropped: del.count, confirmations: r.enqueued24 + r.enqueued2 });
})().finally(() => prisma.$disconnect());
