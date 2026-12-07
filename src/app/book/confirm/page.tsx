"use client";

import { Bell, CalendarDays, Check, Circle, CircleCheck, Handshake, Package, ShoppingBag, Smartphone, TriangleAlert, UserRound } from "lucide-react";
import { dayDistance } from "@/lib/day-distance";
import { useEffect, useState, useRef, Suspense } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import Link from "next/link";
import { useSlug, apiWithSlug, publicHref, useSmartBack } from "@/lib/public-nav";
import { useVocab, useG } from "@/components/VocabProvider";
import { getStoredAttribution, getVisitAttribution } from "@/lib/attribution";
import { UnseenNotices } from "@/components/BookingNotice";
import { WaVerify, type WaVerified } from "@/components/booking/WaVerify";

type StaffInfo = { id: string; name: string; avatarUrl?: string | null };
type ServiceInfo = {
  id: string; name: string; price: number; durationMinutes: number;
  showDuration: boolean; customPrice: number | null; customDuration: number | null;
};
type ProductInfo = {
  id: string; name: string; description: string | null; price: number; imageUrl: string | null;
};

// ── Leave-waitlist prompt (shown on the success screen) ──────────────────────
// Now that the customer just booked a slot, ask whether they want to step out
// of any waitlist days they're still registered for. Loads the active entries
// via the session cookie (auto-token → my-appointments) and lets them leave
// each one — or dismiss and stay on the list.
function LeaveWaitlistPrompt() {
  const slug = useSlug();
  const g = useG();
  type Entry = { id: string; date: string; service: { name: string }; staff: { name: string } | null };
  const [entries, setEntries] = useState<Entry[]>([]);
  const [auth, setAuth] = useState<{ phone: string; token: string } | null>(null);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const a = await fetch(apiWithSlug("/api/otp/auto-token", slug), { method: "POST" })
          .then(r => (r.ok ? r.json() : null));
        if (!a?.ok || !a.token || !a.phone) return;
        setAuth({ phone: a.phone, token: a.token });
        const res = await fetch(apiWithSlug(
          `/api/my-appointments?phone=${encodeURIComponent(a.phone)}&token=${encodeURIComponent(a.token)}`, slug));
        if (!res.ok) return;
        const data = await res.json();
        setEntries(Array.isArray(data.waitlist) ? data.waitlist : []);
      } catch { /* no session — nothing to show */ }
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function leave(id: string) {
    if (!auth) return;
    setLeaving(id);
    try {
      await fetch(apiWithSlug(
        `/api/waitlist?id=${id}&phone=${encodeURIComponent(auth.phone)}&token=${encodeURIComponent(auth.token)}`, slug),
        { method: "DELETE" });
      setEntries(prev => prev.filter(e => e.id !== id));
    } catch { /* ignore */ }
    setLeaving(null);
  }

  if (dismissed || entries.length === 0) return null;

  return (
    <div className="bg-amber-50 rounded-2xl border border-amber-200 p-5">
      <div className="flex items-start gap-3 mb-3">
        <span className="text-xl flex-shrink-0">⏳</span>
        <div>
          <p className="text-[13px] font-semibold text-amber-900">להישאר ברשימת ההמתנה?</p>
          <p className="text-[12px] text-amber-700 mt-1 leading-relaxed">
            עכשיו שקבעת תור — אפשר לצאת מימי ההמתנה {g("שאתה רשום", "שאת רשומה")} אליהם, או להישאר ולקבל הודעה אם יתפנה מקום מוקדם יותר.
          </p>
        </div>
      </div>
      <div className="space-y-2">
        {entries.map(e => {
          const dl = new Date(String(e.date).slice(0, 10) + "T00:00:00")
            .toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "long" });
          return (
            <div key={e.id} className="flex items-center justify-between gap-2 bg-white rounded-xl border border-amber-200 px-3 py-2.5">
              <div className="min-w-0">
                <p className="text-[12px] font-semibold text-slate-800 truncate">{dl}</p>
                <p className="text-[11px] text-slate-500 truncate">
                  {e.service.name}{e.staff ? ` · ${e.staff.name}` : ""}
                </p>
              </div>
              <button onClick={() => leave(e.id)} disabled={leaving === e.id}
                className="text-[12px] font-bold px-3 py-1.5 rounded-lg border border-amber-300 text-amber-700 active:scale-95 transition-transform disabled:opacity-50 flex-shrink-0">
                {leaving === e.id ? "מסיר…" : "הסר אותי"}
              </button>
            </div>
          );
        })}
      </div>
      <button onClick={() => setDismissed(true)}
        className="w-full mt-3 text-[12px] font-semibold text-amber-700 py-2">
        {g("השאר אותי ברשימה", "השאירי אותי ברשימה")}
      </button>
    </div>
  );
}

// ── Add to calendar (Google + Apple/.ics) ─────────────────────────────────────
function AddToCalendar({
  title, staffName, serviceName, date, time, durationMin, location, dateLabel, price,
}: {
  title: string; staffName: string; serviceName: string;
  date: string; time: string; durationMin: number; location: string;
  dateLabel?: string; price?: string;
}) {
  const v = useVocab();
  const g = useG();
  // Build tz-safe wall-clock timestamps from the appointment strings (no Date()
  // parsing → no device-timezone drift). Times are Israel local; we tag the
  // event with TZID=Asia/Jerusalem so it lands correctly on any device.
  if (!date || !time) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  const [y, mo, d] = date.split("-");
  const [hh, mm] = time.split(":").map(Number);
  const startMin = hh * 60 + mm;
  const endMin = startMin + (durationMin || 30);
  const startStr = `${y}${mo}${d}T${pad(hh)}${pad(mm)}00`;
  const endStr = `${y}${mo}${d}T${pad(Math.floor(endMin / 60) % 24)}${pad(endMin % 60)}00`;

  const detailParts = [
    serviceName && `שירות: ${serviceName}`,
    staffName && `${v.staff}: ${staffName}`,
    dateLabel && `תאריך: ${dateLabel}`,
    time && `שעה: ${time}`,
    price && `מחיר: ₪${price}`,
    location && `כתובת: ${location}`,
  ].filter(Boolean) as string[];
  const details = detailParts.join("\n");

  const googleUrl =
    `https://calendar.google.com/calendar/render?action=TEMPLATE` +
    `&text=${encodeURIComponent(title)}` +
    `&dates=${startStr}/${endStr}` +
    `&details=${encodeURIComponent(details)}` +
    `&location=${encodeURIComponent(location || "")}` +
    `&ctz=Asia/Jerusalem`;

  // Served through a real API route (proper Content-Type/Content-Disposition
  // headers) instead of a data: URI — mobile Safari and in-app WebViews (e.g.
  // WhatsApp's browser) largely ignore the `download` attribute on data: URIs,
  // so the file never actually saved.
  const icsHref = `/api/calendar/ics?${new URLSearchParams({
    title, date, time, duration: String(durationMin || 30), details, location: location || "",
  }).toString()}`;

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4">
      <div className="flex items-center gap-2 mb-3">
        <span className="text-lg"><CalendarDays size={18} strokeWidth={1.75} aria-hidden /></span>
        <p className="text-[13px] font-bold text-slate-800">{g("הוסף", "הוסיפי")} את התור ליומן</p>
      </div>
      <div className="flex gap-2">
        <a href={googleUrl} target="_blank" rel="noopener noreferrer"
          className="flex-1 flex items-center justify-center gap-1.5 bg-slate-50 border border-slate-200 text-slate-700 text-[12px] font-bold text-center py-2.5 rounded-xl active:bg-slate-100">
          <span><Circle size={18} strokeWidth={1.75} aria-hidden /></span> Google
        </a>
        <a href={icsHref}
          className="flex-1 flex items-center justify-center gap-1.5 bg-slate-50 border border-slate-200 text-slate-700 text-[12px] font-bold text-center py-2.5 rounded-xl active:bg-slate-100">
          <span><Smartphone size={18} strokeWidth={1.75} aria-hidden /></span> Apple / אחר
        </a>
      </div>
    </div>
  );
}

// ── App teaser — shown after booking only when store links exist ───────────────
function AppTeaser({ appStoreUrl, playStoreUrl }: { appStoreUrl?: string; playStoreUrl?: string }) {
  const hasLinks = !!(appStoreUrl || playStoreUrl);
  const v = useVocab();
  const g = useG();
  return (
    <div className="rounded-2xl p-5 text-white" style={{ background: "linear-gradient(135deg, #0d4f4a 0%, #0f766e 100%)" }}>
      <div className="flex items-center gap-2 mb-3">
        <span className="text-2xl"><Smartphone size={18} strokeWidth={1.75} aria-hidden /></span>
        <p className="text-[14px] font-bold text-white">
          {hasLinks ? "הורד את האפליקציה שלנו" : "האפליקציה שלנו — בקרוב"}
        </p>
      </div>
      <p className="text-[12px] text-teal-100 leading-relaxed mb-1">
        לא תצטרך להזין קוד אימות בכל פעם
      </p>
      <p className="text-[12px] text-teal-100 leading-relaxed mb-1">
        {g("ראה", "ראי")} תורים עתידיים ועדכונים בזמן אמת
      </p>
      <p className="text-[12px] text-teal-100 leading-relaxed mb-4">
        תוכנית חבר מביא חבר — כל 3 {g("חברים", "חברות")} = {v.treatment} חינם
      </p>
      {hasLinks ? (
        <div className="flex gap-2">
          {appStoreUrl && (
            <a href={appStoreUrl} target="_blank" rel="noopener noreferrer"
              className="flex-1 bg-white text-teal-800 text-[12px] font-bold tracking-wide text-center py-2.5 rounded-xl">
              App Store
            </a>
          )}
          {playStoreUrl && (
            <a href={playStoreUrl} target="_blank" rel="noopener noreferrer"
              className="flex-1 bg-white text-teal-800 text-[12px] font-bold tracking-wide text-center py-2.5 rounded-xl">
              Google Play
            </a>
          )}
        </div>
      ) : (
        <div className="flex items-center gap-2 bg-white/10 rounded-xl px-4 py-2.5">
          <span className="text-teal-200 text-[12px]"><Bell size={18} strokeWidth={1.75} aria-hidden /></span>
          <span className="text-teal-100 text-[12px]">נדעיל אותך כשהאפליקציה עולה לאוויר</span>
        </div>
      )}
    </div>
  );
}

// ── Row helper ─────────────────────────────────────────────────────────────────
/** How far away the appointment is — the line that stops a customer turning up
 *  a week early. Loud on purpose between 7 and 13 days, where the mistake happens. */
function DaysUntilBanner({ dateISO }: { dateISO: string }) {
  if (!dateISO) return null;
  const today = new Date();
  const todayISO = new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const d = dayDistance(dateISO, todayISO);
  if (d.days < 0) return null;
  const risky = d.risky;
  return (
    <div className={`rounded-2xl px-4 py-3 text-center border ${risky ? "bg-amber-50 border-amber-300" : "bg-slate-50 border-slate-200"}`}>
      <p className={`text-2xl font-extrabold leading-none ${risky ? "text-amber-900" : "text-slate-900"}`}>{d.label}</p>
      {d.days > 2 && (
        <p className={`text-[13px] mt-1.5 ${risky ? "text-amber-900" : "text-slate-600"}`}>
          {d.isNext ? <>יום {d.weekday} <b className="underline decoration-2 underline-offset-2">הבא</b></> : <>יום {d.weekday}</>}
          {risky && <span className="block text-[11px] mt-0.5 font-semibold">שים לב — לא יום {d.weekday} הקרוב</span>}
        </p>
      )}
    </div>
  );
}

function SummaryRow({ label, value, large, compact }: { label: string; value: React.ReactNode; large?: boolean; compact?: boolean }) {
  return (
    <div className={`flex justify-between items-center px-5 ${compact ? "py-1.5" : "py-3.5"} border-b border-slate-100 last:border-0`}>
      <span className="text-[11px] font-semibold tracking-[0.15em] text-slate-400 uppercase">{label}</span>
      <span className={large ? `${compact ? "text-[17px]" : "text-xl"} font-bold` : "text-[13px] font-medium text-slate-700"}
        style={large ? { color: "var(--brand)" } : {}}>{value}</span>
    </div>
  );
}

// ── Main page content ──────────────────────────────────────────────────────────
function ConfirmPageContent() {
  const slug = useSlug();
  const v = useVocab();
  const g = useG();
  const searchParams = useSearchParams();
  const router = useRouter();

  const staffId   = searchParams.get("staffId")   || "";
  const serviceId = searchParams.get("serviceId") || "";
  const date      = searchParams.get("date")      || "";
  const time      = searchParams.get("time")      || "";
  // Where the user came from, so "back" returns to the RIGHT screen. Shortcuts
  // (the shared team calendar, team-upcoming) jump straight to confirm with a
  // specific barber's slot — without this marker, the cold-deep-link fallback
  // would walk the user through that barber's own service/time funnel, which
  // they never visited.
  const from      = searchParams.get("from")      || "";

  // "Back" returns to the screen the user actually came from (home quick-slot,
  // team calendar, the time grid, …). When there's in-app history we just
  // router.back(); otherwise (cold deep-link / PWA where history.idx === 0) we
  // fall back to the canonical origin for THIS entry point. Every shortcut that
  // jumps straight to confirm passes a `from` marker so this fallback lands on
  // the real origin instead of dumping the user into the middle of the selection
  // funnel (which made "back" walk through service/time screens never visited).
  const backFallback = (() => {
    switch (from) {
      case "home":          return publicHref(slug, "/book");
      case "service":       return publicHref(slug, `/book/service?staffId=${staffId}`);
      case "upcoming":      return publicHref(slug, `/book/upcoming?staffId=${staffId}&serviceId=${serviceId}`);
      case "team-upcoming": return publicHref(slug, "/book/team-upcoming");
      case "team":          return publicHref(slug, `/book/team-date${date ? `?date=${date}` : ""}`);
      // Default: the normal date/time funnel (reached via /book/time).
      default:              return publicHref(slug, `/book/time?staffId=${staffId}&serviceId=${serviceId}`);
    }
  })();
  const onBack = useSmartBack(backFallback);

  const [staffInfo, setStaffInfo]     = useState<StaffInfo | null>(null);
  const [serviceInfo, setServiceInfo] = useState<ServiceInfo | null>(null);
  const [products, setProducts]       = useState<ProductInfo[]>([]);
  const [productQty, setProductQty]   = useState<Record<string, number>>({});
  const [phone, setPhone]             = useState("");
  const [name, setName]               = useState("");
  const [note, setNote]               = useState("");
  const [referralSource, setReferralSource] = useState("");
  const [referrerPhone, setReferrerPhone]   = useState(""); // kept for legacy / manual entry
  const [referrerId, setReferrerId]         = useState(""); // customer ID from autocomplete
  const [referrerName, setReferrerName]     = useState(""); // display name once selected
  const [referrerQuery, setReferrerQuery]   = useState(""); // search input
  const [referrerSuggestions, setReferrerSuggestions] = useState<{ id: string; name: string }[]>([]);
  const [referralOptions, setReferralOptions] = useState<string[]>([]);
  // Referral program config (owner can disable the whole thing).
  const [referralProgram, setReferralProgram] = useState<{ enabled: boolean; goal: number; giftLabel: string; goal2: number | null; giftLabel2: string | null }>({ enabled: true, goal: 3, giftLabel: `${v.treatment} חינם`, goal2: null, giftLabel2: null });
  // Which referral source opens the friend picker (owner-renamable).
  const [friendSource, setFriendSource] = useState<string | null>(null);
  // Returning referrer: their thank-you + progress meter.
  const [referralStatus, setReferralStatus] = useState<{ name: string; referralCount: number; goal: number; giftLabel: string } | null>(null);
  // True once the system already knows how this returning customer found us →
  // we hide the "how did you hear about us?" question.
  const [referralKnown, setReferralKnown] = useState(false);
  const [submitting, setSubmitting]   = useState(false);
  const [error, setError]             = useState("");
  // The chosen time was taken → the nearest free times with the same barber
  // that day, one tap away (owner, 15.10.2026: a late waitlist click mustn't
  // end on a dead "נתפס" screen).
  const [altSlots, setAltSlots]       = useState<string[] | null>(null);
  // It's found on load, at the bottom of a long form — bring it into view.
  const takenRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (altSlots) takenRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }); }, [altSlots]);

  // ── 5-minute hold on the chosen slot while this screen is open ─────────────
  // Two visitors (or a visitor and a WhatsApp customer) must not both reach
  // "קביעת תור" on the same time (owner's spec, 6.10.2026). The token is random
  // and per tab; the server renews on every POST and releases on leaving.
  const holdToken = useRef<string>("");
  const toWhatsApp = useRef(false); // tapped "אישור בוואטסאפ": that message books this slot
  // Each hold request leaves after the previous one is answered: a release that
  // overtook the take after it left the slot unheld (7.12.2026).
  const holdQueue = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    if (!staffId || !serviceId || !date || !time || searchParams.get("success") === "true") return;
    // A waitlist "your turn" link carries the token of the hold made for him.
    const urlHold = searchParams.get("hold");
    if (urlHold && /^[\w-]{8,64}$/.test(urlHold) && holdToken.current !== urlHold) {
      holdToken.current = urlHold;
      try { sessionStorage.setItem("book:holdToken", urlHold); } catch { /* ignore */ }
    }
    if (!holdToken.current) {
      let t = "";
      try { t = sessionStorage.getItem("book:holdToken") || ""; } catch { /* private mode */ }
      if (!t) { t = (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`); try { sessionStorage.setItem("book:holdToken", t); } catch { /* ignore */ } }
      holdToken.current = t;
    }
    const token = holdToken.current;
    const url = apiWithSlug("/api/slots/hold", slug);
    let cancelled = false;
    const send = (body: object) => {
      const p = holdQueue.current.then(() => fetch(url, { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
      holdQueue.current = p.catch(() => {});
      return p;
    };
    const take = () => send({ staffId, serviceId, date, time, token })
      .then(async r => {
        if (cancelled || r.status !== 409) return;
        setError(from === "waitlist" ? `השעה הזו כבר נתפסה על ידי מישהו מהרשימה. ${g("אתה נשאר", "את נשארת")} ברשימת ההמתנה.` : `השעה הזו נתפסה הרגע על ידי ${g("לקוח אחר", "לקוחה אחרת")}.`);
        const d = await fetch(apiWithSlug(`/api/slots?staffId=${staffId}&serviceId=${serviceId}&date=${date}`, slug)).then(x => x.json()).catch(() => null) as { slots?: string[] } | null;
        if (cancelled) return;
        const toM = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
        const near = (d?.slots ?? []).filter(t => t !== time).sort((a, b) => Math.abs(toM(a) - toM(time)) - Math.abs(toM(b) - toM(time))).slice(0, 4).sort((a, b) => toM(a) - toM(b));
        setAltSlots(near);
      })
      .catch(() => {});
    take();
    const renew = setInterval(() => { if (document.visibilityState === "visible") take(); }, 2 * 60_000);
    const release = () => { send({ action: "release", token }).catch(() => {}); };
    // The page itself is going away: a beacon still gets out.
    const leave = () => {
      try { navigator.sendBeacon(url, new Blob([JSON.stringify({ action: "release", token })], { type: "application/json" })); } catch { /* ignore */ }
    };
    // Leaving for another app or tab frees the slot at once and coming back takes
    // it again (owner, 7.12.2026). Not while he is in WhatsApp sending the booking message.
    const onVisibility = () => {
      if (toWhatsApp.current) return;
      if (document.visibilityState === "hidden") release(); else take();
    };
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", onVisibility);
    return () => { cancelled = true; clearInterval(renew); window.removeEventListener("pagehide", leave); document.removeEventListener("visibilitychange", onVisibility); release(); };
  }, [staffId, serviceId, date, time, slug, searchParams]);

  // When the customer already has an upcoming appointment, the server stops and
  // returns its details so we can ask: add another, or cancel-and-rebook?
  const [existingAppts, setExistingAppts] = useState<
    { id: string; dateLabel: string; startTime: string; staffName: string; serviceName: string }[] | null
  >(null);

  // After a successful booking, if the customer is on the waitlist for the same
  // day, ask whether to remove them from it (booking made it redundant).
  type BookedAppt = { id: string; staff: { name: string }; service: { name: string }; newCustomer?: boolean; waitlistEntries?: { id: string; dateLabel: string }[] };
  const [waitlistPrompt, setWaitlistPrompt] = useState<{ appointment: BookedAppt; entries: { id: string; dateLabel: string }[] } | null>(null);
  const [waitlistRemoving, setWaitlistRemoving] = useState(false);

  const [otpSent,      setOtpSent]      = useState(false);
  const [otpCode,      setOtpCode]      = useState("");
  const [otpVerified,  setOtpVerified]  = useState(false);
  // The shop hasn't pressed "הפעל": try the flow, nothing is saved, no code (14.10.2026).
  const [testMode, setTestMode] = useState(false);
  const [testDone, setTestDone] = useState(false);
  const [otpToken,     setOtpToken]     = useState("");
  const [otpSending,   setOtpSending]   = useState(false);
  const [otpVerifying, setOtpVerifying] = useState(false);
  const [otpError,     setOtpError]     = useState("");
  const [autoVerified, setAutoVerified] = useState(false); // true = session cookie did the work
  // The old code we send to a typed phone (Business.settings.outboundOtp). Off →
  // the customer types only a name and sends us the code (WaVerify, 1.12.2026).
  const [outboundOtp, setOutboundOtp] = useState(false);
  // The business turned the phone check off: name and phone book directly (3.12.2026).
  const [noVerify, setNoVerify] = useState(false);
  // Every booking from a fresh WhatsApp message (settings.waVerifyEveryBooking,
  // 4.12.2026): the session cookie fills name and phone but never verifies.
  const everyBookingRef = useRef(false);
  const waMode = !noVerify && !outboundOtp && !otpVerified && !testMode;
  // Phone that the session/link verified. The "phone changed → reset OTP"
  // effect below must NOT fire for this value — on a fresh device the session
  // fills the phone field itself, which used to wipe the verification it had
  // just granted (customer saw "send code" although the link signed them in).
  const sessionPhoneRef = useRef<string | null>(null);

  const [businessId,   setBusinessId]   = useState("");
  const [appStoreUrl,  setAppStoreUrl]  = useState("");
  const [playStoreUrl, setPlayStoreUrl] = useState("");
  const [businessName,    setBusinessName]    = useState("");
  const [businessAddress, setBusinessAddress] = useState("");
  const [policyMessage,   setPolicyMessage]   = useState("");

  // Autocomplete: search customers as user types referrer name
  useEffect(() => {
    if (referrerQuery.length < 2) { setReferrerSuggestions([]); return; }
    const timer = setTimeout(() => {
      fetch(apiWithSlug(`/api/customers/lookup?q=${encodeURIComponent(referrerQuery)}`, slug))
        .then(r => r.json())
        .then(setReferrerSuggestions)
        .catch(() => setReferrerSuggestions([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [referrerQuery]);

  // Facebook/Meta Pixel funnel events. window.fbq is injected by the booking
  // layout ONLY when the owner configured a pixel, and it loads asynchronously,
  // so we poll briefly for it and no-op (give up) if it never appears.
  //   • InitiateCheckout — reached the final confirm step ("almost booked").
  //   • Schedule (value + ILS) — booking completed ("became a customer"),
  //     which also lets Meta attribute the conversion back to the source ad.
  useEffect(() => {
    const success = searchParams.get("success") === "true";
    const fire = (fbq: (...a: unknown[]) => void) => {
      if (success) {
        // פעם אחת לכל תור (28.10.2026): רענון או חזרה לדף ירו שוב, ומטא ספרה 148 אירועים
        // על כ־64 תורים. מזהה התור הוא גם מזהה האירוע, כך שגם מטא מסננת כפילויות.
        const apptId = searchParams.get("appointmentId");
        const firedKey = apptId ? `px_sched_${apptId}` : null;
        try { if (firedKey && localStorage.getItem(firedKey)) return; } catch { /* ignore */ }
        // לקוח חדש לגמרי: Schedule, שעליו הקמפיינים לומדים. לקוח קבוע: אירוע נפרד, שנספר אבל לא
        // מלמד את הקמפיין (28.10.2026, יאיר: "חשוב שידווח גם וגם, אבל מה שמעניין אותי זה החדשים").
        const params = { value: Number(searchParams.get("price")) || 0, currency: "ILS" };
        const opts = apptId ? { eventID: `appt-${apptId}` } : undefined;
        if (searchParams.get("nc") === "1") fbq("track", "Schedule", params, opts);
        else fbq("trackCustom", "ScheduleReturning", params, opts);
        try { if (firedKey) localStorage.setItem(firedKey, "1"); } catch { /* ignore */ }
      } else {
        fbq("track", "InitiateCheckout");
      }
    };
    let tries = 0;
    const id = setInterval(() => {
      const fbq = (window as unknown as { fbq?: (...a: unknown[]) => void }).fbq;
      if (fbq) { fire(fbq); clearInterval(id); }
      else if (++tries > 40) clearInterval(id); // ~10s, then give up (no pixel)
    }, 250);
    return () => clearInterval(id);
  }, [searchParams]);

  useEffect(() => {
    fetch(apiWithSlug("/api/referral-sources", slug)).then(r => r.json()).then(setReferralOptions).catch(() => {});
    fetch(apiWithSlug("/api/business", slug)).then(r => r.json()).then(biz => {
      if (biz?.id) setBusinessId(biz.id);
      if (biz?.testMode) setTestMode(true);
      if (biz?.outboundOtp) setOutboundOtp(true);
      if (biz?.noPhoneVerify) setNoVerify(true);
      if (biz?.waVerifyEveryBooking) {
        everyBookingRef.current = true;
        setOtpVerified(false); setOtpToken(""); setAutoVerified(false); // the cookie may have answered first
      }
      if (biz?.name) setBusinessName(biz.name);
      if (biz?.address) setBusinessAddress(biz.address);
      if (biz?.cancellationPolicyMessage) setPolicyMessage(biz.cancellationPolicyMessage);
      try {
        const s = typeof biz?.settings === "string" ? JSON.parse(biz.settings) : (biz?.settings || {});
        if (s.appStoreUrl)  setAppStoreUrl(s.appStoreUrl);
        if (s.playStoreUrl) setPlayStoreUrl(s.playStoreUrl);
      } catch { /* ignore */ }
      // Referral config comes resolved from the API (raw settings are stripped
      // server-side), so the friend-source follows the owner's chosen name.
      const ref = biz?.referral;
      if (ref) {
        setReferralProgram({
          enabled: ref.enabled !== false,
          goal: Number(ref.goal) > 0 ? Math.round(Number(ref.goal)) : 3,
          giftLabel: (typeof ref.giftLabel === "string" && ref.giftLabel.trim()) ? ref.giftLabel.trim() : `${v.treatment} חינם`,
          goal2: Number(ref.goal2) > 0 ? Math.round(Number(ref.goal2)) : null,
          giftLabel2: (typeof ref.giftLabel2 === "string" && ref.giftLabel2.trim()) ? ref.giftLabel2.trim() : null,
        });
        setFriendSource(ref.friendSource ?? null);
      }
    }).catch(() => {});

    // Returning referrer — show a thank-you + progress meter (identity via cookie)
    fetch(apiWithSlug("/api/customers/referral-status", slug))
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        // Kept even at referralCount 0 — the success screen shows a progress
        // bar toward the goal regardless of whether the customer has referred
        // anyone yet, to nudge them to start.
        if (data?.ok) {
          setReferralStatus({ name: data.name, referralCount: data.referralCount, goal: data.goal, giftLabel: data.giftLabel });
        }
      })
      .catch(() => {});

    // ── Returning customer: pre-fill name/phone + auto-skip OTP ─────────────
    try {
      const saved = JSON.parse(localStorage.getItem("bk_customer") || "null");
      if (saved?.name)  setName(saved.name);
      if (saved?.phone) setPhone(saved.phone);
    } catch { /* ignore parse errors */ }

    // Try to exchange the session cookie for a fresh OTP token (no SMS needed)
    fetch(apiWithSlug("/api/otp/auto-token", slug), { method: "POST" })
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (data?.ok && data.token) {
          if (!everyBookingRef.current) {
            setOtpVerified(true);
            setOtpToken(data.token);
            setAutoVerified(true);
          }
          // Pre-fill phone from session if localStorage didn't have it
          if (data.phone) { sessionPhoneRef.current = data.phone; setPhone(prev => prev || data.phone); }
          // Phone is the identity → always use the originally registered name,
          // overriding whatever may be in localStorage.
          if (data.name) {
            setName(data.name);
            try { localStorage.setItem("bk_customer", JSON.stringify({ name: data.name, phone: data.phone || "" })); } catch { /* ignore */ }
          }
          // We already know how this customer found us → skip the question
          if (data.referralSource) {
            setReferralSource(data.referralSource);
            setReferralKnown(true);
          }
        }
      })
      .catch(() => { /* no session — normal OTP flow */ });
  }, []);

  useEffect(() => {
    fetch(apiWithSlug("/api/staff", slug)).then(r => r.json()).then((data: StaffInfo[]) => {
      const found = data.find(s => s.id === staffId);
      if (found) setStaffInfo(found);
    });
    if (staffId) {
      fetch(apiWithSlug(`/api/services?staffId=${staffId}`, slug)).then(r => r.json()).then((data: ServiceInfo[]) => {
        const found = data.find(s => s.id === serviceId);
        if (found) setServiceInfo(found);
      });
    }
  }, [staffId, serviceId]);

  // Optional product upsell on the summary — only shows if the shop has products.
  useEffect(() => {
    fetch(apiWithSlug("/api/products", slug))
      .then(r => r.json())
      .then((data: ProductInfo[]) => setProducts(Array.isArray(data) ? data : []))
      .catch(() => {});
  }, []);

  const productsTotal = products.reduce((sum, p) => sum + p.price * (productQty[p.id] || 0), 0);
  const selectedProductCount = products.reduce((c, p) => c + (productQty[p.id] || 0), 0);
  function changeQty(id: string, delta: number) {
    setProductQty(prev => {
      const next = Math.max(0, (prev[id] || 0) + delta);
      const copy = { ...prev };
      if (next === 0) delete copy[id]; else copy[id] = next;
      return copy;
    });
  }

  useEffect(() => {
    const digits = (s: string) => s.replace(/\D/g, "").replace(/^0/, "972");
    if (sessionPhoneRef.current && digits(phone) === digits(sessionPhoneRef.current)) return; // session-verified phone
    setOtpSent(false); setOtpCode(""); setOtpVerified(false); setOtpToken(""); setOtpError("");
  }, [phone]);

  const dateObj   = date ? new Date(date + "T00:00:00") : null;
  const dateLabel = dateObj ? dateObj.toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "long" }) : "";
  const price    = serviceInfo ? (serviceInfo.customPrice ?? serviceInfo.price) : 0;
  const duration = serviceInfo ? (serviceInfo.customDuration ?? serviceInfo.durationMinutes) : 0;

  // Require a real full name — first + last (two words, each ≥ 2 chars).
  const isFullName = (n: string) => n.trim().split(/\s+/).filter(w => w.length >= 2).length >= 2;
  const nameValid = isFullName(name);

  async function sendOtp() {
    if (!phone) { setOtpError(g("הזן מספר טלפון תחילה", "הזיני מספר טלפון תחילה")); return; }
    if (!nameValid) { setOtpError("נא להזין שם פרטי ושם משפחה"); return; }
    setOtpSending(true); setOtpError("");
    try {
      const res = await fetch(apiWithSlug("/api/otp/send", slug), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, businessId: businessId || undefined }),
      });
      const data = await res.json();
      if (!res.ok) setOtpError(data.error || "שגיאה בשליחת קוד");
      else setOtpSent(true);
    } catch { setOtpError(g("שגיאת חיבור — נסה שוב", "שגיאת חיבור — נסי שוב")); }
    setOtpSending(false);
  }

  async function verifyOtp() {
    if (!otpCode) { setOtpError(g("הזן את הקוד שקיבלת", "הזיני את הקוד שקיבלת")); return; }
    setOtpVerifying(true); setOtpError("");
    try {
      const res = await fetch(apiWithSlug("/api/otp/verify", slug), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, code: otpCode, businessId: businessId || undefined }),
      });
      const data = await res.json();
      if (!res.ok) setOtpError(data.error || "קוד שגוי");
      else {
        setOtpVerified(true);
        setOtpToken(data.token);
        setOtpError("");
        // Phone is the identity. If this customer already exists, keep the name
        // they first registered with (ignore a different name typed now).
        const finalName = data.customerName || name;
        if (data.customerName) setName(data.customerName);
        // Save for future visits — cookie is set server-side, name goes to localStorage
        try { localStorage.setItem("bk_customer", JSON.stringify({ name: finalName, phone })); } catch { /* ignore */ }
      }
    } catch { setOtpError(g("שגיאת חיבור — נסה שוב", "שגיאת חיבור — נסי שוב")); }
    setOtpVerifying(false);
  }

  // Which existing appointment(s) the customer wants to replace (multi-appt case).
  const [replaceIds, setReplaceIds] = useState<string[]>([]);
  async function handleSubmit(existingDecision?: "additional" | "cancel") {
    if (!phone || !name) { setError("נא למלא טלפון ושם"); return; }
    if (!nameValid) { setError("נא להזין שם פרטי ושם משפחה"); return; }
    if (!otpVerified && !testMode && !noVerify) { setError(g("נדרש אימות טלפון — שלח קוד אימות", "נדרש אימות טלפון — שלחי קוד אימות")); return; }
    setSubmitting(true); setError(""); setExistingAppts(null);
    try {
      const res = await fetch(apiWithSlug("/api/appointments", slug), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...bookingDraft(),
          customerPhone: phone, customerName: name,
          otpToken,
          existingDecision,
          replaceAppointmentIds: existingDecision === "cancel" ? (replaceIds.length ? replaceIds : (existingAppts?.length === 1 ? [existingAppts[0].id] : [])) : undefined,
        }),
      });
      await afterBooking(res.ok, await res.json(), phone, name);
    } catch {
      setError("שגיאה בחיבור לשרת");
      setSubmitting(false);
    }
  }

  /** The booking request without phone and token (also what WaVerify books from). */
  function bookingDraft() {
    // Fold any selected products into the appointment note so the barber sees
    // the customer wants to buy them at the visit (paid in-shop).
    const productLines = products
      .filter(p => (productQty[p.id] || 0) > 0)
      .map(p => `${p.name} ×${productQty[p.id]} (₪${p.price * productQty[p.id]})`);
    const productsNote = productLines.length
      ? `מוצרים להוספה: ${productLines.join(", ")} — סה"כ ₪${productsTotal}`
      : "";
    const combinedNote = [note.trim(), productsNote].filter(Boolean).join("\n");
    return {
      staffId, serviceId, date, startTime: time,
      referralSource: referralSource || undefined,
      referrerId:    (!!friendSource && referralSource === friendSource && referrerId)    ? referrerId    : undefined,
      referrerPhone: (!!friendSource && referralSource === friendSource && !referrerId && referrerPhone) ? referrerPhone : undefined,
      note: combinedNote || undefined,
      holdToken: holdToken.current || undefined,
      // Marketing attribution captured from the booking-link URL (?ref/?utm_*).
      attribution: getStoredAttribution() || undefined,
      // המקור של הביקור הזה, נשמר על התור עצמו (28.10.2026).
      visitAttribution: getVisitAttribution() || undefined,
    };
  }

  /** The customer's WhatsApp message arrived: the booking is made, or the page finishes it. */
  async function onWaVerified(v: WaVerified) {
    const n = v.customerName || name;
    sessionPhoneRef.current = v.phone; // keep the phone-change reset away
    setPhone(v.phone); setName(n); setOtpVerified(true); setOtpToken(v.token);
    if (v.status === "booked" && v.result) return afterBooking(true, v.result, v.phone, n);
    // Verified but not booked (already holds an appointment, slot taken…): same
    // handling as a page submit; a re-submit now carries the token.
    await afterBooking(false, v.result ?? {}, v.phone, n);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async function afterBooking(ok: boolean, data: any, p: string, n: string) {
    if (!ok) {
      // The customer already has an upcoming appointment — ask what to do
      // instead of showing an error. They re-submit with their choice.
      if (data.existingAppointment && Array.isArray(data.appointments)) {
        setExistingAppts(data.appointments);
        setSubmitting(false);
        return;
      }
      // His WhatsApp message already made a booking (one message, one booking):
      // the WhatsApp step comes back right here, with the slot and his name kept.
      if (data.waVerify) {
        setOtpVerified(false); setOtpToken("");
        setError("כדי לקבוע תור נוסף, שלחו לנו הודעה בוואטסאפ");
        setSubmitting(false);
        return;
      }
      setError(data.error || "שגיאה בקביעת התור");
      setSubmitting(false);
      return;
    }
    const appointment = data;
    if (appointment.test) { setTestDone(true); setSubmitting(false); return; }
    // Persist customer details for future bookings
    try { localStorage.setItem("bk_customer", JSON.stringify({ name: n, phone: p })); } catch { /* ignore */ }
    // On the waitlist for this same day? Ask whether to remove before moving on.
    if (Array.isArray(appointment.waitlistEntries) && appointment.waitlistEntries.length > 0) {
      setWaitlistPrompt({ appointment, entries: appointment.waitlistEntries });
      setSubmitting(false);
      return;
    }
    goToSuccess(appointment, p, n);
  }

  // Navigate to the success screen for a freshly-booked appointment.
  function goToSuccess(appointment: BookedAppt, p = phone, n = name) {
    // The page stays mounted for the next booking: its WhatsApp message is used up.
    if (everyBookingRef.current) { setOtpVerified(false); setOtpToken(""); }
    router.push(
      publicHref(slug, `/book/confirm?success=true&appointmentId=${appointment.id}&nc=${appointment.newCustomer ? 1 : 0}` +
      `&staffId=${staffId}&serviceId=${serviceId}` +
      `&staffName=${encodeURIComponent(appointment.staff.name)}` +
      `&serviceName=${encodeURIComponent(appointment.service.name)}` +
      `&date=${date}&time=${time}&price=${price}&duration=${duration}` +
      `&phone=${encodeURIComponent(p)}&customerName=${encodeURIComponent(n)}`)
    );
  }

  // Resolve the "remove from waitlist?" prompt, then continue to the success page.
  async function resolveWaitlist(remove: boolean) {
    if (!waitlistPrompt) return;
    const appt = waitlistPrompt.appointment;
    if (remove) {
      setWaitlistRemoving(true);
      try {
        await Promise.all(waitlistPrompt.entries.map(e =>
          fetch(apiWithSlug(`/api/waitlist?id=${e.id}&phone=${encodeURIComponent(phone)}&token=${encodeURIComponent(otpToken)}`, slug), { method: "DELETE" })
        ));
      } catch { /* non-critical cleanup — proceed regardless */ }
      setWaitlistRemoving(false);
    }
    setWaitlistPrompt(null);
    goToSuccess(appt);
  }

  // ── Success screen ──────────────────────────────────────────────────────────
  const isSuccess = searchParams.get("success") === "true";
  if (isSuccess) {
    const successDate     = searchParams.get("date")         || "";
    const successTime     = searchParams.get("time")         || "";
    const successPrice    = searchParams.get("price")        || "";
    const successDateLabel = successDate
      ? new Date(successDate + "T00:00:00").toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "long" })
      : "";

    return (
      <>
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center px-5 py-6" dir="rtl">
        <div className="w-full max-w-sm space-y-4">
          {/* Success header — compact: icon inline with the title, not stacked */}
          <div className="flex items-center gap-2.5 mb-1">
            <div className="w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0 shadow-sm"
              style={{ background: "var(--brand)" }}>
              <svg className="w-5 h-5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
              </svg>
            </div>
            <div className="min-w-0">
              <h1 className="text-lg font-bold text-slate-900 leading-tight">התור נקבע!</h1>
              <p className="text-[11px] text-slate-500 leading-tight">נשלחה הודעת אישור ב-WhatsApp</p>
            </div>
          </div>

          {/* Referral program — one merged card: intro + both reward tiers as
              progress bars (tier 2 shown locked/greyed until tier 1 is hit).
              Pops/blinks a few times on mount to draw the eye, but never
              blocks the page and always stays — it doubles as the persistent
              progress nudge, so there's nothing to dismiss. */}
          {referralProgram.enabled && (() => {
            const count = referralStatus?.referralCount ?? 0;
            const goal1 = referralProgram.goal;
            const gift1 = referralProgram.giftLabel;
            const goal2 = referralProgram.goal2;
            const gift2 = referralProgram.giftLabel2;

            const tier1Reached   = count >= goal1;
            const tier1Remaining = Math.max(0, goal1 - count);
            const tier1Pct       = Math.min(100, Math.round((count / Math.max(1, goal1)) * 100));

            const tier2Span      = goal2 ? Math.max(1, goal2 - goal1) : 0;
            const tier2Progress  = goal2 ? Math.min(Math.max(count - goal1, 0), tier2Span) : 0;
            const tier2Pct       = goal2 ? Math.min(100, Math.round((tier2Progress / tier2Span) * 100)) : 0;
            const tier2Reached   = !!goal2 && count >= goal2;
            const tier2Remaining = goal2 ? Math.max(0, goal2 - count) : 0;
            const friend = (n: number) => (n === 1 ? "חבר" : "חברים");

            return (
              <div className="referral-toast rounded-3xl border-2 px-5 py-4"
                style={{ borderColor: "var(--brand)", background: "var(--card)" }}>
                <div className="flex items-center gap-2.5 mb-4">
                  <span className="text-4xl leading-none"><Handshake size={18} strokeWidth={1.75} aria-hidden /></span>
                  <p className="text-[19px] font-extrabold" style={{ color: "var(--text-pri)" }}>חבר מביא חבר!</p>
                </div>

                {/* Tier 1 */}
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[13px] font-bold" style={{ color: "var(--text-pri)" }}>
                    {tier1Reached ? `מגיעה לך ${gift1} במתנה!` : `עוד ${tier1Remaining} ${friend(tier1Remaining)} ל${gift1} במתנה`}
                  </span>
                  <span dir="ltr" className="text-[15px] font-extrabold flex-shrink-0" style={{ color: "var(--brand)" }}>
                    {Math.min(count, goal1)}/{goal1}
                  </span>
                </div>
                <div className="h-3 rounded-full bg-slate-100 overflow-hidden">
                  <div className="h-full rounded-full transition-all" style={{ width: `${tier1Pct}%`, background: "var(--brand)" }} />
                </div>

                {/* Tier 2 — locked (dimmed, empty bar) until tier 1 is reached */}
                {goal2 && gift2 && (
                  <div className={tier1Reached ? "mt-3.5" : "mt-3.5 opacity-45"}>
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-[13px] font-bold" style={{ color: "var(--text-pri)" }}>
                        {!tier1Reached
                          ? `שלב 2: ${gift2} במתנה`
                          : tier2Reached
                            ? `מגיעה לך גם ${gift2} במתנה!`
                            : `עוד ${tier2Remaining} ${friend(tier2Remaining)} ל${gift2} במתנה`}
                      </span>
                      <span dir="ltr" className="text-[15px] font-extrabold flex-shrink-0"
                        style={{ color: tier1Reached ? "var(--brand)" : "#94a3b8" }}>
                        {tier2Progress}/{tier2Span}
                      </span>
                    </div>
                    <div className="h-3 rounded-full bg-slate-100 overflow-hidden">
                      <div className="h-full rounded-full transition-all"
                        style={{ width: `${tier1Reached ? tier2Pct : 0}%`, background: tier1Reached ? "var(--brand)" : "#cbd5e1" }} />
                    </div>
                  </div>
                )}

                <p className="text-[11px] mt-3.5 pt-3 border-t leading-relaxed"
                  style={{ color: "var(--text-sec)", opacity: 0.85, borderColor: "rgba(0,0,0,0.06)" }}>
                  החבר שלך מציין באתר שהגיע דרכך — וככה נדע לזכות אותך
                </p>
              </div>
            );
          })()}

          <DaysUntilBanner dateISO={successDate} />

          {/* Summary */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <SummaryRow label={v.staff} value={searchParams.get("staffName")} />
            <SummaryRow label="שירות" value={searchParams.get("serviceName")} />
            <SummaryRow label="תאריך" value={successDateLabel} />
            <SummaryRow label="שעה" value={<span dir="ltr">{successTime}</span>} />
            <SummaryRow label="מחיר" value={`₪${successPrice}`} large />
          </div>

          {policyMessage && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 flex items-start gap-2">
              <span className="text-base leading-none"><TriangleAlert size={18} strokeWidth={1.75} aria-hidden /></span>
              <p className="text-[12px] font-semibold leading-relaxed text-amber-900">{policyMessage}</p>
            </div>
          )}

          <AddToCalendar
            title={`תור ל${v.treatment}${businessName ? ` ב${businessName.toUpperCase()}` : ""}`}
            staffName={searchParams.get("staffName") || ""}
            serviceName={searchParams.get("serviceName") || ""}
            date={successDate}
            time={successTime}
            dateLabel={successDateLabel}
            price={successPrice}
            durationMin={Number(searchParams.get("duration")) || 30}
            location={businessAddress}
          />

          {/* App download teaser — only when real store links are configured */}
          {(appStoreUrl || playStoreUrl) && (
            <AppTeaser appStoreUrl={appStoreUrl} playStoreUrl={playStoreUrl} />
          )}

          {/* If the customer is already on a waitlist, offer to step out now
              that they've secured a slot. */}
          <LeaveWaitlistPrompt />

          <Link href={publicHref(slug, "/")}
            className="block text-center text-[13px] font-bold tracking-[0.15em] uppercase py-4 rounded-full text-white shadow-md"
            style={{ background: "var(--brand)" }}>
            חזרה לדף הבית
          </Link>
        </div>
      </div>
      </>
    );
  }

  // ── Booking form ────────────────────────────────────────────────────────────
  const inputClass = "w-full bg-white border border-slate-200 rounded-xl px-4 py-3 text-[14px] text-slate-900 placeholder:text-slate-300 focus:outline-none focus:ring-2 focus:border-transparent transition-all";

  return (
    <div className="min-h-screen bg-slate-50 pb-24" dir="rtl">
      {/* "הודעה חשובה" not seen yet in this visit (a quick slot skips the barbers screen). */}
      <UnseenNotices slug={slug} staffId={staffId || null} staffName={staffInfo?.name} avatarUrl={staffInfo?.avatarUrl ?? null} />

      {/* Header */}
      <div className="book-header sticky top-0 z-20 bg-white/97 backdrop-blur-md border-b border-slate-200 px-4 py-3"
        style={{ background: "rgba(255,255,255,0.97)" }}>
        <div className="flex items-center gap-3">
          <Link href={backFallback} onClick={onBack}
            className="w-9 h-9 flex items-center justify-center rounded-full bg-slate-100 border border-slate-200 flex-shrink-0">
            <svg className="w-4 h-4 text-slate-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </Link>
          <div>
            <h1 className="text-[14px] font-bold text-slate-900">אישור תור</h1>
            <p className="text-[11px] text-slate-400">{staffInfo?.name} · {time}</p>
          </div>
          <div className="mr-auto flex items-center gap-1.5">
            {[1,2,3].map(i => (
              <div key={i} className="w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold"
                style={{ background: i <= 3 ? "var(--brand)" : "#E2E8F0", color: i <= 3 ? "#fff" : "#94A3B8" }}>
                {i < 3 ? <Check size={14} strokeWidth={2.5} aria-hidden /> : "4"}
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="px-4 pt-3 space-y-2.5">

        {/* Summary card — compact so the form fits in roughly one screen */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="px-5 pt-2 pb-0.5">
            <p className="text-[10px] font-bold tracking-[0.25em] text-slate-400 uppercase">סיכום התור</p>
          </div>
          <div className="px-3 pb-2"><DaysUntilBanner dateISO={date} /></div>
          <SummaryRow label={v.staff} value={staffInfo?.name || "..."} compact />
          <SummaryRow label="שירות" value={serviceInfo?.name || "..."} compact />
          <SummaryRow label="תאריך" value={dateLabel} compact />
          <SummaryRow label="שעה" value={<span dir="ltr">{time}</span>} compact />
          {serviceInfo?.showDuration !== false && (
            <SummaryRow label="משך" value={`${duration} דקות`} compact />
          )}
          <SummaryRow label="מחיר" value={`₪${price}`} large compact />
        </div>

        {testMode && (
          <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-center text-[13px] text-amber-800">
            מצב בדיקה: אפשר לעבור על הכל, התור לא יישמר.
          </div>
        )}

        {/* Customer details */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4">
          <div className="flex items-center gap-2 mb-3">
            <span className="text-base"><UserRound size={18} strokeWidth={1.75} aria-hidden /></span>
            <p className="text-[15px] font-bold text-slate-900">פרטים אישיים</p>
          </div>
          <div className="space-y-2.5">
            {!waMode && <div>
              <label className="text-[11px] font-semibold text-slate-500 block mb-1.5">טלפון</label>
              <input type="tel" value={phone} onChange={e => setPhone(e.target.value)}
                disabled={otpVerified} placeholder="050-0000000" dir="ltr"
                className={inputClass + (otpVerified ? " bg-green-50 border-green-300 text-green-700" : "")}
                style={{ "--tw-ring-color": "var(--brand)" } as React.CSSProperties} />
            </div>}
            <div>
              <label className="text-[11px] font-semibold text-slate-500 block mb-1.5">שם פרטי ושם משפחה</label>
              <input type="text" value={name} onChange={e => setName(e.target.value)}
                placeholder="לדוגמה: ישראל ישראלי" className={inputClass}
                style={{ "--tw-ring-color": "var(--brand)" } as React.CSSProperties} />
              {name.trim().length > 0 && !nameValid && (
                <p className="text-[11px] text-amber-600 mt-1">יש להזין שם פרטי ושם משפחה</p>
              )}
            </div>
            {/* WhatsApp verification: the customer's message books it */}
            {waMode && <WaVerify slug={slug} businessId={businessId || undefined} purpose="book" name={name.trim()} draft={bookingDraft()}
              ready={nameValid && !!staffId && !!serviceId && !!date && !!time} onDone={onWaVerified} onOpen={() => { toWhatsApp.current = true; }} />}
            <div>
              <label className="text-[11px] font-semibold text-slate-500 block mb-1.5">
                הערה לתור <span className="text-slate-300 font-normal">(אופציונלי)</span>
              </label>
              <textarea value={note} onChange={e => setNote(e.target.value)} rows={2}
                placeholder={`משהו שכדאי ש${v.staffDef} ${v.knows}? (לדוגמה: ${v.defaultService} לאירוע)`}
                className={inputClass + " resize-none"}
                style={{ "--tw-ring-color": "var(--brand)" } as React.CSSProperties} />
            </div>
          </div>

          {/* OTP section (none in test mode; with WhatsApp verification only the "verified" line) */}
          {!testMode && !noVerify && (outboundOtp || otpVerified) && <div className="mt-4 pt-4 border-t border-slate-100">
            {!otpVerified ? (
              <>
                {!otpSent ? (
                  <div className="space-y-2">
                    {otpError && <p className="text-[12px] text-red-500">{otpError}</p>}
                    <button onClick={sendOtp} disabled={otpSending || !phone || !nameValid}
                      className="w-full text-[13px] font-bold tracking-[0.1em] py-3 rounded-full border-2 transition-all disabled:opacity-40"
                      style={{ border: `2px solid var(--brand)`, color: "var(--brand)", background: "transparent" }}>
                      {otpSending ? "שולח..." : g("שלח קוד אימות ב-WhatsApp", "שלחי קוד אימות ב-WhatsApp")}
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <p className="text-[12px] text-slate-500 text-center">
                      נשלח קוד ל-<span dir="ltr" className="font-mono font-bold">{phone}</span>
                    </p>
                    {otpError && <p className="text-[12px] text-red-500 text-center">{otpError}</p>}
                    <input type="text" inputMode="numeric" maxLength={4}
                      value={otpCode} onChange={e => setOtpCode(e.target.value.replace(/\D/g,"").slice(0,4))}
                      placeholder={g("הזן קוד 4 ספרות", "הזיני קוד 4 ספרות")} dir="ltr"
                      className={inputClass + " text-center font-mono tracking-[0.3em] text-xl"} />
                    <div className="flex gap-2">
                      <button onClick={verifyOtp} disabled={otpVerifying || otpCode.length < 4}
                        className="flex-1 text-[13px] font-bold tracking-[0.1em] py-3 rounded-full text-white transition-all disabled:opacity-40"
                        style={{ background: "var(--brand)" }}>
                        {otpVerifying ? "מאמת..." : "אמת קוד"}
                      </button>
                      <button onClick={() => { setOtpSent(false); setOtpCode(""); setOtpError(""); }}
                        className="px-4 text-[12px] text-slate-400 hover:text-slate-600 transition">
                        שנה
                      </button>
                    </div>
                    <button onClick={sendOtp} disabled={otpSending}
                      className="w-full text-[11px] text-slate-400 hover:text-slate-600 transition">
                      {g("לא קיבלת? שלח שוב", "לא קיבלת? שלחי שוב")}
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-green-600">
                  <div className="w-5 h-5 rounded-full bg-green-500 flex items-center justify-center flex-shrink-0">
                    <svg className="w-3 h-3 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                    </svg>
                  </div>
                  <span className="text-[13px] font-semibold">
                    {autoVerified ? `ברוך הבא חזרה, ${name || ""}!` : "הטלפון אומת בהצלחה"}
                  </span>
                </div>
                {autoVerified && (
                  <button
                    onClick={() => {
                      setOtpVerified(false); setOtpToken(""); setAutoVerified(false);
                      setPhone(""); setName(""); setOtpSent(false); setOtpCode("");
                      try { localStorage.removeItem("bk_customer"); } catch { /* ignore */ }
                      // Clear session cookie
                      fetch(apiWithSlug("/api/otp/clear-session", slug), { method: "POST" }).catch(() => {});
                    }}
                    className="text-[11px] text-slate-400 hover:text-slate-600 underline transition">
                    {g("לא אתה?", "לא את?")}
                  </button>
                )}
              </div>
            )}
          </div>}
        </div>

        {/* Referral source — hidden once we already know how the customer found us */}
        {!referralKnown && (
        <div className="theme-card rounded-2xl border-2 border-teal-400 shadow-sm p-5"
          style={{ background: "linear-gradient(135deg, #f0fdfa 0%, #fff 100%)" }}>
          <div className="flex items-center gap-2 mb-3">
            <span className="text-xl"><Handshake size={18} strokeWidth={1.75} aria-hidden /></span>
            <div>
              <p className="text-[13px] font-bold text-teal-800">מאיפה הכרת אותנו?</p>
              <p className="text-[11px] text-teal-600">עוזר לנו להתפתח — לוקח שנייה!</p>
            </div>
          </div>
          <select
            value={referralSource}
            onChange={e => {
              setReferralSource(e.target.value);
              setReferrerPhone(""); setReferrerId(""); setReferrerName(""); setReferrerQuery(""); setReferrerSuggestions([]);
            }}
            className={inputClass + " appearance-none border-teal-200 focus:ring-teal-400"}
            style={{ WebkitAppearance: "none" }}
          >
            <option value="">{g("בחר...", "בחרי...")}</option>
            {referralOptions.map(src => <option key={src} value={src}>{src}</option>)}
          </select>

          {!!friendSource && referralSource === friendSource && referralProgram.enabled && (
            <div className="mt-3 space-y-2">
              <label className="text-[12px] font-bold text-teal-800 block">
                מי זה החבר? <span className="font-medium text-teal-600">(אנחנו נדאג לפרגן לו)</span>
              </label>

              {referrerId ? (
                /* Selected referrer */
                <div className="flex items-center gap-2 bg-teal-50 border border-teal-300 rounded-xl px-4 py-2.5">
                  <span className="text-teal-600 text-sm flex-1 font-medium">{referrerName}</span>
                  <button
                    type="button"
                    onClick={() => { setReferrerId(""); setReferrerName(""); setReferrerQuery(""); }}
                    className="text-teal-400 hover:text-teal-600 text-xs"
                  >
                    שנה
                  </button>
                </div>
              ) : (
                /* Autocomplete search — names only, no phone numbers */
                <div className="relative">
                  <input
                    type="text"
                    value={referrerQuery}
                    onChange={e => setReferrerQuery(e.target.value)}
                    placeholder={g("הקלד את שם החבר...", "הקלידי את שם החברה...")}
                    className={inputClass + " border-teal-200"}
                  />
                  {referrerSuggestions.length > 0 && (
                    <div className="absolute z-10 w-full mt-1 bg-white border border-teal-200 rounded-xl shadow-lg overflow-hidden">
                      {referrerSuggestions.map(s => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => {
                            setReferrerId(s.id);
                            setReferrerName(s.name);
                            setReferrerQuery(s.name);
                            setReferrerSuggestions([]);
                          }}
                          className="w-full text-right px-4 py-2.5 hover:bg-teal-50 border-b border-slate-50 last:border-0 transition-colors"
                        >
                          <span className="text-[13px] font-medium text-slate-800">{s.name}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {referrerQuery.length >= 2 && referrerSuggestions.length === 0 && (
                    <p className="text-[11px] text-slate-400 mt-1">לא נמצא — אפשר להשאיר ריק</p>
                  )}
                </div>
              )}

              <p className="text-[11px] text-teal-600 leading-relaxed font-medium">
                כל {referralProgram.goal} חברים שהוא מביא — {referralProgram.giftLabel} מאיתנו!
              </p>
            </div>
          )}
        </div>
        )}

        {/* Optional product upsell — compact, only when the shop has products */}
        {products.length > 0 && (
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-3">
            <div className="flex items-center gap-1.5 mb-2">
              <span className="text-[13px]"><ShoppingBag size={18} strokeWidth={1.75} aria-hidden /></span>
              <p className="text-[11px] font-bold text-slate-900">להוסיף מוצר?</p>
              <span className="text-[9px] text-slate-300 font-medium">תשלום במקום · אופציונלי</span>
            </div>

            <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1 snap-x">
              {products.map(p => {
                const qty = productQty[p.id] || 0;
                const active = qty > 0;
                return (
                  <div key={p.id}
                    className="flex-shrink-0 w-[74px] rounded-lg border bg-white overflow-hidden snap-start transition-all"
                    style={{ borderColor: active ? "var(--brand)" : "#E2E8F0", boxShadow: active ? "0 0 0 1px var(--brand)" : "none" }}>
                    <div className="h-[44px] bg-slate-50 flex items-center justify-center overflow-hidden">
                      {p.imageUrl
                        ? <img src={p.imageUrl} alt={p.name} className="w-full h-full object-cover" />
                        : <span className="text-lg"><Package size={18} strokeWidth={1.75} aria-hidden /></span>}
                    </div>
                    <div className="p-1.5">
                      <p className="text-[9.5px] font-semibold text-slate-800 leading-tight line-clamp-1">{p.name}</p>
                      <p className="text-[10px] font-bold mt-0.5" style={{ color: "var(--brand)" }}>₪{p.price}</p>
                      {active ? (
                        <div className="flex items-center justify-between mt-1 rounded-full border border-slate-200 px-0.5">
                          <button type="button" onClick={() => changeQty(p.id, -1)}
                            className="w-4 h-4 rounded-full flex items-center justify-center text-slate-500 active:bg-slate-100 text-sm leading-none">−</button>
                          <span className="text-[10px] font-bold text-slate-800">{qty}</span>
                          <button type="button" onClick={() => changeQty(p.id, +1)}
                            className="w-4 h-4 rounded-full flex items-center justify-center text-white text-sm leading-none"
                            style={{ background: "var(--brand)" }}>+</button>
                        </div>
                      ) : (
                        <button type="button" onClick={() => changeQty(p.id, +1)}
                          className="w-full mt-1 text-[9px] font-bold py-0.5 rounded-full border transition-colors"
                          style={{ borderColor: "var(--brand)", color: "var(--brand)" }}>
                          + הוסף
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {selectedProductCount > 0 && (
              <div className="flex items-center justify-between mt-2 pt-2 border-t border-slate-100">
                <span className="text-[10px] text-slate-500">
                  {selectedProductCount} {selectedProductCount === 1 ? "מוצר" : "מוצרים"} נבחרו
                </span>
                <span className="text-[12px] font-bold" style={{ color: "var(--brand)" }}>₪{productsTotal}</span>
              </div>
            )}
          </div>
        )}

        {error && (
          <div ref={takenRef} className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-center">
            <p className="text-[13px] text-red-600 font-medium">{error}</p>
            {altSlots && (altSlots.length ? (
              <>
                <p className="mt-3 text-[13px] font-semibold text-gray-800">השעות הפנויות הכי קרובות{staffInfo?.name ? ` אצל ${staffInfo.name}` : ""} באותו יום:</p>
                <div className="mt-2 flex flex-wrap justify-center gap-2">
                  {altSlots.map(t => (
                    <button key={t} type="button"
                      onClick={() => { const q = new URLSearchParams(searchParams.toString()); q.set("time", t); q.delete("hold"); setError(""); setAltSlots(null); router.replace(`${window.location.pathname}?${q.toString()}`); }}
                      className="px-4 py-2 rounded-full bg-white border text-[14px] font-bold" style={{ borderColor: "var(--brand)", color: "var(--brand)" }}>{t}</button>
                  ))}
                </div>
              </>
            ) : (
              <button type="button" onClick={onBack} className="mt-3 text-[13px] font-bold underline" style={{ color: "var(--brand)" }}>לבחירת שעה אחרת</button>
            ))}
          </div>
        )}

        {/* Submit (with WhatsApp verification the button sits under the name) */}
        {!waMode && <button onClick={() => handleSubmit()}
          disabled={submitting || !phone || !nameValid || !(otpVerified || testMode || noVerify)}
          className="w-full text-[14px] font-bold tracking-[0.15em] uppercase py-4 rounded-full text-white shadow-md transition-all active:scale-[0.99] disabled:opacity-40"
          style={{ background: "var(--brand)" }}>
          {submitting ? "קובע תור..." : "קביעת תור!"}
        </button>}

        {!waMode && !otpVerified && !testMode && !noVerify && phone && name && (
          <p className="text-center text-[11px] text-slate-400">נדרש אימות טלפון לפני קביעת התור</p>
        )}
      </div>

      {testDone && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-5">
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl text-center">
            <div className="text-3xl mb-2"><Check size={18} strokeWidth={1.75} aria-hidden /></div>
            <p className="text-[16px] font-bold text-slate-900">ככה לקוח יקבע תור</p>
            <p className="text-[13px] text-slate-500 mt-2 leading-relaxed">זו בדיקה, התור לא נשמר. אחרי הפעלת המערכת זה יהיה אמיתי.</p>
            <button onClick={() => router.push(publicHref(slug, "/"))} className="mt-5 w-full py-3 rounded-full text-white text-[14px] font-bold" style={{ background: "var(--brand)" }}>חזרה לעמוד הבית</button>
          </div>
        </div>
      )}

      {/* Existing-appointment choice dialog */}
      {existingAppts && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-5"
             onClick={() => { if (!submitting) setExistingAppts(null); }}>
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl text-center"
               onClick={(e) => e.stopPropagation()}>
            <div className="text-3xl mb-2"><CalendarDays size={18} strokeWidth={1.75} aria-hidden /></div>
            <h3 className="text-[16px] font-bold text-slate-800 mb-1">כבר יש לך תור קיים</h3>
            <p className="text-[13px] text-slate-500 mb-4">
              {existingAppts.length === 1 ? "נמצא לך תור קרוב:" : "נמצאו לך תורים קרובים:"}
            </p>
            <div className="space-y-2 mb-5 text-right">
              {existingAppts.map((a) => {
                const multi = existingAppts.length > 1;
                const checked = multi ? replaceIds.includes(a.id) : true;
                return (
                  <label key={a.id} className={`flex items-start gap-2 rounded-xl border px-3 py-2 ${multi ? "cursor-pointer" : ""} ${checked && multi ? "bg-red-50 border-red-200" : "bg-slate-50 border-slate-200"}`}>
                    {multi && (
                      <input type="checkbox" className="mt-1" checked={checked}
                        onChange={e => setReplaceIds(ids => e.target.checked ? [...ids, a.id] : ids.filter(x => x !== a.id))} />
                    )}
                    <div className="min-w-0">
                      <p className="text-[13px] font-semibold text-slate-700">
                        {a.dateLabel} בשעה {a.startTime}
                      </p>
                      <p className="text-[12px] text-slate-500">
                        {a.serviceName}{a.staffName ? ` · ${a.staffName}` : ""}
                      </p>
                    </div>
                  </label>
                );
              })}
              {existingAppts.length > 1 && (
                <p className="text-[11px] text-slate-400">{g("סמן", "סמני")} איזה תור להחליף — השאר יישארו כמו שהם</p>
              )}
            </div>
            <p className="text-[13px] text-slate-600 mb-4">{g("מה תרצה לעשות?", "מה תרצי לעשות?")}</p>
            <div className="space-y-2">
              <button onClick={() => handleSubmit("additional")} disabled={submitting}
                className="w-full text-[14px] font-bold py-3 rounded-full text-white shadow-md transition-all active:scale-[0.99] disabled:opacity-40"
                style={{ background: "var(--brand)" }}>
                {submitting ? "קובע..." : "לקבוע תור נוסף"}
              </button>
              <button onClick={() => handleSubmit("cancel")} disabled={submitting || (existingAppts.length > 1 && replaceIds.length === 0)}
                className="w-full text-[14px] font-semibold py-3 rounded-full text-red-600 bg-red-50 border border-red-200 transition-all active:scale-[0.99] disabled:opacity-40">
                {submitting ? "מבטל וקובע..." : existingAppts.length > 1 ? `להחליף את ${replaceIds.length === 1 ? "התור שסימנתי" : "התורים שסימנתי"} בתור הזה` : "לבטל את הקיים ולקבוע חדש"}
              </button>
              <button onClick={() => { if (!submitting) setExistingAppts(null); }} disabled={submitting}
                className="w-full text-[13px] text-slate-400 py-2 disabled:opacity-40">
                ביטול
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Remove-from-waitlist prompt (shown after a successful booking) */}
      {waitlistPrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-5">
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl text-center">
            <div className="text-3xl mb-2"><CircleCheck size={18} strokeWidth={1.75} aria-hidden /></div>
            <h3 className="text-[16px] font-bold text-slate-800 mb-1">התור נקבע!</h3>
            <p className="text-[13px] text-slate-500 mb-5">
              {g("אתה עדיין רשום", "את עדיין רשומה")} לרשימת ההמתנה ל{waitlistPrompt.entries[0]?.dateLabel}.
              <br />
              להסיר אותך מרשימת ההמתנה?
            </p>
            <div className="space-y-2">
              <button onClick={() => resolveWaitlist(true)} disabled={waitlistRemoving}
                className="w-full text-[14px] font-bold py-3 rounded-full text-white shadow-md transition-all active:scale-[0.99] disabled:opacity-40"
                style={{ background: "var(--brand)" }}>
                {waitlistRemoving ? "מסיר..." : "כן, הסר אותי מההמתנה"}
              </button>
              <button onClick={() => resolveWaitlist(false)} disabled={waitlistRemoving}
                className="w-full text-[14px] font-semibold py-3 rounded-full text-slate-600 bg-slate-100 border border-slate-200 transition-all active:scale-[0.99] disabled:opacity-40">
                {g("לא, השאר אותי בהמתנה", "לא, השאירי אותי בהמתנה")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function ConfirmPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="text-[10px] tracking-[0.3em] uppercase text-slate-400">טוען...</div>
      </div>
    }>
      <ConfirmPageContent />
    </Suspense>
  );
}
