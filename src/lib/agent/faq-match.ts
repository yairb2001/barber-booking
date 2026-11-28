/**
 * Only the questions and answers that fit what the customer wrote go into the prompt (28.11.2026, Yair: "שזה יהפוך
 * לקוד מזהה כדי לא להעמיס"). Every answer the owner gives is kept, and a business that learns hundreds of them still
 * sends the agent only the two or three it needs now. An answer is found by the words of its question and by its
 * keywords (synonyms and slang, filled by faq-keywords.ts).
 */

/** Words that say nothing about the topic: they sit in almost every question. */
const STOP = new Set(("יש לכם לך לי אתם אתן את אתה אני זה זאת זו מה איך כמה האם אם של עם על גם או רק כל עוד כבר אפשר " +
  "רוצה רציתי צריך צריכה תור תורים היי הי שלום אהלן בבקשה תודה טוב בסדר אצלכם שלכם יהיה היה הוא היא מתי למה איפה " +
  "לא כן אבל ככה אז שם פה כאן מישהו משהו לקוח לקוחה הלקוח הלקוחה שואל שואלת").split(" "));

/** The few topics every business is asked about, by any of their words, from the first day (keywords come later). */
const TOPICS: ReadonlyArray<readonly [string, RegExp]> = [
  ["#מחיר", /^(?:מחיר|מחירים|עולה|עולים|עלות|תעריף|שקל|שקלים)$/],
  ["#תשלום", /^(?:תשלום|לשלם|משלמים|ביט|אשראי|מזומן|פייבוקס|העברה)$/],
  ["#שעות", /^(?:פתוחים|פתוח|פתוחה|סוגרים|נסגרים|שעות|פתיחה)$/],
  ["#חניה", /^(?:חניה|חנייה|לחנות|חונים|חניון)$/],
  ["#מקום", /^(?:כתובת|מיקום|נמצאים|קומה|בניין|רחוב)$/],
];

/** Hebrew glues ו ה ב ל מ ש כ to the word ("והקפה", "בחניה"): the word is kept both with and without them. */
export function topicWords(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().replace(/[^א-תa-z0-9\s]/g, " ").split(/\s+/)) {
    if (raw.length < 2 || STOP.has(raw)) continue;
    const forms = [raw];
    let w = raw;
    while (w.length > 3 && /^[והבלמשכ]/.test(w)) { w = w.slice(1); if (!STOP.has(w)) forms.push(w); }
    for (const f of forms) {
      out.add(f);
      for (const [topic, re] of TOPICS) if (re.test(f)) out.add(topic);
    }
  }
  return out;
}

export type Faq = { question: string; answer: string; keywords?: string | null };

/** The stored keywords line is "<hash of question+answer>|word word …": an edited answer has another hash, so its old
 *  keywords stop counting until they are filled again. */
export const faqHash = (f: Faq): string => {
  let h = 0;
  for (const ch of f.question + "\n" + f.answer) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return (h >>> 0).toString(36);
};
export const freshKeywords = (f: Faq): string => {
  const [hash, words = ""] = (f.keywords ?? "").split("|");
  return hash === faqHash(f) ? words : "";
};

/** The answers whose question or keywords share a topic word with his message, best first, at most `max`. */
export function matchFaqs<T extends Faq>(text: string, faqs: T[], max = 3): T[] {
  const asked = topicWords(text);
  if (!asked.size) return [];
  return faqs
    .map(f => {
      const own = topicWords(`${f.question} ${freshKeywords(f)}`), said = topicWords(f.answer);
      // A word of the question or the keywords counts twice a word of the answer ("בביט?" for "אמצעי תשלום: … ביט").
      return { f, hits: Array.from(asked).reduce((n, w) => n + (own.has(w) ? 2 : said.has(w) ? 1 : 0), 0) };
    })
    .filter(x => x.hits > 0)
    .sort((a, b) => b.hits - a.hits)
    .slice(0, max)
    .map(x => x.f);
}

/** For ask_owner: the business already answered this when most of that answer's question words are in his question.
 *  Stricter than matchFaqs, because a wrong "already answered" keeps a real question from the owner. */
export function answeredBefore<T extends Faq>(question: string, faqs: T[]): T | null {
  const asked = topicWords(question);
  for (const f of faqs) {
    const own = Array.from(topicWords(f.question));
    if (own.length && own.filter(w => asked.has(w)).length / own.length >= 0.6) return f;
  }
  return null;
}

export const faqLines = (faqs: Faq[]): string =>
  faqs.length ? "תשובות של העסק שמתאימות למה שהלקוח כתב (ענה מהן, במילים שלך):\n" + faqs.map(f => `ש: ${f.question}\nת: ${f.answer}`).join("\n\n") : "";
