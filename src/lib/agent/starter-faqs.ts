/**
 * Ready questions and answers for each trade (28.11.2026, Yair: "תכתוב רק שאלות תשובות מוכנות לכל תחום, ואם בעל
 * העסק רוצה הוא משנה"). What is true in the trade in general, said as "בדרך כלל", never a fact of one business (its
 * parking, prices, payment) and never a safety answer (pregnancy, a reaction after a treatment): those go to a person.
 * A new business gets the ones of its domains at signup, and edits or deletes them on the agent screen.
 */
import { prisma } from "@/lib/prisma";
import type { BusinessType } from "@/lib/vocab";

type Qa = readonly [question: string, answer: string];

export const STARTER_FAQS: Partial<Record<BusinessType, ReadonlyArray<Qa>>> = {
  barber_men: [
    ["כל כמה זמן כדאי להסתפר?", "בדרך כלל כל 3 עד 4 שבועות. פייד קצר נשמר יפה כשבועיים עד שלושה."],
    ["צריך לחפוף לפני שבאים?", "לא צריך, אפשר להגיע כמו שאתה."],
    ["אפשר לשלוח תמונה של התספורת שאני רוצה?", "בטח, אפשר לשלוח פה תמונה או להראות לספר כשמגיעים."],
    ["מה ההבדל בין פייד לתספורת רגילה?", "בפייד הצדדים עוברים בהדרגה מקצר מאוד לארוך יותר למעלה. בתספורת רגילה הצדדים נשארים באורך אחיד יותר."],
  ],
  barber_women: [
    ["אפשר לצבוע אחרי החלקה?", "אחרי החלקת קרטין מחכים בדרך כלל כשבועיים לפני צבע, ועדיף לצבוע לפני ההחלקה. אחרי החלקה יפנית או כימית המעצבת צריכה לראות קודם את השיער."],
    ["כמה זמן לוקח צבע?", "בדרך כלל שעה וחצי עד שעתיים וחצי, לפי האורך והסוג. גוונים ובלייאז' לוקחים יותר."],
    ["צריך לחפוף לפני צבע?", "עדיף להגיע עם שיער שלא נחפף היום, יום או יומיים אחרי חפיפה."],
    ["כל כמה זמן צובעים שורש?", "בדרך כלל כל 4 עד 6 שבועות."],
    ["כמה זמן מחזיקה החלקה?", "החלקת קרטין מחזיקה בדרך כלל 3 עד 5 חודשים, לפי השיער והטיפול בבית."],
    ["מה ההבדל בין גוונים לבלייאז'?", "גוונים הם פסים שמתחילים מהשורש. בלייאז' נמרח ביד ומתחיל נמוך יותר, ולכן יוצא טבעי וגדל יפה יותר."],
  ],
  nails: [
    ["כמה זמן מחזיק לק ג'ל?", "בדרך כלל 3 עד 4 שבועות."],
    ["מה ההבדל בין לק ג'ל לבנייה?", "לק ג'ל נמרח על הציפורן הטבעית. בנייה מאריכה ומחזקת את הציפורן ולוקחת יותר זמן."],
    ["צריך להוריד את הלק הקודם לפני שבאים?", "בדרך כלל לא, ההסרה נעשית בתחילת התור."],
    ["כל כמה זמן עושים מילוי?", "בדרך כלל כל 3 עד 4 שבועות."],
    ["מה זה מניקור רוסי?", "מניקור יבש במכשיר, שמנקה את העור סביב הציפורן בדיוק. התוצאה נקייה ומחזיקה יותר."],
  ],
  cosmetics: [
    ["כל כמה זמן כדאי טיפול פנים?", "בדרך כלל פעם בחודש, כמו מחזור ההתחדשות של העור."],
    ["להגיע לטיפול פנים עם איפור?", "עדיף בלי. אם יש איפור, מורידים אותו בתחילת הטיפול."],
    ["אפשר להתאפר אחרי טיפול פנים?", "בדרך כלל עדיף לחכות עד למחרת."],
    ["מה ההבדל בין פילינג לטיפול פנים רגיל?", "פילינג מקלף את השכבה העליונה של העור. טיפול פנים רגיל מנקה ומזין. המטפלת ממליצה מה מתאים לעור."],
    ["כמה השיער צריך לגדול לשעווה?", "בערך חצי סנטימטר, כשבועיים עד שלושה אחרי גילוח."],
    ["מה עושים לפני הסרת שיער בלייזר?", "בדרך כלל מגלחים יום לפני, לא בשעווה ולא בפינצטה, ולא משתזפים שבועיים לפני."],
  ],
};

/** The ready answers of the business's domains, at signup only: an owner who already wrote his own keeps them. */
export async function addStarterFaqs(businessId: string, domains: ReadonlyArray<BusinessType>): Promise<void> {
  const qas = Array.from(new Set(domains)).flatMap(d => STARTER_FAQS[d] ?? []);
  if (!qas.length) return;
  const cfg = await prisma.agentConfig.upsert({ where: { businessId }, create: { businessId }, update: {}, select: { id: true, _count: { select: { faqs: true } } } });
  if (cfg._count.faqs) return;
  await prisma.agentFAQ.createMany({ data: qas.map(([question, answer], i) => ({ agentConfigId: cfg.id, question, answer, sortOrder: i })) });
}
