"use client";

import { CalendarDays, CircleHelp, Lock, TriangleAlert, X } from "lucide-react";
import { dayDistance } from "@/lib/day-distance";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useSlug, apiWithSlug, publicHref, useSmartBack } from "@/lib/public-nav";
import { useG } from "@/components/VocabProvider";
import { localISODate } from "@/lib/utils";
import { WaVerify, type WaVerified } from "@/components/booking/WaVerify";

type Appt = {
  id: string;
  date: string;        // ISO date
  startTime: string;
  endTime: string;
  status: string;
  price: number;
  staff:   { id: string; name: string; avatarUrl: string | null };
  service: { id: string; name: string; durationMinutes: number };
};

type WaitlistEntry = {
  id: string;
  date: string;        // ISO date
  preferredTimeOfDay: string | null;
  isFlexible: boolean;
  staff:   { id: string; name: string } | null;
  service: { id: string; name: string };
};

// A spot in a group class, or a place in its line (16.10.2026).
type ClassEntry = { id: string; status: string; name: string; date: string; startTime: string; endTime: string; cancelHours: number; canCancel: boolean; position?: number };

// ── Back arrow (matches the booking flow style) ──────────────────────────────
function BackArrow({ href }: { href: string }) {
  const onBack = useSmartBack(href);
  return (
    <Link href={href} onClick={onBack}
      className="w-9 h-9 flex items-center justify-center rounded-full transition-colors"
      style={{ background: "var(--bg-alt)", border: "1px solid var(--divider)" }}>
      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
        style={{ color: "var(--text-sec)" }}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
      </svg>
    </Link>
  );
}

// ── Hebrew date label: "יום שלישי, 12 ביוני" ─────────────────────────────────
function dateLabel(iso: string): { weekday: string; full: string; rel: string; risky?: boolean } {
  const d = new Date(String(iso).slice(0, 10) + "T00:00:00");
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((d.getTime() - today.getTime()) / 86400000);
  const weekday = d.toLocaleDateString("he-IL", { weekday: "long" });
  const full = d.toLocaleDateString("he-IL", { day: "numeric", month: "long" });
  // Always say how far away it is — a customer who books "יום חמישי" a week out
  // must not read the card as this coming Thursday (see day-distance.ts).
  const dist = dayDistance(String(iso).slice(0, 10), new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().slice(0, 10));
  const rel = diff === 0 ? "היום" : diff === 1 ? "מחר" : dist.label;
  return { weekday: dist.isNext ? `${weekday} הבא` : weekday, full, rel, risky: dist.risky };
}

export default function MyAppointmentsPage() {
  const slug = useSlug();
  const g = useG();
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState("");
  const [name, setName]       = useState("");
  const [upcoming, setUpcoming] = useState<Appt[]>([]);
  const [past, setPast]         = useState<Appt[]>([]);
  const [waitlist, setWaitlist] = useState<WaitlistEntry[]>([]);
  const [classes, setClasses]   = useState<ClassEntry[]>([]);
  const [leavingClassId, setLeavingClassId] = useState<string | null>(null);
  const [classError, setClassError] = useState("");
  // Auth credentials kept for follow-up actions (e.g. cancelling a booking).
  const [auth, setAuth]       = useState<{ phone: string; token: string } | null>(null);
  // Cancellation flow state
  const [confirmId, setConfirmId]   = useState<string | null>(null); // appointment pending confirmation
  const [cancellingId, setCancellingId] = useState<string | null>(null); // request in flight
  const [cancelError, setCancelError]   = useState("");
  // Leave-waitlist flow state
  const [leavingWaitlistId, setLeavingWaitlistId] = useState<string | null>(null); // request in flight
  const [policyMessage, setPolicyMessage] = useState<string | null>(null);
  // Phone + OTP login (fallback when there's no bk_session cookie — e.g. incognito
  // or a different device/browser than the one used to book).
  const [loginStep, setLoginStep]     = useState<"phone" | "code">("phone");
  const [loginPhone, setLoginPhone]   = useState("");
  const [loginCode, setLoginCode]     = useState("");
  const [loginBusy, setLoginBusy]     = useState(false);
  const [loginError, setLoginError]   = useState("");
  // Off → the customer sends us the code from WhatsApp instead (WaVerify, 1.12.2026).
  const [outboundOtp, setOutboundOtp] = useState(false);

  // Fetch a customer's appointments with phone + OTP token. Returns true on success.
  async function loadAppointments(phone: string, token: string): Promise<boolean> {
    const url = apiWithSlug(`/api/my-appointments?phone=${encodeURIComponent(phone)}&token=${encodeURIComponent(token)}`, slug);
    const res = await fetch(url);
    if (!res.ok) return false;
    const data = await res.json();
    setUpcoming(Array.isArray(data.upcoming) ? data.upcoming : []);
    setPast(Array.isArray(data.past) ? data.past : []);
    setWaitlist(Array.isArray(data.waitlist) ? data.waitlist : []);
    setClasses(Array.isArray(data.classes) ? data.classes : []);
    if (data?.customer?.name) setName(String(data.customer.name).split(" ")[0]);
    return true;
  }

  useEffect(() => {
    fetch(apiWithSlug("/api/business", slug)).then(r => r.json()).then(biz => {
      if (biz?.cancellationPolicyMessage) setPolicyMessage(biz.cancellationPolicyMessage);
      if (biz?.outboundOtp || biz?.loginOtp) setOutboundOtp(true);
    }).catch(() => {});
  }, [slug]);

  useEffect(() => {
    (async () => {
      try {
        // 1) Exchange the bk_session cookie — or the personal link token from a
        //    WhatsApp message (?k=) — for a fresh OTP token (no SMS).
        const linkToken = new URLSearchParams(window.location.search).get("k");
        const authRes = await fetch(apiWithSlug("/api/otp/auto-token", slug), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(linkToken ? { link: linkToken } : {}),
        });
        if (linkToken) window.history.replaceState(null, "", window.location.pathname);
        if (!authRes.ok) {
          // No session (incognito / different browser) → offer phone+OTP login.
          setError("not-signed-in");
          setLoading(false);
          return;
        }
        const auth = await authRes.json();
        if (auth?.name) setName(String(auth.name).split(" ")[0]);
        if (auth?.phone && auth?.token) setAuth({ phone: auth.phone, token: auth.token });

        // 2) Fetch this customer's appointments using phone + token.
        const ok = await loadAppointments(auth.phone, auth.token);
        if (!ok) { setError("load-failed"); setLoading(false); return; }
        setLoading(false);
      } catch {
        setError("load-failed");
        setLoading(false);
      }
    })();
  }, []);

  // ── Phone + OTP login (no session) ──────────────────────────────────────────
  async function sendLoginOtp() {
    const digits = loginPhone.replace(/\D/g, "");
    if (digits.length < 9) { setLoginError("מספר טלפון לא תקין"); return; }
    setLoginBusy(true);
    setLoginError("");
    try {
      const res = await fetch(apiWithSlug("/api/otp/send", slug), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: loginPhone, purpose: "login" }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setLoginError(d?.error || g("שליחת הקוד נכשלה, נסה שוב", "שליחת הקוד נכשלה, נסי שוב"));
        setLoginBusy(false);
        return;
      }
      setLoginStep("code");
    } catch {
      setLoginError(g("שליחת הקוד נכשלה, נסה שוב", "שליחת הקוד נכשלה, נסי שוב"));
    }
    setLoginBusy(false);
  }

  async function verifyLoginOtp() {
    if (loginCode.replace(/\D/g, "").length < 4) { setLoginError(g("הזן את הקוד בן 4 הספרות", "הזיני את הקוד בן 4 הספרות")); return; }
    setLoginBusy(true);
    setLoginError("");
    try {
      const res = await fetch(apiWithSlug("/api/otp/verify", slug), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: loginPhone, code: loginCode }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setLoginError(d?.error || "קוד שגוי או שפג תוקפו");
        setLoginBusy(false);
        return;
      }
      const data = await res.json(); // { ok, token, customerName }
      if (data?.customerName) setName(String(data.customerName).split(" ")[0]);
      setAuth({ phone: loginPhone, token: data.token });
      setError("");
      setLoading(true);
      const ok = await loadAppointments(loginPhone, data.token);
      setError(ok ? "" : "load-failed");
      setLoading(false);
    } catch {
      setLoginError(g("האימות נכשל, נסה שוב", "האימות נכשל, נסי שוב"));
      setLoginBusy(false);
    }
  }

  /** The customer's WhatsApp message arrived: signed in (the cookie is set too). */
  async function onWaLogin(v: WaVerified) {
    if (v.customerName) setName(String(v.customerName).split(" ")[0]);
    setAuth({ phone: v.phone, token: v.token });
    setLoading(true);
    const ok = await loadAppointments(v.phone, v.token);
    setError(ok ? "" : "load-failed");
    setLoading(false);
  }

  // ── Move (reschedule) one appointment — same barber & service ─────────────
  const [moveId, setMoveId] = useState<string | null>(null);
  const [moveDate, setMoveDate] = useState("");
  const [moveDays, setMoveDays] = useState<Record<string, boolean>>({});
  const [moveSlots, setMoveSlots] = useState<string[] | null>(null);
  const [moveBusy, setMoveBusy] = useState<string | null>(null);
  const [moveError, setMoveError] = useState("");
  const [moveDone, setMoveDone] = useState<string | null>(null);
  function openMove(a: Appt) {
    setMoveId(a.id); setMoveError(""); setMoveDone(null); setMoveSlots(null);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const from = localISODate(today);
    const to = localISODate(new Date(today.getTime() + 20 * 86_400_000));
    setMoveDate(a.date.slice(0, 10));
    fetch(apiWithSlug(`/api/slots/availability?staffId=${a.staff.id}&serviceId=${a.service.id}&from=${from}&to=${to}`, slug))
      .then(r => r.json()).then(d => setMoveDays(d?.days || {})).catch(() => setMoveDays({}));
  }
  useEffect(() => {
    if (!moveId || !moveDate) return;
    const a = upcoming.find(x => x.id === moveId); if (!a) return;
    let alive = true; setMoveSlots(null);
    fetch(apiWithSlug(`/api/slots?staffId=${a.staff.id}&serviceId=${a.service.id}&date=${moveDate}`, slug))
      .then(r => r.json())
      .then(d => {
        if (!alive) return;
        let slots: string[] = Array.isArray(d?.slots) ? d.slots : [];
        // Same day: the appointment's own time is "taken" by itself — hide it,
        // it makes no sense to move to where you already are.
        if (moveDate === a.date.slice(0, 10)) slots = slots.filter(t => t !== a.startTime);
        setMoveSlots(slots);
      })
      .catch(() => { if (alive) setMoveSlots([]); });
    return () => { alive = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moveId, moveDate]);
  async function handleMove(a: Appt, time: string) {
    if (!auth) { setMoveError("פג תוקף הסשן — רענן את הדף"); return; }
    setMoveBusy(time); setMoveError("");
    try {
      const res = await fetch(apiWithSlug("/api/my-appointments/move", slug), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appointmentId: a.id, phone: auth.phone, token: auth.token, date: moveDate, startTime: time }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setMoveError(data?.error || g("ההזזה נכשלה, נסה שוב", "ההזזה נכשלה, נסי שוב")); setMoveBusy(null); return; }
      setUpcoming(prev => prev.map(x => x.id === a.id ? { ...x, date: moveDate + "T00:00:00.000Z", startTime: data.startTime, endTime: data.endTime } : x)
        .sort((x, y) => x.date.localeCompare(y.date) || x.startTime.localeCompare(y.startTime)));
      setMoveDone(a.id); setMoveId(null); setMoveBusy(null);
      setTimeout(() => setMoveDone(null), 3000);
    } catch { setMoveError("שגיאת חיבור"); setMoveBusy(null); }
  }

  // Cancel an upcoming appointment (after the user confirms).
  async function handleCancel(id: string) {
    if (!auth) { setCancelError("פג תוקף הסשן — רענן את הדף"); return; }
    setCancellingId(id);
    setCancelError("");
    try {
      const res = await fetch(apiWithSlug("/api/my-appointments/cancel", slug), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appointmentId: id, phone: auth.phone, token: auth.token }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setCancelError(data?.error || g("הביטול נכשל, נסה שוב", "הביטול נכשל, נסי שוב"));
        setCancellingId(null);
        return;
      }
      // Remove from the upcoming list on success.
      setUpcoming(prev => prev.filter(a => a.id !== id));
      setConfirmId(null);
      setCancellingId(null);
    } catch {
      setCancelError(g("הביטול נכשל, נסה שוב", "הביטול נכשל, נסי שוב"));
      setCancellingId(null);
    }
  }

  // Give up a class spot (or its line), within the class's cancel window.
  async function handleLeaveClass(c: ClassEntry) {
    if (!auth) return;
    if (!confirm(c.status === "waitlist" ? `לצאת מרשימת ההמתנה של ${c.name}?` : `לבטל את ההרשמה ל${c.name} ב-${c.startTime}?`)) return;
    setLeavingClassId(c.id); setClassError("");
    try {
      const res = await fetch(apiWithSlug("/api/classes/cancel", slug), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ bookingId: c.id, phone: auth.phone, token: auth.token }) });
      if (res.ok) setClasses(prev => prev.filter(x => x.id !== c.id));
      else setClassError((await res.json().catch(() => ({})))?.error || "הביטול נכשל");
    } catch { setClassError("הביטול נכשל"); }
    setLeavingClassId(null);
  }

  // Leave a waitlist day.
  async function handleLeaveWaitlist(id: string) {
    if (!auth) return;
    setLeavingWaitlistId(id);
    try {
      const res = await fetch(apiWithSlug(
        `/api/waitlist?id=${id}&phone=${encodeURIComponent(auth.phone)}&token=${encodeURIComponent(auth.token)}`, slug),
        { method: "DELETE" });
      if (res.ok) setWaitlist(prev => prev.filter(w => w.id !== id));
    } catch { /* ignore */ }
    setLeavingWaitlistId(null);
  }

  return (
    <div className="min-h-screen pb-24" dir="rtl" style={{ background: "var(--bg)" }}>

      {/* ── Sticky header ── */}
      <div className="sticky top-0 z-20 px-4 py-3"
        style={{ background: "var(--header-bg)", backdropFilter: "blur(20px)", WebkitBackdropFilter: "blur(20px)", borderBottom: "1px solid var(--divider)" }}>
        <div className="flex items-center justify-between">
          <BackArrow href={publicHref(slug, "/book")} />
          <h1 className="text-[13px] font-semibold tracking-[0.15em]" style={{ color: "var(--text-pri)" }}>
            התורים שלי
          </h1>
          <div className="w-9" />
        </div>
      </div>

      {/* ── Greeting ── */}
      {!loading && !error && name && (
        <div className="px-4 pt-4 pb-1">
          <p className="text-[17px] font-bold leading-tight" style={{ color: "var(--text-pri)" }}>
            היי {name}
          </p>
          <p className="text-[12px] leading-tight mt-0.5" style={{ color: "var(--text-muted)" }}>
            {upcoming.length > 0
              ? `יש לך ${upcoming.length} ${upcoming.length === 1 ? "תור עתידי" : "תורים עתידיים"}`
              : classes.length ? "" : "אין לך תורים עתידיים כרגע"}
            {classes.length > 0 && `${upcoming.length ? " · " : "יש לך "}${classes.length === 1 ? "שיעור אחד" : `${classes.length} שיעורים`}`}
          </p>
        </div>
      )}

      {/* ── Cancellation policy note ── */}
      {!loading && !error && policyMessage && upcoming.length > 0 && (
        <div className="mx-4 mt-2 px-3.5 py-3 rounded-xl border border-amber-200 bg-amber-50 flex items-start gap-2">
          <span className="text-base leading-none"><TriangleAlert size={18} strokeWidth={1.75} aria-hidden /></span>
          <p className="text-[12px] font-semibold leading-relaxed text-amber-900">{policyMessage}</p>
        </div>
      )}

      {/* ── Loading skeleton ── */}
      {loading && (
        <div className="px-4 pt-5 space-y-3">
          {[1, 2, 3].map(i => (
            <div key={i} className="animate-pulse rounded-2xl h-24" style={{ background: "var(--card)" }} />
          ))}
        </div>
      )}

      {/* ── Not signed in → phone + OTP login ── */}
      {!loading && error === "not-signed-in" && (
        <div className="px-6 pt-16">
          <div className="text-center mb-6">
            <div className="text-5xl mb-4"><Lock size={18} strokeWidth={1.75} aria-hidden /></div>
            <p className="text-[16px] font-bold mb-1" style={{ color: "var(--text-pri)" }}>
              {loginStep === "phone" ? "כניסה לתורים שלך" : g("הזן את קוד האימות", "הזיני את קוד האימות")}
            </p>
            <p className="text-[13px]" style={{ color: "var(--text-muted)" }}>
              {!outboundOtp ? "שולחים לנו הודעה מוכנה בוואטסאפ, ואנחנו מזהים אותך לפי המספר."
                : loginStep === "phone"
                ? g("הזן את מספר הטלפון שאיתו קבעת — נשלח לך קוד אימות", "הזיני את מספר הטלפון שאיתו קבעת — נשלח לך קוד אימות")
                : `שלחנו קוד בן 4 ספרות ל-${loginPhone}`}
            </p>
          </div>

          <div className="max-w-sm mx-auto">
            {!outboundOtp ? (
              <WaVerify slug={slug} purpose="login" ready label="כניסה בוואטסאפ" onDone={onWaLogin} />
            ) : loginStep === "phone" ? (
              <>
                <input
                  type="tel"
                  inputMode="tel"
                  dir="ltr"
                  value={loginPhone}
                  onChange={e => { setLoginPhone(e.target.value); setLoginError(""); }}
                  onKeyDown={e => { if (e.key === "Enter") sendLoginOtp(); }}
                  placeholder="050-0000000"
                  className="w-full text-center text-[18px] tracking-wide rounded-2xl px-4 py-3.5 mb-3 outline-none"
                  style={{ background: "var(--card)", border: "1px solid var(--divider)", color: "var(--text-pri)" }}
                />
                {loginError && <p className="text-[12px] text-center mb-3" style={{ color: "#dc2626" }}>{loginError}</p>}
                <button
                  onClick={sendLoginOtp}
                  disabled={loginBusy}
                  className="w-full py-3.5 rounded-2xl font-bold text-white active:scale-95 transition-transform disabled:opacity-60"
                  style={{ background: "var(--brand)" }}>
                  {loginBusy ? "שולח…" : g("שלח לי קוד", "שלחי לי קוד")}
                </button>
              </>
            ) : (
              <>
                <input
                  type="tel"
                  inputMode="numeric"
                  dir="ltr"
                  maxLength={4}
                  value={loginCode}
                  onChange={e => { setLoginCode(e.target.value.replace(/\D/g, "")); setLoginError(""); }}
                  onKeyDown={e => { if (e.key === "Enter") verifyLoginOtp(); }}
                  placeholder="••••"
                  className="w-full text-center text-[26px] font-extrabold tracking-[0.5em] rounded-2xl px-4 py-3.5 mb-3 outline-none"
                  style={{ background: "var(--card)", border: "1px solid var(--divider)", color: "var(--text-pri)" }}
                />
                {loginError && <p className="text-[12px] text-center mb-3" style={{ color: "#dc2626" }}>{loginError}</p>}
                <button
                  onClick={verifyLoginOtp}
                  disabled={loginBusy}
                  className="w-full py-3.5 rounded-2xl font-bold text-white active:scale-95 transition-transform disabled:opacity-60"
                  style={{ background: "var(--brand)" }}>
                  {loginBusy ? "מאמת…" : "כניסה"}
                </button>
                <button
                  onClick={() => { setLoginStep("phone"); setLoginCode(""); setLoginError(""); }}
                  className="w-full mt-3 text-[12px] font-semibold"
                  style={{ color: "var(--text-muted)" }}>
                  שינוי מספר טלפון
                </button>
              </>
            )}

            <div className="mt-6 text-center">
              <Link href={publicHref(slug, "/book")}
                className="text-[13px] font-semibold" style={{ color: "var(--text-muted)" }}>
                {g("עדיין לא קבעת תור? קבע עכשיו", "עדיין לא קבעת תור? קבעי עכשיו")}
              </Link>
            </div>
          </div>
        </div>
      )}

      {/* ── Load failed ── */}
      {!loading && error === "load-failed" && (
        <div className="px-6 pt-20 text-center">
          <div className="text-5xl mb-4"><CircleHelp size={18} strokeWidth={1.75} aria-hidden /></div>
          <p className="text-[15px] font-semibold mb-4" style={{ color: "var(--text-pri)" }}>
            לא הצלחנו לטעון את התורים
          </p>
          <button onClick={() => location.reload()}
            className="px-6 py-3 rounded-2xl font-bold text-white active:scale-95 transition-transform"
            style={{ background: "var(--brand)" }}>
            {g("נסה שוב", "נסי שוב")}
          </button>
        </div>
      )}

      {/* ── Upcoming ── */}
      {!loading && !error && (
        <div className="px-4 pt-4">
          {upcoming.length > 0 ? (
            <div className="space-y-3">
              {upcoming.map(a => {
                const dl = dateLabel(a.date);
                return (
                  <div key={a.id} className="rounded-2xl p-4 relative overflow-hidden"
                    style={{ background: "var(--card)", border: "1px solid var(--divider)", boxShadow: "0 2px 10px rgba(0,0,0,0.05)" }}>
                    {/* Brand accent stripe */}
                    <div className="absolute top-0 bottom-0 right-0 w-1" style={{ background: "var(--brand)" }} />
                    <div className="flex items-center justify-between">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          {dl.rel && (
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full text-white"
                              style={{ background: "var(--brand)" }}>{dl.rel}</span>
                          )}
                          <p className="text-[14px] font-bold truncate" style={{ color: "var(--text-pri)" }}>
                            {dl.weekday}, {dl.full}
                          </p>
                        </div>
                        <p className="text-[12px] mt-1.5 truncate" style={{ color: "var(--text-sec)" }}>
                          {a.service.name} · אצל {a.staff.name}
                        </p>
                      </div>
                      <div className="flex flex-col items-center pl-2 flex-shrink-0">
                        <span className="text-[20px] font-extrabold tracking-wide leading-none" dir="ltr"
                          style={{ color: "var(--brand)" }}>{a.startTime}</span>
                        <span className="text-[10px] mt-1" style={{ color: "var(--text-muted)" }} dir="ltr">
                          {a.startTime}–{a.endTime}
                        </span>
                      </div>
                    </div>

                    {/* ── Cancel row ── */}
                    {confirmId === a.id ? (
                      <div className="mt-3 pt-3" style={{ borderTop: "1px solid var(--divider)" }}>
                        <p className="text-[12px] font-semibold text-center mb-2" style={{ color: "var(--text-pri)" }}>
                          לבטל את התור?
                        </p>
                        {cancelError && (
                          <p className="text-[11px] text-center mb-2" style={{ color: "#dc2626" }}>{cancelError}</p>
                        )}
                        <div className="flex gap-2">
                          <button
                            onClick={() => handleCancel(a.id)}
                            disabled={cancellingId === a.id}
                            className="flex-1 py-2.5 rounded-xl text-[13px] font-bold text-white active:scale-95 transition-transform disabled:opacity-60"
                            style={{ background: "#dc2626" }}>
                            {cancellingId === a.id ? "מבטל…" : g("כן, בטל תור", "כן, בטלי תור")}
                          </button>
                          <button
                            onClick={() => { setConfirmId(null); setCancelError(""); }}
                            disabled={cancellingId === a.id}
                            className="flex-1 py-2.5 rounded-xl text-[13px] font-bold active:scale-95 transition-transform disabled:opacity-60"
                            style={{ background: "var(--bg-alt)", color: "var(--text-sec)", border: "1px solid var(--divider)" }}>
                            {g("השאר תור", "השאירי תור")}
                          </button>
                        </div>
                      </div>
                    ) : moveId === a.id ? (
                      <div className="mt-3 pt-3" style={{ borderTop: "1px solid var(--divider)" }}>
                        <div className="flex items-center justify-between mb-2">
                          <p className="text-[12px] font-semibold" style={{ color: "var(--text-pri)" }}>לאיזה יום להזיז?</p>
                          <button onClick={() => setMoveId(null)} className="text-[12px]" style={{ color: "var(--text-muted)" }} aria-label="סגירה"><X size={16} aria-hidden /></button>
                        </div>
                        {/* Next 3 weeks — only days with an open slot are tappable */}
                        <div className="flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1">
                          {Array.from({ length: 21 }, (_, i) => {
                            const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + i);
                            const iso = localISODate(d);
                            const ok = moveDays[iso] === true || iso === a.date.slice(0, 10);
                            const active = iso === moveDate;
                            return (
                              <button key={iso} disabled={!ok} onClick={() => setMoveDate(iso)}
                                className="shrink-0 w-11 rounded-xl py-1.5 text-center disabled:opacity-30"
                                style={{ background: active ? "var(--brand)" : "var(--bg-alt)", color: active ? "#fff" : "var(--text-pri)", border: "1px solid var(--divider)" }}>
                                <p className="text-[10px] leading-none">{["א","ב","ג","ד","ה","ו","ש"][d.getDay()]}</p>
                                <p className="text-[13px] font-bold leading-tight">{d.getDate()}</p>
                              </button>
                            );
                          })}
                        </div>
                        {moveSlots === null ? (
                          <p className="text-[12px] text-center py-3" style={{ color: "var(--text-muted)" }}>בודק שעות פנויות…</p>
                        ) : moveSlots.length === 0 ? (
                          <p className="text-[12px] text-center py-3" style={{ color: "var(--text-muted)" }}>אין שעות פנויות ביום הזה</p>
                        ) : (
                          <div className="grid grid-cols-4 gap-1.5 mt-2 max-h-40 overflow-y-auto">
                            {moveSlots.map(t => (
                              <button key={t} onClick={() => handleMove(a, t)} disabled={!!moveBusy}
                                className="py-2 rounded-xl text-[13px] font-bold active:scale-95 transition-transform disabled:opacity-50" dir="ltr"
                                style={{ background: "var(--bg-alt)", color: "var(--brand)", border: "1px solid var(--divider)" }}>
                                {moveBusy === t ? "…" : t}
                              </button>
                            ))}
                          </div>
                        )}
                        {moveError && <p className="text-[11px] text-center mt-2" style={{ color: "#dc2626" }}>{moveError}</p>}
                        {policyMessage && <p className="text-[10px] text-center mt-2" style={{ color: "var(--text-muted)" }}>{policyMessage}</p>}
                      </div>
                    ) : (
                      <div className="mt-3 pt-3 flex items-center justify-between" style={{ borderTop: "1px solid var(--divider)" }}>
                        {moveDone === a.id ? (
                          <span className="text-[12px] font-semibold" style={{ color: "#059669" }}>התור הוזז</span>
                        ) : <span />}
                        <div className="flex gap-1">
                          <button
                            onClick={() => openMove(a)}
                            className="text-[12px] font-semibold px-3 py-1.5 rounded-lg active:scale-95 transition-transform"
                            style={{ color: "var(--brand)" }}>
                            הזז תור
                          </button>
                          <button
                            onClick={() => { setConfirmId(a.id); setCancelError(""); }}
                            className="text-[12px] font-semibold px-3 py-1.5 rounded-lg active:scale-95 transition-transform"
                            style={{ color: "#dc2626" }}>
                            ביטול תור
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : classes.length ? null : (
            <div className="text-center pt-12 pb-6">
              <div className="text-5xl mb-4"><CalendarDays size={18} strokeWidth={1.75} aria-hidden /></div>
              <p className="text-[15px] font-semibold mb-1" style={{ color: "var(--text-pri)" }}>
                אין תורים עתידיים
              </p>
              <p className="text-[13px] mb-6" style={{ color: "var(--text-muted)" }}>
                בוא נקבע לך תור חדש
              </p>
              <Link href={publicHref(slug, "/book")}
                className="inline-block px-6 py-3 rounded-2xl font-bold text-white active:scale-95 transition-transform"
                style={{ background: "var(--brand)" }}>
                {g("קבע תור", "קבעי תור")}
              </Link>
            </div>
          )}

          {/* ── Group classes ── */}
          {classes.length > 0 && (
            <div className={upcoming.length ? "mt-8" : ""}>
              <p className="text-[10px] tracking-[0.3em] uppercase font-medium mb-3 px-1" style={{ color: "var(--text-muted)" }}>
                שיעורים
              </p>
              <div className="space-y-2">
                {classes.map(c => {
                  const dl = dateLabel(c.date);
                  const waiting = c.status === "waitlist";
                  return (
                    <div key={c.id} className="rounded-2xl p-4 relative overflow-hidden"
                      style={{ background: "var(--card)", border: "1px solid var(--divider)", boxShadow: "0 2px 10px rgba(0,0,0,0.05)" }}>
                      <div className="absolute top-0 bottom-0 right-0 w-1" style={{ background: waiting ? "#f59e0b" : "var(--brand)" }} />
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex-1 min-w-0">
                          <p className="text-[14px] font-bold truncate" style={{ color: "var(--text-pri)" }}>{c.name}</p>
                          <p className="text-[12px] mt-1 truncate" style={{ color: "var(--text-sec)" }}>{dl.weekday}, {dl.full} · {dl.rel}</p>
                          {waiting && <p className="text-[11px] mt-1" style={{ color: "#b45309" }}>ברשימת המתנה{c.position ? ` (מקום ${c.position})` : ""}. אם יתפנה מקום נרשום אותך ונעדכן ב-WhatsApp</p>}
                        </div>
                        <span className="text-[15px] font-bold flex-shrink-0" dir="ltr" style={{ color: "var(--text-pri)" }}>{c.startTime}</span>
                      </div>
                      <div className="mt-3 pt-3 flex justify-end" style={{ borderTop: "1px solid var(--divider)" }}>
                        {c.canCancel ? (
                          <button onClick={() => handleLeaveClass(c)} disabled={leavingClassId === c.id}
                            className="text-[12px] font-semibold px-3 py-1.5 rounded-lg active:scale-95 transition-transform disabled:opacity-60" style={{ color: "#dc2626" }}>
                            {leavingClassId === c.id ? "מבטל…" : waiting ? "יציאה מרשימת ההמתנה" : "ביטול ההרשמה"}
                          </button>
                        ) : (
                          <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>ביטול אפשרי עד {c.cancelHours} שעות לפני. לביטול עכשיו צריך לפנות לעסק</p>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              {classError && <p className="text-[12px] mt-2 text-red-600 px-1">{classError}</p>}
            </div>
          )}

          {/* ── Waitlist days ── */}
          {waitlist.length > 0 && (
            <div className="mt-8">
              <p className="text-[10px] tracking-[0.3em] uppercase font-medium mb-3 px-1" style={{ color: "var(--text-muted)" }}>
                רשימת המתנה
              </p>
              <div className="space-y-2">
                {waitlist.map(w => {
                  const dl = dateLabel(w.date);
                  return (
                    <div key={w.id} className="rounded-2xl p-4 relative overflow-hidden"
                      style={{ background: "var(--card)", border: "1px solid var(--divider)", boxShadow: "0 2px 10px rgba(0,0,0,0.05)" }}>
                      <div className="absolute top-0 bottom-0 right-0 w-1" style={{ background: "#f59e0b" }} />
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-[14px]">⏳</span>
                            <p className="text-[14px] font-bold truncate" style={{ color: "var(--text-pri)" }}>
                              {dl.weekday}, {dl.full}
                            </p>
                          </div>
                          <p className="text-[12px] mt-1.5 truncate" style={{ color: "var(--text-sec)" }}>
                            {w.service.name}{w.staff ? ` · אצל ${w.staff.name}` : ""}
                          </p>
                          <p className="text-[11px] mt-1" style={{ color: "var(--text-muted)" }}>
                            נעדכן אותך ב-WhatsApp ברגע שיתפנה תור
                          </p>
                        </div>
                      </div>
                      <div className="mt-3 pt-3 flex justify-end" style={{ borderTop: "1px solid var(--divider)" }}>
                        <button
                          onClick={() => handleLeaveWaitlist(w.id)}
                          disabled={leavingWaitlistId === w.id}
                          className="text-[12px] font-semibold px-3 py-1.5 rounded-lg active:scale-95 transition-transform disabled:opacity-60"
                          style={{ color: "#dc2626" }}>
                          {leavingWaitlistId === w.id ? "מסיר…" : "יציאה מרשימת ההמתנה"}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ── Past appointments ── */}
          {past.length > 0 && (
            <div className="mt-8">
              <p className="text-[10px] tracking-[0.3em] uppercase font-medium mb-3 px-1" style={{ color: "var(--text-muted)" }}>
                היסטוריה
              </p>
              <div className="space-y-2">
                {past.slice(0, 10).map(a => {
                  const dl = dateLabel(a.date);
                  return (
                    <div key={a.id} className="rounded-xl px-4 py-3 flex items-center justify-between"
                      style={{ background: "var(--bg-alt)", border: "1px solid var(--divider)" }}>
                      <div className="flex-1 min-w-0">
                        <p className="text-[13px] font-semibold truncate" style={{ color: "var(--text-sec)" }}>
                          {dl.weekday}, {dl.full}
                        </p>
                        <p className="text-[11px] mt-0.5 truncate" style={{ color: "var(--text-muted)" }}>
                          {a.service.name} · {a.staff.name}
                        </p>
                      </div>
                      <span className="text-[13px] font-bold pl-2 flex-shrink-0" dir="ltr"
                        style={{ color: "var(--text-muted)" }}>{a.startTime}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
