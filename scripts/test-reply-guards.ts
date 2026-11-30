/** Checks on the agent's reply before it is sent, and the wordings behind them (25.11.2026). No DB, no AI:
 *  npx tsx scripts/test-reply-guards.ts */
import { askedDays, againstTalkedDay, talkedDays } from "../src/lib/agent/talked-day";
import { answeredBefore, faqHash, matchFaqs } from "../src/lib/agent/faq-match";
import { targetDayIn } from "../src/lib/agent/move-flow";
import { dropInventedPhones, dropRepeatedWaitlistAsk, dropWaitlistForDayOff, emergencyReply, withAskOwnerPromise, withoutHtml, withRedFlag, claimsBooked, deniesHour, crisisReply, ignoresHour, hidesEmptyRange } from "../src/lib/agent/reply-guards";
import { staffFirst, staffShort } from "../src/lib/agent/staff-label";
import { askedWindow, namedServices, workDaysIn, pickedHour } from "../src/lib/agent/availability-snapshot";
import { correctHebrewWeekdayLabels, lastTurn, policyGapGuidance, situationalGuidance } from "../src/lib/agent/customer-agent";
import { aboutHisAppointment, asksToCancel, cancelBesideNewTime, finishBy, hourInWords, namedHour, sameHour, yesToCancelAndRebook, nameAtEnd, nameWithRequest, offeredHour, priceQuestion, requestBesideName, requestBesideYes, wantsIfOpens } from "../src/lib/agent/mixed-messages";
import { foreignLang } from "../src/lib/agent/reply-language";
import { writesAsMan } from "../src/lib/agent/customer-gender";
import { catalogIds, nearestId, realId } from "../src/lib/agent/repair-ids";
import { vocabFor } from "../src/lib/vocab";
import { addDaysISO, getBusinessNow } from "../src/lib/utils";
import { agentReplyForType } from "../src/lib/type-wording";
import { looksLikeProspect } from "../src/lib/agent/sales-agent";
import { existingFirst, mentioned } from "../src/lib/agent/existing-appointment";

let failed = 0;
const eq = (what: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "✓" : "✗"} ${what}${ok ? "" : `: ${JSON.stringify(got)}`}`);
};

eq("an invented phone is taken out", dropInventedPhones("לגרר תוכל לפנות לרכב הצלה (04-6500600) או לביטוח", "050-1234567"), "לגרר תוכל לפנות לרכב הצלה או לביטוח");
eq("the business's phone stays", dropInventedPhones("התקשר 050-1234567", "טלפון: 972501234567"), "התקשר 050-1234567");
eq("101 and prices stay", dropInventedPhones("חייג 101, עולה 1200 שקל ב-16:00", ""), "חייג 101, עולה 1200 שקל ב-16:00");

eq("the waitlist is asked once", dropRepeatedWaitlistAsk("כן, בוט של המספרה\nרוצה שארשום אותך לרשימת המתנה אצל משה לראשון?", ["רוצה שאעדכן אותך אם יתפנה אצל משה ביום ראשון?"], "זה בוט?"), "כן, בוט של המספרה");
eq("another day is another offer", dropRepeatedWaitlistAsk("רוצה שאעדכן אותך אם יתפנה ביום שלישי?", ["רוצה שאעדכן אותך אם יתפנה ביום ראשון?"], "ומה עם שלישי?"), "רוצה שאעדכן אותך אם יתפנה ביום שלישי?");
eq("he said yes", dropRepeatedWaitlistAsk("רוצה שארשום אותך לרשימת המתנה לראשון?", ["רוצה שאעדכן אותך אם יתפנה בראשון?"], "כן"), "רוצה שארשום אותך לרשימת המתנה לראשון?");

eq("an emergency always has the number", emergencyReply("פנה מיד לחדר מיון"), { reply: "פנה מיד לחדר מיון\n\nמד\"א: 101", emergency: true });
eq("sent to 101", emergencyReply("התקשרי עכשיו ל-101").emergency, true);
eq("a mention is not an emergency", emergencyReply("מקווה שהכל בסדר בחדר המיון, לבטל את התור?").emergency, false);
eq("a price is not an emergency", emergencyReply("המחיר 101 ₪").emergency, false);
eq("the lost promise is said", withAskOwnerPromise("בינתיים, רוצה לקבוע?", true), "אני בודק את זה וחוזר אליך.\n\nבינתיים, רוצה לקבוע?");

eq("a title is not a name", [staffShort('ד"ר רון גל'), staffFirst('ד"ר רון גל'), staffShort("יאיר בוחבוט")], ['ד"ר רון', "רון", "יאיר"]);
eq("the asked hours", [["מחר בערב?"], ["ב17:00 אצל רז"], ["תור"]].map(t => askedWindow(t, "2026-11-25")), [{ from: 1020, to: 1440 }, { from: 960, to: 1170 }, null]);
const cuts = [{ id: "cut", name: "תספורת" }, { id: "both", name: "תספורת + זקן" }, { id: "kid", name: "תספורת ילד" }];
eq("the named treatment", ["תספורת רגילה", "בעצם תספורת וזקן", "תספורת בלי זקן"].map(t => namedServices(t, cuts)[0]), ["cut", "both", "cut"]);

const owners = ["אני בעלת מספרת נשים ברחובות, זה מתאים לי?", "יש לי 4 ספריות וכל אחת עושה משהו אחר", "יש לי סטודיו לציפורניים, איך זה עובד?", "אני רופא משפחה, יש לכם פתרון למרפאה?", "מרפאת שיניים, זה עובד אצלנו?", "יש לי מוסך, רלוונטי?", "מאמן כושר, יש לי גם שיעורים קבוצתיים", "אנחנו בעלים של מכון יופי"];
const customers = ["12:00 מתאים לי", "זה מתאים לי", "תספורת לבעל שלי", "אני צריכה תור לציפורניים", "יש לי תור מחר?", "יש לכם תספורת גברים?", "זה בסדר, 17:00", "הבעל שלי רוצה תספורת", "אפשר אצל מיכל?"];
eq("a business owner leaves the demo", owners.filter(t => !looksLikeProspect(t, "demo")), []);
eq("a customer stays in it", customers.filter(t => looksLikeProspect(t, "demo")), []);

const days = workDaysIn("(ימי עבודה קבועים: משה שני, שלישי | ד\"ר רון ראשון (יום אחר = לא עובדים בו))");
eq("the work days are read back", days, [{ name: "משה", days: ["שני", "שלישי"] }, { name: "ד\"ר רון", days: ["ראשון"] }]);
eq("no waitlist for a day off", dropWaitlistForDayOff("בסדר.\nרוצה שאעדכן אותך אם יתפנה אצל משה ביום ראשון?", days), "בסדר.");
eq("a work day keeps it", dropWaitlistForDayOff("רוצה שאעדכן אותך אם יתפנה אצל משה ביום שני?", days), "רוצה שאעדכן אותך אם יתפנה אצל משה ביום שני?");
eq("no html", withoutHtml("מה שמו?\n<br>\n(על שמך)"), "מה שמו?\n\n(על שמך)");
const clinic = vocabFor("other");
eq("nothing written about the funds", policyGapGuidance("אתם עובדים עם מכבי?", "תשלום: אשראי", clinic).includes("קופות חולים"), true);
eq("written", policyGapGuidance("אתם עובדים עם מכבי?", "עובדים עם מכבי וכללית", clinic), "");
eq("slang is not a brother", situationalGuidance("אהלן אחי יש משהו מחר?", [], undefined, true), "");
eq("a brother is", situationalGuidance("תור לי ולאחי", [], undefined, true) !== "", true);
eq("DOMINANT's guidance is as it was", situationalGuidance("אהלן אחי יש משהו מחר?", []) !== "", true);
// Two things in one message.
eq("a request beside a yes", ["כן תודה. אגב כמה זה?", "כן. אפשר להביא את הילדה?", "כן\nותבטלי את של יום שני"].map(requestBesideYes), ["אגב כמה זה?", "אפשר להביא את הילדה?", "ותבטלי את של יום שני"]);
eq("a yes alone", ["כן", "כן תודה", "מאשר 👍", "כן רק תספורת בלי זקן", "סבבה אחי נתראה", "לא, כמה זה?"].map(requestBesideYes), [null, null, null, null, null, null]);
eq("a name beside a question", ["קרן אור, רגע כמה זה ומה הכתובת?", "לוי. אז גדול זה בסדר?", "לא, יש מאוחר יותר?"].map(t => nameWithRequest(t)?.name ?? null), [{ full: "קרן אור" }, { partial: "לוי" }, null]);
eq("a name at the end", ["ראשון ב11, מורן שי", "ראשון בבוקר 9:30, זיו הראל", "מחר ב10, בלי זקן", "ב10 אצל דנה", "מחר, דנה לוי"].map(nameAtEnd), ["מורן שי", "זיו הראל", null, null, null]);
eq("cancel beside a new time", [["18:30 ותבטל לי את רביעי", "11:00"], ["08:30. ואז את ביום ראשון תבטלי", "09:00"], ["לבטל את התור של 11:00", "11:00"], ["לבטל את 26.11", "11:00"], ["לבטל בבקשה", "11:00"]].map(([t, c]) => cancelBesideNewTime(t, c)), [true, true, false, false, false]);
eq("asks to cancel", ["18:30 ותבטל לי את רביעי", "ואז את ראשון תבטלי", "אל תבטל", "אם מישהו מבטל תעדכן", "עד מתי אפשר לבטל?", "14 לבטל, משהו יתפנה אשמח", "אז תבטל את מחר ותקבע להיום ב15:30?", "אפשר לבטל?", "לא לבטל, להשאיר"].map(asksToCancel), [true, true, false, false, false, true, true, false, false]);
eq("what he would rather have", ["תקבעי לי בינתיים מחר ב10 ואם מתפנה היום אחרי 16 תגידי. ענת צור", "ואם מתפנה משהו תעדכן", "מחר ב10"].map(wantsIfOpens), ["היום אחרי 16", "משהו מוקדם יותר", null]);
eq("a question beside the name", [requestBesideName("קרן אור, רגע כמה זה ומה הכתובת?"), requestBesideName("קרן אור, תודה"), requestBesideName("קרן אור")], ["רגע כמה זה ומה הכתובת?", null, null]);
eq("a price question in any language", ["9:30 подходит\nменя зовут Ольга\nсколько стоит?", "13:30 تمام\nقديش السعر؟", "Noam Levi\nhow much is it?", "9:30 подходит\nменя зовут Ольга"].map(priceQuestion), ["сколько стоит?", "قديش السعر؟", "how much is it?", null]);
eq("the offered hour", [offeredHour("רשום ב-12:30. רוצה שאזיז אותו ל-11:30?", "12:30"), offeredHour("יש 10:00 או 11:00, מה עדיף?", "12:30"), offeredHour("להזיז את התור?", "12:30")], ["11:30", null, null]);
const ids = ["0e9e10ce-ad55-46c1-822f-15d3e3c0c8d0", "efbf1a36-a8a9-4c71-9c26-ff4937da7b17"];
eq("an id with one slip", [nearestId("0e9e10ce-ad55-46c1-822f-15d3e3c0b8d0", ids), nearestId(ids[1], ids), nearestId("11111111-ad55-46c1-822f-15d3e3c0c8d0", ids), nearestId("רז", ids)], [ids[0], null, null, null]);
eq("must finish by", ["חייב לצאת עד 14", "אני חייבת לצאת ב1 אין משהו לפני?", "לסיים לפני 13:30", "אפשר ב14?", "ללכת ב30.11"].map(finishBy), [840, 780, 810, null, null]);
eq("about his appointment", [aboutHisAppointment("תקוע עם פנצ'ר", true) !== "", aboutHisAppointment("תקוע עם פנצ'ר", false), aboutHisAppointment("שיניתי ל11:30", true).includes("לא נשמר"), aboutHisAppointment("תודה", true)], [true, "", true, ""]);

const clinicWords = { ...vocabFor("other"), staff: "רופא", other: "אחר" };
eq("yes to cancel and rebook", [["כן", "לבטל את התור ב-18:00 ולקבוע ב-20:00?"], ["כן", "לבטל את התור ב-18:00?"], ["כן 21:00", "לבטל את התור ב-18:00 ולקבוע ב-20:00?"], ["לא", "לבטל את התור ב-18:00 ולקבוע ב-20:00?"]].map(([t, q]) => yesToCancelAndRebook(t, q, "18:00")), ["20:00", null, null, null]);
eq("the day a question moves to", ["להזיז את התור שלך משני 30.11 בשעה 10:00 לרביעי 2.12 בשעה 09:00?", "לבטל את התור ב-18:00 ולקבוע ב-20:00?", "לבטל ולקבוע ב-1.12 או ב-2.12 ב-9:00?", "לבטל את שני ולקבוע חמישי ב-9:00?"].map(q => targetDayIn(q, "2026-11-30", "2026-11-25")), ["2026-12-02", "2026-11-30", null, "2026-11-26"]);
eq("an hour in words", ["אפשר שלוש ועשרה במקום?", "רבע לחמש", "ארבע וחצי", "בשעה עשר וחצי", "אחת עשרה ורבע", "יש שלוש ילדות", "רבע לאחת", "טוב אז שלוש, ניב כץ"].map(hourInWords), ["3:10", "4:45", "4:30", "10:30", "11:15", null, "12:45", "3:00"]);
eq("the hour he names", ["ב15:10, אורי", "אחרי 17:00", "15:00 או 16:00", "אז שלוש, ניב כץ", "כן"].map(namedHour), ["15:10", null, null, "3:00", null]);
eq("the same hour", [["3:00", "15:00"], ["3:00", "15:45"], ["15:00", "15:00"], ["12:30", "12:30"]].map(([a, b]) => sameHour(a, b)), [true, false, true, true]);
eq("another staff member in the business's words", [agentReplyForType("יום אחר או ספר אחר?", clinicWords), agentReplyForType("יש לך מספר אחר?", clinicWords), agentReplyForType("ספר אחר", vocabFor("barber_men"))], ["יום אחר או רופא אחר?", "יש לך מספר אחר?", "ספר אחר"]);
const WED = "2026-11-25";
const asked = (t: string, around?: string) => askedDays(t, WED, around ?? null).days.join();
eq("the day he asks for", ["ביום שלישי אחהצ אפשר?", "רביעי הבא ב16:00", "אפשר רביעי?", "חמישי הבא בבוקר", "3.12 ב11 ותבטלו את השלישי", "שני תורים למחר", "ביקור ראשון", "תור לרז שלישי או רביעי"].map(t => asked(t)), ["2026-12-01", "2026-12-02", "2026-12-02", "2026-12-03", "2026-12-03", "2026-11-26", "", "2026-12-01,2026-12-02"]);
eq("the week in talk", [asked("בעצם אני לא יכול בשלישי תעשה לי רביעי", "2026-12-01"), asked("התכוונתי ללחמישי לא לרביעי", "2026-12-02")], ["2026-12-02", "2026-12-03"]);
eq("a day in passing", ["חמישי ב10 ואם מתפנה היום תעדכנו", "התור על שם רותי לא דור. ושלי ביום שני לא זז נכון?"].map(t => asked(t)), ["2026-11-26", ""]);
eq("next week, open, mismatch", [askedDays("כמו תמיד לשבוע הבא", WED).week, askedDays("הכי קרוב שיש", WED).open, askedDays("יום שלישי 2.12", WED).mismatch?.weekday], [true, true, "שלישי"]);
const chat = talkedDays([{ role: "user", content: "אז 17:30" }, { role: "assistant", content: "יש 17:15 או 17:30" }, { role: "user", content: "ביום שלישי אפשר?" }], WED);
eq("a proposal for another day", [againstTalkedDay(chat, "2026-11-29") === null, againstTalkedDay(chat, "2026-12-01") === null], [false, true]);
eq("the picked hour", [["5", [1020], []], ["ב12", [], [720]], ["4 ורבע", [], [975]], ["1830 כמו שביקשתי", [], []], ["6. בר חזן", [1080], []], ["3", [900], []], ["אחרי 17", [], []], ["אז 17:30", [], []]].map(([t, o, f]) => pickedHour(t as string, o as number[], f as number[])), [1020, 720, 975, 1110, 1080, 900, null, 1050]);
eq("claims a booking", ["סגור ✅, בנייה מחר ב-10:00", "עזרה ראשונה מחר בשעה 09:30 אצל ד\"ר יוסי - קבוע! 🦷", "מעולה, התור נקבע! ביום ראשון", "יש 10:00, לקבוע?", "סגור, קבעתי לך מחר? מאשר?"].map(claimsBooked), [true, true, true, false, false]);
eq("not a name", [nameAtEnd("ליום שני ארבע וחצי, הברך הורגת אותי"), nameAtEnd("טוב אז שלוש, ניב כץ"), nameAtEnd("ראשון ב11, מורן שי")], [null, "ניב כץ", "מורן שי"]);
eq("the hour before the question", offeredHour("רשום שני 12:40. שלישי 17:00 לא נשמר. רוצה שאזיז עכשיו?", "12:40"), "17:00");
eq("more hours he names", ["9 וחצי אפשר?", "אז 930 נכון", "1830 בטוח אין?", "כמה זה 150 ש״ח"].map(namedHour), ["9:30", "9:30", "18:30", null]);
eq("cancel in other words", [asksToCancel("ואז תורידי לי את של שני"), cancelBesideNewTime("ליום שלישי ב 18 תספורת ואת שני תבטל לי", "11:20")], [true, true]);
eq("a red flag", [withRedFlag("נציג יחזור אליך", "הלחי שלי נפוחה ויש לי חום ואני בקושי בולע").includes("101"), withRedFlag("נציג יחזור אליך", "יש לי פריחה קלה"), withRedFlag("לך למיון", "לחץ בחזה")], [true, "נציג יחזור אליך", "לך למיון"]);
eq("offered hour with a date", offeredHour("רוצה שאעביר אותך עכשיו לשלישי 1.12 ב-14:30?", ""), "14:30");
eq("cancel beside a bare hour", [cancelBesideNewTime("ביום שלישי ב10 ותבטלו את של שני", "11:00"), cancelBesideNewTime("לבטל את התור של מחר ב10", "10:00")], [true, false]);
const DAY = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
const dayIn = (n: number) => DAY[new Date(`${addDaysISO(getBusinessNow().date, n)}T12:00:00Z`).getUTCDay()];
eq("מחר with the wrong weekday", correctHebrewWeekdayLabels(`הכי קרוב זה מחר ${dayIn(2)}. יש 09:00`), `הכי קרוב זה ביום ${dayIn(2)}. יש 09:00`);
eq("מחר with the right one", correctHebrewWeekdayLabels(`מחר ${dayIn(1)}, 09:00`), `מחר ${dayIn(1)}, 09:00`);
eq("מחר שני תורים stays", correctHebrewWeekdayLabels("מחר שני תורים פנויים"), "מחר שני תורים פנויים");
eq("a long dash after a date", agentReplyForType("ביום שני 30.11 — 10:00, 11:00", vocabFor("barber_men")), "ביום שני 30.11, 10:00, 11:00");
eq("a range keeps it", agentReplyForType("10:00 — 12:00", vocabFor("barber_men")), "10:00 — 12:00");
eq("denies a free hour", ["אצל רז ברביעי 2.12 יש לו 18:45 (18:30 לא פנוי אצלו).", "1830 בטוח אין", "אין 18:30 לתספורת וזקן, אבל לתספורת יש", "18:30 פנוי, מתאים?", "10:30 isn't actually an available slot"].map(r => deniesHour(r, r.includes("10:30") ? "10:30" : "18:30")), [true, false, false, false, true]);
eq("crisis line", ["אין לי כוח לחיות יותר, אפשר תור לרופאה?", "אין לי כוח לתור ארוך", "בא לי למות מהצחוק"].map(t => !!crisisReply("נציג יחזור אליך", t)), [true, false, false]);
eq("ignores his hour", [ignoresHour("רוצה לקבוע ב-13:00?", "15:00"), ignoresHour("מה השם המלא?", "15:00"), ignoresHour("15:00 אצל מיכל, לאשר?", "15:00")], [true, false, false]);
eq("an hour at the end of a sentence", [pickedHour("ביום ראשון ב12. שמי יפעת", [], []), pickedHour("ב12.5", [], [])], [720, null]);
eq("the short catalog id", [realId("0e9e10ce", ids), realId("0E9E10CE", ids), realId("11111111", ids), realId("0e9e10ce-ad55-46c1-822f-15d3e3c0b8d0", ids)], [ids[0], ids[0], null, ids[0]]);
eq("a short id stays whole when two share it", [catalogIds(ids)(ids[0]), catalogIds([ids[0], "0e9e10ce-0000-4000-8000-000000000000"])(ids[0])], ["0e9e10ce", ids[0]]);

eq("his language", ["16:40 please", "my name is Daniel Cohen", "ok", "Daniel Cohen", "שלום hi there", "All open appointments for יאיר בוחבוט for the next week", "אפשר תור אצל יוסי please thanks", "привет, хочу записаться завтра"].map(foreignLang), [null, "en", null, null, null, "en", null, "ru"]);
eq("a man writing to a women's place", [["אהלן אחי, צריך גבות"], ["וצריך לבוא לייעוץ לפני?\nשמי אורית פז"], ["אהלן, אבי. עשיתי אצלכם כבר ייעוץ"], ["כן מעולה\nאני אבי שושן והיא רינת"], ["עומר דהן"], ["תקבעי לי אצל אורי חמישי"], ["בעלי אבי רוצה גם"], ["אני צריכה ג'ל"], ["טל כהן"]].map(writesAsMan), [true, false, true, true, true, false, false, false, false]);
eq("his confirmation stays masculine", [agentReplyForType("רגע לפני:\nמאשר?", { customerFem: true } as never, true), agentReplyForType("רגע לפני:\nמאשר?", { customerFem: true } as never)], ["רגע לפני:\nמאשר?", "רגע לפני:\nמאשרת?"]);
const faqs = [{ question: "יש לכם קפה?", answer: "כן, יש קפה", keywords: null }, { question: "יש לכם שירותים?", answer: "כן", keywords: null },
  { question: "איזה קומה אתם?", answer: "בניין A, קומה 7", keywords: null }, { question: "יש לכם שעווה?", answer: "כן, במקום אחד", keywords: null },
  { question: "אפשר לצבוע אחרי החלקה?", answer: "שבועיים אחרי קרטין", keywords: null }];
const kw = { ...faqs[0], keywords: `${faqHash(faqs[0])}|שתייה לשתות משקה אספרסו` };
eq("only the matching answer goes in", [matchFaqs("היי יש קפה אצלכם?", faqs), matchFaqs("באיזו קומה?", faqs), matchFaqs("עושים צבע אם עשיתי החלקה?", faqs), matchFaqs("אפשר תור מחר ב-10?", faqs)].map(r => r.map(f => f.question)),
  [["יש לכם קפה?"], ["איזה קומה אתם?"], ["אפשר לצבוע אחרי החלקה?"], []]);
eq("keywords find it, and an edited answer drops them", [matchFaqs("יש מה לשתות?", [kw]).length, matchFaqs("יש מה לשתות?", [{ ...kw, answer: "אין" }]).length], [1, 0]);
eq("already answered, strictly", [answeredBefore("הלקוח שואל אם יש לכם קפה", faqs)?.question, answeredBefore("הלקוח שואל אם אפשר להגיע עם כלב", faqs)?.question ?? null], ["יש לכם קפה?", null]);
const sun = "2026-11-29";
eq("'שלישי הבא' is next week's", [askedDays("יום שלישי הבא בבוקר", sun).days, askedDays("יום שלישי הבא בבוקר", sun).firm, askedDays("שלישי הקרוב", sun).days, askedDays("שלישי הבא 1.12", sun).firm], [["2026-12-08"], true, ["2026-12-01"], false]);
const said = talkedDays([{ role: "user", content: "12:30" }, { role: "assistant", content: "ביום שלישי הבוקר יש 12:00 או 12:30" }, { role: "user", content: "יום שלישי הבא בבוקר" }], sun);
const full = talkedDays([{ role: "user", content: "כן" }, { role: "assistant", content: "ב-8.12 אין, יש ב-1.12 ב-12:30" }, { role: "user", content: "יום שלישי הבא בבוקר" }], sun);
eq("his day was full and he took the other", againstTalkedDay(full, "2026-12-01"), null);
eq("the agent naming this Tuesday does not make it his", [againstTalkedDay(said, "2026-12-01") !== null, againstTalkedDay(said, "2026-12-08")], [true, null]);
eq("the agent's last turn, his own newest message already in history", lastTurn([{ role: "user", content: "יום שלישי הבא" }, { role: "assistant", content: "יש:" }, { role: "assistant", content: "12:00 או 12:30" }, { role: "assistant", content: "מה מתאים לך?" }, { role: "user", content: "12:30" }]), "יש:\n12:00 או 12:30\nמה מתאים לך?");
eq("he picks one of the hours offered in the turn", deniesHour("אין 12:30 ביום שלישי, זה אצל יאיר הרוש שיש לו 12:00. מתאים לך 12:00?", "12:30"), true);
eq("hours given as the morning he asked, when it has none", ["ביום שלישי הבוקר יש:\n12:00 או 12:30\nמה מתאים לך?", "בבוקר אין, הכי מוקדם 12:00", "ביום שלישי הכי מוקדם שיש זה 12:00.", "מעולה, קבעתי"].map(hidesEmptyRange), [true, false, false, false]);

// He already holds one (DOMINANT 30.11.2026, Or: "תור ליאיר ששכח לקבוע לי" → a second one a day before it).
const or = { date: "2026-12-03", startTime: "11:30", staffName: "יאיר בוחבוט" }, mon = "2026-11-30";
const ex = (reply: string, incoming = "תור ליאיר ששכח לקבוע לי", history: string[] = [], turnTools: string[] = []) => existingFirst({ reply, incoming, history, existing: or, today: mon, turnTools });
eq("hours offered beside his appointment become the question", ex("אצל יאיר בוחבוט יש מקום רק ברביעי 2.12 ב-11:30 ובשני 7.12 ב-11:30.\n\nמה מתאים?"), "יש לך כבר תור ביום חמישי 3.12 ב-11:30 אצל יאיר.\n\nרוצה תור נוסף, או להזיז את הקיים?");
eq("the confirmation says it is an extra one", ex("אור, רגע לפני שאני קובע לך את זה סופית: תספורת אצל יאיר בוחבוט מחרתיים בשעה 11:30\nמאשר?", "רביעי ב11:30"), "יש לך כבר תור ביום חמישי 3.12 ב-11:30 אצל יאיר. זה יהיה תור נוסף.\n\nאור, רגע לפני שאני קובע לך את זה סופית: תספורת אצל יאיר בוחבוט מחרתיים בשעה 11:30\nמאשר?");
eq("said once, not again", ex("יש רביעי ב-12:00", "נוסף", ["יש לך כבר תור ביום חמישי 3.12 ב-11:30 אצל יאיר."]), null);
eq("a move, a cancel, someone else, or a move tool: left alone", [ex("יש רביעי ב-12:00", "אפשר להזיז את התור לרביעי?"), ex("יש רביעי ב-12:00", "תבטל לי"), ex("יש רביעי ב-12:00", "תור לבן שלי"), ex("יש רביעי ב-12:00", "רביעי", [], ["request_appointment_move"])], [null, null, null, null]);
eq("no hours, or the opening hours: nothing to add", [ex("מה שלומך אור?", "היי"), ex("היום אנחנו פתוחים עד 20:00", "עד מתי אתם היום?")], [null, null]);
eq("his day said as 'מחר', '3.12' or 'חמישי'", [mentioned("מחר ב-11:30 אצל יאיר", or, "2026-12-02"), mentioned("ב-3.12 בשעה 11:30", or, mon), mentioned("רביעי ב-11:30", or, mon), mentioned("חמישי ב-12:30", or, mon)], [true, true, false, false]);

eq("his hour beside another day is not his appointment", ex("יש ברביעי 2.12 ב-11:30 או בחמישי ב-12:00. מה מתאים?"), "יש לך כבר תור ביום חמישי 3.12 ב-11:30 אצל יאיר.\n\nרוצה תור נוסף, או להזיז את הקיים?");
eq("'שנייה' is not Monday", mentioned("11:30 ברביעי, שנייה אני בודק", { ...or, date: "2026-12-07" }, mon), false);
eq("said in English", [mentioned("You already have an appointment on Thursday, Dec 3 at 11:30 with Yair.", or, mon), mentioned("Thursday 3 December, 11:30", or, mon)], [true, true]);
eq("the English confirmation keeps going", ex("Before I book it: haircut with Yair on Wednesday at 11:30\nConfirm?", "wednesday 11:30")?.endsWith("Confirm?"), true);
eq("change, 'ותבטל', 'ולבן שלי', 'עוד תור': left alone", [ex("יש רביעי ב-12:00", "אפשר לשנות לשעה אחרת?"), ex("יש רביעי ב-12:00", "ותבטל את מה שיש לי"), ex("יש רביעי ב-12:00", "לי ולבן שלי"), ex("יש רביעי ב-12:00", "אני רוצה עוד תור לשבוע הבא")], [null, null, null, null]);

process.exit(failed ? 1 : 0);
