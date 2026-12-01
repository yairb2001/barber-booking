/**
 * Offline check of official WhatsApp (Meta Cloud API) pieces: no message is sent.
 *   npx tsx scripts/meta-cloud-check.ts
 * Covers the template definitions against Meta's rules, the kind → template map,
 * the send payload, and the webhook's handshake and signature check.
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { TEMPLATES, templateForKind } from "../src/lib/messaging/meta-templates";
import { flattenParam, templateMessage } from "../src/lib/messaging/meta-cloud";

let n = 0;
const ok = (name: string, fn: () => unknown | Promise<unknown>) =>
  Promise.resolve().then(fn).then(() => { n++; console.log("✓", name); }, e => { console.error("✗", name, "\n ", e.message); process.exitCode = 1; });

(async () => {
  await ok("every template body follows Meta's variable rules", () => {
    for (const d of Object.values(TEMPLATES)) {
      if (d.category === "AUTHENTICATION") { assert.equal(d.body, undefined, d.name); continue; }
      const body = d.body!;
      const vars = Array.from(body.matchAll(/\{\{(\d+)\}\}/g), m => Number(m[1]));
      assert.deepEqual(vars, vars.map((_, i) => i + 1), `${d.name}: variables must run 1..n`);
      assert.ok(!/^\s*\{\{/.test(body) && !/\}\}\s*$/.test(body), `${d.name}: no variable at the start or end`);
      assert.ok(!/\}\}\s*\{\{/.test(body), `${d.name}: no two variables side by side`);
      assert.equal(d.example?.length, vars.length, `${d.name}: one example per variable`);
      assert.match(d.name, /^[a-z0-9_]+$/, `${d.name}: lowercase name`);
    }
  });

  await ok("every MessageKind has a template", () => {
    const src = readFileSync(new URL("../src/lib/messaging/types.ts", import.meta.url), "utf8");
    const union = src.slice(src.indexOf("export type MessageKind"), src.indexOf("export type MessageStatus"));
    const kinds = Array.from(union.matchAll(/\|\s*"([a-z0-9_]+)"/g), m => m[1]);
    assert.ok(kinds.length > 50, "parsed the union");
    for (const k of kinds) assert.ok(TEMPLATES[templateForKind(k)], k);
    assert.equal(templateForKind("otp"), "chator_code");
    assert.equal(templateForKind("reminder_24h"), "chator_reminder");
    assert.equal(templateForKind("rhythm_nudge"), "chator_visit_due");
    assert.equal(templateForKind("broadcast"), "chator_news");
    assert.equal(templateForKind("agent_escalation"), "chator_update");
  });

  await ok("parameters carry no newlines", () => {
    assert.equal(flattenParam("שורה\n\nשנייה\tו     רווח"), "שורה · שנייה ו   רווח");
  });

  await ok("template payloads", () => {
    const t = templateMessage({ name: "chator_reminder", language: "he", params: ["דני", "א\nב"] });
    assert.deepEqual(t.template.components, [{ type: "body", parameters: [{ type: "text", text: "דני" }, { type: "text", text: "א · ב" }] }]);
    const otp = templateMessage({ name: "chator_code", language: "he", params: [], otpCode: "4821" });
    assert.equal((otp.template.components[1] as { sub_type: string }).sub_type, "url");
    // The confirmation's buttons answer "1" / "2", which the confirm router already reads.
    const conf = templateMessage({ name: "chator_reminder", language: "he", params: ["דני"], buttons: TEMPLATES.chator_reminder.buttons!.map(b => b.payload) });
    assert.deepEqual(conf.template.components.slice(1).map(c => (c as { parameters: { payload: string }[] }).parameters[0].payload), ["1", "2"]);
  });

  await ok("webhook: handshake and signature", async () => {
    process.env.META_VERIFY_TOKEN = "vt";
    process.env.META_APP_SECRET = "secret";
    const { GET, POST } = await import("../src/app/api/webhook/meta/route");
    const { NextRequest } = await import("next/server");
    const hs = await GET(new NextRequest("http://x/api/webhook/meta?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=42"));
    assert.equal(await hs.text(), "42");
    assert.equal((await GET(new NextRequest("http://x/api/webhook/meta?hub.mode=subscribe&hub.verify_token=no&hub.challenge=42"))).status, 403);
    const body = JSON.stringify({ entry: [] });
    const bad = await POST(new NextRequest("http://x/api/webhook/meta", { method: "POST", body, headers: { "x-hub-signature-256": "sha256=00" } }));
    assert.equal(bad.status, 401);
    const sig = "sha256=" + createHmac("sha256", "secret").update(body).digest("hex");
    const good = await POST(new NextRequest("http://x/api/webhook/meta", { method: "POST", body, headers: { "x-hub-signature-256": sig } }));
    assert.equal(good.status, 200);
  });

  console.log(`${n} checks passed`);
  process.exit(process.exitCode ?? 0);
})();
