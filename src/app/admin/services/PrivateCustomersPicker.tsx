"use client";
import { useEffect, useMemo, useState } from "react";

type Cust = { id: string; name: string; phone: string };

/** Checklist of customers who may see and book a private service. */
export default function PrivateCustomersPicker({ value, onChange }: { value: string[]; onChange: (ids: string[]) => void }) {
  const [all, setAll] = useState<Cust[] | null>(null);
  const [q, setQ] = useState("");

  useEffect(() => {
    fetch("/api/admin/customers")
      .then(r => (r.ok ? r.json() : []))
      .then((d: Cust[]) => setAll(Array.isArray(d) ? d : []))
      .catch(() => setAll([]));
  }, []);

  const shown = useMemo(() => {
    const term = q.trim();
    const list = (all ?? []).filter(c => !term || c.name.includes(term) || c.phone.includes(term));
    return list.slice(0, 80);
  }, [all, q]);

  const toggle = (id: string) => onChange(value.includes(id) ? value.filter(x => x !== id) : [...value, id]);

  return (
    <div className="border border-neutral-200 rounded-xl p-3 space-y-2">
      <div className="flex items-center justify-between text-xs text-neutral-500">
        <span>{value.length} לקוחות נבחרו</span>
        {value.length > 0 && <button type="button" onClick={() => onChange([])} className="text-teal-700 font-semibold">נקה הכל</button>}
      </div>
      <input
        value={q}
        onChange={e => setQ(e.target.value)}
        placeholder="חיפוש לפי שם או טלפון"
        className="w-full border border-neutral-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-400"
      />
      <div className="max-h-48 overflow-auto divide-y divide-neutral-100">
        {all === null && <p className="text-xs text-neutral-400 py-2">טוען לקוחות...</p>}
        {all !== null && shown.length === 0 && <p className="text-xs text-neutral-400 py-2">לא נמצאו לקוחות</p>}
        {shown.map(c => (
          <label key={c.id} className="flex items-center gap-3 py-2 cursor-pointer">
            <input type="checkbox" checked={value.includes(c.id)} onChange={() => toggle(c.id)} className="accent-teal-600 w-4 h-4" />
            <span className="text-sm text-neutral-800 flex-1 truncate">{c.name}</span>
            <span className="text-xs text-neutral-400" dir="ltr">{c.phone}</span>
          </label>
        ))}
      </div>
    </div>
  );
}
