/** The anti-ban gates of 4.12.2026 (wa-safety-settings, wa-links, wa-gate, wa-verify-use,
 *  reminder-timing, the "1 / 2" parser). No DB, no sends:
 *  npx tsx scripts/test-wa-safety.ts */
import { stripLinks, withoutProactiveLinks, hasApptAsk } from "../src/lib/messaging/wa-links";
import { mayReach, paceGapMs, inWindow, gapFor, countsTowardCap, strictVerdict } from "../src/lib/messaging/wa-gate";
import { waVerifyEveryBooking, waDailyCap } from "../src/lib/messaging/wa-safety-settings";
import { phoneVerifyOff, outboundOtpEnabled, loginOtpEnabled } from "../src/lib/otp-session";
import { usable } from "../src/lib/wa-verify-use";
import { parseConfirmReply } from "../src/lib/confirmations";
import { reminder24hAt } from "../src/lib/reminder-timing";

let failed = 0;
const eq = (what: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "✓" : "✗"} ${what}${ok ? "" : `: ${JSON.stringify(got)}`}`);
};
const S = (o: object) => ({ settings: JSON.stringify(o) });
const now = Date.parse("2026-12-04T10:00:00Z");
const daysAgo = (d: number) => new Date(now - d * 86_400_000);

// ── Links ──
const reminder = "היי דני 👋\nמחר יש לך תור\n\nלצפייה או ביטול תור:\nhttps://app.dominantbarber.com/s/abc123";
eq("a manage link and its label go", stripLinks(reminder), "היי דני 👋\nמחר יש לך תור");
eq("a link inside a line leaves the words", stripLinks("לקביעה כאן https://x.co/b עכשיו"), "לקביעה כאן עכשיו");
const r = withoutProactiveLinks(reminder, "reminder_24h");
eq("a reminder gets the 1 / 2 ask instead", hasApptAsk(r) && !r.includes("http"), true);
eq("an existing 1 / 2 ask is not doubled", withoutProactiveLinks("תור מחר\nלאישור התור השב 1 · לביטול השב 2\nhttps://a.b/c", "reminder_24h"), "תור מחר\nלאישור התור השב 1 · לביטול השב 2");
const w = withoutProactiveLinks("בשורות טובות! התפנה תור\n👇 קביעת תור:\nhttps://a.b/book", "waitlist_notify");
eq("a waitlist offer asks to reply", !w.includes("http") && !w.includes("קביעת תור:") && /תשיב|לענות/.test(w), true);
eq("no link, no change", withoutProactiveLinks("תודה שביקרת", "post_every_visit"), "תודה שביקרת");

// ── 30-day inbound gate ──
eq("wrote 10 days ago: reached", mayReach({ now, lastInboundAt: daysAgo(10), bookedAt: null, inboundBeforeBooking: false }), true);
eq("wrote 31 days ago: not reached", mayReach({ now, lastInboundAt: daysAgo(31), bookedAt: null, inboundBeforeBooking: false }), false);
eq("never wrote: not reached", mayReach({ now, lastInboundAt: null, bookedAt: daysAgo(40), inboundBeforeBooking: false }), false);
eq("booked from his own message 40 days ago: reached", mayReach({ now, lastInboundAt: daysAgo(40), bookedAt: daysAgo(40), inboundBeforeBooking: true }), true);

// ── Strict new line ──
eq("reminder of a WhatsApp booking goes", strictVerdict("reminder_24h", false, true), null);
eq("reminder of any other booking is skipped", strictVerdict("reminder_24h", false, false), "not_booked_via_wa");
eq("2h reminder of an old booking is skipped", strictVerdict("reminder_2h", false, false), "not_booked_via_wa");
eq("waitlist, win-back, nudges, broadcasts, staff notices are skipped", ["waitlist_notify", "reengage", "rhythm_nudge", "post_every_visit", "referral_thankyou", "broadcast", "agent_followup", "appointment_moved"].map(k => strictVerdict(k, false, false)), Array(8).fill("strict_line_blocked"));
eq("the answer to his '2' goes", strictVerdict("appointment_cancelled", true, false), null);
eq("owner reports and typed messages go", [strictVerdict("report_daily", false, false), strictVerdict("manual", false, false)], [null, null]);
eq("login code only with waLoginOtp, booking code never", [loginOtpEnabled({ ...S({ waVerifyEveryBooking: true, waLoginOtp: true }), messagingProvider: "evolution" }), outboundOtpEnabled({ ...S({ waVerifyEveryBooking: true, waLoginOtp: true }), messagingProvider: "evolution" }), loginOtpEnabled({ ...S({}), messagingProvider: "evolution" })], [true, false, false]);

// ── Pacing and cap ──
const gaps = ["a", "b1", "c2c", "d3d3", "e4e4e"].map(paceGapMs);
eq("gap 20 to 90 s", gaps.every(g => g >= 20_000 && g <= 90_000), true);
eq("gap fixed per row", paceGapMs("row-1"), paceGapMs("row-1"));
eq("he wrote 3h ago: inside the window", inWindow(new Date(now - 3 * 3_600_000), now), true);
eq("he wrote 25h ago: outside", inWindow(new Date(now - 25 * 3_600_000), now), false);
eq("an answer waits seconds", gapFor(S({ waPacing: true }), "x", 60_000, true), 5_000);
eq("pacing off keeps the line's gap", gapFor(S({}), "x", 60_000, false), 60_000);
eq("an answer is not counted", countsTowardCap(S({ waPacing: true }), "confirmation", true), false);
eq("a cold reminder is counted", countsTowardCap(S({ waPacing: true }), "reminder_24h", false), true);
eq("a report to the owner is not counted", countsTowardCap(S({ waPacing: true }), "report_daily", false), false);
eq("cap default 150, set 80", [waDailyCap(S({})), waDailyCap(S({ waDailyCap: 80 }))], [150, 80]);

// ── Every booking verified ──
const every = S({ waVerifyEveryBooking: true, noPhoneVerify: true, outboundOtp: true });
eq("every-booking wins over noPhoneVerify and outboundOtp", [waVerifyEveryBooking(every), phoneVerifyOff(every), outboundOtpEnabled({ ...every, messagingProvider: "evolution" })], [true, false, false]);
eq("off by default", [waVerifyEveryBooking(S({})), phoneVerifyOff(S({ noPhoneVerify: true }))], [false, true]);
const row = { businessId: "b", phone: "972501234567", status: "verified", verifiedAt: new Date(now - 5 * 60_000) };
eq("a fresh message books", usable(row, "b", "972501234567", now), true);
eq("used once: no second booking", usable({ ...row, status: "booked" }, "b", "972501234567", now), false);
eq("another phone cannot use it", usable(row, "b", "972509999999", now), false);
eq("another business cannot use it", usable(row, "c", "972501234567", now), false);
eq("40 minutes later it is stale", usable({ ...row, verifiedAt: new Date(now - 40 * 60_000) }, "b", "972501234567", now), false);
eq("no verification (cookie token): refused", usable(null, "b", "972501234567", now), false);

// ── 1 / 2 replies ──
eq("1, מאשר, מאשרת confirm", ["1", "מאשר", "מאשרת", " 1. "].map(parseConfirmReply), ["confirm", "confirm", "confirm", "confirm"]);
eq("2 cancels", parseConfirmReply("2"), "cancel");
eq("other text is not an answer", ["12", "מחר", "2 אנשים"].map(parseConfirmReply), [null, null, null]);

// ── Day-before reminder time ──
const d = new Date("2026-12-10T00:00:00Z");
eq("default: 24h before", reminder24hAt(d, "10:00", null).toISOString(), "2026-12-09T08:00:00.000Z");
eq("evening before: an 08:00 slot at 18:00", reminder24hAt(d, "08:00", JSON.stringify({ reminderEveningBefore: true })).toISOString(), "2026-12-09T16:00:00.000Z");
eq("evening before: a 22:00 slot at 19:30", reminder24hAt(d, "22:00", JSON.stringify({ reminderEveningBefore: true })).toISOString(), "2026-12-09T17:30:00.000Z");

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
