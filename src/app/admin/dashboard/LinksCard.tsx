"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Copy, Pencil } from "lucide-react";
import { cleanCode, cleanSlug } from "@/lib/barber-links";

/**
 * הקישור האישי של כל ספר (14.12.2026): כמה נכנסו מכל קישור וכמה קבעו תור, בחודש שבדשבורד.
 * ספר רואה רק את עצמו. בעלים בלי ספר נבחר רואה שורה לכל ספר וסך הכול, ולחיצה בוחרת ספר.
 */
type Row = { code: string; visits: number; bookings: number };
type StaffLinks = { id: string; name: string; slug: string | null; pixelId: string | null; rows: Row[] };

const NO_LINK = "עוד אין לך קישור אישי. המנהל יוצר אותו מהדשבורד.";
const HOST = (process.env.NEXT_PUBLIC_APP_URL || "https://app.dominantbarber.com").replace(/\/$/, "");
const shown = (code: string) => `${HOST.replace(/^https?:\/\//, "")}/r/${code}`;
const pct = (r: { visits: number; bookings: number }) => (r.visits ? `${Math.round((r.bookings / r.visits) * 100)}%` : "—");
const sum = (rows: Row[]) => rows.reduce((t, r) => ({ visits: t.visits + r.visits, bookings: t.bookings + r.bookings }), { visits: 0, bookings: 0 });

function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (code: string) => {
    const url = `${HOST}/r/${code}`;
    try { await navigator.clipboard.writeText(url); } catch { window.prompt("להעתקה:", url); return; }
    setCopied(code);
    setTimeout(() => setCopied(c => (c === code ? null : c)), 2000);
  };
  return { copied, copy };
}

export default function LinksCard({ from, to, monthLabel, staffId, isOwner, onSelectStaff }: {
  from: string; to: string; monthLabel: string; staffId: string | null; isOwner: boolean;
  onSelectStaff: (id: string) => void;
}) {
  const [data, setData] = useState<StaffLinks[] | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    setError(false);
    try {
      const qs = new URLSearchParams({ from, to });
      if (staffId) qs.set("staffId", staffId);
      const res = await fetch(`/api/admin/analytics/barber-links?${qs}`, { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      setData((await res.json()).staff);
    } catch { setError(true); }
  }, [from, to, staffId]);
  useEffect(() => { setData(null); load(); }, [load]);

  const single = data && (staffId || !isOwner) ? data[0] ?? null : null;

  return (
    <section className="bg-white rounded-2xl border border-neutral-200 p-4 space-y-4" aria-labelledby="links-title">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="links-title" className="text-base font-bold text-neutral-900">{isOwner && !staffId ? "קישורים אישיים" : "הקישור האישי שלי"}</h2>
        <span className="text-xs text-neutral-500">{monthLabel}</span>
      </div>

      {error && <p className="text-sm text-red-600 text-center py-4">לא הצלחנו לטעון. <button className="underline" onClick={load}>נסה שוב</button></p>}
      {!data && !error && <p className="text-sm text-neutral-500 text-center py-6">טוען…</p>}

      {data && (isOwner && !staffId
        ? <AllBarbers staff={data} onSelect={onSelectStaff} />
        : single ? <OneBarber s={single} isOwner={isOwner} onSaved={load} />
        : <p className="text-sm text-neutral-600 py-2">{isOwner ? "אין קישור למי שכבר לא עובד." : NO_LINK}</p>)}
    </section>
  );
}

function AllBarbers({ staff, onSelect }: { staff: StaffLinks[]; onSelect: (id: string) => void }) {
  const withLink = staff.filter(s => s.slug);
  const total = sum(withLink.flatMap(s => s.rows));
  return (
    <>
      <table className="w-full text-sm">
        <thead><Head first="ספר" /></thead>
        <tbody>
          {withLink.map(s => {
            const t = sum(s.rows);
            return (
              <tr key={s.id} className="border-t border-neutral-100">
                <td className="py-1">
                  <button onClick={() => onSelect(s.id)} className="min-h-[44px] text-start font-medium text-teal-700 hover:underline">{s.name.trim()}</button>
                </td>
                <Nums r={t} />
              </tr>
            );
          })}
          <tr className="border-t-2 border-neutral-200 font-bold">
            <td className="py-3">סך הכול</td>
            <Nums r={total} />
          </tr>
        </tbody>
      </table>
      <p className="text-xs text-neutral-500">לחיצה על שם מציגה את הקישורים שלו ויוצרת קישור למודעה.</p>
    </>
  );
}

function OneBarber({ s, isOwner, onSaved }: { s: StaffLinks; isOwner: boolean; onSaved: () => void }) {
  const { copied, copy } = useCopy();
  const [ad, setAd] = useState("");
  const [editing, setEditing] = useState(false);

  if (!s.slug || editing) {
    return isOwner
      ? <SlugEditor s={s} onDone={() => { setEditing(false); onSaved(); }} onCancel={s.slug ? () => setEditing(false) : undefined} />
      : <p className="text-sm text-neutral-600 py-2">{NO_LINK}</p>;
  }

  const adCode = cleanCode(ad);
  const hebrew = /[^\x00-\x7F]/.test(ad);
  const adLink = adCode ? `${s.slug}-${adCode}` : null;

  return (
    <>
      <div className="flex items-center gap-2 flex-wrap">
        <span dir="ltr" className="flex-1 min-w-0 text-base font-semibold text-neutral-900 break-all">{shown(s.slug)}</span>
        {isOwner && (
          <button onClick={() => setEditing(true)} aria-label="שינוי הקישור"
            className="w-11 h-11 flex items-center justify-center rounded-xl text-neutral-500 hover:bg-neutral-100">
            <Pencil size={18} aria-hidden />
          </button>
        )}
        <button onClick={() => copy(s.slug!)}
          className="min-h-[44px] px-4 inline-flex items-center gap-2 rounded-xl bg-teal-600 text-white text-sm font-semibold hover:bg-teal-700">
          {copied === s.slug ? <Check size={18} aria-hidden /> : <Copy size={18} aria-hidden />}
          {copied === s.slug ? "הועתק" : "העתק"}
        </button>
      </div>

      <div className="space-y-1.5">
        <label htmlFor="ad-name" className="text-sm font-medium text-neutral-800">קישור חדש למודעה</label>
        <div className="flex gap-2">
          <input id="ad-name" value={ad} onChange={e => setAd(e.target.value)} dir="ltr" placeholder="story"
            autoComplete="off" autoCapitalize="none" spellCheck={false}
            className="flex-1 min-w-0 min-h-[44px] rounded-xl border border-neutral-300 px-3 text-base text-neutral-900 bg-white placeholder:text-neutral-400 focus:border-teal-600 focus:outline-none" />
          <button onClick={() => adLink && copy(adLink)} disabled={!adLink}
            className="min-h-[44px] px-4 inline-flex items-center gap-2 rounded-xl border border-teal-600 text-teal-700 text-sm font-semibold hover:bg-teal-50 disabled:opacity-40">
            {adLink && copied === adLink ? <Check size={18} aria-hidden /> : <Copy size={18} aria-hidden />}
            {adLink && copied === adLink ? "הועתק" : "העתק"}
          </button>
        </div>
        <p className="text-xs text-neutral-500" aria-live="polite">
          {hebrew && !adCode ? "שם המודעה באנגלית, למשל story או tiktok"
            : adLink ? <span dir="ltr">{shown(adLink)}</span>
            : "שם קצר באנגלית, למשל story או tiktok. כל מודעה נספרת בנפרד."}
        </p>
      </div>

      <table className="w-full text-sm">
        <thead><Head first="קישור" /></thead>
        <tbody>
          {s.rows.map(r => (
            <tr key={r.code} className="border-t border-neutral-100">
              <td className="py-3 font-medium text-neutral-900">
                {r.code === s.slug ? "ראשי" : <span dir="ltr">{r.code.slice(s.slug!.length + 1)}</span>}
              </td>
              <Nums r={r} />
            </tr>
          ))}
        </tbody>
      </table>
      {s.rows.length === 1 && s.rows[0].visits === 0 && (
        <p className="text-xs text-neutral-500">עוד אין כניסות החודש. כל לחיצה על הקישור נספרת כאן.</p>
      )}

      <PixelField s={s} onSaved={onSaved} />
    </>
  );
}

function SlugEditor({ s, onDone, onCancel }: { s: StaffLinks; onDone: () => void; onCancel?: () => void }) {
  const [value, setValue] = useState(s.slug ?? "");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const slug = cleanSlug(value);

  async function save() {
    setSaving(true); setErr(null);
    try {
      const res = await fetch(`/api/admin/staff/${s.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refSlug: slug }),
      });
      if (!res.ok) { setErr((await res.json().catch(() => null))?.error ?? "השמירה נכשלה, נסה שוב"); return; }
      onDone();
    } finally { setSaving(false); }
  }

  return (
    <div className="space-y-1.5">
      <label htmlFor="ref-slug" className="text-sm font-medium text-neutral-800">הקישור של {s.name.trim()}</label>
      <div className="flex gap-2">
        <input id="ref-slug" value={value} onChange={e => setValue(e.target.value)} dir="ltr" placeholder="liam"
          autoComplete="off" autoCapitalize="none" spellCheck={false}
          className="flex-1 min-w-0 min-h-[44px] rounded-xl border border-neutral-300 px-3 text-base text-neutral-900 bg-white focus:border-teal-600 focus:outline-none" />
        <button onClick={save} disabled={!slug || saving}
          className="min-h-[44px] px-4 rounded-xl bg-teal-600 text-white text-sm font-semibold disabled:opacity-40">{saving ? "שומר…" : "שמירה"}</button>
        {onCancel && <button onClick={onCancel} className="min-h-[44px] px-3 text-sm text-neutral-600">ביטול</button>}
      </div>
      <p className={`text-xs ${err ? "text-red-600" : "text-neutral-500"}`}>
        {err ?? (slug ? <span dir="ltr">{shown(slug)}</span> : "מילה אחת באנגלית, למשל liam")}
      </p>
      {s.slug && <p className="text-xs text-amber-700">קישור ישן שכבר שיתפת יפסיק להוביל אליו.</p>}
    </div>
  );
}

/** The barber's own Meta pixel: visits and bookings through his links also report to it. */
function PixelField({ s, onSaved }: { s: StaffLinks; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(s.pixelId ?? "");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const id = value.replace(/\D/g, "");
  const valid = id === "" || /^\d{5,20}$/.test(id);

  async function save() {
    setSaving(true); setErr(null);
    try {
      const res = await fetch(`/api/admin/staff/${s.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settingsPatch: { metaPixelId: id || null } }),
      });
      if (!res.ok) { setErr("השמירה נכשלה, נסה שוב"); return; }
      setOpen(false);
      onSaved();
    } finally { setSaving(false); }
  }

  if (!open) {
    return (
      <div className="flex items-center justify-between gap-2 border-t border-neutral-100 pt-3 text-sm">
        <span className="text-neutral-700">פיקסל אישי: {s.pixelId ? <span dir="ltr" className="font-medium tabular-nums">{s.pixelId}</span> : "לא מחובר"}</span>
        <button onClick={() => setOpen(true)} className="min-h-[44px] px-2 text-teal-700 font-medium hover:underline">
          {s.pixelId ? "שינוי" : "חיבור פיקסל"}
        </button>
      </div>
    );
  }
  return (
    <div className="space-y-1.5 border-t border-neutral-100 pt-3">
      <label htmlFor="pixel-id" className="text-sm font-medium text-neutral-800">מזהה הפיקסל של מטא</label>
      <div className="flex gap-2">
        <input id="pixel-id" value={value} onChange={e => setValue(e.target.value)} dir="ltr" inputMode="numeric" placeholder="1234567890123456"
          autoComplete="off" className="flex-1 min-w-0 min-h-[44px] rounded-xl border border-neutral-300 px-3 text-base text-neutral-900 bg-white focus:border-teal-600 focus:outline-none" />
        <button onClick={save} disabled={!valid || saving}
          className="min-h-[44px] px-4 rounded-xl bg-teal-600 text-white text-sm font-semibold disabled:opacity-40">{saving ? "שומר…" : "שמירה"}</button>
        <button onClick={() => { setOpen(false); setValue(s.pixelId ?? ""); }} className="min-h-[44px] px-3 text-sm text-neutral-600">ביטול</button>
      </div>
      <p className={`text-xs ${err || !valid ? "text-red-600" : "text-neutral-500"}`}>
        {err ?? (!valid ? "המזהה קצר מדי. מעתיקים אותו ממנהל האירועים של מטא" : "מי שנכנס מהקישורים שלך נספר גם בפיקסל שלך, כולל קביעת תור. ריק = לנתק.")}
      </p>
    </div>
  );
}

function Head({ first }: { first: string }) {
  return (
    <tr className="text-xs text-neutral-500">
      <th className="text-start font-medium pb-2">{first}</th>
      <th className="text-center font-medium pb-2">כניסות</th>
      <th className="text-center font-medium pb-2">קבעו תור</th>
      <th className="text-center font-medium pb-2">המרה</th>
    </tr>
  );
}

function Nums({ r }: { r: { visits: number; bookings: number } }) {
  return (
    <>
      <td className="text-center tabular-nums">{r.visits}</td>
      <td className="text-center tabular-nums">{r.bookings}</td>
      <td className="text-center tabular-nums">{pct(r)}</td>
    </>
  );
}
