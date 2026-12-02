import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSessionBusiness, requireOwner } from "@/lib/session";
import { isPlatformStaff } from "@/lib/super-admin";
import { TEMPLATES, TEMPLATE_LANGUAGE, submitMissingTemplates, syncTemplates } from "@/lib/messaging/meta-templates";
import { USD_ILS } from "@/lib/fx";
import { EvolutionProvider } from "@/lib/messaging/evolution";
import { META_APP_ID, META_CONFIG_ID, metaAppSecret, saveMetaAppSecret } from "@/lib/messaging/meta-cloud";
import { connectFromSignup, connectWithToken, costLastDays, refreshHealth } from "@/lib/messaging/meta-account";

export const dynamic = "force-dynamic";

/**
 * Official WhatsApp (Meta Cloud API) for the session's business: the admin
 * screen's data and actions. The owner connects with Embedded Signup; only
 * Yair (super admin) submits templates or switches the business's sending to
 * official and back, since both cost money or change what customers get.
 */
const SELECT = { id: true, messagingProvider: true, evolutionInstance: true, whatsappNumber: true, metaPhoneNumberId: true, metaWabaId: true, metaDisplayPhone: true, metaOnBizApp: true, metaQualityRating: true, metaMessagingLimit: true, metaConnectedAt: true } as const;

export async function GET(req: NextRequest) {
  const guard = requireOwner(req);
  if (guard) return guard;
  const biz = await getSessionBusiness(req, SELECT);
  if (!biz) return NextResponse.json({ error: "No business" }, { status: 400 });

  const connected = !!biz.metaPhoneNumberId;
  const fresh = req.nextUrl.searchParams.get("refresh") === "1";
  const [health, cost] = connected
    ? await Promise.all([fresh ? refreshHealth(biz.id) : null, costLastDays(biz.id)])
    : [null, null];
  if (connected && fresh) await syncTemplates(biz.id);
  const rows = await prisma.whatsAppTemplate.findMany({ where: { businessId: biz.id, language: TEMPLATE_LANGUAGE }, select: { name: true, status: true, reason: true, category: true } });
  const byName = new Map(rows.map(r => [r.name, r]));

  return NextResponse.json({
    signup: { appId: META_APP_ID, configId: (await metaAppSecret()) ? META_CONFIG_ID : null },
    canManage: await isPlatformStaff(req),
    secretSet: !!(await metaAppSecret()),
    official: biz.messagingProvider === "meta_cloud",
    connected,
    displayPhone: health?.displayPhone ?? biz.metaDisplayPhone,
    onBizApp: biz.metaOnBizApp,
    quality: health?.quality ?? biz.metaQualityRating,
    limit: health?.limit ?? biz.metaMessagingLimit,
    connectedAt: biz.metaConnectedAt,
    templates: Object.values(TEMPLATES).map(d => ({
      name: d.name, label: d.label, category: byName.get(d.name)?.category ?? d.category,
      status: byName.get(d.name)?.status ?? null, reason: byName.get(d.name)?.reason ?? null,
    })),
    cost,
    usdIls: USD_ILS,
  });
}

export async function POST(req: NextRequest) {
  const guard = requireOwner(req);
  if (guard) return guard;
  const biz = await getSessionBusiness(req, SELECT);
  if (!biz) return NextResponse.json({ error: "No business" }, { status: 400 });
  const b = (await req.json().catch(() => ({}))) as { action?: string; code?: string; wabaId?: string; phoneNumberId?: string; onBizApp?: boolean; to?: string; secret?: string; token?: string };

  if (b.action === "connect") {
    if (!b.code || !b.wabaId || !b.phoneNumberId) return NextResponse.json({ error: "missing signup data" }, { status: 400 });
    const r = await connectFromSignup(biz.id, { code: b.code, wabaId: b.wabaId, phoneNumberId: b.phoneNumberId, onBizApp: b.onBizApp === true });
    return NextResponse.json(r, { status: r.ok ? 200 : 502 });
  }

  if (!(await isPlatformStaff(req))) return NextResponse.json({ error: "forbidden" }, { status: 403 });

  if (b.action === "connect_token") {
    const t = String(b.token ?? "").trim();
    if (t.length < 50) return NextResponse.json({ error: "זה לא נראה כמו אסימון של מטא" }, { status: 400 });
    const r = await connectWithToken(biz.id, t, String(b.wabaId ?? "").replace(/\D/g, "") || undefined);
    return NextResponse.json(r, { status: r.ok ? 200 : 502 });
  }

  if (b.action === "set_secret") {
    const v = String(b.secret ?? "").trim();
    if (!/^[a-f0-9]{32}$/i.test(v)) return NextResponse.json({ error: "זה לא נראה כמו הסוד של מטא (32 אותיות ומספרים)" }, { status: 400 });
    await saveMetaAppSecret(v);
    return NextResponse.json({ ok: true });
  }

  if (b.action === "submit_templates") {
    if (!biz.metaWabaId) return NextResponse.json({ error: "not connected" }, { status: 400 });
    return NextResponse.json(await submitMissingTemplates(biz.id));
  }

  if (b.action === "switch") {
    if (b.to === "meta_cloud" && !biz.metaPhoneNumberId) return NextResponse.json({ error: "not connected" }, { status: 400 });
    if (b.to !== "meta_cloud" && b.to !== "evolution") return NextResponse.json({ error: "bad target" }, { status: 400 });
    await prisma.business.update({ where: { id: biz.id }, data: { messagingProvider: b.to } });
    // A device left linked to our server must not keep answering (rule since 10.10.2026).
    // Coming back later means scanning the QR again.
    if (b.to === "meta_cloud" && biz.evolutionInstance) {
      const out = await new EvolutionProvider({ evolutionInstance: biz.evolutionInstance, whatsappNumber: biz.whatsappNumber }).logout();
      if (!out.ok) console.error("[meta switch] GOWA logout", out.error);
    }
    return NextResponse.json({ ok: true, official: b.to === "meta_cloud" });
  }

  return NextResponse.json({ error: "unknown action" }, { status: 400 });
}
