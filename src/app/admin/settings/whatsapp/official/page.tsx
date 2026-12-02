"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

/**
 * Official WhatsApp (Meta Cloud API) for this business: connect with Embedded
 * Signup, then health, cost of the last 30 days and the templates Meta approved.
 * Wireframe approved by Yair 1.12.2026: connection, health, cost, templates,
 * and the switch tucked under "מתקדם" (super admin only).
 */

type Template = { name: string; label: string; category: string; status: string | null; reason: string | null };
type Data = {
  signup: { appId: string | null; configId: string | null };
  canManage: boolean;
  secretSet: boolean;
  official: boolean;
  connected: boolean;
  displayPhone: string | null;
  onBizApp: boolean | null;
  quality: string | null;
  limit: string | null;
  templates: Template[];
  usdIls: number;
  cost: { totalUsd: number; byCategory: Record<string, { usd: number; count: number }> } | null;
};

const ils = (usd: number, rate: number) => `₪${Math.round(usd * rate).toLocaleString("he-IL")}`;

const QUALITY: Record<string, { label: string; cls: string }> = {
  GREEN: { label: "ירוק", cls: "bg-emerald-100 text-emerald-700" },
  YELLOW: { label: "צהוב", cls: "bg-amber-100 text-amber-700" },
  RED: { label: "אדום", cls: "bg-red-100 text-red-700" },
};
const LIMIT: Record<string, string> = {
  TIER_250: "250 לקוחות", TIER_2K: "2,000 לקוחות", TIER_10K: "10,000 לקוחות", TIER_100K: "100,000 לקוחות", TIER_UNLIMITED: "ללא הגבלה",
};
const CATEGORY: Record<string, string> = { UTILITY: "תפעולית", MARKETING: "שיווקית", AUTHENTICATION: "אימות", SERVICE: "שיחה" };
const STATUS: Record<string, { label: string; cls: string }> = {
  APPROVED: { label: "מאושרת", cls: "bg-emerald-100 text-emerald-700" },
  PENDING: { label: "ממתינה", cls: "bg-amber-100 text-amber-700" },
  IN_APPEAL: { label: "בערעור", cls: "bg-amber-100 text-amber-700" },
  REJECTED: { label: "נדחתה", cls: "bg-red-100 text-red-700" },
  PAUSED: { label: "מושהית", cls: "bg-red-100 text-red-700" },
  DISABLED: { label: "בוטלה", cls: "bg-red-100 text-red-700" },
};

const Pill = ({ cls, children }: { cls: string; children: React.ReactNode }) => (
  <span className={`text-xs px-2 py-0.5 rounded-full whitespace-nowrap ${cls}`}>{children}</span>
);
const Card = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="bg-white rounded-2xl border border-neutral-200 p-5">
    <h2 className="text-xs font-semibold text-neutral-500 mb-3">{title}</h2>
    {children}
  </section>
);

type FBLogin = (cb: (r: { authResponse?: { code?: string } }) => void, o: Record<string, unknown>) => void;
declare global { interface Window { FB?: { init: (o: Record<string, unknown>) => void; login: FBLogin }; fbAsyncInit?: () => void } }

/** Load Meta's SDK once and open Embedded Signup; resolves with the code and the chosen number. */
function embeddedSignup(appId: string, configId: string, bizApp: boolean): Promise<{ code: string; wabaId: string; phoneNumberId: string; onBizApp: boolean }> {
  return new Promise((resolve, reject) => {
    let session: { wabaId?: string; phoneNumberId?: string; onBizApp?: boolean } = {};
    const onMsg = (e: MessageEvent) => {
      if (!/facebook\.com$/.test(new URL(e.origin).hostname)) return;
      try {
        const d = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
        if (d?.type !== "WA_EMBEDDED_SIGNUP" || !String(d.event).startsWith("FINISH")) return;
        session = {
          wabaId: d.data?.waba_id ?? d.data?.messaging_account_ids?.[0],
          phoneNumberId: d.data?.phone_number_id,
          onBizApp: d.event === "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING" || d.data?.is_on_biz_app === true,
        };
      } catch { /* not ours */ }
    };
    window.addEventListener("message", onMsg);
    const open = () => {
      window.FB!.init({ appId, autoLogAppEvents: true, xfbml: false, version: "v27.0" });
      window.FB!.login(r => {
        window.removeEventListener("message", onMsg);
        const code = r.authResponse?.code;
        if (code && session.wabaId && session.phoneNumberId) resolve({ code, wabaId: session.wabaId, phoneNumberId: session.phoneNumberId, onBizApp: !!session.onBizApp });
        else reject(new Error("החיבור לא הושלם"));
      }, { config_id: configId, response_type: "code", override_default_response_type: true, extras: { setup: {}, sessionInfoVersion: "3", ...(bizApp ? { featureType: "whatsapp_business_app_onboarding" } : {}) } });
    };
    // Safari (iPhone) blocks a popup that isn't opened in the tap itself, so the SDK is preloaded (loadMetaSdk).
    if (window.FB) return open();
    window.removeEventListener("message", onMsg);
    loadMetaSdk();
    reject(new Error("החלון של מטא עוד נטען. לחץ שוב בעוד רגע"));
  });
}

/** Load Meta's SDK ahead of the tap. */
function loadMetaSdk() {
  if (window.FB || document.getElementById("meta-sdk")) return;
  const s = document.createElement("script");
  s.id = "meta-sdk";
  s.src = "https://connect.facebook.net/en_US/sdk.js";
  s.async = true; s.crossOrigin = "anonymous";
  document.body.appendChild(s);
}

export default function OfficialWhatsAppPage() {
  const [data, setData] = useState<Data | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [openReason, setOpenReason] = useState<string | null>(null);
  const [confirmSwitch, setConfirmSwitch] = useState(false);
  const [secret, setSecret] = useState("");
  const [token, setToken] = useState("");
  const [wabaId, setWabaId] = useState("");

  const load = useCallback((refresh = false) => {
    fetch(`/api/admin/whatsapp/meta${refresh ? "?refresh=1" : ""}`).then(r => r.json()).then(setData).catch(() => setMsg({ ok: false, text: "לא הצלחנו לטעון. נסו לרענן." }));
  }, []);
  useEffect(() => { load(true); }, [load]);
  useEffect(() => { if (data?.signup.configId && !data.connected) loadMetaSdk(); }, [data?.signup.configId, data?.connected]);

  async function act(action: string, extra: Record<string, unknown> = {}, ok = "בוצע") {
    setBusy(action); setMsg(null);
    try {
      const r = await fetch("/api/admin/whatsapp/meta", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.error || (j.errors && j.errors.length)) setMsg({ ok: false, text: j.error || (j.errors || []).join(" · ") || "שגיאה" });
      else setMsg({ ok: true, text: ok });
      load(true);
    } finally { setBusy(null); setConfirmSwitch(false); }
  }

  /** bizApp: the number stays in the WhatsApp Business app on the phone (coexistence); else a fresh number, API only. */
  async function connect(bizApp: boolean) {
    if (!data?.signup.appId || !data.signup.configId) return;
    setMsg(null);
    try {
      const s = await embeddedSignup(data.signup.appId, data.signup.configId, bizApp);
      await act("connect", s, "המספר חובר. ההודעות עדיין יוצאות בחיבור הרגיל עד שמעבירים.");
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "החיבור לא הושלם" });
    }
  }

  const missing = data?.templates.filter(t => !t.status || t.status === "REJECTED").length ?? 0;
  const counts = data ? {
    approved: data.templates.filter(t => t.status === "APPROVED").length,
    pending: data.templates.filter(t => t.status === "PENDING" || t.status === "IN_APPEAL").length,
    rejected: data.templates.filter(t => t.status === "REJECTED").length,
  } : null;

  return (
    <div className="p-4 sm:p-8 overflow-auto h-full">
      <Link href="/admin/settings/whatsapp" className="text-sm text-neutral-400 hover:text-neutral-600 transition mb-1 inline-block">← חזרה לוואטסאפ</Link>
      <div className="mb-6 flex items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-neutral-900">וואטסאפ רשמי</h1>
          <p className="text-neutral-500 text-sm mt-1">חיבור דרך מטא, איכות, עלות ותבניות</p>
        </div>
      </div>

      {!data ? <div className="text-center py-16 text-neutral-400">טוען...</div> : (
        <div className="space-y-4 max-w-4xl">
          {msg && (
            <div role="status" className={`text-sm rounded-xl px-4 py-3 ${msg.ok ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"}`}>{msg.text}</div>
          )}

          {/* 1 · Connection */}
          <Card title="חיבור">
            {data.connected ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-xl font-bold text-neutral-900">
                  מחובר · <span dir="ltr">{data.displayPhone || "מספר מטא"}</span>
                </p>
                <div className="flex flex-wrap gap-2">
                  <Pill cls={data.official ? "bg-teal-100 text-teal-700" : "bg-neutral-100 text-neutral-600"}>{data.official ? "ההודעות יוצאות ברשמי" : "ההודעות עוד בחיבור הרגיל"}</Pill>
                  <Pill cls="bg-neutral-100 text-neutral-600">{data.onBizApp ? "האפליקציה נשארת בטלפון" : "בלי אפליקציה בטלפון"}</Pill>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-sm text-neutral-600 leading-relaxed">
                  כניסה עם פייסבוק, בחירת המספר של העסק והוספת כרטיס אשראי במטא. אפליקציית וואטסאפ ביזנס נשארת בטלפון, והלקוחות לא מרגישים שינוי.
                </p>
                <button onClick={() => connect(true)} disabled={!data.signup.appId || !data.signup.configId || !!busy}
                  className="w-full sm:w-auto bg-teal-600 hover:bg-teal-700 text-white rounded-lg px-5 py-2.5 text-sm font-semibold transition disabled:opacity-50">
                  {busy === "connect" ? "מחבר..." : "חיבור עם מטא"}
                </button>
                <button onClick={() => connect(false)} disabled={!data.signup.appId || !data.signup.configId || !!busy}
                  className="block text-xs text-neutral-500 hover:text-neutral-800 underline underline-offset-2 disabled:opacity-50">
                  מספר חדש שאין עליו וואטסאפ
                </button>
                {data.canManage && !data.secretSet && (
                  <form className="space-y-2 pt-3 border-t border-neutral-100" onSubmit={e => { e.preventDefault(); act("set_secret", { secret }, "הסוד נשמר. הכפתור פעיל.").then(() => setSecret("")); }}>
                    <label htmlFor="meta-secret" className="text-xs text-neutral-600 block">הסוד של אפליקציית Chator במטא (App secret)</label>
                    <div className="flex gap-2">
                      <input id="meta-secret" type="password" autoComplete="off" dir="ltr" value={secret} onChange={e => setSecret(e.target.value)}
                        placeholder="32 אותיות ומספרים" className="flex-1 min-w-0 border border-neutral-200 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-teal-400" />
                      <button type="submit" disabled={secret.trim().length < 32 || !!busy}
                        className="bg-teal-600 hover:bg-teal-700 text-white rounded-lg px-4 py-2 text-sm font-semibold transition disabled:opacity-50">שמירה</button>
                    </div>
                    <p className="text-[11px] text-neutral-400">אחרי השמירה הסוד לא מוצג שוב.</p>
                  </form>
                )}
                {data.canManage && data.secretSet && (
                  <form className="space-y-2 pt-3 border-t border-neutral-100" onSubmit={e => { e.preventDefault(); act("connect_token", { token, wabaId }, "המספר חובר. ההודעות עדיין יוצאות בחיבור הרגיל עד שמעבירים.").then(() => setToken("")); }}>
                    <label htmlFor="meta-token" className="text-xs text-neutral-600 block">או: אסימון של משתמש מערכת מהתיק העסקי שלך</label>
                    <div className="flex gap-2">
                      <input id="meta-token" type="password" autoComplete="off" dir="ltr" value={token} onChange={e => setToken(e.target.value)}
                        placeholder="EAA…" className="flex-1 min-w-0 border border-neutral-200 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-teal-400" />
                      <button type="submit" disabled={token.trim().length < 50 || !!busy}
                        className="bg-teal-600 hover:bg-teal-700 text-white rounded-lg px-4 py-2 text-sm font-semibold transition disabled:opacity-50">חיבור</button>
                    </div>
                    <input aria-label="מזהה חשבון וואטסאפ (לא חובה)" inputMode="numeric" autoComplete="off" dir="ltr" value={wabaId} onChange={e => setWabaId(e.target.value.replace(/\D/g, ""))}
                      placeholder="מזהה חשבון וואטסאפ (לא חובה)" className="w-full border border-neutral-200 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-teal-400" />
                    <p className="text-[11px] text-neutral-400">המערכת מוצאת לבד את המספר שבחשבון. האסימון לא מוצג שוב.</p>
                  </form>
                )}
                {!data.canManage && !data.signup.configId && (
                  <p className="text-xs text-neutral-400">הכפתור יפעל אחרי שצ&apos;אטור תסיים את החיבור למטא.</p>
                )}
              </div>
            )}
          </Card>

          {data.connected && (
            <div className="grid gap-4 sm:grid-cols-2">
              {/* 2 · Health */}
              <Card title="בריאות">
                <div className="divide-y divide-neutral-100 text-sm">
                  <div className="flex items-center justify-between py-2">
                    <span className="text-neutral-600">איכות</span>
                    {data.quality && QUALITY[data.quality]
                      ? <Pill cls={QUALITY[data.quality].cls}>{QUALITY[data.quality].label}</Pill>
                      : <span className="text-neutral-400">עדיין אין</span>}
                  </div>
                  <div className="flex items-center justify-between py-2">
                    <span className="text-neutral-600">מכסה ביום</span>
                    <span className="font-semibold text-neutral-900 tabular-nums">{(data.limit && LIMIT[data.limit]) || "לא ידוע"}</span>
                  </div>
                </div>
              </Card>

              {/* 3 · Cost */}
              <Card title="עלות 30 יום">
                {data.cost ? (
                  <>
                    <p className="text-2xl font-bold text-neutral-900 tabular-nums mb-2">{ils(data.cost.totalUsd, data.usdIls)}</p>
                    <div className="divide-y divide-neutral-100 text-sm">
                      {Object.entries(data.cost.byCategory).sort((a, b) => b[1].usd - a[1].usd).map(([k, v]) => (
                        <div key={k} className="flex items-center justify-between py-1.5">
                          <span className="text-neutral-600">{CATEGORY[k] || k} <span className="text-neutral-400 tabular-nums">· {v.count.toLocaleString("he-IL")}</span></span>
                          <span className="tabular-nums">{ils(v.usd, data.usdIls)}</span>
                        </div>
                      ))}
                    </div>
                    <p className="text-[11px] text-neutral-400 mt-2">לפי הדיווח של מטא, בדולר של {data.usdIls} ₪.</p>
                  </>
                ) : <p className="text-sm text-neutral-400">אין עדיין נתונים ממטא.</p>}
              </Card>
            </div>
          )}

          {/* 4 · Templates */}
          <Card title="תבניות">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-2">
              <p className="text-sm text-neutral-600">
                {counts && `${counts.approved} מאושרות · ${counts.pending} ממתינות · ${counts.rejected} נדחו`}
              </p>
              {data.canManage && data.connected && missing > 0 && (
                <button onClick={() => act("submit_templates", {}, "התבניות הוגשו. מטא עונה בדרך כלל תוך כמה דקות עד יום.")} disabled={!!busy}
                  className="bg-teal-600 hover:bg-teal-700 text-white rounded-lg px-4 py-2 text-sm font-semibold transition disabled:opacity-50">
                  {busy === "submit_templates" ? "מגיש..." : missing === 1 ? "הגשת התבנית החסרה" : `הגשת ${missing} התבניות החסרות`}
                </button>
              )}
            </div>
            <p className="text-xs text-neutral-400 mb-2">בתוך 24 שעות מהודעה של הלקוח שולחים טקסט רגיל. מחוץ לזה רק תבנית מאושרת.</p>
            <ul className="divide-y divide-neutral-100 text-sm">
              {data.templates.map(t => {
                const st = t.status ? STATUS[t.status] : null;
                return (
                  <li key={t.name} className="py-2">
                    <div className="grid grid-cols-[1fr_auto] sm:grid-cols-[1fr_8rem_auto] items-center gap-2">
                      <span className="text-neutral-800">{t.label}</span>
                      <span className="hidden sm:block text-neutral-500">{CATEGORY[t.category] || t.category}</span>
                      {t.reason ? (
                        <button onClick={() => setOpenReason(openReason === t.name ? null : t.name)} aria-expanded={openReason === t.name}>
                          <Pill cls={st?.cls || "bg-red-100 text-red-700"}>{st?.label || t.status} · למה ›</Pill>
                        </button>
                      ) : <Pill cls={st?.cls || "bg-neutral-100 text-neutral-500"}>{st?.label || "לא הוגשה"}</Pill>}
                    </div>
                    {openReason === t.name && t.reason && <p className="text-xs text-red-600 mt-1">{t.reason}</p>}
                  </li>
                );
              })}
            </ul>
          </Card>

          {/* ⋯ Advanced (super admin) */}
          {data.canManage && data.connected && (
            <details className="bg-neutral-50 rounded-2xl border border-dashed border-neutral-300 p-5">
              <summary className="text-sm font-semibold text-neutral-700 cursor-pointer">⋯ מתקדם</summary>
              <div className="mt-3 space-y-3">
                <p className="text-xs text-neutral-500 leading-relaxed">
                  {data.official
                    ? "ההודעות של העסק יוצאות עכשיו ברשמי. החזרה מעבירה אותן לשרת שלנו בלי לנתק את המספר ממטא."
                    : "המספר מחובר למטא, אבל ההודעות עדיין יוצאות בשרת שלנו. המעבר מכבה את כל העקיפות ומנתק את החיבור הישן. מאז כל הודעה מחוץ ל־24 שעות יוצאת בתבנית ועולה כסף."}
                </p>
                {!confirmSwitch ? (
                  <button onClick={() => setConfirmSwitch(true)}
                    className="border border-neutral-300 bg-white hover:bg-neutral-100 rounded-lg px-4 py-2 text-sm font-semibold text-neutral-700 transition">
                    {data.official ? "החזרה לחיבור הרגיל" : "העברת ההודעות לרשמי"}
                  </button>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm text-neutral-700">בטוח?</span>
                    <button onClick={() => act("switch", { to: data.official ? "evolution" : "meta_cloud" }, data.official ? "חזר לחיבור הרגיל" : "ההודעות יוצאות עכשיו ברשמי")} disabled={!!busy}
                      className="bg-teal-600 hover:bg-teal-700 text-white rounded-lg px-4 py-2 text-sm font-semibold transition disabled:opacity-50">
                      כן, להעביר
                    </button>
                    <button onClick={() => setConfirmSwitch(false)} className="text-sm text-neutral-500 px-2 py-2">ביטול</button>
                  </div>
                )}
              </div>
            </details>
          )}
        </div>
      )}
    </div>
  );
}
