/**
 * Official WhatsApp: Meta's WhatsApp Business Platform (Cloud API).
 *
 * A business is on it when Business.messagingProvider === "meta_cloud" (isOfficial
 * in src/lib/msg-flow.ts). Its number and account come from Embedded Signup
 * (src/app/api/admin/whatsapp/meta) and live on the Business row: metaPhoneNumberId,
 * metaWabaId and metaAccessToken (the business token, or empty to use the
 * platform's system-user token META_SYSTEM_USER_TOKEN).
 *
 * Inbound arrives at /api/webhook/meta and is translated into the shape the
 * shared handler (/api/webhook/whatsapp) already reads, like GOWA's webhook.
 * Outbound outside the customer's 24h window needs an approved template
 * (src/lib/messaging/meta-templates.ts); deliverOfficial() decides which.
 *
 * Env: META_GRAPH_VERSION (default v27.0), META_SYSTEM_USER_TOKEN (optional).
 */
import { prisma } from "@/lib/prisma";
import type { MessagingProvider, SendResult } from "./types";
import { normalizeIsraeliPhone } from "./phone";

const VERSION = process.env.META_GRAPH_VERSION || "v27.0";
export const GRAPH = `https://graph.facebook.com/${VERSION}`;

/** Chator's Meta app and its Embedded Signup configuration (public ids, set up 1.12.2026).
 *  The webhook verify token only answers Meta's handshake; POSTs are checked with the app secret. */
export const META_APP_ID = process.env.META_APP_ID || "1516706983599739";
export const META_CONFIG_ID = process.env.META_CONFIG_ID || "1835843837713684";
export const META_VERIFY_TOKEN = process.env.META_VERIFY_TOKEN || "chator-official-wa";

const SECRET_KEY = "meta_app_secret";
let secretCache: { v: string | null; at: number } | null = null;

/** The Meta app secret: the server env, else what Yair pasted in the app (platform_secrets). */
export async function metaAppSecret(): Promise<string | null> {
  if (process.env.META_APP_SECRET) return process.env.META_APP_SECRET;
  if (secretCache && Date.now() - secretCache.at < 60_000) return secretCache.v;
  const row = await prisma.platformSecret.findUnique({ where: { key: SECRET_KEY }, select: { value: true } }).catch(() => null);
  secretCache = { v: row?.value || null, at: Date.now() };
  return secretCache.v;
}

/** Save the app secret pasted on the official-WhatsApp screen (platform owner only). */
export async function saveMetaAppSecret(value: string): Promise<void> {
  await prisma.platformSecret.upsert({ where: { key: SECRET_KEY }, create: { key: SECRET_KEY, value }, update: { value } });
  secretCache = { v: value, at: Date.now() };
}

export type MetaCreds = { phoneNumberId: string; wabaId: string | null; token: string };

/** The business's Meta credentials, or null when it is not connected. */
export async function metaCreds(businessId: string): Promise<MetaCreds | null> {
  const b = await prisma.business.findUnique({
    where: { id: businessId },
    select: { metaPhoneNumberId: true, metaWabaId: true, metaAccessToken: true },
  });
  const token = b?.metaAccessToken || process.env.META_SYSTEM_USER_TOKEN || "";
  if (!b?.metaPhoneNumberId || !token) return null;
  return { phoneNumberId: b.metaPhoneNumberId, wabaId: b.metaWabaId, token };
}

type GraphResult<T> = { ok: boolean; status: number; data: T | null; error?: string; code?: number };

/** One Graph API call. Never throws. */
export async function graph<T = Record<string, unknown>>(
  token: string,
  method: "GET" | "POST" | "DELETE",
  path: string,
  body?: unknown,
): Promise<GraphResult<T>> {
  try {
    const res = await fetch(`${GRAPH}/${path.replace(/^\/+/, "")}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    const j = (await res.json().catch(() => null)) as (T & { error?: { message?: string; code?: number; error_user_msg?: string; error_data?: { details?: string } } }) | null;
    if (!res.ok || j?.error) {
      const e = j?.error;
      return { ok: false, status: res.status, data: null, code: e?.code, error: `Meta ${res.status}${e?.code ? ` #${e.code}` : ""}: ${[e?.message, e?.error_user_msg, e?.error_data?.details].filter(Boolean).join(" | ").slice(0, 400)}` };
    }
    return { ok: true, status: res.status, data: j };
  } catch (e) {
    return { ok: false, status: 0, data: null, error: e instanceof Error ? e.message : "network" };
  }
}

/** A template component parameter list, in {{1}}..{{n}} order. */
export type TemplateSend = { name: string; language: string; params: string[]; otpCode?: string; buttons?: string[] };

/** Meta refuses parameters with newlines, tabs or 5+ spaces in a row. */
export const flattenParam = (s: string) => s.replace(/\s*\n+\s*/g, " · ").replace(/\t/g, " ").replace(/ {4,}/g, "   ").trim().slice(0, 900);

/** The "template" part of a send request (pure, so it can be checked offline). */
export function templateMessage(t: TemplateSend) {
  const components: Record<string, unknown>[] = [];
  if (t.otpCode) {
    components.push({ type: "body", parameters: [{ type: "text", text: t.otpCode }] });
    components.push({ type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: t.otpCode }] });
  } else if (t.params.length) {
    components.push({ type: "body", parameters: t.params.map(text => ({ type: "text", text: flattenParam(text) || "-" })) });
  }
  t.buttons?.forEach((payload, i) => components.push({ type: "button", sub_type: "quick_reply", index: String(i), parameters: [{ type: "payload", payload }] }));
  return { type: "template", template: { name: t.name, language: { code: t.language }, components } };
}

export class MetaCloudProvider implements MessagingProvider {
  constructor(private businessId: string) {}

  /** Credentials load on send; the real check is metaCreds(). */
  isConfigured(): boolean { return true; }

  private async send(payload: Record<string, unknown>): Promise<SendResult> {
    const c = await metaCreds(this.businessId);
    if (!c) return { ok: false, error: "provider_not_configured" };
    const r = await graph<{ messages?: { id: string }[] }>(c.token, "POST", `${c.phoneNumberId}/messages`, {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      ...payload,
    });
    return r.ok ? { ok: true, providerId: r.data?.messages?.[0]?.id } : { ok: false, error: r.error };
  }

  sendText(phone: string, body: string): Promise<SendResult> {
    return this.send({ to: normalizeIsraeliPhone(phone), type: "text", text: { body, preview_url: /https?:\/\//.test(body) } });
  }

  /** .ogg → voice note; images; anything else as a document. */
  sendFileByUrl(phone: string, file: { urlFile: string; fileName: string; caption?: string }): Promise<SendResult> {
    const ext = (file.fileName.split(".").pop() || "").toLowerCase();
    const to = normalizeIsraeliPhone(phone);
    if (["ogg", "oga", "opus"].includes(ext)) return this.send({ to, type: "audio", audio: { link: file.urlFile } });
    if (["jpg", "jpeg", "png", "webp"].includes(ext)) return this.send({ to, type: "image", image: { link: file.urlFile, caption: file.caption } });
    if (ext === "mp4") return this.send({ to, type: "video", video: { link: file.urlFile, caption: file.caption } });
    return this.send({ to, type: "document", document: { link: file.urlFile, filename: file.fileName, caption: file.caption } });
  }

  sendTemplate(phone: string, t: TemplateSend): Promise<SendResult> {
    return this.send({ to: normalizeIsraeliPhone(phone), ...templateMessage(t) });
  }
}

/** Download inbound media (two steps: media id → short-lived URL → bytes) as a data URL. */
export async function metaMediaDataUrl(token: string, mediaId: string): Promise<{ dataUrl: string; mimeType: string } | null> {
  const meta = await graph<{ url?: string; mime_type?: string }>(token, "GET", mediaId);
  if (!meta.ok || !meta.data?.url) return null;
  try {
    const res = await fetch(meta.data.url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 15 * 1024 * 1024) return null;
    const mimeType = (meta.data.mime_type || res.headers.get("content-type") || "application/octet-stream").split(";")[0];
    return { dataUrl: `data:${mimeType};base64,${buf.toString("base64")}`, mimeType };
  } catch {
    return null;
  }
}
