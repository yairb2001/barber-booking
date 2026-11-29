/**
 * The customer writes Arabic or Russian only (27.11.2026): the code's fixed lines ("רגע לפני שאני קובע…",
 * "סגור, קבעתי לך") went out in Hebrew. A reply that still has Hebrew in it is translated before it is sent.
 * English too (a service name stayed in Hebrew), and a "translation" that is not in his script is dropped: once the
 * model answered a half-Arabic reply with a note in English about it (27.11.2026).
 */
import { anthropicFor } from "@/lib/anthropic-clients";
import { recordAgentUsage } from "@/lib/agent/usage";

const NAMES = { ar: "Arabic", ru: "Russian", en: "English" } as const;
const SCRIPT = { ar: /[؀-ۿ]/g, ru: /[Ѐ-ӿ]/g, en: /[a-z]/gi } as const;

/** "ar" / "ru" / "en" when his message is in that script (he writes mostly Hebrew → he reads it). A barber's name
 *  in Hebrew inside an English message is still English ("All open appointments for יאיר בוחבוט", 29.11.2026).
 *  English needs three words: "ok" or a name alone says nothing. */
export function foreignLang(text: string): keyof typeof NAMES | null {
  const he = (text.match(/[א-ת]{2,}/g) ?? []).length;
  const mostly = (n: number) => n >= 3 && n > 2 * he;
  if (mostly((text.match(/[؀-ۿ]+/g) ?? []).length) && (text.match(/[؀-ۿ]/g) ?? []).length >= 3) return "ar";
  if (mostly((text.match(/[Ѐ-ӿ]+/g) ?? []).length) && (text.match(/[Ѐ-ӿ]/g) ?? []).length >= 3) return "ru";
  if (mostly((text.match(/[a-z]{2,}/gi) ?? []).length)) return "en";
  return null;
}

export async function inCustomerLanguage(reply: string, incoming: string, o: { businessId: string; conversationId: string; kind: string; sandbox: boolean; earlier?: string[] }): Promise<string> {
  // "да" or "ok" is too short to tell: his earlier messages say it (27.11.2026, a booking closed in Hebrew).
  const lang = foreignLang(incoming) ?? (/[א-ת]/.test(incoming) ? null : (o.earlier ?? []).map(foreignLang).find(Boolean) ?? null);
  if (!lang || !/[א-ת]{2,}/.test(reply)) return reply;
  try {
    const r = await anthropicFor(o.sandbox ? "test" : "prod").messages.create({
      model: "claude-haiku-4-5", max_tokens: 800,
      system: `Translate this WhatsApp message from a business to its customer into ${NAMES[lang]}. Parts may already be in ${NAMES[lang]}: keep them and translate every Hebrew word (also "ועוד", service names). Keep every name (people stay in Hebrew letters), date, hour, price, link, emoji and line break exactly as they are. "מחרתיים" is the day after tomorrow, not tomorrow; "מחר" is tomorrow. Write only the translated message, never a note or a question about it.`,
      messages: [{ role: "user", content: reply }],
    });
    void recordAgentUsage({ businessId: o.businessId, provider: "anthropic", model: "claude-haiku-4-5", kind: o.kind, conversationId: o.conversationId, usage: r.usage });
    const out = r.content.map(b => (b.type === "text" ? b.text : "")).join("").trim();
    return (out.match(SCRIPT[lang]) ?? []).length >= 3 && !/translat/i.test(out) ? out : reply;
  } catch (e) {
    console.error("[agent] translate failed", e);
    return reply;
  }
}
