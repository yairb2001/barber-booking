// Turns on the anti-ban settings of 4.12.2026 for DOMINANT (merges into Business.settings).
// node --env-file=.env scripts/wa-safety-dominant.mjs          → shows the change, writes nothing
// node --env-file=.env scripts/wa-safety-dominant.mjs --apply  → writes it
// waInboundOnly (30-day gate) is left as it is: on 4.12 it would have cut 67 of 84 upcoming reminders.
import { PrismaClient } from "@prisma/client";

const DOMINANT = "c8e1ac89-32d1-4e00-b493-2e95aef4d8f2";
const CHANGE = {
  waVerifyEveryBooking: true,
  noPhoneVerify: false,
  waNoProactiveLinks: true,
  waPacing: true,
  waDailyCap: 80,
  reminderEveningBefore: true,
  reminder2hOnlyNoReply: true,
  // A new number (4.12.2026): only reminders and confirmation of WhatsApp bookings, no links; "התורים שלי" gets a code.
  waStrictLine: true,
  waLoginOtp: true,
};

const prisma = new PrismaClient();
const biz = await prisma.business.findUnique({ where: { id: DOMINANT }, select: { slug: true, settings: true } });
if (biz?.slug !== "dominant") throw new Error("DOMINANT not found");
const before = JSON.parse(biz.settings || "{}");
const after = { ...before, ...CHANGE };
for (const k of Object.keys(CHANGE)) console.log(`${k}: ${JSON.stringify(before[k])} -> ${JSON.stringify(after[k])}`);
if (process.argv.includes("--apply")) {
  // One statement, so a settings write elsewhere in between is never lost.
  await prisma.$executeRaw`UPDATE businesses SET settings = (COALESCE(NULLIF(settings, ''), '{}')::jsonb || ${JSON.stringify(CHANGE)}::jsonb)::text WHERE id = ${DOMINANT}`;
  console.log("applied");
} else console.log("dry run (add --apply to write)");
await prisma.$disconnect();
