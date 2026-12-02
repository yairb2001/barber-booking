/**
 * The business's official-WhatsApp account: connecting it (Embedded Signup),
 * its health (quality, messaging limit) and what it cost Meta lately.
 * Graph calls go through graph() in meta-cloud.ts; nothing here sends a message.
 */
import { createHmac } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { GRAPH, META_APP_ID, graph, metaAppSecret, metaCreds } from "./meta-cloud";

/** The 6-digit two-step PIN for a number: derived, so it never has to be stored. */
const pinFor = (phoneNumberId: string) =>
  String(parseInt(createHmac("sha256", process.env.AUTH_SECRET || "pin").update(phoneNumberId).digest("hex").slice(0, 8), 16) % 1_000_000).padStart(6, "0");

/**
 * Finish Embedded Signup: trade the popup's code for a business token, subscribe
 * our app to the account's webhooks and register the number (or, when it stays
 * in the WhatsApp Business app, start the contacts and chat-history sync).
 * Fills the meta* fields only; messagingProvider stays as it was.
 */
export async function connectFromSignup(businessId: string, p: { code: string; wabaId: string; phoneNumberId: string; onBizApp: boolean }): Promise<{ ok: boolean; error?: string }> {
  const appId = META_APP_ID, secret = await metaAppSecret();
  if (!appId || !secret) return { ok: false, error: "meta_app_not_configured" };
  const ex = await fetch(`${GRAPH}/oauth/access_token?${new URLSearchParams({ client_id: appId, client_secret: secret, code: p.code })}`, { cache: "no-store" })
    .then(r => r.json() as Promise<{ access_token?: string; error?: { message?: string } }>)
    .catch(() => ({ access_token: undefined, error: { message: "network" } }));
  const token = ex.access_token;
  if (!token) return { ok: false, error: `token: ${ex.error?.message ?? "no token"}` };

  const sub = await graph(token, "POST", `${p.wabaId}/subscribed_apps`);
  if (!sub.ok) return { ok: false, error: `subscribe: ${sub.error}` };

  if (p.onBizApp) {
    for (const sync_type of ["smb_app_state_sync", "history"]) {
      const r = await graph(token, "POST", `${p.phoneNumberId}/smb_app_data`, { messaging_product: "whatsapp", sync_type });
      if (!r.ok) console.error("[meta connect] sync", sync_type, r.error);
    }
  } else {
    const reg = await graph(token, "POST", `${p.phoneNumberId}/register`, { messaging_product: "whatsapp", pin: pinFor(p.phoneNumberId) });
    if (!reg.ok) return { ok: false, error: `register: ${reg.error}` };
  }

  await prisma.business.update({
    where: { id: businessId },
    data: { metaWabaId: p.wabaId, metaPhoneNumberId: p.phoneNumberId, metaAccessToken: token, metaOnBizApp: p.onBizApp, metaConnectedAt: new Date() },
  });
  await refreshHealth(businessId);
  return { ok: true };
}

export type Health = { displayPhone: string | null; verifiedName: string | null; quality: string | null; limit: string | null; status: string | null };

/** Read the number's quality and messaging limit from Meta and keep them on the business. */
export async function refreshHealth(businessId: string): Promise<Health | null> {
  const c = await metaCreds(businessId);
  if (!c) return null;
  const r = await graph<{ display_phone_number?: string; verified_name?: string; quality_rating?: string; whatsapp_business_manager_messaging_limit?: string; status?: string }>(
    c.token, "GET", `${c.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating,whatsapp_business_manager_messaging_limit,status`,
  );
  if (!r.ok || !r.data) return null;
  const h: Health = {
    displayPhone: r.data.display_phone_number ?? null,
    verifiedName: r.data.verified_name ?? null,
    quality: r.data.quality_rating ?? null,
    limit: r.data.whatsapp_business_manager_messaging_limit ?? null,
    status: r.data.status ?? null,
  };
  await prisma.business.update({ where: { id: businessId }, data: { metaDisplayPhone: h.displayPhone, metaQualityRating: h.quality, metaMessagingLimit: h.limit } });
  return h;
}

export type Cost = { totalUsd: number; byCategory: Record<string, { usd: number; count: number }> };

/** What Meta charged this number in the last `days` days, by pricing category. */
export async function costLastDays(businessId: string, days = 30): Promise<Cost | null> {
  const c = await metaCreds(businessId);
  if (!c?.wabaId) return null;
  const end = Math.floor(Date.now() / 1000), start = end - days * 86400;
  const field = `pricing_analytics.start(${start}).end(${end}).granularity(DAILY).phone_numbers(["${c.phoneNumberId}"]).dimensions(["PRICING_CATEGORY"])`;
  const r = await graph<{ pricing_analytics?: { data?: { data_points?: { cost?: number; volume?: number; pricing_category?: string }[] }[] } }>(
    c.token, "GET", `${c.wabaId}?fields=${encodeURIComponent(field)}`,
  );
  if (!r.ok) return null;
  const out: Cost = { totalUsd: 0, byCategory: {} };
  for (const d of r.data?.pricing_analytics?.data ?? []) {
    for (const p of d.data_points ?? []) {
      const k = (p.pricing_category || "OTHER").toUpperCase();
      const slot = (out.byCategory[k] ??= { usd: 0, count: 0 });
      slot.usd += p.cost ?? 0;
      slot.count += p.volume ?? 0;
      out.totalUsd += p.cost ?? 0;
    }
  }
  return out;
}

/**
 * Connect without Embedded Signup (until Chator is an approved Tech Provider):
 * the owner adds the number in his own portfolio and pastes a system-user token.
 * The token says which WhatsApp account it covers (debug_token); its real number
 * is subscribed and registered like the signup path. The token is only stored.
 */
export async function connectWithToken(businessId: string, token: string, knownWabaId?: string): Promise<{ ok: boolean; error?: string }> {
  const secret = await metaAppSecret();
  if (!secret) return { ok: false, error: "meta_app_not_configured" };
  const dbg = await graph<{ data?: { is_valid?: boolean; scopes?: string[]; granular_scopes?: { scope: string; target_ids?: string[] }[] } }>(
    `${META_APP_ID}|${secret}`, "GET", `debug_token?input_token=${encodeURIComponent(token)}`,
  );
  if (!dbg.ok || !dbg.data?.data?.is_valid) return { ok: false, error: `האסימון לא תקין${dbg.ok ? "" : ` (${dbg.error})`}` };
  const scopes = dbg.data.data.granular_scopes ?? [];
  const wabas = await wabasOf(token, scopes);
  if (knownWabaId && !wabas.includes(knownWabaId)) wabas.unshift(knownWabaId);
  const seen: string[] = [];
  for (const wabaId of wabas) {
    const nums = await graph<{ data?: { id: string; display_phone_number?: string }[] }>(token, "GET", `${wabaId}/phone_numbers?fields=id,display_phone_number`);
    seen.push(`${wabaId}:${nums.ok ? nums.data?.data?.length ?? 0 : nums.error}`);
    // The test number (+1 555…) never serves customers.
    const n = nums.data?.data?.find(x => !/^\+?1\s?555/.test(x.display_phone_number ?? ""));
    if (!n) continue;
    // Kept even if registering fails (a new account waits for Meta's review):
    // registerSaved() is retried until it succeeds. messagingProvider stays as it was.
    await prisma.business.update({
      where: { id: businessId },
      data: { metaWabaId: wabaId, metaPhoneNumberId: n.id, metaAccessToken: token, metaOnBizApp: false, metaConnectedAt: new Date() },
    });
    const reg = await registerSaved(businessId);
    if (!reg.ok) return { ok: false, error: `המספר מחובר, הרישום מחכה לאישור מטא (${reg.error})` };
    return { ok: true };
  }
  // Safe to show: account ids and number counts, never the token.
  return { ok: false, error: `לא נמצא מספר אמיתי בחשבון שהאסימון מכסה (${seen.join(", ") || "לא נמצא אף חשבון"}; הרשאות: ${(dbg.data.data.scopes ?? scopes.map(x => x.scope)).join(", ") || "אין"})` };
}

/**
 * The WhatsApp accounts a token reaches: the ids debug_token lists under either
 * WhatsApp scope, plus the accounts owned by or shared with the token's businesses.
 */
async function wabasOf(token: string, scopes: { scope: string; target_ids?: string[] }[]): Promise<string[]> {
  const ids = new Set(scopes.filter(s => s.scope.startsWith("whatsapp_business")).flatMap(s => s.target_ids ?? []));
  const biz = await graph<{ data?: { id: string }[] }>(token, "GET", "me/businesses?fields=id");
  for (const { id } of biz.data?.data ?? []) {
    for (const edge of ["owned_whatsapp_business_accounts", "client_whatsapp_business_accounts"]) {
      const r = await graph<{ data?: { id: string }[] }>(token, "GET", `${id}/${edge}?fields=id`);
      for (const w of r.data?.data ?? []) ids.add(w.id);
    }
  }
  return Array.from(ids);
}

/** Subscribe our app to the saved account and register its number (safe to repeat). */
export async function registerSaved(businessId: string): Promise<{ ok: boolean; error?: string }> {
  const c = await metaCreds(businessId);
  if (!c?.wabaId) return { ok: false, error: "not_connected" };
  const sub = await graph(c.token, "POST", `${c.wabaId}/subscribed_apps`);
  if (!sub.ok) return { ok: false, error: `subscribe: ${sub.error}` };
  const reg = await graph(c.token, "POST", `${c.phoneNumberId}/register`, { messaging_product: "whatsapp", pin: pinFor(c.phoneNumberId) });
  if (!reg.ok) return { ok: false, error: `register: ${reg.error}` };
  await refreshHealth(businessId);
  return { ok: true };
}
