/**
 * Live test for private services (15.12.2026): only chosen customers see and book them.
 * Runs on the DEMO business with its own temporary customers/service; deletes everything it created.
 * Usage: npx tsx --env-file=<env with DATABASE_URL> scripts/test-private-services.ts
 */
import { PrismaClient } from "@prisma/client";
import { serviceVisibleTo, isPrivateServiceBlocked } from "../src/lib/private-services";
import { execTool } from "../src/lib/agent/customer-agent";

const prisma = new PrismaClient();
const BIZ = "ad8d79ef-33ea-4230-9c19-2ed01f0f3a96";
const DANI = "51bee769-02ee-4cec-965b-c175cd4ec589";
const PA = "0500000091", PB = "0500000092";
const NAME = "שירות פרטי לבדיקה";
let failed = 0;
const check = (label: string, ok: boolean) => { console.log(ok ? "PASS" : "FAIL", label); if (!ok) failed++; };

async function main() {
  const a = await prisma.customer.create({ data: { businessId: BIZ, name: "בדיקה א", phone: PA } });
  const b = await prisma.customer.create({ data: { businessId: BIZ, name: "בדיקה ב", phone: PB } });
  const svc = await prisma.service.create({
    data: { businessId: BIZ, name: NAME, price: 50, durationMinutes: 20, isVisible: false, privateCustomerIds: JSON.stringify([a.id]) },
  });
  await prisma.staffService.create({ data: { staffId: DANI, serviceId: svc.id } });
  const conv = await prisma.conversation.create({ data: { businessId: BIZ, phone: PA, agentType: "customer", status: "active", lastMessageAt: new Date() } });
  try {
    const names = async (cid: string | null) => (await prisma.service.findMany({ where: serviceVisibleTo(BIZ, cid), select: { name: true } })).map(s => s.name);
    check("visibleTo: allowed customer sees it", (await names(a.id)).includes(NAME));
    check("visibleTo: other customer does not", !(await names(b.id)).includes(NAME));
    check("visibleTo: stranger does not", !(await names(null)).includes(NAME));
    check("blocked: allowed customer not blocked", !(await isPrivateServiceBlocked(BIZ, svc.id, PA)));
    check("blocked: other customer blocked", await isPrivateServiceBlocked(BIZ, svc.id, PB));
    check("blocked: unknown phone blocked", await isPrivateServiceBlocked(BIZ, svc.id, "0500000099"));
    const normal = await prisma.service.findFirst({ where: { businessId: BIZ, isVisible: true }, select: { id: true } });
    check("blocked: normal service never blocked", !normal || !(await isPrivateServiceBlocked(BIZ, normal.id, PB)));

    const listA = await execTool("get_services", {}, BIZ, conv.id, PA);
    const listB = await execTool("get_services", {}, BIZ, conv.id, PB);
    const listAstaff = await execTool("get_services", { staffId: DANI }, BIZ, conv.id, PA);
    const listBstaff = await execTool("get_services", { staffId: DANI }, BIZ, conv.id, PB);
    check("bot get_services: allowed customer sees it", listA.includes(NAME));
    check("bot get_services: other customer does not", !listB.includes(NAME));
    check("bot get_services(staff): allowed sees it", listAstaff.includes(NAME));
    check("bot get_services(staff): other does not", !listBstaff.includes(NAME));

    const book = (phone: string) => execTool("book_appointment", { staffId: DANI, serviceId: svc.id, date: "2030-01-06", startTime: "10:00", customerName: "בדיקה ב" }, BIZ, conv.id, phone);
    const refused = await book(PB);
    check("bot book_appointment: other customer refused", refused.includes("לא קיים"));
    const apptCount = await prisma.appointment.count({ where: { serviceId: svc.id } });
    check("no appointment was created for the refused customer", apptCount === 0);
  } finally {
    await prisma.appointment.deleteMany({ where: { serviceId: svc.id } });
    await prisma.conversation.delete({ where: { id: conv.id } }).catch(() => {});
    await prisma.staffService.deleteMany({ where: { serviceId: svc.id } });
    await prisma.service.delete({ where: { id: svc.id } }).catch(() => {});
    await prisma.customer.deleteMany({ where: { id: { in: [a.id, b.id] } } });
  }
  console.log(failed ? `${failed} FAILED` : "ALL PASSED");
  process.exit(failed ? 1 : 0);
}
main().catch(async e => { console.error(e); process.exit(1); });
