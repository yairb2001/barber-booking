/**
 * POST /api/webhook/whatsapp
 *
 * Receives incoming WhatsApp messages from Green API.
 * Green API sends a JSON payload for each incoming message.
 *
 * Webhook URL to configure in Green API:
 *   https://<your-domain>/api/webhook/whatsapp
 *
 * Green API webhook payload (typeWebhook: "incomingMessageReceived"):
 * {
 *   typeWebhook: "incomingMessageReceived",
 *   senderData: { chatId: "972501234567@c.us", senderName: "Name" },
 *   messageData: {
 *     typeMessage: "textMessage" | "extendedTextMessage" | ...,
 *     textMessageData?: { textMessage: "..." },
 *     extendedTextMessageData?: { text: "..." }
 *   }
 * }
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { normalizeIsraeliPhone, phoneVariants } from "@/lib/messaging/phone";
import { runCustomerAgent, escalateToHuman } from "@/lib/agent/customer-agent";
import { runDemoTurn } from "@/lib/agent/sales-agent";
import { DEMO_BUSINESS_ID } from "@/lib/demo-widget";
import { CHATOR_LINE_BUSINESS_ID, isChatorLine } from "@/lib/chator-line";
import { handleConfirmReply } from "@/lib/confirmations";
import { runOwnerAgent } from "@/lib/agent/owner-agent";
import {
  handleStaffApprovalReply,
  handleCandidateReply,
  handleAdminProposalReply,
  expireStaleAgentSwaps,
} from "@/lib/agent/appointment-swap";
import { handleWaitlistDeclineReply } from "@/lib/waitlist-notify";
import { handleOptOutKeywordReply } from "@/lib/messaging/opt-out";
import { putPublic, storageEnabled } from "@/lib/storage";
import { handleClosureReply } from "@/lib/closures/reply";
import { getBusinessNow } from "@/lib/utils";
import { pushToOwner } from "@/lib/native/push";
import { pushChatEvent, customerStaffFor } from "@/lib/native/chat-push";
import { takeAgentTurn } from "@/lib/agent/agent-turn";
import { handleVerificationMessage } from "@/lib/wa-verify";
import { handleLikeReply } from "@/lib/messaging/line-policy";
import { isTester, runTesterTurn } from "@/lib/agent/test-mode";
import { sendMessage } from "@/lib/messaging";
import { bookConfirmWhileHandedOver } from "@/lib/agent/confirm-while-handed-over";
import { tierHas } from "@/lib/tier";
import { fallbackBusiness } from "@/lib/tenant";
import { adReferralJson, type GowaReferral } from "@/lib/agent/ad-referral";
import { isLinkFirstEnabled, sendGreetingLink, shouldSendGreeting, classifyFirstContactIntent, isNonHebrewMessage } from "@/lib/link-first";

/** Build a short preview of the incoming message for a push notification. */
function previewText(text: string): string {
  const t = text.trim().replace(/\s+/g, " ");
  return t.length > 80 ? `${t.slice(0, 79)}…` : t;
}

export const dynamic = "force-dynamic";
export const maxDuration = 60; // seconds — needed for Claude API call

// Green API webhook body types
interface GreenApiWebhook {
  typeWebhook: string;
  idMessage?: string;          // unique message ID from Green API — used for dedup
  timestamp?: number;          // when the message was SENT (seconds), not when it reached us
  instanceData?: { idInstance: string | number };
  senderData?: {
    chatId: string;
    // chatName / senderContactName reflect how the contact is SAVED IN THE
    // BUSINESS OWNER'S PHONE BOOK — never use them to address the customer
    // (a customer was once greeted by the owner's private contact label).
    chatName?: string;
    sender?: string;
    senderName?: string;        // the sender's own WhatsApp profile name (pushname)
    senderContactName?: string; // phonebook name on the instance — DO NOT use
  };
  messageData?: {
    typeMessage: string;
    textMessageData?: { textMessage: string };
    extendedTextMessageData?: { text: string };
    quotedMessage?: unknown;
    fileMessageData?: { downloadUrl?: string; caption?: string; fileName?: string; mimeType?: string; jpegThumbnail?: string };
  };
  /** The click-to-WhatsApp ad of the first message (only from GOWA). */
  referral?: GowaReferral;
}

/** Extract plain text from a Green API webhook payload */
function extractText(body: GreenApiWebhook): string | null {
  const md = body.messageData;
  if (!md) return null;

  if (md.typeMessage === "textMessage" && md.textMessageData?.textMessage) {
    return md.textMessageData.textMessage;
  }
  // "extendedTextMessage" = plain text with metadata (e.g. link preview).
  // "quotedMessage" = customer used WhatsApp's swipe-to-reply on an earlier
  // message (very natural when replying "כן"/"לא" to the bot's confirmation
  // question). GreenAPI puts the actual reply text in the SAME
  // extendedTextMessageData.text field for both — only typeMessage differs.
  // Before this, "quotedMessage" matched neither branch here nor any case in
  // mediaLabel(), so the message was silently dropped before being persisted:
  // no ConversationMessage, no agent run, nothing in the inbox. A customer
  // could swipe-reply "כן" to a booking confirmation and the appointment would
  // just never be created, with no trace anywhere that they'd replied at all.
  if (
    (md.typeMessage === "extendedTextMessage" || md.typeMessage === "quotedMessage") &&
    md.extendedTextMessageData?.text
  ) {
    return md.extendedTextMessageData.text;
  }
  return null; // image, audio, sticker, etc. — ignore for now
}

/** A short Hebrew label for a non-text message, so media the agent can't read
 *  still shows up in the chat inbox instead of vanishing. Returns null for types
 *  we don't want to surface (reactions, unknown). */
/** image | video | audio | document | sticker — what the admin chat can render. */
function mediaKind(typeMessage: string | undefined): string | null {
  switch (typeMessage) {
    case "imageMessage":    return "image";
    case "videoMessage":    return "video";
    case "audioMessage":    return "audio";
    case "documentMessage": return "document";
    case "stickerMessage":  return "sticker";
    default: return null;
  }
}
const MAX_MEDIA_BYTES = 25 * 1024 * 1024;
function mediaExt(mime: string | undefined, fileName?: string): string {
  if (fileName && /\.[A-Za-z0-9]{1,5}$/.test(fileName)) return fileName.split(".").pop()!.toLowerCase();
  const m = (mime || "").split(";")[0].trim();
  const map: Record<string, string> = { "audio/ogg": "ogg", "audio/opus": "opus", "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/aac": "aac", "audio/wav": "wav", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "video/mp4": "mp4", "video/3gpp": "3gp", "application/pdf": "pdf" };
  return map[m] || "bin";
}
/** Copy an incoming WhatsApp file into our own storage (Vercel Blob) so the
 *  admin chat can play/show it later; falls back to Green API's link. */
async function storeIncomingMedia(p: { bizId: string; idMessage?: string; downloadUrl?: string; mimeType?: string; fileName?: string; kind: string }): Promise<{ url: string; mime: string | null; name: string | null } | null> {
  if (!p.downloadUrl) return null;
  const mime = (p.mimeType || "").split(";")[0].trim() || null;
  const name = p.kind === "document" ? (p.fileName || null) : null;
  if (!storageEnabled()) return { url: p.downloadUrl, mime, name };
  try {
    const res = await fetch(p.downloadUrl);
    if (!res.ok) return { url: p.downloadUrl, mime, name };
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > MAX_MEDIA_BYTES) return { url: p.downloadUrl, mime, name };
    const key = `wa-media/${p.bizId}/${(p.idMessage || Date.now().toString(36)).replace(/[^A-Za-z0-9_-]/g, "")}.${mediaExt(p.mimeType, p.fileName)}`;
    return { url: await putPublic(key, buf, mime || undefined), mime, name };
  } catch (e) {
    console.error("[webhook] media store failed", e);
    return { url: p.downloadUrl, mime, name };
  }
}
function mediaLabel(typeMessage: string | undefined): string | null {
  switch (typeMessage) {
    case "imageMessage":    return "📷 תמונה";
    case "videoMessage":    return "🎥 סרטון";
    case "audioMessage":    return "🎤 הודעה קולית";
    case "documentMessage": return "📎 קובץ";
    case "stickerMessage":  return "😀 סטיקר";
    case "locationMessage": return "📍 מיקום";
    case "contactMessage":  return "👤 איש קשר";
    case "pollMessage":     return "📊 סקר";
    default: return null;
  }
}

/** Extract phone from chatId: "972501234567@c.us" → "972501234567" */
function phoneFromChatId(chatId: string): string {
  return chatId.replace(/@.*$/, "");
}

/**
 * GreenAPI group chats carry a chatId ending in "@g.us" (e.g.
 * "120363012345678901@g.us"); 1-on-1 chats end in "@c.us". We never want the
 * agent to act on group traffic — it would reply into the group as if it were a
 * private DM, the thread shows up nowhere useful, and every message burns tokens.
 * So we hard-skip anything that isn't a personal chat.
 */
function isGroupChat(chatId: string): boolean {
  return chatId.endsWith("@g.us");
}

export async function GET(): Promise<NextResponse> {
  // Green API may send GET to verify the endpoint
  return NextResponse.json({ ok: true });
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  // Optional-but-recommended webhook authentication. GreenAPI can attach a
  // secret to every webhook call (instance setting: "Authorization token for
  // webhooks"). When WHATSAPP_WEBHOOK_TOKEN is configured we REQUIRE it — this
  // stops anyone from POSTing forged "incoming messages" (which would drive the
  // AI agent to act as/for arbitrary customers and burn Anthropic + WhatsApp
  // money). Left unset it stays open so the current live instance keeps working
  // until the owner configures the token on both sides.
  const expectedHook = process.env.WHATSAPP_WEBHOOK_TOKEN;
  if (expectedHook) {
    const provided =
      new URL(req.url).searchParams.get("token") ||
      req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ||
      "";
    if (provided !== expectedHook) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
  }

  let body: GreenApiWebhook;
  try {
    body = await req.json();
  } catch {
    // Non-JSON body (ping, health check, etc.) — return 200 so Green API doesn't retry
    return NextResponse.json({ ok: true, skipped: "non-json" });
  }

  // Wrap everything in try/catch so Green API always gets 200
  try {

  // ── Ignore group chats entirely ─────────────────────────────────────────────
  // Group messages (chatId "...@g.us") must never reach the agent or the inbox —
  // it would answer into the group like a private DM and waste tokens. Bail out
  // before any DB work, for both incoming and phone-typed outgoing webhooks.
  if (isGroupChat(body.senderData?.chatId ?? "")) {
    return NextResponse.json({ ok: true, skipped: "group_chat" });
  }

  // ── Manual reply typed on the real WhatsApp app → mute the agent ────────────
  // GreenAPI fires `outgoingMessageReceived` ONLY for messages typed on the
  // phone itself. Messages we send through the API (agent replies, reminders,
  // confirmations) arrive as `outgoingAPIMessageReceived`, which we deliberately
  // ignore here — otherwise the agent would mute itself on every reply. A
  // phone-typed message means the owner/barber took over the chat, so we mute
  // the agent for 24h exactly like a manual reply from the admin platform.
  // (Requires `outgoingMessageWebhook: "yes"` in the GreenAPI instance settings.)
  if (body.typeWebhook === "outgoingMessageReceived") {
    const outPhone = normalizeIsraeliPhone(phoneFromChatId(body.senderData?.chatId ?? ""));
    // Include media the owner sends from the phone (voice/image/etc.) as a
    // placeholder — otherwise it neither shows in the inbox NOR mutes the agent,
    // so the agent could barge into a chat the owner is already handling by voice.
    const outText = extractText(body) ?? mediaLabel(body.messageData?.typeMessage);
    if (!outPhone || !outText?.trim()) {
      return NextResponse.json({ ok: true, skipped: "outgoing-empty" });
    }
    const outInstance = body.instanceData?.idInstance;
    const outInstanceStr = outInstance != null ? String(outInstance) : null;
    let outBiz = outInstanceStr
      ? await prisma.business.findFirst({ where: { OR: [{ greenApiInstanceId: outInstanceStr }, { evolutionInstance: outInstanceStr }, { metaPhoneNumberId: outInstanceStr }] }, select: { id: true } })
      : null;
    if (!outBiz && !outInstanceStr) outBiz = await fallbackBusiness({ select: { id: true } });
    if (!outBiz) return NextResponse.json({ ok: true, skipped: "outgoing-no-biz" });

    let outConv = await prisma.conversation.findFirst({
      where: { businessId: outBiz.id, phone: outPhone },
      orderBy: { createdAt: "desc" },
    });
    if (!outConv) {
      outConv = await prisma.conversation.create({
        data: { businessId: outBiz.id, phone: outPhone, agentType: "customer", status: "active", lastMessageAt: new Date() },
      });
    }
    // Mirror the admin-platform manual reply: record it (role=assistant,
    // source=admin) so it shows in the chat UI, and mute the agent for 24h.
    await prisma.conversationMessage.create({
      data: { conversationId: outConv.id, role: "assistant", source: "admin", content: outText.trim() },
    });
    await prisma.conversation.update({
      where: { id: outConv.id },
      data: { escalatedAt: new Date(), lastMessageAt: new Date(), lastReadAt: new Date() },
    });
    return NextResponse.json({ ok: true, mutedByManualReply: true });
  }

  // Only handle incoming text messages
  if (body.typeWebhook !== "incomingMessageReceived") {
    return NextResponse.json({ ok: true, skipped: true });
  }

  const chatId = body.senderData?.chatId ?? "";
  const rawPhone = phoneFromChatId(chatId);
  // Non-text messages (voice notes, images, ...) were dropped here silently — the
  // message never reached the inbox and the agent never ran, so a customer who
  // opened with a photo/voice got no answer at all. Surface a placeholder so it
  // shows in chats; a human handles it (the agent can't read media).
  const rawText = extractText(body);
  const mediaPlaceholder = rawText === null ? mediaLabel(body.messageData?.typeMessage) : null;
  const text = rawText ?? mediaPlaceholder;
  const isNonText = rawText === null && text !== null;
  // WhatsApp display name as set by the sender — used in the chats UI as a
  // fallback when the customer is not yet in our DB.
  // ONLY the sender's own profile name (pushname). chatName/senderContactName
  // mirror the owner's PHONE BOOK ("דוד ציוני" incident: a customer was greeted
  // by the private label the owner saved him under) — never address a customer
  // by a name he didn't present himself. Defense-in-depth: some GreenAPI
  // versions copy the phonebook name into senderName too — when it matches
  // senderContactName exactly, treat it as phonebook data and drop it.
  const rawSenderName = (body.senderData?.senderName || "").trim();
  const phonebookName = (body.senderData?.senderContactName || "").trim();
  const senderName = phonebookName && rawSenderName === phonebookName ? "" : rawSenderName;

  if (!rawPhone || !text?.trim()) {
    return NextResponse.json({ ok: true, skipped: true });
  }

  const phone = normalizeIsraeliPhone(rawPhone);

  // Look up business by Green API instance ID
  const instanceId = body.instanceData?.idInstance;
  const instanceIdStr = instanceId != null ? String(instanceId) : null;
  let biz = instanceIdStr
    ? await prisma.business.findFirst({ where: { OR: [{ greenApiInstanceId: instanceIdStr }, { evolutionInstance: instanceIdStr }, { metaPhoneNumberId: instanceIdStr }] }, select: { id: true, tier: true, settings: true, slug: true, activatedAt: true } })
    : null;

  // Fallback ONLY when no instance id was provided (legacy single-tenant webhook).
  // If an instance id WAS given but matched no business, do NOT guess — attaching
  // the message to an arbitrary tenant would mix data between businesses.
  if (!biz && !instanceIdStr) {
    biz = await fallbackBusiness({ select: { id: true, tier: true, settings: true, slug: true, activatedAt: true } });
  }
  if (!biz) {
    console.error("[webhook] no business found");
    return NextResponse.json({ ok: false, error: "no business" }, { status: 404 });
  }

  // Lazily expire stale agent-initiated swap requests (there is no cron — every
  // inbound message drives expiry) before we route or persist anything.
  await expireStaleAgentSwaps(biz.id).catch((e) => console.error("[swap expiry]", e));

  // ── Owner / staff personal-agent routing ────────────────────────────────────
  // If the sender is the owner (Business.settings.ownerLoginPhone) or a staff
  // member granted `canUseOwnerAgent`, route to the OWNER agent — admin commands
  // like "swap the 13:00 with the 16:00" or "message all of today's customers" —
  // instead of the customer booking agent. The owner agent keeps its own
  // conversation (agentType="owner"), hidden from the customer inbox, so owner
  // commands are NOT persisted as a customer thread below.
  // Feature flag — owner agent is opt-in PER BUSINESS (off by default). Enabled
  // only for businesses with `settings.ownerAgentEnabled === true` (currently just
  // dominant) so we can refine it before rolling it out to other shops.
  const bizSettings: Record<string, unknown> = (() => {
    try { return biz.settings ? JSON.parse(biz.settings) : {}; } catch { return {}; }
  })();
  // Retired for every business (owner, 16.10.2026): "יש API, זה מספיק" — the
  // agent gateway (/api/agent/gateway) does owner actions. Kept behind a
  // constant so the routing can come back without digging through history.
  const OWNER_WA_AGENT_ON = false as boolean;
  if (OWNER_WA_AGENT_ON && bizSettings.ownerAgentEnabled === true) {
    try {
      const ownerPhone = bizSettings.ownerLoginPhone
        ? normalizeIsraeliPhone(String(bizSettings.ownerLoginPhone))
        : null;
      // Find the sender's own staff record (phone formats vary, so normalize each).
      // We need the id to scope the agent to this person's PERSONAL calendar.
      const staffWithPhones = await prisma.staff.findMany({
        where: { businessId: biz.id, isActive: true, phone: { not: null } },
        select: { id: true, phone: true, role: true, canUseOwnerAgent: true },
      });
      const senderStaff = staffWithPhones.find(
        s => s.phone && normalizeIsraeliPhone(s.phone) === phone
      );
      // The owner is recognised by ownerLoginPhone OR a role==="owner" staff record.
      // The owner gets the personal agent by default, but can switch it off FOR
      // HIMSELF via `settings.ownerAgentSelfDisabled` (the per-business master switch
      // `ownerAgentEnabled`, checked above, turns it off for EVERYONE).
      const isOwner =
        (!!ownerPhone && phone === ownerPhone) ||
        (!!senderStaff && senderStaff.role === "owner");
      const ownerSelfDisabled = bizSettings.ownerAgentSelfDisabled === true;
      const isOwnerSender = isOwner
        ? !ownerSelfDisabled
        : (!!senderStaff && senderStaff.canUseOwnerAgent); // barber: explicit grant
      if (isOwnerSender) {
        try {
          await runOwnerAgent({
            businessId: biz.id,
            phone,
            incomingText: text,
            senderName,
            // Scope to the sender's own calendar. (Null only if the owner phone has
            // no matching staff record — then the agent sees all calendars.)
            staffId: senderStaff?.id ?? null,
          });
        } catch (e) {
          console.error("[owner-agent]", e);
        }
        return NextResponse.json({ ok: true, handled: "owner_agent" });
      }
    } catch (e) {
      console.error("[owner routing]", e);
    }
  }

  // ── 1. Always persist the incoming message FIRST ────────────────────────────
  // Even if the agent is off/escalated — and even if a swap/move reply handler
  // below consumes this message — we save it so it shows in the chat UI. (Before,
  // a "כן"/"לא" answer to a manual swap was eaten by the swap router and never
  // appeared in the inbox, so the chat looked like the customer never replied.)
  // Persisting first also means the dedup guard runs before the swap executor,
  // so a Green API double-delivery can't run the same swap twice.
  // Exclude the owner-agent thread (agentType="owner") — it's hidden from the chat
  // inbox. If the owner has the personal agent OFF, his messages fall through to
  // here and must land in a normal (visible) customer conversation, NOT get glued
  // onto the hidden owner thread (which would make him "disappear" from chats).
  let conv = await prisma.conversation.findFirst({
    where: { businessId: biz.id, phone, agentType: { not: "owner" } },
    orderBy: { createdAt: "desc" },
  });
  // Capture the conversation's last activity BEFORE this message is persisted
  // (lastMessageAt is refreshed below) — the link-first trigger needs "how long
  // was this thread quiet before the customer wrote NOW". null = fresh thread.
  const prevLastMessageAt: Date | null = conv?.lastMessageAt ?? null;
  if (!conv) {
    conv = await prisma.conversation.create({
      data: {
        businessId: biz.id,
        phone,
        agentType: "customer",
        status: "active",
        lastMessageAt: new Date(),
        whatsappName: senderName || null,
      },
    });
  }
  // The ad he clicked to write (27.11.2026): kept on the chat, so the booking from it is credited to that ad.
  const adJson = adReferralJson(body.referral);
  if (adJson) conv = await prisma.conversation.update({ where: { id: conv.id }, data: { adReferral: adJson } });

  // ── Idempotency guard ───────────────────────────────────────────────────────
  // Green API occasionally delivers the same webhook twice (network retry).
  // Primary key: idMessage from the payload (when present).
  // Fallback: same content within the last 30 s in this conversation.
  // In either case return 200 immediately so Green API stops retrying.
  const DEDUP_WINDOW_MS = 30_000;
  const dedupSince = new Date(Date.now() - DEDUP_WINDOW_MS);
  // Two voice notes in a row share the same placeholder text — never dedup media.
  const sameText = isNonText ? null : await prisma.conversationMessage.findFirst({
    where: {
      conversationId: conv.id,
      role: "user",
      content: text,
      createdAt: { gte: dedupSince },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true, createdAt: true },
  });
  // Same text AFTER a reply is a new answer, not a retry: "כן" to "18:15?" and
  // then "כן" to "תספורת + זקן?" 15 seconds later was dropped (10.10.2026).
  const answeredSince = sameText ? await prisma.conversationMessage.findFirst({
    where: { conversationId: conv.id, role: "assistant", createdAt: { gt: sameText.createdAt } },
    select: { id: true },
  }) : null;
  // But the WhatsApp server re-delivers a message ~10s later when our webhook is
  // still busy answering it (all 3 duplicates on 11.10.2026 were exactly 10s
  // apart) — that copy arrives after the first bubbles, so within 12s it is a
  // retry even when answered.
  const isRetry = !!sameText && Date.now() - sameText.createdAt.getTime() < 12_000;
  const existingMsg = sameText && (!answeredSince || isRetry) ? sameText : null;
  if (existingMsg) {
    console.warn(`[webhook] duplicate message skipped — conv=${conv.id} idMessage=${body.idMessage ?? "n/a"}`);
    return NextResponse.json({ ok: true, skipped: "duplicate_message" });
  }

  // A re-sync, not a new message (28.10.2026): when the phone of the line opens WhatsApp, the linked
  // device gets older messages again, and the agent answered them a second time hours later. A message
  // sent more than 10 minutes ago whose text is already in this chat is skipped.
  const sentAgoMs = body.timestamp ? Date.now() - body.timestamp * 1000 : 0;
  if (!isNonText && text && sentAgoMs > 10 * 60_000) {
    const seen = await prisma.conversationMessage.findFirst({ where: { conversationId: conv.id, role: "user", content: text, createdAt: { gte: new Date(Date.now() - 3 * 86400_000) } }, select: { id: true } });
    if (seen) {
      console.warn(`[webhook] re-synced old message skipped — conv=${conv.id} sent ${Math.round(sentAgoMs / 60_000)} min ago`);
      return NextResponse.json({ ok: true, skipped: "resync_old_message" });
    }
  }
  // Chator's own line: the same question again after it was answered (two days) gets no second answer;
  // an ad's text comes again when the ad is tapped again (Yair: "למה הוא קיבל ב-14:43 הודעה").
  if (biz.id === DEMO_BUSINESS_ID && !isNonText && text && text.length >= 6) {
    const earlier = await prisma.conversationMessage.findFirst({ where: { conversationId: conv.id, role: "user", content: text, createdAt: { gte: new Date(Date.now() - 2 * 86400_000) } }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
    const answered = earlier ? await prisma.conversationMessage.findFirst({ where: { conversationId: conv.id, role: "assistant", createdAt: { gt: earlier.createdAt } }, select: { id: true } }) : null;
    if (answered) {
      console.warn(`[webhook] repeated question on Chator's line skipped — conv=${conv.id}`);
      return NextResponse.json({ ok: true, skipped: "repeat_question" });
    }
  }

  const fmd = body.messageData?.fileMessageData;
  const kind = isNonText ? mediaKind(body.messageData?.typeMessage) : null;
  const media = kind ? await storeIncomingMedia({ bizId: biz.id, idMessage: body.idMessage, downloadUrl: fmd?.downloadUrl, mimeType: fmd?.mimeType, fileName: fmd?.fileName, kind }) : null;
  const caption = kind ? (fmd?.caption || "").trim() : "";
  const savedUserMsg = await prisma.conversationMessage.create({
    data: {
      conversationId: conv.id, role: "user", source: "agent", content: caption || text,
      ...(media && kind ? { mediaUrl: media.url, mediaType: kind, mediaMime: media.mime, mediaName: media.name } : {}),
    },
    select: { id: true, createdAt: true },
  });
  await prisma.conversation.update({
    where: { id: conv.id },
    data: {
      lastMessageAt: new Date(),
      // Refresh whatsappName each message in case the user updates it
      ...(senderName && { whatsappName: senderName }),
    },
  });

  // Blocked customer (Customer.isBlocked): the message stays in the inbox for
  // the record, but nothing answers — no greeting, no agent, no push (owner's
  // rule, 21.9.2026: "חסום — אין מענה"). Booking was already blocked; the agent wasn't.
  const blockedCustomer = await prisma.customer.findFirst({ where: { businessId: biz.id, phone: { in: phoneVariants(phone) }, isBlocked: true, deletedAt: null }, select: { id: true } }).catch(() => null);
  if (blockedCustomer) return NextResponse.json({ ok: true, blocked: true, saved: true });

  // Chator's own line wrote to this shop (a CRM message to the owner, whose
  // number is the one this agent answers from): saved, nothing answers, so
  // two agents never talk to each other (src/lib/chator-line.ts).
  if (biz.id !== CHATOR_LINE_BUSINESS_ID && await isChatorLine(phone)) return NextResponse.json({ ok: true, chatorLine: true, saved: true });

  // ── 1b. Agent move/swap reply routing ───────────────────────────────────────
  // Now that the reply is saved to the chat, check whether THIS message is a
  // barber approving/declining a swap, or a customer answering a swap/move offer.
  // If so it's a transactional reply — handle it deterministically and stop here
  // so it never reaches the booking agent. (The message itself is already in the
  // inbox; only the agent run is skipped.)
  try {
    // A code the customer sends from the website (src/lib/wa-verify.ts): it
    // verifies the phone and books, and answers. Never also an agent turn.
    if (!isNonText && await handleVerificationMessage(biz.id, phone, text)) {
      return NextResponse.json({ ok: true, handled: "wa_verify" });
    }
    // A bare 👍 to our staff-booked confirmation / reminder: noted, never answered.
    if (!isNonText && await handleLikeReply(biz.id, phone, text)) {
      return NextResponse.json({ ok: true, handled: "like_ack" });
    }
    // Exact "הסר" opt-out — deterministic, ahead of everything else (including
    // the escalation check below) so it works even mid-handoff to a human.
    if (await handleOptOutKeywordReply(biz, phone, text, conv.id)) {
      return NextResponse.json({ ok: true, handled: "opt_out" });
    }
    if (await handleStaffApprovalReply(biz.id, phone, text)) {
      return NextResponse.json({ ok: true, handled: "swap_staff_reply" });
    }
    if (await handleCandidateReply(biz.id, phone, text)) {
      return NextResponse.json({ ok: true, handled: "swap_candidate_reply" });
    }
    // Calendar-closure notice (two alternatives, free-text answer). A clear pick
    // of A/B or an explicit decline is consumed here; anything else falls
    // through to the booking agent, which gets closure context injected.
    // MUST run before handleAdminProposalReply — that one would treat "13:30"
    // as an unclear yes/no and ask "ענה כן או לא".
    if (await handleClosureReply(biz.id, phone, text, getBusinessNow().date)) {
      return NextResponse.json({ ok: true, handled: "closure_reply" });
    }
    // Manual (admin-built) swap/move proposal — the barber created it from the
    // calendar, so the agent never saw the outgoing offer. Intercept the yes/no
    // here and execute deterministically instead of letting the context-less
    // agent guess what "כן" means.
    if (await handleAdminProposalReply(biz.id, phone, text)) {
      return NextResponse.json({ ok: true, handled: "swap_admin_reply" });
    }
    // A customer replying "לא" shortly after an implicit-waitlist "a slot
    // opened up" ping — see handleWaitlistDeclineReply for why this only
    // intercepts "לא", not "כן".
    if (await handleWaitlistDeclineReply(biz.id, phone, text)) {
      return NextResponse.json({ ok: true, handled: "waitlist_decline_reply" });
    }
    // "1" / "2" answer to the 24h reminder (appointment confirmations feature).
    // Pure code — the agent is never involved in confirm/cancel-by-reply.
    if (await handleConfirmReply(biz, phone, text)) {
      return NextResponse.json({ ok: true, handled: "confirm_reply" });
    }
  } catch (e) {
    console.error("[swap reply routing]", e);
  }

  // ── 2. Check if agent should run ─────────────────────────────────────────────
  // Steps 2+3 are wrapped in one try/catch: a transient failure ANYWHERE in this
  // section (e.g. a DB blip on the agentConfig/escalation lookups below, not just
  // inside runCustomerAgent itself) must never leave the customer in total silence.
  // Before this wrapped the DB lookups here separately from the agent call, so an
  // error thrown before reaching runCustomerAgent skipped straight to the outer
  // catch (which only logs and returns 200) — no fallback message, no owner push.
  // Real incident: customer messaged about a same-day appointment and got zero
  // reply, zero indication anything was wrong, for hours (2026-08-12 01:17).
  try {
  // ── Stage 1 sales funnel: the demo shop's number ──────────────────────────
  // Prospects arrive from the landing page with a prefilled text. Only a
  // conversation tagged as demo/prospect runs the demo agent + the sales
  // agent (src/lib/agent/sales-agent.ts); the number's other traffic keeps
  // the human path below. The message is already persisted at this point.
  // Same burst coalescing + one-run-per-chat as the shop agent below: a message
  // sent mid-answer must never run a second, crossing turn (11.10.2026).
  if (biz.id === DEMO_BUSINESS_ID && !conv.agentOff && !isNonText && text) {
    const release = await takeAgentTurn(conv.id, savedUserMsg.createdAt);
    if (!release) return NextResponse.json({ ok: true, coalesced: true });
    let demo: Awaited<ReturnType<typeof runDemoTurn>>;
    try { demo = await runDemoTurn({ phone, text, senderName, alreadyPersisted: true }); }
    finally { await release(); }
    if (demo.handled) return NextResponse.json({ ok: true, demo: demo.mode });
  }

  const agentConfig = await prisma.agentConfig.findUnique({
    where: { businessId: biz.id },
    select: { isEnabled: true },
  });

  // The AI agent is a PREMIUM-tier feature. Lower tiers always route to a human,
  // even if AgentConfig.isEnabled is left on (e.g. after a downgrade).
  const agentAllowedByTier = tierHas(biz.tier, "aiAgent");

  // Before "הפעל": test mode (src/lib/agent/test-mode.ts, 14.10.2026). The
  // agent answers only the numbers set as testers, nothing is booked for real.
  if (!biz.activatedAt && agentAllowedByTier && !conv.agentOff && !isNonText && text && isTester(biz.settings, phone)) {
    const release = await takeAgentTurn(conv.id, savedUserMsg.createdAt);
    if (!release) return NextResponse.json({ ok: true, coalesced: true });
    try { await runTesterTurn({ businessId: biz.id, phone, text }); }
    finally { await release(); }
    return NextResponse.json({ ok: true, test: true });
  }

  if (!agentConfig?.isEnabled || !agentAllowedByTier) {
    // Agent is off (or not included in the tier) → a human must reply.
    // "רק שלי" (28.10.2026): לקוח של ספר אחר לא מגיע לבעלים.
    customerStaffFor(biz.id, phone).catch(() => null).then(sid => pushToOwner(biz.id, {
      title: `הודעה חדשה מ${senderName || phone}`,
      body: previewText(text),
      data: { type: "chat", conversationId: conv.id, phone },
    }, sid)).catch(() => {});
    // Web push by the routing rules: whoever is in the conversation → the
    // customer's regular barber → everyone with inbox access.
    pushChatEvent({
      businessId: biz.id, conversationId: conv.id, phone, event: "reply",
      payload: { title: `💬 ${senderName || phone}`, body: previewText(text), url: `/admin/chats?phone=${encodeURIComponent(phone)}`, tag: `chat-${conv.id}` },
    }).catch(() => {});
    // Real incident (2026-08-11/12): with no escalatedAt set, these threads look
    // identical to any other resolved chat and never surface a "needs handling"
    // flag — a customer's booking request sat completely unanswered for hours
    // until staff happened to notice manually. Mark it escalated (same flag/TTL
    // the human-handoff path below already uses) so it's visible, and let the
    // customer know a person will reply instead of leaving them in silence.
    // Skip re-sending the ack on every message in an already-escalated thread.
    const alreadyFlagged = conv.escalatedAt && (Date.now() - conv.escalatedAt.getTime()) < 24 * 60 * 60 * 1000;
    if (!alreadyFlagged) {
      await prisma.conversation.update({ where: { id: conv.id }, data: { escalatedAt: new Date() } });
    }
    // Not live yet (no "הפעל"): the system doesn't talk to his customers at all.
    if (!alreadyFlagged && biz.activatedAt) {
      const noAgentMsg = "תודה על ההודעה 🙏 אחד מהצוות יחזור אליך בהקדם.";
      await prisma.conversationMessage.create({
        data: { conversationId: conv.id, role: "assistant", content: noAgentMsg },
      }).catch(() => {});
      await sendMessage({ businessId: biz.id, customerPhone: phone, kind: "agent_reply", body: noAgentMsg })
        .catch(e => console.error("[webhook] agent_disabled ack send failed", e));
    }
    return NextResponse.json({
      ok: true,
      skipped: agentAllowedByTier ? "agent_disabled" : "agent_not_in_tier",
      saved: true,
    });
  }

  // 24h escalation expiry — lazy check; clear flag if expired
  const ESCALATION_TTL_MS = 24 * 60 * 60 * 1000;
  // agentOff: the owner turned the agent off for this customer for good.
  const isEscalated = conv.agentOff || (conv.escalatedAt && (Date.now() - conv.escalatedAt.getTime()) < ESCALATION_TTL_MS);
  if (conv.escalatedAt && !isEscalated) {
    await prisma.conversation.update({ where: { id: conv.id }, data: { escalatedAt: null } });
  }
  if (isEscalated) {
    // A "כן" to the agent's own "מאשר?" is still booked (confirm-while-handed-over.ts).
    await bookConfirmWhileHandedOver({ businessId: biz.id, phone, conversationId: conv.id, text }).catch(e => console.error("[agent] confirm while handed over", e));
    // Conversation handed to a human → notify whoever handles the inbox, WITH
    // the message text, so nobody has to open the app to see what was said.
    const who = await prisma.customer.findFirst({ where: { businessId: biz.id, phone: { in: phoneVariants(phone) }, deletedAt: null }, select: { name: true } }).catch(() => null);
    const title = `💬 ${who?.name || senderName || phone}`;
    const bodyText = previewText(text);
    customerStaffFor(biz.id, phone).catch(() => null).then(sid => pushToOwner(biz.id, { title: `הודעה חדשה מ${who?.name || senderName || phone}`, body: bodyText, data: { type: "chat", conversationId: conv.id, phone } }, sid)).catch(() => {});
    const chatUrl = `/admin/chats?phone=${encodeURIComponent(phone)}`;
    const replyPayload = {
      title, body: bodyText, url: chatUrl, tag: `chat-${conv.id}`,
      actions: [{ action: "reply", title: "ענה" }, { action: "card", title: "כרטיס לקוח" }],
      actionUrls: { reply: chatUrl, card: `/admin/customers?customer=${encodeURIComponent(phone)}` },
    };
    // Only the people actually in this conversation (wrote in the last 24h);
    // nobody yet → the customer's regular barber, else everyone with inbox access.
    pushChatEvent({ businessId: biz.id, conversationId: conv.id, phone, event: "reply", payload: replyPayload }).catch(() => {});
    return NextResponse.json({ ok: true, skipped: "escalated", saved: true });
  }

  // ── Link-first mode (token saver, opt-in per business) ──────────────────────
  // Fires only on a FRESH contact: a new conversation, or a thread that was
  // quiet past the re-greet window (measured from the LAST message regardless of
  // sender — a reply to yesterday's follow-up is NOT fresh and goes to the
  // agent). On a fresh contact a tiny intent check decides (owner's rule):
  //   book        → fixed greeting + booking link, no agent run.
  //   chat/other  → agent handles it, no automation at all — the agent's own
  //                 system prompt already nudges toward booking (defaultAgentBody:
  //                 "תמיד קדם את השיחה צעד אחד קדימה לכיוון קביעת התור"), so a
  //                 second, fixed link message right after is a pure duplicate.
  //                 Used to fire unconditionally on "chat" (owner-reported real
  //                 incident 2026-07-29: customer got a natural agent reply that
  //                 already offered to book, immediately followed by the canned
  //                 "היי X, מה קורה?" greeting — jarring and redundant).
  if (
    !isNonText &&
    isLinkFirstEnabled(biz.settings) &&
    // The fixed greeting/nudge are Hebrew-only — a customer writing in another
    // language goes straight to the agent, which answers in THEIR language.
    !isNonHebrewMessage(text) &&
    await shouldSendGreeting(biz.id, phone, biz.settings, prevLastMessageAt)
  ) {
    try {
      const intent = await classifyFirstContactIntent(text);
      if (intent === "book") {
        await sendGreetingLink(biz, phone, senderName);
        return NextResponse.json({ ok: true, handled: "link_first_greeting" });
      }
      // intent === "chat" | "other" → fall through to the agent, no automation.
    } catch (e) {
      // Never leave the customer hanging — fall through to the agent on failure.
      console.error("[link-first] greeting failed:", e);
    }
  }

  // A media/voice message is saved and visible now, but the agent can't read it —
  // route it to a human instead of running the model on a "📷 תמונה" placeholder.
  if (isNonText) {
    customerStaffFor(biz.id, phone).catch(() => null).then(sid => pushToOwner(biz.id, {
      title: `📎 הודעת מדיה מ${senderName || phone}`,
      body: previewText(text!),
      data: { type: "chat", conversationId: conv.id, phone },
    }, sid)).catch(() => {});
    return NextResponse.json({ ok: true, media: true, saved: true });
  }

  // ── 3. Run agent — message is already persisted; agent will skip its own save ──
  // Burst coalescing: people often send "היי יש תור היום?" and, seconds later,
  // "או מחר". Each webhook would run the agent (two model calls, two replies
  // that cross each other). Wait a short grace period; if a newer message from
  // this customer arrived meanwhile, this request yields — the last webhook in
  // the burst runs the agent once, with all the messages in the history.
  // (4% of customer messages are bursts, 2–21.9.2026.)
  const releaseLock = await takeAgentTurn(conv.id, savedUserMsg.createdAt);
  if (!releaseLock) return NextResponse.json({ ok: true, coalesced: true });
  try {
  const burst = await prisma.conversationMessage.findMany({
    where: { conversationId: conv.id, role: "user", createdAt: { gte: new Date(savedUserMsg.createdAt.getTime() - 45_000), lte: savedUserMsg.createdAt } },
    orderBy: { createdAt: "asc" }, select: { content: true, createdAt: true },
  });
  // Only the run of user messages with NO assistant reply between them.
  const lastReply = await prisma.conversationMessage.findFirst({ where: { conversationId: conv.id, role: "assistant", createdAt: { gte: new Date(savedUserMsg.createdAt.getTime() - 45_000) } }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  const runOf = burst.filter(m => !lastReply || m.createdAt > lastReply.createdAt).map(m => m.content);
  const incoming = runOf.length > 1 ? runOf.join("\n") : text;
  // A reply that came after this message (from the run we waited for) does not
  // mean it was answered: that run may have read the chat before it arrived.
  // So this message is answered now, with that reply in the history.
  try {
    await runCustomerAgent({ businessId: biz.id, phone, incomingText: incoming, alreadyPersisted: true });
  } catch (firstErr) {
    // Keep the error (6 unexplained fallbacks on 8–9.10 left no trace) and retry
    // once, unless something already went out to the customer.
    await logAgentError(biz, phone, text, firstErr);
    const answered = await prisma.conversationMessage.findFirst({ where: { conversationId: conv.id, role: "assistant", createdAt: { gt: savedUserMsg.createdAt } }, select: { id: true } });
    if (answered) throw firstErr;
    await new Promise(r => setTimeout(r, 2000));
    await runCustomerAgent({ businessId: biz.id, phone, incomingText: incoming, alreadyPersisted: true });
  }
  } finally { await releaseLock(); }

  return NextResponse.json({ ok: true });

  } catch (stepErr) {
    // Steps 2+3 failed somewhere — the agentConfig/escalation DB lookups above,
    // or runCustomerAgent itself (e.g. a transient Anthropic outage the retries
    // couldn't ride out). Do NOT leave the customer in silence — alert the owner
    // so a human can jump in, exactly the manual save that otherwise only
    // happens if someone notices the chat. Previously this fallback only wrapped
    // runCustomerAgent, so a DB blip on the lookups above it fell through to the
    // outer catch below instead, which sends no fallback message and no owner
    // push at all (real incident: a customer's message got zero reply, zero
    // indication anything was wrong, for hours — 2026-08-12 01:17).
    console.error("[agent] step 2/3 failed:", stepErr);
    await logAgentError(biz, phone, text, stepErr);
    pushToOwner(biz.id, {
      title: `⚠️ הסוכן לא הצליח לענות ל${senderName || phone}`,
      body: previewText(text),
      data: { type: "chat", conversationId: conv.id, phone },
    }).catch(() => {});
    const fallbackMsg = "מצטערים, יש לנו תקלה זמנית ולא הצלחנו לענות כרגע — אחד מהצוות יחזור אליך בהקדם 🙏";
    await prisma.conversationMessage.create({
      data: { conversationId: conv.id, role: "assistant", content: fallbackMsg },
    }).catch(() => {});
    // The message ABOVE promises a human will follow up — a push notification
    // to the owner alone isn't enough backing for that (easy to miss, and only
    // reaches the owner's device). Route through the same escalateToHuman()
    // used everywhere else a human needs to take over: resolves the right
    // staff member (or falls back to the owner), sends them a real WhatsApp
    // alert, and flags the conversation. Found 2026-08-13: a customer with an
    // urgent same-day request hit this fallback (Anthropic credits ran out)
    // and the conversation never showed as "needs attention" in /admin/chats
    // — Yair asked that this specific fallback always reach a real person.
    await escalateToHuman({
      bizId: biz.id,
      conversationId: conv.id,
      callerPhone: phone,
      reason: "הסוכן נתקל בשגיאה טכנית ולא הצליח לענות ללקוח באופן אוטומטי.",
      // A person is alerted, but the agent keeps answering the next message:
      // muting it here left customers unanswered for up to 19h (8–11.10.2026).
      mute: false,
    }).catch((e) => console.error("[agent] escalateToHuman on fallback failed", e));
    await sendMessage({ businessId: biz.id, customerPhone: phone, kind: "agent_reply", body: fallbackMsg })
      .catch(e => console.error("[agent] fallback message send failed", e));
    return NextResponse.json({ ok: true });
  }

  } catch (err) {
    // Never return 500 to Green API — it will retry endlessly
    console.error("[webhook] unhandled error:", err);
    return NextResponse.json({ ok: true, error: "internal" });
  }
}

/** The agent threw on a customer message: a ledger row + a quiet note in Chator's CRM (10.10.2026). */
async function logAgentError(biz: { id: string; name?: string | null; slug?: string | null }, phone: string, text: string, err: unknown): Promise<void> {
  const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  const where = err instanceof Error && err.stack ? err.stack.split("\n").slice(1, 3).map(l => l.trim()).join(" | ") : "";
  await prisma.messageLog.create({ data: { businessId: biz.id, customerPhone: phone, kind: "agent_error", body: text.slice(0, 500), status: "failed", error: `${msg} @ ${where}`.slice(0, 900) } }).catch(() => {});
  const { recordCrmNotification } = await import("@/lib/crm/notify");
  await recordCrmNotification(`הסוכן של ${biz.name || biz.slug || "עסק"} נתקל בשגיאה\n${msg.slice(0, 200)}`, { kind: "system", businessId: biz.id, push: false }).catch(() => {});
}
