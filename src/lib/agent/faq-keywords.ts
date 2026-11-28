/**
 * Keywords for each question and answer (28.11.2026): the words a customer may write when he asks it ("יש מה לשתות?"
 * for "יש לכם קפה?"). Filled once per answer by a small model, in the background, the first time the answer is
 * missing them or was edited. Until then faq-match.ts finds it by the words of its question.
 */
import { prisma } from "@/lib/prisma";
import { anthropicFor } from "@/lib/anthropic-clients";
import { recordAgentUsage } from "@/lib/agent/usage";
import { faqHash, freshKeywords } from "@/lib/agent/faq-match";

const running = new Set<string>();
/** Each version of an answer is sent once per server run: one the model skipped is not paid for on every message. */
const tried = new Set<string>();

type Row = { id: string; question: string; answer: string; keywords: string | null };

export function fillFaqKeywords(businessId: string, faqs: Row[], sandbox: boolean): void {
  const stale = faqs.filter(f => !freshKeywords(f) && !tried.has(f.id + faqHash(f))).slice(0, 40);
  if (!stale.length || running.has(businessId)) return;
  running.add(businessId);
  for (const f of stale) tried.add(f.id + faqHash(f));
  void (async () => {
    try {
      const r = await anthropicFor(sandbox ? "test" : "prod").messages.create({
        model: "claude-haiku-4-5", max_tokens: 1500,
        system: "For each numbered question a business answers on WhatsApp, write the Hebrew words and short phrases a customer may use when asking it: synonyms, slang, spelling variants, the topic word. 4 to 10 per question, space separated, no explanations. Answer exactly one line per question: <number>: <words>",
        messages: [{ role: "user", content: stale.map((f, i) => `${i + 1}. ${f.question} (${f.answer.slice(0, 120)})`).join("\n") }],
      });
      void recordAgentUsage({ businessId, provider: "anthropic", model: "claude-haiku-4-5", kind: "faq_keywords", usage: r.usage });
      const text = r.content.map(b => (b.type === "text" ? b.text : "")).join("");
      for (const line of text.split("\n")) {
        const m = line.match(/^\s*(\d+)[.:)]\s*(.+)$/);
        const f = m ? stale[Number(m[1]) - 1] : undefined;
        const words = m?.[2].replace(/[|,]/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
        if (f && words) await prisma.agentFAQ.update({ where: { id: f.id }, data: { keywords: `${faqHash(f)}|${words}` } });
      }
    } catch (e) {
      console.error("[agent] faq keywords failed", e);
    } finally {
      running.delete(businessId);
    }
  })();
}
