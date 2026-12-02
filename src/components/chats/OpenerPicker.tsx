"use client";

import { useEffect, useState } from "react";

/**
 * The composer when the 24h window is closed (official WhatsApp): free text is
 * locked, the shop picks an approved opener template, sees it filled for this
 * customer, and sends it. The customer's reply opens the window again.
 */

type OpenerRow = { name: string; label: string; category: string; text: string; approved: boolean };

const ERRORS: Record<string, string> = {
  no_upcoming_appointment: "אין ללקוח תור קרוב או מהשבוע האחרון",
};

export function OpenerPicker({ convId, onSent }: { convId: string; onSent: () => void }) {
  const [rows, setRows] = useState<OpenerRow[] | null>(null);
  const [q, setQ] = useState("");
  const [pick, setPick] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    setRows(null); setPick(null); setQ(""); setError("");
    fetch(`/api/admin/chats/${convId}/opener`)
      .then(r => r.json())
      .then(d => { if (live) setRows(d.openers ?? []); })
      .catch(() => { if (live) setRows([]); });
    return () => { live = false; };
  }, [convId]);

  const needle = q.trim();
  const shown = (rows ?? []).filter(r => !needle || r.label.includes(needle) || r.text.includes(needle));
  const chosen = rows?.find(r => r.name === pick) ?? null;

  async function send() {
    if (!chosen || busy) return;
    setBusy(true); setError("");
    try {
      const res = await fetch(`/api/admin/chats/${convId}/opener`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: chosen.name }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d.ok) setError(String(d.error || "").startsWith("template_not_approved") ? "התבנית עוד לא אושרה במטא" : ERRORS[d.error] || "שגיאה בשליחה");
      else { setPick(null); onSent(); }
    } finally { setBusy(false); }
  }

  return (
    <div className="space-y-2">
      <p className="text-xs text-slate-600">הלקוח לא כתב ב־24 השעות האחרונות, אז אפשר לשלוח רק תבנית. כשהוא עונה, הכתיבה החופשית חוזרת.</p>
      {error && <p className="text-xs text-red-500">{error}</p>}
      <input
        value={q}
        onChange={e => setQ(e.target.value)}
        placeholder="חיפוש תבנית לפי שם או תוכן"
        aria-label="חיפוש תבנית"
        className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-400"
      />
      {rows === null ? (
        <p className="text-xs text-slate-400">טוען תבניות…</p>
      ) : shown.length === 0 ? (
        <p className="text-xs text-slate-400">אין תבנית שמתאימה לחיפוש</p>
      ) : (
        <ul className="max-h-40 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl" role="listbox" aria-label="תבניות">
          {shown.map(r => (
            <li key={r.name}>
              <button
                type="button"
                role="option"
                aria-selected={pick === r.name}
                onClick={() => setPick(r.name)}
                className={`w-full text-right px-3 py-2 text-sm transition ${pick === r.name ? "bg-teal-50" : "hover:bg-slate-50"}`}
              >
                <span className="font-semibold text-slate-800">{r.label}</span>
                <span className="text-[11px] text-slate-400 mr-2">{r.category === "UTILITY" ? "שירות" : "שיווק"}{r.approved ? "" : " · ממתינה לאישור מטא"}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {chosen && (
        <div className="flex gap-2 items-end">
          <p className="flex-1 whitespace-pre-line bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm text-slate-700">{chosen.text}</p>
          <button
            onClick={send}
            disabled={busy || !chosen.approved}
            className="bg-teal-600 hover:bg-teal-700 disabled:opacity-40 text-white font-semibold px-4 py-2 rounded-xl text-sm transition shrink-0"
          >
            {busy ? "..." : "שלח"}
          </button>
        </div>
      )}
    </div>
  );
}
