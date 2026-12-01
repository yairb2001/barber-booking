import { NextRequest, NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { POST as sharedWebhook } from "@/app/api/webhook/whatsapp/route";
import { META_VERIFY_TOKEN, metaAppSecret, metaMediaDataUrl } from "@/lib/messaging/meta-cloud";
import { upsertStatus } from "@/lib/messaging/meta-templates";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Webhook of official WhatsApp (Meta Cloud API, src/lib/messaging/meta-cloud.ts).
 * One URL for every business; Meta names the number (metadata.phone_number_id).
 *
 * - messages: translated into the Green-API shape and handed to the shared
 *   handler, like the GOWA webhook, so the agent, blocking, link-first and the
 *   reply routers stay one code path.
 * - smb_message_echoes: what the owner typed in the WhatsApp Business app
 *   (coexistence) → "outgoingMessageReceived", which mutes the agent as today.
 * - statuses: delivered / read / failed on the MessageLog row (by wamid).
 * - message_template_status_update, phone_number_quality_update: kept on the
 *   business for the admin screen.
 *
 * Auth: X-Hub-Signature-256 = HMAC-SHA256(raw body, the app secret: metaAppSecret()).
 * Subscribe handshake: GET with hub.verify_token = META_VERIFY_TOKEN (meta-cloud.ts).
 */

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  if (q.get("hub.mode") === "subscribe" && q.get("hub.verify_token") === META_VERIFY_TOKEN) {
    return new NextResponse(q.get("hub.challenge") ?? "", { status: 200 });
  }
  return NextResponse.json({ error: "forbidden" }, { status: 403 });
}

function verify(raw: string, header: string | null, secret: string | null): boolean {
  if (!secret) return false;
  const given = (header || "").replace(/^sha256=/, "");
  const want = createHmac("sha256", secret).update(raw, "utf8").digest("hex");
  try { return given.length === want.length && timingSafeEqual(Buffer.from(given, "hex"), Buffer.from(want, "hex")); } catch { return false; }
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const raw = await req.text();
  if (!verify(raw, req.headers.get("x-hub-signature-256"), await metaAppSecret())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  let body: Obj;
  try { body = JSON.parse(raw); } catch { return NextResponse.json({ ok: true, skipped: "non-json" }); }

  // Meta retries on anything but 200, so every failure is logged and swallowed.
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      try { await handleChange(req, String(entry.id ?? ""), change.field, change.value ?? {}); }
      catch (e) { console.error("[meta-webhook]", change.field, e); }
    }
  }
  return NextResponse.json({ ok: true });
}

async function handleChange(req: NextRequest, wabaId: string, field: string, v: Obj) {
  if (field === "message_template_status_update") {
    const biz = await prisma.business.findFirst({ where: { metaWabaId: wabaId }, select: { id: true } });
    if (biz && v.message_template_name) {
      await upsertStatus(biz.id, { name: v.message_template_name, language: v.message_template_language || "he", metaId: v.message_template_id ? String(v.message_template_id) : undefined, status: v.event, category: v.message_template_category, reason: v.reason });
    }
    return;
  }
  if (field === "phone_number_quality_update") {
    const limit = v.current_limit || v.max_daily_conversations_per_business;
    await prisma.business.updateMany({
      where: { metaWabaId: wabaId },
      data: { ...(v.event ? { metaQualityRating: qualityFromEvent(v.event) } : {}), ...(limit ? { metaMessagingLimit: String(limit) } : {}) },
    });
    return;
  }
  if (field !== "messages" && field !== "smb_message_echoes") return;

  const phoneNumberId = String(v.metadata?.phone_number_id ?? "");
  const biz = phoneNumberId
    ? await prisma.business.findUnique({ where: { metaPhoneNumberId: phoneNumberId }, select: { id: true, metaAccessToken: true } })
    : null;
  if (!biz) return;

  for (const s of v.statuses ?? []) await applyStatus(s);

  const names = new Map<string, string>((v.contacts ?? []).map((c: Obj) => [String(c.wa_id), String(c.profile?.name ?? "")]));
  const token = biz.metaAccessToken || process.env.META_SYSTEM_USER_TOKEN || "";
  for (const m of v.messages ?? []) await forward(req, phoneNumberId, token, m, names.get(String(m.from)) ?? "", false);
  for (const m of v.message_echoes ?? []) await forward(req, phoneNumberId, token, { ...m, from: m.to }, "", true);
}

const qualityFromEvent = (e: string) => (e === "DOWNGRADE" ? "YELLOW" : e === "UPGRADE" ? "GREEN" : e === "FLAGGED" ? "RED" : "NA");

const STATUS_ORDER = ["sent", "delivered", "read"];
async function applyStatus(s: Obj) {
  const id = String(s.id ?? "");
  if (!id) return;
  const at = s.timestamp ? new Date(Number(s.timestamp) * 1000) : new Date();
  if (s.status === "failed") {
    const err = (s.errors?.[0]?.title || s.errors?.[0]?.message || "failed").slice(0, 200);
    await prisma.messageLog.updateMany({ where: { providerId: id }, data: { status: "failed", error: `meta: ${err}` } });
    return;
  }
  if (!STATUS_ORDER.includes(s.status)) return;
  // Never move a row backwards (read → delivered arrives out of order).
  const later = STATUS_ORDER.slice(STATUS_ORDER.indexOf(s.status));
  await prisma.messageLog.updateMany({
    where: { providerId: id, status: { notIn: later } },
    data: { status: s.status, ...(s.status === "delivered" ? { deliveredAt: at } : s.status === "read" ? { readAt: at } : {}) },
  });
}

const MEDIA: Record<string, string> = { image: "imageMessage", video: "videoMessage", audio: "audioMessage", document: "documentMessage", sticker: "stickerMessage" };

/** One Meta message → the shared handler's (Green-API) shape. */
async function forward(req: NextRequest, phoneNumberId: string, token: string, m: Obj, name: string, fromMe: boolean) {
  const phone = String(m.from ?? "").replace(/\D/g, "");
  if (!/^\d{8,15}$/.test(phone)) return;
  const text =
    m.text?.body ??
    m.button?.payload ??
    m.button?.text ??
    m.interactive?.button_reply?.title ??
    m.interactive?.list_reply?.title ??
    "";

  let typeMessage = "textMessage";
  let fileMessageData: Obj | undefined;
  const mediaType = Object.keys(MEDIA).find(k => m.type === k && m[k]?.id);
  if (mediaType) {
    typeMessage = MEDIA[mediaType];
    const file = fromMe ? null : await metaMediaDataUrl(token, m[mediaType].id);
    fileMessageData = { downloadUrl: file?.dataUrl, mimeType: file?.mimeType ?? m[mediaType].mime_type, fileName: m[mediaType].filename, caption: m[mediaType].caption };
  } else if (m.type === "location") typeMessage = "locationMessage";
  else if (m.type === "contacts") typeMessage = "contactMessage";
  else if (!String(text).trim()) return;

  const green = {
    typeWebhook: fromMe ? "outgoingMessageReceived" : "incomingMessageReceived",
    idMessage: m.id,
    timestamp: m.timestamp ? Number(m.timestamp) : undefined,
    instanceData: { idInstance: phoneNumberId },
    senderData: { chatId: `${phone}@c.us`, sender: `${phone}@c.us`, senderName: fromMe ? "" : name },
    messageData: {
      typeMessage,
      ...(typeMessage === "textMessage" ? { textMessageData: { textMessage: String(text).trim() } } : {}),
      ...(fileMessageData ? { fileMessageData } : {}),
    },
    ...(m.referral && !fromMe ? { referral: { source_id: m.referral.source_id, ctwa_clid: m.referral.ctwa_clid, source_url: m.referral.source_url, ad_title: m.referral.headline } } : {}),
  };
  const url = new URL("/api/webhook/whatsapp", req.url);
  if (process.env.WHATSAPP_WEBHOOK_TOKEN) url.searchParams.set("token", process.env.WHATSAPP_WEBHOOK_TOKEN);
  await sharedWebhook(new NextRequest(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(green) }));
}
