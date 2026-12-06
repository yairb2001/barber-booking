"use client";
import { useVocab } from "@/components/VocabProvider";

import Link from "next/link";
import BookingFlowCard from "./BookingFlowCard";
import { useEffect, useState } from "react";

// Mirrors formatCancellationPolicyMessage in src/lib/cancellation-policy.ts (kept
// separate — that module imports prisma and can't be pulled into a client bundle).
function formatCancellationPolicyPreview(hours: number): string {
  if (hours <= 0) return "";
  return `מינימום לביטול: ${hours} שעות מראש. ביטול בפחות מהזמן הזה יחויב במחיר המלא.`;
}

export default function CalendarBookingPage() {
  const v = useVocab();
  const [loading, setLoading] = useState(true);

  const [bookingHorizonDays, setBookingHorizonDays] = useState(30);
  const [minBookingLeadMinutes, setMinBookingLeadMinutes] = useState(0);
  const [firstApptLeadMinutes, setFirstApptLeadMinutes] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const [calStartHour, setCalStartHour] = useState(8);
  const [calEndHour, setCalEndHour] = useState(21);
  const [calHoursSaving, setCalHoursSaving] = useState(false);
  const [calHoursSaved, setCalHoursSaved] = useState(false);

  // Cancellation policy — lives here (not under permissions) because it's a
  // booking-calendar rule the owner reasons about alongside lead times.
  const [cancellationPolicyMode, setCancellationPolicyMode] = useState<"owner" | "staff">("owner");
  const [minCancellationHours, setMinCancellationHours] = useState(0);
  const [cancellationPolicyText, setCancellationPolicyText] = useState("");
  const [policySaving, setPolicySaving] = useState(false);
  const [policySaved, setPolicySaved] = useState(false);
  // Feature toggles stored in Business.settings — saved immediately on tap.
  const [apptConfirmations, setApptConfirmations] = useState(false);
  const [twoHourNoReply, setTwoHourNoReply] = useState(false);
  const [waitlistMode, setWaitlistMode] = useState<"notify" | "auto">("notify");
  const [waitlistCascade, setWaitlistCascade] = useState(false);
  const [waitlistCascadeMinutes, setWaitlistCascadeMinutes] = useState(5);
  const [toggleSaving, setToggleSaving] = useState<string | null>(null);
  // A calendar without holes (16.10.2026) — three independent switches, see GapPolicy in the engine.
  const [gp, setGp] = useState<{ deadGaps: boolean; minGap: number | null; autoMin?: number; adjacentOnly: boolean; emptyDayFree: boolean }>({ deadGaps: true, minGap: null, adjacentOnly: false, emptyDayFree: true });
  const saveGp = (next: typeof gp) => { setGp(next); void patchSettings({ gapPolicy: next }, "gaps"); };

  async function patchSettings(patch: Record<string, unknown>, key: string) {
    setToggleSaving(key);
    await fetch("/api/admin/business", {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settingsPatch: patch }),
    }).catch(() => {});
    setToggleSaving(null);
  }

  // Live examples — what a setting means for a customer booking right now.
  const nowLocal = new Date();
  const fmtHM = (d: Date) => d.toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" });
  const leadExample = fmtHM(new Date(nowLocal.getTime() + minBookingLeadMinutes * 60_000));
  const firstLeadExample = fmtHM(new Date(nowLocal.getTime() + firstApptLeadMinutes * 60_000));
  const horizonExample = new Date(nowLocal.getTime() + bookingHorizonDays * 86_400_000).toLocaleDateString("he-IL", { day: "numeric", month: "long" });

  useEffect(() => {
    fetch("/api/admin/business").then(r => r.json()).then(data => {
      if (data) {
        setBookingHorizonDays(data.bookingHorizonDays ?? 30);
        setMinBookingLeadMinutes(data.minBookingLeadMinutes ?? 0);
        setFirstApptLeadMinutes(data.firstApptLeadMinutes ?? 0);
        setCancellationPolicyMode(data.cancellationPolicyMode === "staff" ? "staff" : "owner");
        setMinCancellationHours(data.minCancellationHours ?? 0);
        setCancellationPolicyText(data.cancellationPolicyText || "");
        const s = data.settings || {};
        if (typeof s.calendarStartHour === "number") setCalStartHour(s.calendarStartHour);
        if (typeof s.calendarEndHour === "number") setCalEndHour(s.calendarEndHour);
        setApptConfirmations(s.apptConfirmations === true);
        setTwoHourNoReply(s.reminder2hOnlyNoReply === true);
        setWaitlistMode(s.waitlistMode === "auto" ? "auto" : "notify");
        setWaitlistCascade(s.waitlistCascade === true);
        if (typeof s.waitlistCascadeMinutes === "number") setWaitlistCascadeMinutes(s.waitlistCascadeMinutes);
        const g = s.gapPolicy || {};
        setGp({ deadGaps: g.deadGaps !== false, minGap: typeof g.minGap === "number" && g.minGap > 0 ? g.minGap : null, autoMin: typeof g.autoMin === "number" ? g.autoMin : undefined, adjacentOnly: g.adjacentOnly === true, emptyDayFree: g.emptyDayFree !== false });
      }
      setLoading(false);
    });
  }, []);

  async function savePolicy() {
    setPolicySaving(true);
    await fetch("/api/admin/business", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cancellationPolicyMode, minCancellationHours, cancellationPolicyText }),
    });
    setPolicySaving(false);
    setPolicySaved(true);
    setTimeout(() => setPolicySaved(false), 2500);
  }

  async function save() {
    setSaving(true);
    await fetch("/api/admin/business", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bookingHorizonDays, minBookingLeadMinutes, firstApptLeadMinutes }),
    });
    setSaving(false); setSaved(true); setTimeout(() => setSaved(false), 2000);
  }

  async function saveCalendarHours() {
    setCalHoursSaving(true);
    await fetch("/api/admin/business", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ settingsPatch: { calendarStartHour: calStartHour, calendarEndHour: calEndHour } }),
    });
    setCalHoursSaving(false);
    setCalHoursSaved(true);
    setTimeout(() => setCalHoursSaved(false), 2000);
  }

  return (
    <div className="p-8 overflow-auto h-full">
      <Link href="/admin/settings" className="text-sm text-neutral-400 hover:text-neutral-600 transition mb-1 inline-block">← חזרה להגדרות</Link>
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-neutral-900">יומן ותורים</h1>
        <p className="text-neutral-500 text-sm mt-1">טווח הזמנה, זמן מינימום מראש, שעות תצוגה ומדיניות ביטולים</p>
      </div>

      {loading ? <div className="text-center py-16 text-neutral-400">טוען...</div> : (
        <div className="space-y-5 max-w-xl">
          <BookingFlowCard />

          <div className="bg-white rounded-2xl border border-neutral-200 p-6">
            <h2 className="font-semibold text-neutral-800 mb-4">יומן ותורים</h2>
            <div className="space-y-5">
              <div>
                <label className="text-xs text-neutral-500 block mb-1">כמה ימים קדימה היומן פתוח</label>
                <div className="flex items-center gap-3">
                  <input
                    type="number" min={1} max={365}
                    value={bookingHorizonDays}
                    onChange={e => setBookingHorizonDays(Number(e.target.value))}
                    className="w-24 border border-neutral-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-400"
                  />
                  <span className="text-sm text-neutral-500">ימים</span>
                </div>
                <p className="text-xs text-neutral-400 mt-1">
                  לקוחות יכולים לקבוע תור עד {bookingHorizonDays} ימים מהיום (ברירת מחדל: 30) — כלומר עד {horizonExample}
                </p>
              </div>

              <div>
                <label className="text-xs text-neutral-500 block mb-1">זמן מינימלי מעכשיו לקביעת תור</label>
                <div className="flex items-center gap-3">
                  <input
                    type="number" min={0} max={1440}
                    value={minBookingLeadMinutes}
                    onChange={e => setMinBookingLeadMinutes(Number(e.target.value))}
                    className="w-24 border border-neutral-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-400"
                  />
                  <span className="text-sm text-neutral-500">דקות</span>
                </div>
                <p className="text-xs text-neutral-400 mt-1">
                  {minBookingLeadMinutes === 0
                    ? "לקוחות יכולים לקבוע תור ״מעכשיו לעכשיו״"
                    : `לקוחות לא יוכלו לקבוע תור פחות מ-${minBookingLeadMinutes} דקות מעכשיו. עכשיו ${fmtHM(nowLocal)} → התור הכי מוקדם שלקוח יראה: ${leadExample}`}
                </p>
              </div>

              <div>
                <label className="text-xs text-neutral-500 block mb-1">זמן מינימלי לתור ראשון של אותו היום</label>
                <div className="flex items-center gap-3">
                  <input
                    type="number" min={0} max={1440}
                    value={firstApptLeadMinutes}
                    onChange={e => setFirstApptLeadMinutes(Number(e.target.value))}
                    className="w-24 border border-neutral-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-400"
                  />
                  <span className="text-sm text-neutral-500">דקות</span>
                </div>
                <p className="text-xs text-neutral-400 mt-1">
                  {firstApptLeadMinutes === 0
                    ? "אין הגבלה מיוחדת לתור הראשון של היום"
                    : `כשאין עדיין תורים באותו יום, לא ניתן לקבוע את התור הראשון פחות מ-${firstApptLeadMinutes} דקות מעכשיו. עכשיו ${fmtHM(nowLocal)} → הראשון ייפתח ב-${firstLeadExample}`}
                </p>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-neutral-200 p-6">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="font-semibold text-neutral-800">שעות תצוגת יומן</h2>
                <p className="text-xs text-neutral-400 mt-0.5">טווח השעות המוצג ביומן הניהול</p>
              </div>
              <button onClick={saveCalendarHours} disabled={calHoursSaving || calStartHour >= calEndHour}
                className={`px-4 py-1.5 rounded-lg text-sm font-semibold transition ${calHoursSaved ? "bg-emerald-100 text-emerald-700" : "bg-teal-600 text-white hover:bg-teal-700"} disabled:opacity-50`}>
                {calHoursSaving ? "שומר..." : calHoursSaved ? "נשמר" : "שמור"}
              </button>
            </div>
            <div className="flex items-center gap-4 flex-wrap" dir="ltr">
              <div>
                <label className="text-xs text-neutral-500 block mb-1 text-right">שעת התחלה</label>
                <select value={calStartHour} onChange={e => setCalStartHour(Number(e.target.value))}
                  className="border border-neutral-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-400">
                  {Array.from({ length: 24 }, (_, i) => (
                    <option key={i} value={i}>{String(i).padStart(2,"0")}:00</option>
                  ))}
                </select>
              </div>
              <span className="text-neutral-400 text-lg mt-4">→</span>
              <div>
                <label className="text-xs text-neutral-500 block mb-1 text-right">שעת סיום</label>
                <select value={calEndHour} onChange={e => setCalEndHour(Number(e.target.value))}
                  className="border border-neutral-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-400">
                  {Array.from({ length: 24 }, (_, i) => (
                    <option key={i} value={i} disabled={i <= calStartHour}>{String(i).padStart(2,"0")}:00</option>
                  ))}
                </select>
              </div>
            </div>
            {calStartHour >= calEndHour && (
              <p className="text-xs text-red-500 mt-2">שעת הסיום חייבת להיות אחרי שעת ההתחלה</p>
            )}
          </div>

          <button onClick={save} disabled={saving}
            className={`w-full py-3 rounded-xl text-sm font-semibold transition ${saved ? "bg-emerald-500 text-white" : "bg-teal-600 text-white hover:bg-teal-700"} disabled:opacity-50`}>
            {saving ? "שומר..." : saved ? "נשמר!" : "שמור שינויים"}
          </button>

          {/* Appointment confirmations (reply 1 / 2) */}
          <div className="bg-white rounded-2xl border border-neutral-200 p-6">
            <div className="flex items-start gap-3">
              <button
                onClick={() => { const v = !apptConfirmations; setApptConfirmations(v); patchSettings({ apptConfirmations: v }, "conf"); }}
                disabled={toggleSaving === "conf"}
                className={`relative w-10 h-5 rounded-full transition-colors shrink-0 mt-0.5 ${apptConfirmations ? "bg-teal-500" : "bg-neutral-200"}`}>
                <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all ${apptConfirmations ? "right-0.5" : "left-0.5"}`} />
              </button>
              <div className="min-w-0">
                <h2 className="font-semibold text-neutral-800">אישורי תורים</h2>
                <p className="text-xs text-neutral-500 mt-0.5 leading-relaxed">
                  תזכורת 24 השעות מסתיימת ב״לאישור השב 1 · לביטול השב 2״. תשובה ״1״ מסמנת את התור כמאושר, ״2״ מבטלת אותו ומשחררת את המקום לרשימת ההמתנה — בלי מעורבות הסוכן.
                  ביומן, תור שעדיין לא אושר מסומן במסגרת מקווקוות.
                </p>
                {apptConfirmations && (
                  <p className="text-xs text-teal-700 mt-2">פעיל — תורים שנקבעים פחות מיום מראש מקבלים את השאלה כבר בהודעת האישור.</p>
                )}
              </div>
            </div>
          </div>

          {/* 2h reminder only for whoever didn't answer the 24h one (1.12.2026, off by default) */}
          <div className="bg-white rounded-2xl border border-neutral-200 p-6">
            <div className="flex items-start gap-3">
              <button
                onClick={() => { const v = !twoHourNoReply; setTwoHourNoReply(v); patchSettings({ reminder2hOnlyNoReply: v }, "2h"); }}
                disabled={toggleSaving === "2h"}
                className={`relative w-10 h-5 rounded-full transition-colors shrink-0 mt-0.5 ${twoHourNoReply ? "bg-teal-500" : "bg-neutral-200"}`}>
                <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all ${twoHourNoReply ? "right-0.5" : "left-0.5"}`} />
              </button>
              <div className="min-w-0">
                <h2 className="font-semibold text-neutral-800">תזכורת שעתיים רק למי שלא ענה</h2>
                <p className="text-xs text-neutral-500 mt-0.5 leading-relaxed">
                  לקוח שענה לתזכורת של יום לפני לא מקבל עוד תזכורת שעתיים לפני התור. פחות הודעות יוצאות, ומי שלא ענה עדיין מקבל אותה.
                  עובד רק כשתזכורת השעתיים דולקת.
                </p>
              </div>
            </div>
          </div>

          {/* Waitlist behaviour when a slot frees up */}
          <div className="bg-white rounded-2xl border border-neutral-200 p-6">
            <h2 className="font-semibold text-neutral-800 mb-1">רשימת המתנה — כשמתפנה תור</h2>
            <p className="text-xs text-neutral-400 mb-3">מה קורה כשתור מתבטל ויש לקוח ברשימת ההמתנה של אותו יום.</p>
            <div className="grid grid-cols-2 gap-2">
              {([
                ["notify", "רק להודיע", "הלקוח מקבל הודעה שהתפנה מקום עם קישור לקביעה. המקום נשאר פנוי עד שמישהו קובע."],
                ["auto", "לתפוס אוטומטית", "הראשון ברשימה מקבל את התור ישר. ההודעה אומרת לו שאם לא מתאים — יבטל, והמקום עובר הלאה."],
              ] as const).map(([mode, title, desc]) => (
                <button key={mode} onClick={() => { setWaitlistMode(mode); patchSettings({ waitlistMode: mode }, "wl"); }}
                  className={`text-right rounded-xl border p-3 transition ${waitlistMode === mode ? "border-teal-500 bg-teal-50" : "border-neutral-200 hover:bg-neutral-50"}`}>
                  <p className="text-sm font-semibold text-neutral-800">{title}</p>
                  <p className="text-[11px] text-neutral-500 mt-1 leading-relaxed">{desc}</p>
                </button>
              ))}
            </div>
            {waitlistMode === "notify" && (
              <div className="mt-4 pt-4 border-t border-neutral-100">
                <label className="flex items-start gap-3 cursor-pointer">
                  <input type="checkbox" className="mt-1 accent-teal-600" checked={waitlistCascade}
                    onChange={e => { setWaitlistCascade(e.target.checked); patchSettings({ waitlistCascade: e.target.checked }, "wl"); }} />
                  <span>
                    <span className="text-sm font-semibold text-neutral-800 block">להודיע בתורות, לפי סדר ההרשמה</span>
                    <span className="text-[11px] text-neutral-500 leading-relaxed block mt-0.5">
                      במקום הודעה לכולם בבת אחת: הראשון שנרשם מקבל הודעה עם קישור ישיר לתור, והתור שמור לו. אם לא קבע, אחרי כמה דקות ההודעה עוברת לבא ברשימה, וכן הלאה. ברגע שמישהו קובע, השאר לא מקבלים הודעה.
                    </span>
                  </span>
                </label>
                {waitlistCascade && (
                  <div className="flex items-center gap-2 mt-3 mr-7 text-sm text-neutral-700">
                    <span>כל אחד מקבל</span>
                    <input type="number" min={1} max={60} value={waitlistCascadeMinutes}
                      onChange={e => setWaitlistCascadeMinutes(Number(e.target.value))}
                      onBlur={() => patchSettings({ waitlistCascadeMinutes: Math.min(60, Math.max(1, Math.round(waitlistCascadeMinutes || 5))) }, "wl")}
                      className="w-14 border border-neutral-200 rounded-lg px-2 py-1 text-sm" dir="ltr" />
                    <span>דקות לפני שעוברים לבא</span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* A calendar without holes */}
          <div className="bg-white rounded-2xl border border-neutral-200 p-6">
            <h2 className="font-semibold text-neutral-800 mb-1">יומן בלי חורים</h2>
            <p className="text-xs text-neutral-400 mb-4">אילו שעות הלקוחות והסוכן מקבלים, כדי שלא יישארו רווחים קטנים שאף אחד לא יקבע. מהיומן עצמו אפשר תמיד לקבוע כל שעה.</p>
            <div className="space-y-4">
              <label className="flex items-start gap-3 cursor-pointer">
                <input type="checkbox" className="mt-1 accent-teal-600" checked={gp.deadGaps} onChange={e => saveGp({ ...gp, deadGaps: e.target.checked })} />
                <span>
                  <span className="text-sm font-semibold text-neutral-800 block">לא להציע שעה שמשאירה חור מת</span>
                  <span className="text-[11px] text-neutral-500 leading-relaxed block mt-0.5">שעה מוצעת רק אם אין רווח לפניה ואחריה, או שהרווח מספיק לשירות.</span>
                </span>
              </label>
              {gp.deadGaps && (
                <div className="mr-7 flex flex-wrap items-center gap-2 text-sm text-neutral-700">
                  <span>רווח מינימלי:</span>
                  <button type="button" onClick={() => saveGp({ ...gp, minGap: null })}
                    className={`px-3 py-1 rounded-full text-xs border ${gp.minGap === null ? "bg-teal-600 text-white border-transparent" : "bg-white border-neutral-200 text-neutral-600"}`}>
                    אוטומטי{gp.autoMin ? ` (השירות הקצר ביותר: ${gp.autoMin} דק׳)` : ""}
                  </button>
                  <span className="text-xs text-neutral-400">או</span>
                  <input type="number" min={5} max={120} step={5} placeholder="דק׳" value={gp.minGap ?? ""}
                    onChange={e => setGp({ ...gp, minGap: e.target.value ? Number(e.target.value) : null })}
                    onBlur={() => saveGp({ ...gp, minGap: gp.minGap && gp.minGap > 0 ? Math.min(120, Math.round(gp.minGap)) : null })}
                    className="w-16 border border-neutral-200 rounded-lg px-2 py-1 text-sm" dir="ltr" />
                  <span>דקות</span>
                </div>
              )}
              <label className="flex items-start gap-3 cursor-pointer">
                <input type="checkbox" className="mt-1 accent-teal-600" checked={gp.adjacentOnly} onChange={e => saveGp({ ...gp, adjacentOnly: e.target.checked })} />
                <span>
                  <span className="text-sm font-semibold text-neutral-800 block">להציע רק שעות צמודות</span>
                  <span className="text-[11px] text-neutral-500 leading-relaxed block mt-0.5">רק שעות שנצמדות לתור קיים, להפסקה או לפתיחה וסגירה. הכי צפוף, פחות בחירה ללקוח.</span>
                </span>
              </label>
              <label className="flex items-start gap-3 cursor-pointer">
                <input type="checkbox" className="mt-1 accent-teal-600" checked={gp.emptyDayFree} onChange={e => saveGp({ ...gp, emptyDayFree: e.target.checked })} />
                <span>
                  <span className="text-sm font-semibold text-neutral-800 block">יום ריק פתוח לגמרי</span>
                  <span className="text-[11px] text-neutral-500 leading-relaxed block mt-0.5">ביום שעוד אין בו תור, כל השעות מוצעות. הכללים נכנסים לפעולה מהתור הראשון.</span>
                </span>
              </label>
              {toggleSaving === "gaps" && <p className="text-[11px] text-teal-700">שומר...</p>}
            </div>
          </div>

          {/* Cancellation policy */}
          <div className="bg-white rounded-2xl border border-neutral-200 p-6">
            <div className="flex items-center justify-between mb-1">
              <h2 className="font-semibold text-neutral-800">מדיניות ביטולים</h2>
              <button onClick={savePolicy} disabled={policySaving}
                className={`px-4 py-1.5 rounded-lg text-sm font-semibold transition ${policySaved ? "bg-emerald-100 text-emerald-700" : "bg-teal-600 text-white hover:bg-teal-700"} disabled:opacity-50`}>
                {policySaving ? "שומר..." : policySaved ? "נשמר" : "שמור"}
              </button>
            </div>
            <p className="text-xs text-neutral-400 mb-4">מינימום שעות מראש שבהן לקוח עדיין יכול לבטל/להזיז תור — גם בוואטסאפ וגם באתר. מתחת לסף, הביטול/ההזזה חסומים לגמרי.</p>

            <div className="flex items-start gap-3 mb-4">
              <button
                onClick={() => setCancellationPolicyMode(m => m === "staff" ? "owner" : "staff")}
                className={`relative w-10 h-5 rounded-full transition-colors shrink-0 mt-0.5 ${cancellationPolicyMode === "staff" ? "bg-teal-500" : "bg-neutral-200"}`}>
                <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all ${cancellationPolicyMode === "staff" ? "right-0.5" : "left-0.5"}`} />
              </button>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-neutral-800">כל {v.staff} {v.staffFem ? "קובעת" : "קובע"} את הסף {v.staffFem ? "שלה" : "שלו"}</p>
                <p className="text-xs text-neutral-500 mt-0.5 leading-relaxed">
                  {cancellationPolicyMode === "staff"
                    ? `כל ${v.staff} ${v.staffFem ? "קובעת" : "קובע"} בהגדרות ${v.staffFem ? "שלה" : "שלו"} כמה שעות מראש נדרשות. ${v.staffFem ? "מי שלא הגדירה — הערך הכללי למטה חל עליה." : "מי שלא הגדיר — הערך הכללי למטה חל עליו."}`
                    : `אתה כמנהל ראשי קובע ערך אחד שחל על כל הצוות. ${v.staffPluralDef} לא ${v.staffFem ? "יכולות" : "יכולים"} לשנות אותו.`}
                </p>
              </div>
            </div>

            <label className="text-xs text-neutral-500 block mb-1">
              {cancellationPolicyMode === "staff" ? (v.staffFem ? "ערך כללי (ברירת מחדל למי שלא הגדירה לעצמה)" : "ערך כללי (ברירת מחדל למי שלא הגדיר לעצמו)") : "מספר שעות מראש"}
            </label>
            <div className="flex items-center gap-3">
              <input
                type="number" min={0} max={720}
                value={minCancellationHours}
                onChange={e => setMinCancellationHours(Number(e.target.value))}
                className="w-24 border border-neutral-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-400"
              />
              <span className="text-sm text-neutral-500">שעות</span>
            </div>
            <p className="text-xs text-neutral-400 mt-1">
              {minCancellationHours === 0
                ? "אין הגבלה — לקוחות יכולים לבטל/להזיז עד רגע לפני."
                : `לקוחות לא יוכלו לבטל/להזיז תור בפחות מ-${minCancellationHours} שעות מראש.`}
            </p>
            {minCancellationHours > 0 && (
              <p className="text-xs text-neutral-400 mt-1">
                חריג: אם לקוח קבע תור כשכבר היו פחות מ-{minCancellationHours} שעות עד המועד (הזמנה של רגע אחרון), הוא עדיין יוכל לבטל אותו עד שעה לפני המועד, כי לא הייתה לו אפשרות לתת התראה מראש.
              </p>
            )}

            <div className="mt-5 pt-5 border-t border-neutral-100">
              <label className="text-xs text-neutral-500 block mb-1">הודעה ללקוח (מוצגת במסך &quot;התורים שלי&quot; ובמסך אישור הקביעה)</label>
              <textarea
                value={cancellationPolicyText}
                onChange={e => setCancellationPolicyText(e.target.value)}
                placeholder={formatCancellationPolicyPreview(minCancellationHours)}
                rows={2}
                className="w-full border border-neutral-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-400"
              />
              <p className="text-xs text-neutral-400 mt-1">
                ריק = הודעה אוטומטית: {formatCancellationPolicyPreview(minCancellationHours) || "(לא מוצג — אין הגבלה)"}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
