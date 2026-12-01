"use client";

import { Package } from "lucide-react";
import { useEffect, useState, useRef, useCallback } from "react";
import { telHref } from "@/lib/messaging/phone";
import Link from "next/link";
import FooterCTA from "@/components/FooterCTA";
import BusinessSwitcher from "@/components/BusinessSwitcher";
import { type Theme, darkSurfaceCss } from "@/lib/themes";
import { useServerTheme } from "@/components/ThemeProvider";
import { useSlug, apiWithSlug, publicHref } from "@/lib/public-nav";
import { useVocab, useG, useStaffChoice } from "@/components/VocabProvider";
import { captureAttribution } from "@/lib/attribution";
import MetaPixel from "@/components/MetaPixel";

// ── Types ──────────────────────────────────────────────────────────────────────
type Story = {
  id: string; mediaUrl: string; caption: string | null;
  staff?: { id: string; name: string; avatarUrl: string | null } | null;
};
type QuickSlot = {
  staffId: string; staffName: string; staffAvatar: string | null;
  date: string; dayLabel: string; time: string;
  serviceId: string; serviceName: string; price: number; duration: number;
};
type Staff = {
  id: string; name: string; avatarUrl: string | null;
  portfolio: { id: string; imageUrl: string; caption: string | null }[];
};
type MyAppt = {
  id: string; date: string; startTime: string; endTime: string;
  status: string; price: number;
  staff: { id: string; name: string; avatarUrl: string | null };
  service: { id: string; name: string };
};
type Announcement = { id: string; title: string; content: string | null; isPinned: boolean };
type Product = { id: string; name: string; description: string | null; price: number; imageUrl: string | null };
type BusinessInfo = {
  name: string; logoUrl: string | null; coverImageUrl: string | null; heroVideoUrl: string | null;
  brandColor: string | null; bgColor: string | null;
  phone: string | null; address: string | null; about: string | null;
  theme: Theme;
  whatsappPrefill?: string | null;
  whatsappBubbleEnabled?: boolean;
  socialLinks: { whatsapp?: string; instagram?: string; facebook?: string; tiktok?: string; waze?: string };
  hasClasses?: boolean;
};

// ── Stories viewer ─────────────────────────────────────────────────────────────
function StoriesCarousel({ stories }: { stories: Story[] }) {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const [progress, setProgress] = useState(0);

  function openStory(idx: number) { setActiveIdx(idx); setProgress(0); }
  function closeStory() { setActiveIdx(null); if (timerRef.current) clearInterval(timerRef.current); }
  function goNext() { if (activeIdx === null) return; openStory((activeIdx + 1) % stories.length); }
  function goPrev() { if (activeIdx === null) return; openStory((activeIdx - 1 + stories.length) % stories.length); }

  useEffect(() => {
    if (activeIdx === null) return;
    if (timerRef.current) clearInterval(timerRef.current);
    setProgress(0);
    const start = Date.now();
    timerRef.current = setInterval(() => {
      const pct = Math.min(((Date.now() - start) / 5000) * 100, 100);
      setProgress(pct);
      if (Date.now() - start >= 5000) { clearInterval(timerRef.current!); goNext(); }
    }, 50);
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIdx]);

  if (stories.length === 0) return null;
  const activeStory = activeIdx !== null ? stories[activeIdx] : null;

  return (
    <>
      <div className="flex gap-3 px-5 py-4 overflow-x-auto" style={{ scrollbarWidth: "none" }}>
        {stories.map((story, idx) => (
          <button key={story.id} onClick={() => openStory(idx)} className="flex flex-col items-center gap-1.5 flex-shrink-0">
            <div className="w-[62px] h-[62px] rounded-full p-[2.5px]"
              style={{ background: `linear-gradient(135deg, var(--brand), rgba(0,0,0,0.1))` }}>
              <div className="w-full h-full rounded-full overflow-hidden border-2 border-white">
                <img src={story.staff?.avatarUrl || story.mediaUrl} alt="" className="w-full h-full object-cover" />
              </div>
            </div>
            {(story.staff?.name || story.caption) && (
              <span className="text-[10px] w-16 truncate text-center font-medium text-slate-600">{story.staff?.name || story.caption}</span>
            )}
          </button>
        ))}
      </div>

      {activeStory && (
        <div className="fixed inset-0 bg-black z-[60] flex flex-col" onClick={closeStory}>
          <div className="flex gap-1 p-3 pt-4">
            {stories.map((_, i) => (
              <div key={i} className="h-[2px] flex-1 rounded-full bg-white/25">
                <div className="h-full rounded-full bg-white"
                  style={{ width: i < activeIdx! ? "100%" : i === activeIdx ? `${progress}%` : "0%", transition: "none" }} />
              </div>
            ))}
          </div>
          {/* Uploader (barber) identity — avatar + name below */}
          {activeStory.staff && (
            <div className="flex flex-col items-center gap-1.5 pb-2" onClick={e => e.stopPropagation()}>
              <div className="w-14 h-14 rounded-full p-[2px] bg-white/30">
                <div className="w-full h-full rounded-full overflow-hidden border-2 border-white">
                  {activeStory.staff.avatarUrl ? (
                    <img src={activeStory.staff.avatarUrl} alt="" className="w-full h-full object-cover" />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-white font-bold text-lg"
                      style={{ background: "var(--brand)" }}>
                      {activeStory.staff.name[0]}
                    </div>
                  )}
                </div>
              </div>
              <span className="text-white text-[13px] font-semibold">{activeStory.staff.name}</span>
            </div>
          )}
          <div className="flex-1 flex items-center justify-center px-3">
            <img src={activeStory.mediaUrl} alt="" className="max-h-[80vh] w-full object-contain rounded-2xl" />
          </div>
          {activeStory.caption && (
            <div className="absolute bottom-20 inset-x-0 text-center px-6">
              <p className="text-white text-sm">{activeStory.caption}</p>
            </div>
          )}
          <button onClick={e => { e.stopPropagation(); goPrev(); }}
            className="absolute right-4 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white/15 flex items-center justify-center">
            <span className="text-white text-xl">›</span>
          </button>
          <button onClick={e => { e.stopPropagation(); goNext(); }}
            className="absolute left-4 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white/15 flex items-center justify-center">
            <span className="text-white text-xl">‹</span>
          </button>
        </div>
      )}
    </>
  );
}

// ── Focus Carousel — portfolio works ──────────────────────────────────────────
type PortfolioWork = { imageUrl: string; staffName: string; staffAvatar: string | null; staffId: string | null };

function PortfolioCarousel({ works, brand }: { works: PortfolioWork[]; brand: string }) {
  const slug = useSlug();
  const g = useG();
  const autoStaff = useStaffChoice() !== "customer";
  const [active, setActive] = useState(0);
  const startX = useRef(0);
  const isDragging = useRef(false);
  const [paused, setPaused] = useState(false);

  const prev = useCallback(() => setActive(a => Math.max(0, a - 1)), []);
  const next = useCallback(() => setActive(a => Math.min(works.length - 1, a + 1)), [works.length]);

  // Auto-advance: loop through works every 2s (pauses briefly after manual interaction)
  useEffect(() => {
    if (paused || works.length <= 1) return;
    const t = setInterval(() => {
      setActive(a => (a + 1) % works.length);
    }, 2000);
    return () => clearInterval(t);
  }, [paused, works.length]);

  // Pause auto-advance for a few seconds after the user interacts
  const pauseBriefly = useCallback(() => {
    setPaused(true);
    const t = setTimeout(() => setPaused(false), 7000);
    return () => clearTimeout(t);
  }, []);

  function onTouchStart(e: React.TouchEvent) {
    startX.current = e.touches[0].clientX;
    isDragging.current = true;
  }
  function onTouchEnd(e: React.TouchEvent) {
    if (!isDragging.current) return;
    const dx = e.changedTouches[0].clientX - startX.current;
    if (Math.abs(dx) > 40) {
      // RTL: swipe left (negative dx) = next; swipe right = prev
      if (dx < 0) next(); else prev();
      pauseBriefly();
    }
    isDragging.current = false;
  }

  const CARD_W = 210;
  const CARD_H = CARD_W * (4 / 3); // 280
  const OFFSET_PX = 158;

  return (
    <div dir="ltr"> {/* ltr so translateX direction is predictable */}
      <div
        className="relative select-none"
        style={{ height: CARD_H + 40 }}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        {/* Cards */}
        <div className="absolute inset-0 flex items-center justify-center overflow-hidden">
          {works.map((work, i) => {
            const offset = i - active; // offset from active: 0=center, ±1, ±2 …
            const abs = Math.abs(offset);
            if (abs > 2) return null;

            const scale = abs === 0 ? 1 : abs === 1 ? 0.72 : 0.55;
            const blurPx = abs === 0 ? 0 : abs === 1 ? 3 : 6;
            const opacity = abs === 0 ? 1 : abs === 1 ? 0.58 : 0.28;
            // offset > 0 → to the right of active; offset < 0 → to the left
            const tx = offset * OFFSET_PX;

            return (
              <div
                key={i}
                onClick={() => { if (abs > 0) { setActive(i); pauseBriefly(); } }}
                style={{
                  position: "absolute",
                  transform: `translateX(${tx}px) scale(${scale})`,
                  filter: `blur(${blurPx}px)`,
                  opacity,
                  transition: "transform 0.42s cubic-bezier(0.25,0.46,0.45,0.94), opacity 0.42s ease, filter 0.42s ease",
                  zIndex: 10 - abs,
                  cursor: abs > 0 ? "pointer" : "default",
                  transformOrigin: "center center",
                  willChange: "transform",
                }}
              >
                <div style={{ width: CARD_W, height: CARD_H, borderRadius: 20, overflow: "hidden", position: "relative", flexShrink: 0 }}>
                  <img
                    src={work.imageUrl}
                    alt={work.staffName}
                    style={{ width: "100%", height: "100%", objectFit: "cover" }}
                    onError={e => { (e.target as HTMLImageElement).style.display = "none"; }}
                  />
                  {/* Overlay only on active */}
                  {abs === 0 && (
                    <div style={{ position: "absolute", inset: 0, background: "linear-gradient(180deg, transparent 45%, rgba(0,0,0,0.8) 100%)" }}>
                      <div style={{ position: "absolute", bottom: 14, right: 14, left: 14, display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 8 }} dir="rtl">
                        {/* Barber: bigger avatar with name below */}
                        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 5, minWidth: 0 }}>
                          {work.staffAvatar ? (
                            <img src={work.staffAvatar} alt="" style={{ width: 46, height: 46, borderRadius: "50%", objectFit: "cover", border: "2.5px solid rgba(255,255,255,0.7)", flexShrink: 0 }} />
                          ) : (
                            <div style={{ width: 46, height: 46, borderRadius: "50%", background: brand, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", fontSize: 17, fontWeight: 700, border: "2.5px solid rgba(255,255,255,0.7)" }}>
                              {work.staffName[0] || "?"}
                            </div>
                          )}
                          <span style={{ color: "#fff", fontSize: 12, fontWeight: 600, textAlign: "center", maxWidth: 90, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{work.staffName}</span>
                        </div>
                        <Link href={work.staffId && !autoStaff ? publicHref(slug, `/book/service?staffId=${work.staffId}`) : publicHref(slug, "/book")} dir="rtl"
                          style={{ background: brand, borderRadius: 20, padding: "6px 14px", color: "#fff", fontSize: 11, fontWeight: 700, textDecoration: "none", flexShrink: 0, marginBottom: 12 }}>
                          {g("קבע תור", "קבעי תור")}
                        </Link>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Dot indicators */}
        <div style={{ position: "absolute", bottom: 4, left: 0, right: 0, display: "flex", justifyContent: "center", gap: 6 }} dir="ltr">
          {works.slice(0, 12).map((_, i) => (
            <button
              key={i}
              onClick={() => { setActive(i); pauseBriefly(); }}
              style={{
                width: i === active ? 20 : 6,
                height: 6,
                borderRadius: 3,
                background: i === active ? brand : "#CBD5E1",
                transition: "all 0.3s ease",
                border: "none",
                cursor: "pointer",
                padding: 0,
              }}
            />
          ))}
        </div>

        {/* Prev / Next arrows */}
        {active > 0 && (
          <button onClick={() => { prev(); pauseBriefly(); }}
            className="absolute left-2 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full flex items-center justify-center shadow-md z-20"
            style={{ background: "rgba(255,255,255,0.92)", border: "1px solid #E2E8F0" }}>
            <svg viewBox="0 0 24 24" className="w-4 h-4 text-slate-700" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M15 18l-6-6 6-6" />
            </svg>
          </button>
        )}
        {active < works.length - 1 && (
          <button onClick={() => { next(); pauseBriefly(); }}
            className="absolute right-2 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full flex items-center justify-center shadow-md z-20"
            style={{ background: "rgba(255,255,255,0.92)", border: "1px solid #E2E8F0" }}>
            <svg viewBox="0 0 24 24" className="w-4 h-4 text-slate-700" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 18l6-6-6-6" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}

// ── Friendly Hebrew day label for an appointment ────────────────────────────────
// Accepts either "YYYY-MM-DD" or a full ISO datetime ("...T00:00:00.000Z").
function apptDayLabel(iso: string): string {
  const d = new Date(String(iso).slice(0, 10) + "T00:00:00");
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((d.getTime() - today.getTime()) / 86400000);
  if (diff === 0) return "היום";
  if (diff === 1) return "מחר";
  if (diff > 1 && diff < 7) return d.toLocaleDateString("he-IL", { weekday: "long" });
  return d.toLocaleDateString("he-IL", { day: "numeric", month: "long" });
}

// ── Section header — admin-style ────────────────────────────────────────────────
function SecLabel({ label, sub, action }: { label: string; sub?: string; action?: React.ReactNode }) {
  return (
    <div className="px-5 mb-5 flex items-center justify-between">
      <div>
        {sub && <p className="text-[10px] font-semibold tracking-[0.3em] uppercase mb-1" style={{ color: "var(--brand)" }}>{sub}</p>}
        <h2 className="text-xl font-bold text-slate-900">{label}</h2>
      </div>
      {action}
    </div>
  );
}

// ── Main Page ──────────────────────────────────────────────────────────────────
// The site-style redesign (src/components/LookHome.tsx) lives on /look?v=1..4
// for comparison; the owner kept this classic page (9.10.2026).
export default function HomePage() {
  const slug = useSlug();
  const v = useVocab();
  const g = useG();
  // The system assigns who (settings): a staff card leads to booking, not to her own calendar.
  const autoStaff = useStaffChoice() !== "customer";
  const [quickSlots, setQuickSlots] = useState<QuickSlot[]>([]);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [business, setBusiness] = useState<BusinessInfo | null>(null);
  // Server-resolved theme — used as the initial palette so the first paint is
  // correct (no flash of the default gold theme before /api/business resolves).
  const serverTheme = useServerTheme();
  const [stories, setStories] = useState<Story[]>([]);
  const [loading, setLoading] = useState(true);
  const [scrolled, setScrolled] = useState(false);
  const [welcomeName, setWelcomeName] = useState("");
  const [myUpcoming, setMyUpcoming] = useState<MyAppt[]>([]);
  const [referral, setReferral] = useState<{ referralCount: number; goal: number; giftLabel: string } | null>(null);

  // First-touch attribution — capture ?ref / utm_* on the landing page too, so a
  // tracking link can point at the home screen (not only the booking flow).
  useEffect(() => { captureAttribution(); }, []);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > window.innerHeight * 0.6);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // ── Scroll-motion preview (owner reviewing, 7.10.2026) ─────────────────────
  // ?fx=1 turns it on for this browser tab, ?fx=0 off; customers never see it
  // until it's promoted. Three pieces: running chevrons in the scroll cue, a
  // one-time "the page lifts and settles" nudge if nobody scrolled within 1.5s,
  // and on-scroll motion (hero parallax + sections rising into view).
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [fx, setFx] = useState(false);
  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search).get("fx");
      if (q === "1") sessionStorage.setItem("home:fx", "1");
      if (q === "0") sessionStorage.removeItem("home:fx");
      setFx(sessionStorage.getItem("home:fx") === "1");
    } catch { /* private mode */ }
  }, []);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Nudge — LIVE for everyone since 9.10.2026 (the owner: "just the jump");
    // the rest of the motion below stays behind ?fx=1.
    // Nudge once, only if the visitor hasn't scrolled yet. (A touch alone used
    // to cancel it — just holding the phone did, so the owner never saw it.)
    let touched = false;
    const mark = () => { if (window.scrollY > 10) { touched = true; root.classList.remove("fx-nudge"); } };
    window.addEventListener("scroll", mark, { passive: true });
    const t = setTimeout(() => {
      if (touched || window.scrollY > 10) return;
      // Lift far enough that the gallery's title and the top of its photos show.
      // innerHeight can read 0 while a mobile browser settles → fall back.
      const vh = window.innerHeight || document.documentElement.clientHeight || 760;
      const lift = -Math.round(Math.min(vh * 0.34, 290));
      const first = root.querySelector(":scope > section ~ section");
      first?.classList.add("fx-in");
      first?.querySelectorAll(".fx-reveal").forEach(el => el.classList.add("fx-in"));
      // Web Animations with literal px: a CSS var inside @keyframes never moved
      // on the owner's iPhone. Runs even under "reduce motion" — it's a single
      // short lift the owner asked for (it IS the cue that the page continues).
      const y = `translateY(${lift}px)`;
      if (typeof root.animate === "function") {
        root.animate(
          [{ transform: "translateY(0)" }, { transform: y, offset: 0.3 }, { transform: y, offset: 0.68 }, { transform: "translateY(0)" }],
          { duration: 2400, easing: "cubic-bezier(.45,0,.2,1)" },
        );
      } else {
        root.style.setProperty("--nudge", `${lift}px`);
        root.classList.add("fx-nudge");
        setTimeout(() => root.classList.remove("fx-nudge"), 2500);
      }
    }, 1500); // owner, 9.10.2026: 1.5s (was 2.5s)
    // Parallax (preview only): one CSS var, updated once per frame.
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; root.style.setProperty("--sy", String(Math.min(window.scrollY, 1200))); });
    };
    if (fx && !reduced) window.addEventListener("scroll", onScroll, { passive: true });
    return () => { clearTimeout(t); window.removeEventListener("scroll", onScroll); window.removeEventListener("scroll", mark); if (raf) cancelAnimationFrame(raf); };
  }, [fx]);

  useEffect(() => {
    if (!fx || loading || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const root = rootRef.current;
    if (!root) return;
    const targets = Array.from(root.querySelectorAll<HTMLElement>(":scope > section ~ section, :scope > section ~ section .snap-start"));
    targets.forEach(el => el.classList.add("fx-reveal"));
    const io = new IntersectionObserver(entries => {
      for (const e of entries) if (e.isIntersecting) { e.target.classList.add("fx-in"); io.unobserve(e.target); }
    }, { threshold: 0.12, rootMargin: "0px 0px -6% 0px" });
    targets.filter(el => !el.classList.contains("fx-in")).forEach(el => io.observe(el));
    return () => io.disconnect();
  }, [fx, loading, business, staff.length]);

  // Returning customer — greet by name (saved after first booking)
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("bk_customer") || "null");
      if (saved?.name) setWelcomeName(String(saved.name).split(" ")[0]); // first name only
    } catch { /* ignore */ }
  }, []);

  // Returning customer — load their upcoming appointments (secure: via bk_session
  // cookie → fresh OTP token → /api/my-appointments). Silently no-op if signed out.
  useEffect(() => {
    (async () => {
      try {
        const authRes = await fetch(apiWithSlug("/api/otp/auto-token", slug), { method: "POST" });
        if (!authRes.ok) return;
        const auth = await authRes.json();
        if (auth?.name) setWelcomeName(String(auth.name).split(" ")[0]);
        const res = await fetch(
          apiWithSlug(`/api/my-appointments?phone=${encodeURIComponent(auth.phone)}&token=${encodeURIComponent(auth.token)}`, slug)
        );
        if (!res.ok) return;
        const data = await res.json();
        if (Array.isArray(data.upcoming)) setMyUpcoming(data.upcoming);
      } catch { /* ignore */ }
    })();
  }, []);

  // Returning referrer — load their "friend brings friend" progress (cookie-based).
  useEffect(() => {
    fetch(apiWithSlug("/api/customers/referral-status", slug))
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (data?.ok && data.referralCount > 0) {
          setReferral({ referralCount: data.referralCount, goal: data.goal, giftLabel: data.giftLabel });
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    Promise.all([
      fetch(apiWithSlug("/api/quick-slots", slug)).then(r => r.json()),
      fetch(apiWithSlug("/api/staff", slug)).then(r => r.json()),
      fetch(apiWithSlug("/api/announcements", slug)).then(r => r.json()),
      fetch(apiWithSlug("/api/products", slug)).then(r => r.json()),
      fetch(apiWithSlug("/api/business", slug)).then(r => r.json()),
      fetch(apiWithSlug("/api/stories", slug)).then(r => r.json()).catch(() => []),
    ]).then(([slots, staffData, ann, prod, biz, storiesData]) => {
      setQuickSlots(slots);
      setStaff(staffData);
      setAnnouncements(ann);
      setProducts(prod);
      setBusiness(biz);
      setStories(Array.isArray(storiesData) ? storiesData : []);
      setLoading(false);
    }).catch(() => setLoading(false));
  }, []);

  const T: Theme = business?.theme || serverTheme;
  const brand = T.brand;

  // Tapping the referral pill → invite another friend (share sheet / WhatsApp).
  const inviteFriend = async () => {
    // This business's home page, not the root's.
    const url = window.location.origin + publicHref(slug, "/");
    const bizName = business?.name || v.place;
    const text = `קבעתי תור ב${bizName} ${v.emoji} ${g("ממליץ לך גם! קבע דרך הקישור:", "ממליצה לך גם! אפשר לקבוע דרך הקישור:")}`;
    if (typeof navigator !== "undefined" && navigator.share) {
      try { await navigator.share({ title: bizName, text, url }); return; } catch { /* cancelled */ }
    }
    window.open(`https://wa.me/?text=${encodeURIComponent(text + " " + url)}`, "_blank");
  };

  // RGB breakdown for glow effects
  const br = parseInt(brand.slice(1, 3) || "C9", 16);
  const bg2 = parseInt(brand.slice(3, 5) || "A8", 16);
  const bb = parseInt(brand.slice(5, 7) || "4C", 16);
  const brandRgb = `${br},${bg2},${bb}`;

  const rawSocial = business?.socialLinks || {};
  function toUrl(key: string, val: string): string {
    if (!val) return "";
    if (val.startsWith("http")) return val;
    if (key === "whatsapp") return `https://wa.me/${val.replace(/\D/g, "").replace(/^0/, "972")}`;
    if (key === "instagram") return `https://instagram.com/${val.replace("@", "")}`;
    if (key === "facebook") return `https://facebook.com/${val.replace("@", "")}`;
    return val;
  }
  const social = {
    whatsapp:  toUrl("whatsapp",  rawSocial.whatsapp  || ""),
    instagram: toUrl("instagram", rawSocial.instagram || ""),
    facebook:  toUrl("facebook",  rawSocial.facebook  || ""),
    waze:      rawSocial.waze || "",
  };
  // Owner-configured pre-filled WhatsApp message — appended as ?text= so the
  // customer's chat opens with the message already typed, ready to send.
  const waHref = social.whatsapp
    ? social.whatsapp + (business?.whatsappPrefill ? `?text=${encodeURIComponent(business.whatsappPrefill)}` : "")
    : "";

  const portfolioWorks: PortfolioWork[] = staff
    .filter(s => s.portfolio.length > 0)
    .flatMap(s => s.portfolio.map(p => ({ imageUrl: p.imageUrl, staffName: s.name, staffAvatar: s.avatarUrl, staffId: s.id })));

  // Gallery order (owner, 7.10.2026): one photo per barber in turn — in the
  // barbers' order (Yair, Yosef, Israel, …) — then the next round, and repeat.
  // Before, stories came grouped, so one barber filled the first several cards.
  const galleryStories: Story[] = (() => {
    const rank = new Map(staff.map((m, i) => [m.id, i]));
    const groups = new Map<string, Story[]>();
    for (const st of stories) {
      const k = st.staff?.id ?? "_none";
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(st);
    }
    const lists = Array.from(groups.entries())
      .sort((a, b) => (rank.get(a[0]) ?? 999) - (rank.get(b[0]) ?? 999))
      .map(([, l]) => l);
    const out: Story[] = [];
    for (let i = 0; lists.some(l => i < l.length); i++) for (const l of lists) if (i < l.length) out.push(l[i]);
    return out;
  })();

  // Global CSS — brand + surface tints come from the theme so the whole page
  // background shifts per preset (not just the buttons). Tints are light, so
  // dark text stays readable; cards stay pure white to float above the tint.
  const cssVars = `
    :root {
      --brand: ${brand};
      --bg-page:     ${T.bg};
      --surface:     ${T.bg};
      --surface-alt-solid: ${T.bgAlt};
      /* Feather the tinted bands: ease from the light surface into the tint
         over 32px at top and bottom, so sections blend instead of hard-edging. */
      --surface-alt: linear-gradient(180deg, var(--surface) 0, var(--surface-alt-solid) 32px, var(--surface-alt-solid) calc(100% - 32px), var(--surface) 100%);
      --card:        ${T.card};
      --line:        ${T.divider};
      --text-pri:    ${T.textPri};
      --text-sec:    ${T.textSec};
      --text-muted:  ${T.textMuted};
    }
    *, *::before, *::after { box-sizing: border-box; }
    body {
      font-family: var(--font-heebo), system-ui, -apple-system, sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    @keyframes available-blink {
      0%, 100% { opacity: 1; text-shadow: 0 0 10px rgba(${brandRgb},0.9), 0 0 2px rgba(255,255,255,0.6); }
      50%      { opacity: 0.45; text-shadow: 0 0 2px rgba(${brandRgb},0.3); }
    }
    /* Gently bobbing scroll cue — signals the page continues below the hero. */
    @keyframes scroll-cue {
      0%, 100% { transform: translateY(0);   opacity: 0.75; }
      50%      { transform: translateY(8px); opacity: 1;    }
    }
    @media (prefers-reduced-motion: reduce) {
      .available-now-blink, .scroll-cue-arrow { animation: none !important; }
    }
    @keyframes fx-chev { 0%, 100% { opacity: .15; transform: translateY(-2px); } 40% { opacity: 1; transform: translateY(2px); } }
    .fx-chevs svg { animation: fx-chev 1.5s ease-in-out infinite; }
    .fx-chevs svg:nth-child(2) { animation-delay: .18s; }
    .fx-chevs svg:nth-child(3) { animation-delay: .36s; }
    @keyframes fx-nudge { 0% { transform: translateY(0); } 30% { transform: translateY(var(--nudge, -280px)); } 68% { transform: translateY(var(--nudge, -280px)); } 100% { transform: translateY(0); } }
    .fx-nudge { animation: fx-nudge 2.4s cubic-bezier(.45,0,.2,1) 1; }
    .fx .fx-par { transform: translateY(calc(var(--sy, 0) * .38px)) scale(1.06); will-change: transform; }
    .fx-reveal { opacity: 0; transform: translateY(34px); transition: opacity .7s ease, transform .7s cubic-bezier(.2,.7,.2,1); }
    .fx-reveal.fx-in { opacity: 1; transform: none; }
    .snap-start.fx-reveal { transform: translateY(18px) scale(.97); }
    .snap-start.fx-reveal:nth-child(2) { transition-delay: .08s; } .snap-start.fx-reveal:nth-child(3) { transition-delay: .16s; } .snap-start.fx-reveal:nth-child(n+4) { transition-delay: .24s; }
    @media (prefers-reduced-motion: reduce) { .fx-nudge { animation: none; } .fx .fx-par { transform: none; } .fx-reveal { opacity: 1; transform: none; } }
    ${T.isDark ? darkSurfaceCss(".theme-dark > section ~ section", ".theme-dark > div") + ".theme-dark > .footer-cta { background: var(--surface-alt-solid) !important; }" : ""}
  `;

  return (
    <div ref={rootRef} className={`min-h-screen flex flex-col text-slate-900 ${T.isDark ? "theme-dark" : ""} ${fx ? "fx" : ""}`} dir="rtl" style={{ background: "var(--bg-page)" }}>
      <style>{cssVars}</style>
      {/* Meta Pixel on the home page too: ads may land here (quick slots jump straight to /book/confirm). */}
      <MetaPixel pixelId={(business as { facebookPixel?: string | null } | null)?.facebookPixel} />

      {/* ══ STICKY HEADER (appears on scroll) ══════════════════════════════════ */}
      <header className="fixed top-0 inset-x-0 z-50 transition-all duration-300"
        style={{
          transform: scrolled ? "translateY(0)" : "translateY(-110%)",
          opacity: scrolled ? 1 : 0,
          pointerEvents: scrolled ? "auto" : "none",
          background: T.isDark ? T.headerBg : "rgba(255,255,255,0.97)",
          backdropFilter: "blur(20px)",
          WebkitBackdropFilter: "blur(20px)",
          borderBottom: T.isDark ? `1px solid ${T.divider}` : "1px solid #E2E8F0",
        }}>
        <div className="flex items-center gap-3 px-4 py-3">
          {business?.logoUrl && (
            <div className="w-8 h-8 rounded-full overflow-hidden flex-shrink-0 border border-slate-200">
              <img src={business.logoUrl} alt="" className="w-full h-full object-cover" />
            </div>
          )}
          <p className="flex-1 font-bold text-[15px] tracking-wide text-slate-900" style={T.isDark ? { color: T.textPri } : undefined}>
            {business?.name ?? ""}
          </p>
          <Link href={publicHref(slug, "/book")}
            className="flex-shrink-0 text-[12px] font-bold tracking-[0.1em] uppercase px-5 py-2 rounded-full text-white"
            style={{ background: brand }}>
            {g("קבע תור", "קבעי תור")}
          </Link>
        </div>
      </header>

      {/* ══ HERO — full viewport, dark background ═══════════════════════════════ */}
      <section className={`relative flex flex-col ${fx ? "overflow-hidden" : ""}`} style={{ minHeight: "100svh" }}>

        {/* Background: video → image → dark gradient */}
        {business?.heroVideoUrl ? (
          <video src={business.heroVideoUrl} autoPlay muted loop playsInline
            className="fx-par absolute inset-0 w-full h-full object-cover" style={{ objectPosition: "center 20%" }} />
        ) : business?.coverImageUrl ? (
          <img src={business.coverImageUrl} alt=""
            className="fx-par absolute inset-0 w-full h-full object-cover" style={{ objectPosition: "center 20%" }} />
        ) : (
          <div className="absolute inset-0" style={{ background: "linear-gradient(160deg,#0A0A0A 0%,#1A1510 100%)" }} />
        )}

        {/* Dark overlay */}
        <div className="absolute inset-0 pointer-events-none"
          style={{ background: "linear-gradient(180deg, rgba(0,0,0,0.45) 0%, rgba(0,0,0,0.15) 35%, rgba(0,0,0,0.65) 70%, rgba(0,0,0,0.97) 100%)" }} />

        {/* ── Quiet top utility row — tiny text, sits above the main icon row
            so it reads as a step below the business's own contact icons.
            Mirrored at the bottom in FooterCTA (variant="text" there, styled
            for a light background); same components, just themed for the
            dark hero photo here (variant="text-light"). */}
        <div className="relative z-10 flex items-center justify-center gap-2 pt-3">
          <BusinessSwitcher currentSlug={slug} variant="text-light" />
          <span className="text-white/25 text-[10px]">·</span>
          <a href="/admin" className="text-[10px] text-white/50 hover:text-white/80 transition">
            כניסה לניהול
          </a>
        </div>

        {/* ── Social icons row ── */}
        <div className="relative z-10 flex justify-between items-start px-5 pt-14">
          <div className="flex gap-2">
            {social.waze && (
              <a href={social.waze} target="_blank" rel="noopener noreferrer"
                className="w-10 h-10 rounded-full flex items-center justify-center active:scale-90 transition-transform"
                style={{ background: "rgba(255,255,255,0.12)", backdropFilter: "blur(12px)", border: "1px solid rgba(255,255,255,0.18)" }}>
                <svg viewBox="0 0 24 24" className="w-[19px] h-[19px]">
                  {/* Waze — cyan smiley speech bubble with two wheels */}
                  <path fill="#33CCFF" d="M12 2.6c-5.04 0-9 3.43-9 7.74 0 1.42.46 2.77 1.27 3.94.2 1-.18 2.1-.86 2.78-.42.42-.13 1.14.46 1.16 1.6.06 3.2-.46 4.28-1.45.99.4 2.04.6 3.1.6 5.05 0 9-3.43 9-7.78S17.05 2.6 12 2.6z" />
                  <circle cx="9.3" cy="9.6" r="1.15" fill="#0A2540" />
                  <circle cx="14.7" cy="9.6" r="1.15" fill="#0A2540" />
                  <path d="M8.6 12.2c.85.95 2.05 1.5 3.4 1.5s2.55-.55 3.4-1.5" fill="none" stroke="#0A2540" strokeWidth="1.1" strokeLinecap="round" />
                  <circle cx="9" cy="19.4" r="1.25" fill="none" stroke="#0A2540" strokeWidth="1" />
                  <circle cx="15" cy="19.4" r="1.25" fill="none" stroke="#0A2540" strokeWidth="1" />
                </svg>
              </a>
            )}
            {social.facebook && (
              <a href={social.facebook} target="_blank" rel="noopener noreferrer"
                className="w-10 h-10 rounded-full flex items-center justify-center active:scale-90 transition-transform"
                style={{ background: "rgba(255,255,255,0.12)", backdropFilter: "blur(12px)", border: "1px solid rgba(255,255,255,0.18)" }}>
                <svg viewBox="0 0 24 24" className="w-[18px] h-[18px]"><path fill="#1877F2" d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z" /></svg>
              </a>
            )}
            {business?.phone && (
              <a href={telHref(business.phone)}
                className="w-10 h-10 rounded-full flex items-center justify-center active:scale-90 transition-transform"
                style={{ background: "rgba(255,255,255,0.12)", backdropFilter: "blur(12px)", border: "1px solid rgba(255,255,255,0.18)" }}>
                <svg viewBox="0 0 24 24" className="w-[18px] h-[18px]" fill="none" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M22 16.92v3a2 2 0 01-2.18 2 19.79 19.79 0 01-8.63-3.07A19.5 19.5 0 013.07 9.81a19.79 19.79 0 01-3.07-8.67A2 2 0 012 1h3a2 2 0 012 1.72c.127.96.361 1.903.7 2.81a2 2 0 01-.45 2.11L6.09 8.91a16 16 0 006 6l1.27-1.27a2 2 0 012.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0122 16.92z" />
                </svg>
              </a>
            )}
          </div>
          <div className="flex gap-2">
            {social.instagram && (
              <a href={social.instagram} target="_blank" rel="noopener noreferrer"
                className="w-10 h-10 rounded-full flex items-center justify-center active:scale-90 transition-transform"
                style={{ background: "rgba(255,255,255,0.12)", backdropFilter: "blur(12px)", border: "1px solid rgba(255,255,255,0.18)" }}>
                <svg viewBox="0 0 24 24" className="w-[18px] h-[18px]"><path fill="#E4405F" d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zM12 0C8.741 0 8.333.014 7.053.072 2.695.272.273 2.69.073 7.052.014 8.333 0 8.741 0 12c0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98C8.333 23.986 8.741 24 12 24c3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98C15.668.014 15.259 0 12 0zm0 5.838a6.162 6.162 0 100 12.324 6.162 6.162 0 000-12.324zM12 16a4 4 0 110-8 4 4 0 010 8zm6.406-11.845a1.44 1.44 0 100 2.881 1.44 1.44 0 000-2.881z" /></svg>
              </a>
            )}
            {social.whatsapp && (
              <div className="relative">
                <a href={waHref} target="_blank" rel="noopener noreferrer"
                  className="w-10 h-10 rounded-full flex items-center justify-center active:scale-90 transition-transform"
                  style={{ background: "rgba(255,255,255,0.12)", backdropFilter: "blur(12px)", border: "1px solid rgba(255,255,255,0.18)" }}>
                  <svg viewBox="0 0 24 24" className="w-[18px] h-[18px]"><path fill="#25D366" d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" /></svg>
                </a>
                {/* Nudge for customers who prefer booking over WhatsApp — a small
                    chat bubble under the icon; tapping it opens the same chat.
                    Owner can hide it from settings (default shown). */}
                {business?.whatsappBubbleEnabled !== false && (
                  <>
                    <a href={waHref} target="_blank" rel="noopener noreferrer"
                      className="absolute top-full left-0 mt-2 z-20 whitespace-nowrap active:scale-95 transition-transform"
                      style={{ animation: "waHintIn 0.45s ease-out 1.2s both, waHintBob 2.6s ease-in-out 1.7s infinite" }}>
                      <span className="relative block rounded-xl px-3 py-1.5 text-[11px] font-bold text-white shadow-lg"
                        style={{ background: "#25D366", boxShadow: "0 6px 20px rgba(37,211,102,0.45)" }}>
                        {g("קבע תור דרך הוואטסאפ", "קבעי תור דרך הוואטסאפ")}
                        <span className="absolute -top-1 left-4 h-2 w-2 rotate-45 rounded-[1px]" style={{ background: "#25D366" }} />
                      </span>
                    </a>
                    <style>{`
                      @keyframes waHintIn { from { opacity: 0; transform: translateY(-4px) scale(0.92); } to { opacity: 1; transform: translateY(0) scale(1); } }
                      @keyframes waHintBob { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(2px); } }
                    `}</style>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {/* ── Center content ── */}
        <div className="relative z-10 flex-1 flex flex-col items-center justify-center text-center px-6 pt-10 pb-4">
          {/* Greeting and "my appointments" as two small pills above the logo, so
              the hero stays clean (owner, 7.10.2026). "התורים שלי" is always there —
              a returning customer logs in once and the session cookie comes back. */}
          <div className="mb-4 flex items-center justify-center gap-2">
            {welcomeName && (
              <span className="inline-flex items-center px-3 py-1 rounded-full text-white/85 text-[11px] font-medium"
                style={{ background: "rgba(255,255,255,0.10)", backdropFilter: "blur(10px)", border: "1px solid rgba(255,255,255,0.16)" }}>
                היי {welcomeName}
              </span>
            )}
            <Link href={publicHref(slug, "/book/my-appointments")}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full active:scale-95 transition-transform"
              style={{ background: "rgba(255,255,255,0.10)", backdropFilter: "blur(10px)", border: "1px solid rgba(255,255,255,0.16)" }}>
              <svg className="w-3 h-3 text-white/85" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
              <span className="text-white/85 text-[11px] font-semibold">התורים שלי</span>
            </Link>
          </div>
          {business?.logoUrl && (
            <div className="mb-5 rounded-full overflow-hidden border-2 border-white/20"
              style={{
                width: 90, height: 90,
                boxShadow: `0 0 40px rgba(${brandRgb},0.4), 0 8px 32px rgba(0,0,0,0.6)`,
              }}>
              <img src={business.logoUrl} alt="" className="w-full h-full object-cover" />
            </div>
          )}


          {(() => {
            // The small "barbershop" line already sits under the title, so a name
            // like "DOMINANT Barbershop" (renamed 9.10.2026) would say it twice and
            // wrap to two huge lines. Show the brand part only, and size long
            // names down so the title always stays on one line.
            // Empty while loading: another business's storefront once flashed "DOMINANT" (1.11.2026).
            const full = business?.name ?? "";
            const title = full.replace(/\s*(barber\s*shop|ברברשופ)\s*$/i, "").trim() || full;
            const size = title.length <= 9 ? "clamp(2rem,10vw,4.5rem)" : `clamp(1.4rem,${Math.max(5, 88 / title.length).toFixed(1)}vw,3.6rem)`;
            return (
              <h1 className="text-white font-bold uppercase leading-none mb-2 tracking-widest whitespace-nowrap"
                style={{ fontSize: size, textShadow: "0 2px 24px rgba(0,0,0,0.8)" }}>
                {title}
              </h1>
            );
          })()}
          <p className="text-white/40 tracking-[0.5em] text-[10px] mb-8 uppercase">{({ barber_men: "barbershop", barber_women: "hair salon", nails: "nail studio", cosmetics: "beauty clinic" } as Record<string, string>)[v.type]}</p>

          <Link href={publicHref(slug, "/book")}
            className="inline-flex items-center gap-2 font-bold text-[13px] tracking-[0.15em] uppercase px-10 py-4 rounded-full text-white active:scale-95 transition-transform"
            style={{
              background: brand,
              boxShadow: `0 8px 32px rgba(${brandRgb},0.5), 0 2px 8px rgba(0,0,0,0.3)`,
            }}>
            {g("קבע תור עכשיו", "קבעי תור עכשיו")}
          </Link>
          {/* Group classes (16.10.2026): only a business that has them. */}
          {business?.hasClasses && (
            <div className="mt-3">
              <Link href={publicHref(slug, "/book/classes")} className="inline-flex items-center gap-2 font-bold text-[12px] tracking-[0.15em] px-8 py-3 rounded-full text-white/90 active:scale-95 transition-transform"
                style={{ border: "1.5px solid rgba(255,255,255,0.5)", background: "rgba(255,255,255,0.08)" }}>
                שיעורים
              </Link>
            </div>
          )}
        </div>

        {/* ── QUICK SLOTS — inside hero, visible without scrolling ── */}
        {!loading && quickSlots.length > 0 && (
          <div className="relative z-10 px-4 pb-6">
            <div className="flex items-center gap-2.5 mb-3 px-1">
              <span className="relative flex h-3 w-3 flex-shrink-0">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75" />
                <span className="relative inline-flex rounded-full h-3 w-3 bg-green-500" />
              </span>
              <span className="available-now-blink text-white text-[13px] tracking-[0.22em] uppercase font-extrabold"
                style={{ animation: "available-blink 1.05s ease-in-out infinite" }}>
                התורים הקרובים
              </span>
              <div className="flex-1 h-px bg-white/10" />
              <Link href={publicHref(slug, "/book/team-upcoming")}
                className="flex items-center gap-1 rounded-full px-3 py-1.5 active:scale-95 transition-transform"
                style={{ background: "rgba(255,255,255,0.12)", border: "1px solid rgba(255,255,255,0.22)" }}>
                <span className="text-white/90 text-[12px] font-semibold">כל התורים</span>
                <svg className="w-3.5 h-3.5 text-white/90" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
                </svg>
              </Link>
            </div>

            {/* Swipe row — the customer scrolls through open slots with a finger. */}
            <div className="flex gap-2.5 overflow-x-auto pb-1" style={{ scrollbarWidth: "none", WebkitOverflowScrolling: "touch" }}>
              {quickSlots.map((slot, i) => (
                <Link key={i}
                  href={publicHref(slug, `/book/confirm?staffId=${slot.staffId}&serviceId=${slot.serviceId}&date=${slot.date}&time=${slot.time}`)}
                  className="flex-shrink-0 rounded-2xl p-3.5 active:scale-95 transition-transform"
                  style={{
                    background: "rgba(255,255,255,0.10)",
                    backdropFilter: "blur(20px)",
                    WebkitBackdropFilter: "blur(20px)",
                    border: "1px solid rgba(255,255,255,0.18)",
                    minWidth: 108,
                  }}>
                  <p className="text-[18px] font-bold tracking-widest text-white leading-none mb-1.5" dir="ltr">{slot.time}</p>
                  <p className="text-[11px] text-white/75 font-medium">{slot.dayLabel}</p>
                  <p className="text-[10px] text-white/45 truncate mt-0.5">{slot.staffName}</p>
                </Link>
              ))}
            </div>
          </div>
        )}

        {/* ── Scroll cue — makes it clear the page continues (works, barbers,
            prices…) instead of looking like a single-fold site. Tapping it
            glides down to the first section. Fades out once the user scrolls. ── */}
        <button
          type="button"
          onClick={() => window.scrollTo({ top: Math.round(window.innerHeight * 0.88), behavior: "smooth" })}
          className="relative z-10 mx-auto mb-4 mt-1 flex flex-col items-center gap-2.5 active:scale-95"
          style={{ opacity: scrolled ? 0 : 1, transition: "opacity .35s ease", pointerEvents: scrolled ? "none" : "auto" }}
          aria-label="גלול לראות את העבודות שלנו">
          <span className="text-white/80 text-sm tracking-[0.3em] uppercase font-bold">
            העבודות שלנו
          </span>
          {fx ? (
            <span className="fx-chevs flex flex-col items-center" style={{ gap: 0 }}>
              {[0, 1, 2].map(i => (
                <svg key={i} className="w-7 h-7 text-white" style={{ marginTop: i ? -14 : 0 }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.6}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                </svg>
              ))}
            </span>
          ) : (
          <span className="scroll-cue-arrow flex h-11 w-11 items-center justify-center rounded-full"
            style={{
              background: "rgba(255,255,255,0.14)",
              border: "1px solid rgba(255,255,255,0.28)",
              animation: "scroll-cue 1.5s ease-in-out infinite",
            }}>
            <svg className="w-6 h-6 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.4}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
            </svg>
          </span>
          )}
        </button>
      </section>

      {/* ══════════════════════════════════════════════════════════════════════════
          ALL SECTIONS BELOW HERO — clean white/slate design, Heebo font
      ══════════════════════════════════════════════════════════════════════════ */}

      {/* ── Stories as focus carousel — "העבודות שלנו" ── */}
      {!loading && stories.length > 0 && (
        <section className="py-10 border-b border-slate-100" style={{ background: "var(--surface)" }}>
          <SecLabel label="העבודות שלנו" sub={g("בחר סגנון", "בחרי סגנון")}
            action={<Link href={publicHref(slug, "/works")} className="h-11 inline-flex items-center text-[13px] font-semibold" style={{ color: brand }}>לכל העבודות ←</Link>}
          />
          <PortfolioCarousel
            works={galleryStories.map(s => ({
              imageUrl: s.mediaUrl,
              staffName: s.staff?.name || s.caption || "",
              staffAvatar: s.staff?.avatarUrl || null,
              staffId: s.staff?.id || null,
            }))}
            brand={brand}
          />
        </section>
      )}

      {/* ── My next appointment — returning customer, below the stories ── */}
      {myUpcoming.length > 0 && (
        <section className="py-8 px-5 border-b border-slate-100" style={{ background: "var(--surface-alt)" }}>
          <Link href={publicHref(slug, "/book/my-appointments")} className="block active:scale-[0.99] transition-transform">
            <div className="rounded-2xl bg-white border border-slate-200 shadow-sm p-4 relative overflow-hidden">
              {/* Brand accent stripe */}
              <div className="absolute top-0 bottom-0 right-0 w-1.5" style={{ background: brand }} />

              {/* Header row */}
              <div className="flex items-center justify-between mb-3 pr-2">
                <span className="text-[10px] font-bold tracking-[0.25em] uppercase" style={{ color: brand }}>
                  התור הקרוב שלך
                </span>
                <span className="text-[12px] font-bold flex items-center gap-0.5" style={{ color: brand }}>
                  התורים שלי
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
                  </svg>
                </span>
              </div>

              {/* Next appointment */}
              {(() => {
                const a = myUpcoming[0];
                return (
                  <div className="flex items-center gap-3 pr-2">
                    <div className="w-12 h-12 rounded-full overflow-hidden flex-shrink-0 border-2 border-slate-100">
                      {a.staff.avatarUrl ? (
                        <img src={a.staff.avatarUrl} alt="" className="w-full h-full object-cover" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-white font-bold text-lg"
                          style={{ background: brand }}>
                          {a.staff.name[0]}
                        </div>
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-slate-900 text-[24px] font-extrabold leading-none tracking-wide" dir="ltr">
                          {a.startTime}
                        </span>
                        <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full text-white"
                          style={{ background: brand }}>
                          {apptDayLabel(a.date)}
                        </span>
                      </div>
                      <p className="text-slate-500 text-[12px] mt-1.5 truncate">
                        {a.service.name} · אצל {a.staff.name}
                      </p>
                    </div>
                  </div>
                );
              })()}

              {/* More appointments hint */}
              {myUpcoming.length > 1 && (
                <div className="mt-3 pt-2.5 border-t border-slate-100 text-center">
                  <span className="text-slate-400 text-[11px] font-medium">
                    + עוד {myUpcoming.length - 1} {myUpcoming.length - 1 === 1 ? "תור עתידי" : "תורים עתידיים"}
                  </span>
                </div>
              )}
            </div>
          </Link>
        </section>
      )}

      {/* ── Referrer progress — compact minimalist pill (below "My appointments") ── */}
      {referral && (() => {
        const reached = referral.referralCount >= referral.goal;
        const shown = Math.min(referral.referralCount, referral.goal);
        const pct = Math.min(100, Math.round((referral.referralCount / Math.max(1, referral.goal)) * 100));
        const remaining = Math.max(0, referral.goal - referral.referralCount);
        return (
          <div className="px-5 py-3 flex justify-center border-b border-slate-100" style={{ background: "var(--surface-alt)" }}>
            <button onClick={inviteFriend}
              className="w-full max-w-[280px] rounded-2xl px-3.5 py-2.5 shadow-sm text-white text-right active:scale-[0.97] transition-transform"
              style={{ background: brand }}>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[12px] font-bold">תודה על ההמלצות!</span>
                <span className="text-[12px] font-extrabold" dir="ltr">{shown}/{referral.goal}</span>
              </div>
              <div className="h-1.5 rounded-full bg-white/25 overflow-hidden mb-1.5">
                <div className="h-full rounded-full transition-all" style={{ width: `${pct}%`, background: reached ? "#fbbf24" : "rgba(255,255,255,0.9)" }} />
              </div>
              <div className="flex items-center justify-between gap-2">
                <p className="text-[10.5px] text-white/85 leading-snug">
                  {reached
                    ? `הגעת ליעד — מגיעה לך ${referral.giftLabel}!`
                    : `עוד ${remaining} ${remaining === 1 ? g("חבר", "חברה") : g("חברים", "חברות")} ו${referral.giftLabel} מאיתנו ${v.emoji}`}
                </p>
                <span className="flex items-center gap-0.5 text-[10.5px] font-bold text-white whitespace-nowrap flex-shrink-0">
                  הזמינו חבר
                  <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
                  </svg>
                </span>
              </div>
            </button>
          </div>
        );
      })()}

      {/* ── Staff — choose your barber ── */}
      {staff.length > 0 && (
        <section className="py-10 border-b border-slate-100" style={{ background: "var(--surface-alt)" }}>
          <SecLabel label={`${v.staffPluralDef} שלנו`} sub="The Team"
            action={
              <Link href={publicHref(slug, "/book")} className="text-[12px] font-semibold" style={{ color: brand }}>{g("קבע תור", "קבעי תור")} →</Link>
            }
          />
          <div className="flex gap-3 overflow-x-auto px-5 pb-2 snap-x" style={{ scrollbarWidth: "none" }}>
            {staff.map(member => {
              const slot = quickSlots.find(s => s.staffId === member.id);
              const hasToday = slot?.dayLabel === "היום";
              return (
                <Link key={member.id} href={publicHref(slug, autoStaff ? "/book" : `/book/service?staffId=${member.id}`)}
                  className="flex-shrink-0 snap-start active:scale-[0.97] transition-transform rounded-2xl overflow-hidden bg-white border border-slate-200 shadow-sm"
                  style={{ width: 150 }}>
                  {/* Square avatar */}
                  <div className="relative" style={{ aspectRatio: "1/1" }}>
                    {member.avatarUrl ? (
                      <img src={member.avatarUrl} alt={member.name} className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-4xl font-bold bg-slate-100 text-slate-400">
                        {member.name[0]}
                      </div>
                    )}
                    <div className="absolute inset-0" style={{ background: "linear-gradient(to top, rgba(0,0,0,0.5) 0%, transparent 50%)" }} />
                    {/* Slot badge */}
                    {slot && (
                      <div className="absolute top-2 right-2 px-2 py-1 rounded-full text-[10px] font-bold flex flex-col items-center leading-tight"
                        style={{ background: brand, color: "#fff" }}>
                        {slot.dayLabel !== "היום" && (
                          <span className="text-[9px] opacity-80">{slot.dayLabel}</span>
                        )}
                        <span>{slot.time}</span>
                      </div>
                    )}
                    {/* Live dot */}
                    {hasToday && (
                      <div className="absolute bottom-2 right-2">
                        <span className="relative flex h-2.5 w-2.5">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75" />
                          <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-green-500" />
                        </span>
                      </div>
                    )}
                  </div>
                  {/* Info */}
                  <div className="px-3 py-2.5">
                    <p className="font-semibold text-[14px] text-slate-900 truncate">{member.name}</p>
                    {slot ? (
                      <p className="text-[11px] font-semibold mt-0.5" style={{ color: brand }}>{slot.dayLabel} · {slot.time}</p>
                    ) : (
                      <p className="text-[11px] text-slate-400 mt-0.5">{g("לחץ לתאום תור", "לחצי לתיאום תור")}</p>
                    )}
                  </div>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      {/* ── Announcements ── */}
      {announcements.length > 0 && (
        <section className="py-10 px-5 border-b border-slate-100" style={{ background: "var(--surface-alt)" }}>
          <SecLabel label="עדכונים" sub="Updates" />
          <div className="space-y-3">
            {announcements.map(ann => (
              <div key={ann.id} className="bg-white rounded-xl border border-slate-200 p-4 relative overflow-hidden shadow-sm">
                {ann.isPinned && (
                  <div className="absolute top-0 right-0 bottom-0 w-1 rounded-r-xl" style={{ background: brand }} />
                )}
                <p className="text-[13px] font-semibold text-slate-900 mb-1 pr-3">{ann.title}</p>
                {ann.content && <p className="text-[12px] text-slate-500 leading-relaxed pr-3">{ann.content}</p>}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* ── Products ── */}
      {products.length > 0 && (
        <section className="py-10 border-b border-slate-100" style={{ background: "var(--surface)" }}>
          <SecLabel label="מוצרים" sub="Shop" />
          <div className="flex gap-3 overflow-x-auto px-5 pb-2" style={{ scrollbarWidth: "none" }}>
            {products.map(product => (
              <div key={product.id} className="flex-shrink-0 rounded-2xl overflow-hidden bg-white border border-slate-200 shadow-sm active:scale-[0.97] transition-transform" style={{ width: 155 }}>
                <div className="h-36 bg-slate-50 flex items-center justify-center overflow-hidden">
                  {product.imageUrl ? (
                    <img src={product.imageUrl} alt={product.name} className="w-full h-full object-cover" />
                  ) : <span className="text-3xl opacity-30"><Package size={18} strokeWidth={1.75} aria-hidden /></span>}
                </div>
                <div className="p-3.5">
                  <p className="text-[13px] font-semibold text-slate-900 mb-1 leading-tight">{product.name}</p>
                  {product.description && (
                    <p className="text-[11px] text-slate-400 line-clamp-2 leading-relaxed mb-2">{product.description}</p>
                  )}
                  <p className="text-[17px] font-bold" style={{ color: brand }}>₪{product.price}</p>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* ── About ── */}
      {business?.about && (
        <section className="py-10 px-5 border-b border-slate-100" style={{ background: "var(--surface-alt)" }}>
          <SecLabel label="אודות" sub="About" />
          <p className="text-[14px] text-slate-600 leading-loose">{business.about}</p>
        </section>
      )}

      {/* ── Footer ── */}
      <FooterCTA />
      <div className="py-6 text-center border-t border-slate-100" style={{ background: "var(--surface)" }}>
        <p className="text-[10px] tracking-[0.3em] uppercase text-slate-400">
          {business?.name ?? ""} &copy; {new Date().getFullYear()}
        </p>
      </div>
    </div>
  );
}
