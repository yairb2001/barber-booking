"use client";
import { AlarmClock, Phone, Ban, Inbox } from "lucide-react";
import { useVocab } from "@/components/VocabProvider";

import { useEffect, useRef, useState, useCallback, Fragment } from "react";
import { useRouter } from "next/navigation";
import { VoiceBubble, VoiceComposer } from "@/components/Voice";
import ReportSheet from "./ReportSheet";

type ChatListItem = {
  id: string;
  phone: string;
  customerName: string | null;
  whatsappName?: string | null;
  blocked?: boolean;
  staffBlocks?: string[];
  customerId?: string | null;
  snoozedUntil?: string | null;
  status: string;
  escalated: boolean;
  needsHuman: boolean;
  needsHandling: boolean;
  lastMessageAt: string | null;
  lastMessageSnippet: string;
  lastMessageRole: string | null;
  unreadCount: number;
  lastCall?: { at: string; outcome: string; case: string | null } | null;
};

type CallRow = {
  id: string; at: string; phone: string; outcome: string; direction: string; durationSec: number;
  customerId: string | null; customerName: string | null; isNew: boolean; case: string | null; reason: string | null;
  conversationId: string | null; followUp: "none" | "replied" | "booked" | "called_back"; followUpText: string | null;
  upcoming: { date: string; startTime: string } | null;
};

type ChatMessage = {
  id: string;
  role: "user" | "assistant" | "tool" | "system";
  source: "agent" | "admin" | "system";
  content: string;
  createdAt: string;
  mediaUrl?: string | null;
  mediaType?: string | null;   // image | audio | video | document | sticker
  mediaMime?: string | null;
  mediaName?: string | null;
};

type ChatDetail = {
  id: string;
  phone: string;
  customerName: string | null;
  customerId: string | null;
  status: string;
  escalated: boolean;
  /** The agent never answers this customer (not the 24h mute). */
  agentOff?: boolean;
  blocked?: boolean;
  staffBlocks?: string[];
  escalatedAt: string | null;
  lastMessageAt: string | null;
  /** Official WhatsApp only: until when the customer's free 24h window is open (null = closed). */
  window?: { openUntil: string | null } | null;
  messages: ChatMessage[];
};

/** Official WhatsApp openers (templates in src/lib/messaging/meta-templates.ts). */
const OPENERS = [
  { name: "chator_open_hey", label: "מה קורה?" },
  { name: "chator_open_hi", label: "יש לי משהו בשבילך" },
  { name: "chator_open_appt", label: "לגבי התור שלך" },
  { name: "chator_open_back", label: "מזמן לא ראינו אותך" },
] as const;
const OPENER_ERROR: Record<string, string> = {
  no_upcoming_appointment: "אין ללקוח תור קרוב",
  window_closed: "החלון סגור. שלחו פתיח",
};

// Chat-list timestamp, WhatsApp-style: the time today, "אתמול" yesterday, the
// weekday within the last week, and a date for anything older — so a row shows
// WHEN the last message was, not "X hours ago".
function timeAgo(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const now = new Date();
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOf(now) - startOf(d)) / 86400000);
  if (diffDays <= 0) return d.toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" });
  if (diffDays === 1) return "אתמול";
  if (diffDays < 7)  return d.toLocaleDateString("he-IL", { weekday: "long" });
  return d.toLocaleDateString("he-IL", { day: "numeric", month: "short" });
}

function timeOnly(iso: string): string {
  return new Date(iso).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" });
}

function dateKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

// WhatsApp-style date separator: היום / אתמול / weekday (within the last week) /
// full date for anything older — so the owner always knows WHEN a message was.
function dateSeparator(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOf(now) - startOf(d)) / 86400000);
  if (diffDays === 0) return "היום";
  if (diffDays === 1) return "אתמול";
  if (diffDays > 1 && diffDays < 7) return d.toLocaleDateString("he-IL", { weekday: "long" });
  return d.toLocaleDateString("he-IL", { day: "numeric", month: "long", year: "numeric" });
}

export default function ChatsPage() {
  const v = useVocab();
  const [chats, setChats] = useState<ChatListItem[]>([]);
  const [selId, setSelId] = useState<string | null>(null);
  const router = useRouter();
  const [pendingPhone, setPendingPhone] = useState<string | null>(null);
  const [pendingName, setPendingName] = useState<string | null>(null);
  // A deep-linked customer who has no conversation yet: shown as an empty
  // composer, but nothing is written to the database until a message is
  // actually sent (see the "open" deep-link effect below).
  const [virtualThread, setVirtualThread] = useState<{ phone: string; customerName: string | null } | null>(null);
  const [detail, setDetail] = useState<ChatDetail | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [search, setSearch] = useState("");
  // 📞 calls tab (option B in specs/call-automation.md): the day's calls to the shop number.
  const [tab, setTab] = useState<"chats" | "calls">("chats");
  const [callsDate, setCallsDate] = useState<string>(() => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); });
  const [calls, setCalls] = useState<CallRow[] | null>(null);
  useEffect(() => {
    if (tab !== "calls") return;
    let alive = true; setCalls(null);
    const load = () => fetch(`/api/admin/calls?date=${callsDate}`).then(r => (r.ok ? r.json() : [])).then(d => { if (alive) setCalls(Array.isArray(d) ? d : []); }).catch(() => { if (alive) setCalls([]); });
    load();
    const id = setInterval(load, 30_000);
    return () => { alive = false; clearInterval(id); };
  }, [tab, callsDate]);
  const shiftCallsDate = (n: number) => setCallsDate(d => { const x = new Date(d + "T12:00:00"); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); });
  const [loadingList, setLoadingList] = useState(true);
  const [error, setError] = useState("");
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // ── List polling ────────────────────────────────────────────────────────────
  const fetchList = useCallback(() => {
    if (document.visibilityState !== "visible") return;
    fetch("/api/admin/chats")
      .then(r => r.ok ? r.json() : [])
      .then((d: ChatListItem[]) => { setChats(Array.isArray(d) ? d : []); setLoadingList(false); })
      .catch(() => setLoadingList(false));
  }, []);
  useEffect(() => {
    fetchList();
    const id = setInterval(fetchList, 10_000);
    document.addEventListener("visibilitychange", fetchList);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", fetchList); };
  }, [fetchList]);

  // Deep-link: /admin/chats?phone=<phone>&name=<name> opens that customer's
  // thread (used by the appointment card / customer card "open conversation
  // in system" button).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const p = params.get("phone");
    if (p) setPendingPhone(p);
    const n = params.get("name");
    if (n) setPendingName(n);
  }, []);
  // Look up (never create) the thread for the deep-linked phone. If one
  // already exists, open it. Otherwise show an empty composer for that
  // customer WITHOUT writing anything to the database — a conversation row
  // is only created once a message is actually sent, so merely opening a
  // customer's card never leaves a ghost empty thread in the inbox.
  useEffect(() => {
    if (!pendingPhone) return;
    let alive = true;
    fetch("/api/admin/chats/open", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: pendingPhone }),
    })
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (!alive) return;
        if (d?.id) { setVirtualThread(null); setSelId(d.id); fetchList(); }
        else { setSelId(null); setVirtualThread({ phone: pendingPhone, customerName: pendingName }); }
        setPendingPhone(null);
        setPendingName(null);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [pendingPhone, pendingName, fetchList]);

  // ── Detail polling ──────────────────────────────────────────────────────────
  const fetchDetail = useCallback((id: string) => {
    if (document.visibilityState !== "visible") return;
    fetch(`/api/admin/chats/${id}`)
      .then(r => r.ok ? r.json() : null)
      .then((d: ChatDetail | null) => { if (d) setDetail(d); })
      .catch(() => {});
  }, []);
  // "דווח על השיחה" (25.10.2026): which agent messages in this chat were already reported.
  const [reported, setReported] = useState<Record<string, string>>({});
  const [reportOpen, setReportOpen] = useState(false);
  const [headMenu, setHeadMenu] = useState(false);
  // "כבה" asks for how long: 24 hours, or for good.
  const [offPick, setOffPick] = useState(false);
  useEffect(() => setOffPick(false), [selId]);
  useEffect(() => {
    setReported({}); setReportOpen(false);
    if (!selId) return;
    fetch(`/api/admin/agent/feedback?conversationId=${encodeURIComponent(selId)}`)
      .then(r => (r.ok ? r.json() : null))
      .then((j: { reported?: { messageId: string; status: string }[] } | null) => { if (j?.reported) setReported(Object.fromEntries(j.reported.map(x => [x.messageId, x.status]))); })
      .catch(() => {});
  }, [selId]);
  useEffect(() => {
    if (!selId) { setDetail(null); return; }
    fetchDetail(selId);
    const id = setInterval(() => fetchDetail(selId), 10_000);
    const onVis = () => fetchDetail(selId);
    document.addEventListener("visibilitychange", onVis);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", onVis); };
  }, [selId, fetchDetail]);

  // Auto-scroll to bottom when new messages arrive
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [detail?.messages.length]);

  // Clear the composer whenever the selected thread changes, so a draft
  // typed for one customer never carries over and gets sent to another.
  useEffect(() => {
    setDraft("");
    setError("");
  }, [selId, virtualThread?.phone]);

  // ── Send message ────────────────────────────────────────────────────────────
  // A voice note recorded in the composer → /send-voice (OGG/Opus → WhatsApp voice message).
  const [voiceBusy, setVoiceBusy] = useState(false);
  async function sendVoice(blob: Blob, durationSec: number): Promise<boolean> {
    if (!selId || voiceBusy) return false;
    setVoiceBusy(true); setError("");
    try {
      const fd = new FormData();
      fd.append("file", blob, "voice.ogg");
      fd.append("duration", String(Math.round(durationSec)));
      const res = await fetch(`/api/admin/chats/${selId}/send-voice`, { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) { setError(data.error || "שגיאה בשליחת ההקלטה"); return false; }
      fetchDetail(selId); fetchList();
      return true;
    } catch { setError("שגיאה בשליחת ההקלטה"); return false; }
    finally { setVoiceBusy(false); }
  }
  const [voiceOpen, setVoiceOpen] = useState(false);   // recording / preview takes over the composer row

  async function sendOpener(name: string) {
    if (!selId || sending) return;
    setSending(true); setError("");
    try {
      const res = await fetch(`/api/admin/chats/${selId}/opener`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) setError(String(data.error || "").startsWith("template_not_approved") ? "הפתיח עוד לא אושר במטא" : OPENER_ERROR[data.error] || "שגיאה בשליחה");
      else { fetchDetail(selId); fetchList(); }
    } finally { setSending(false); }
  }

  async function send() {
    if ((!selId && !virtualThread) || !draft.trim() || sending) return;
    setSending(true);
    setError("");
    try {
      if (selId) {
        const res = await fetch(`/api/admin/chats/${selId}/send`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: draft.trim() }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) { setError(data.error || "שגיאה בשליחה"); }
        else {
          setDraft("");
          fetchDetail(selId);
          fetchList();
        }
      } else if (virtualThread) {
        // First message to a customer who never had a conversation — the
        // conversation row is created here, atomically with the message,
        // never just from opening the thread.
        const res = await fetch("/api/admin/chats/send-quick", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            phone: virtualThread.phone,
            customerName: virtualThread.customerName,
            message: draft.trim(),
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) { setError(data.error || "שגיאה בשליחה"); }
        else {
          setDraft("");
          setVirtualThread(null);
          setSelId(data.conversationId);
          fetchList();
        }
      }
    } catch {
      setError("שגיאת חיבור");
    }
    setSending(false);
  }

  // ── Mark a conversation as handled (drops the red "needs handling" alert
  // without replying). A newer customer message re-flags it automatically.
  async function markHandled(id: string) {
    // Optimistic: drop the red flag immediately so the button feels instant.
    setChats(prev => prev.map(c => c.id === id ? { ...c, needsHandling: false } : c));
    await fetch(`/api/admin/chats/${id}/mark-handled`, { method: "POST" }).catch(() => {});
    fetchList();
    if (selId === id) fetchDetail(id);
  }

  // ── "Remind me later" — hides the red alert until then ──────────────────────
  const [snoozeFor, setSnoozeFor] = useState<string | null>(null);
  async function snooze(id: string, hours: number) {
    setSnoozeFor(null);
    setChats(prev => prev.map(c => c.id === id ? { ...c, needsHandling: false, snoozedUntil: new Date(Date.now() + hours * 3_600_000).toISOString() } : c));
    await fetch(`/api/admin/chats/${id}/mark-handled`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ snoozeHours: hours }),
    }).catch(() => {});
    fetchList();
  }
  // Hours until tomorrow 09:00 / this evening 18:00 (Israel-local browser time).
  function hoursUntil(hour: number, tomorrow: boolean): number {
    const t = new Date(); if (tomorrow) t.setDate(t.getDate() + 1); t.setHours(hour, 0, 0, 0);
    return Math.max(0.25, (t.getTime() - Date.now()) / 3_600_000);
  }

  // ── Toggle agent for this conversation ──────────────────────────────────────
  async function toggleAgent(active: boolean, forever = false) {
    if (!selId) return;
    setOffPick(false);
    await fetch(`/api/admin/chats/${selId}/toggle-agent`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active, forever }),
    });
    fetchDetail(selId);
    fetchList();
  }

  // Either a real (server-fetched) conversation, or a virtual not-yet-created
  // one for a deep-linked customer with no history — same shape either way,
  // so the detail pane below doesn't need to special-case it.
  const activeThread: { id: string | null; phone: string; customerName: string | null; escalated: boolean; messages: ChatMessage[] } | null =
    detail ?? (virtualThread ? { id: null, phone: virtualThread.phone, customerName: virtualThread.customerName, escalated: false, messages: [] } : null);

  const filteredChats = chats.filter(c => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (c.customerName?.toLowerCase().includes(q) ?? false) || c.phone.includes(q);
  });

  // Two fixed inboxes:
  //   • Top — "טיפול אנושי": every conversation a human is responsible for
  //     (escalated OR agent off). WITHIN this inbox, conversations that still
  //     need handling (the CUSTOMER spoke last — you haven't replied) float to
  //     the very top in red; ones you've already replied to sink below with a
  //     calm "✓ טופל" tag and STAY here (the agent doesn't resume). A new
  //     customer message flips it back to "needs handling" and bumps it up.
  //   • Bottom — "מטופל ע״י הסוכן": the agent's own inbox, always calm.
  // "Handled" = you replied (last message is yours), NOT merely opening the
  // chat. After 24h with no activity the escalation expires server-side and the
  // conversation moves down into the agent inbox on its own.
  const humanChats = filteredChats
    .filter(c => c.needsHuman)
    .sort((a, b) => Number(b.needsHandling) - Number(a.needsHandling));
  const agentChats = filteredChats.filter(c => !c.needsHuman);

  const renderRow = (c: ChatListItem) => {
    const needsHandling = c.needsHandling;
    // In the human inbox but you already replied → handled. Calm, not red.
    const handled = !needsHandling && c.needsHuman;
    return (
      <div
        key={c.id}
        role="button"
        tabIndex={0}
        onClick={() => { setVirtualThread(null); setSelId(c.id); }}
        onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setVirtualThread(null); setSelId(c.id); } }}
        className={`w-full text-right px-4 py-3 border-b border-slate-100 transition cursor-pointer ${
          selId === c.id
            ? "bg-teal-50"
            : needsHandling
              ? "bg-red-50 hover:bg-red-100 border-r-4 border-r-red-500"
              : "hover:bg-slate-50"
        }`}
      >
        {c.lastCall && (
          <p className={`text-[10px] font-semibold mb-0.5 ${c.lastCall.outcome === "missed" ? "text-red-600" : "text-emerald-700"}`}>
            {c.lastCall.outcome === "missed" ? "התקשר ולא נענה" : "התקשר ונענה"} {timeOnly(c.lastCall.at)}
            {c.lastCall.case && c.lastCall.case !== "none" && <span className="text-slate-400 font-normal"> · נשלחה הודעה</span>}
          </p>
        )}
        <div className="flex items-center justify-between gap-2 mb-1">
          <span className={`text-sm truncate flex items-center gap-1.5 ${
            needsHandling ? "font-bold text-slate-900" : "font-semibold text-slate-800"
          }`}>
            {needsHandling && <span className="w-2 h-2 rounded-full bg-red-500 shrink-0" />}
            <span className="truncate">
              {c.blocked && <span className="text-red-500 ml-1" title="לקוח חסום"><Ban size={18} strokeWidth={1.75} aria-hidden /></span>}{c.customerName || c.phone}
              {!c.blocked && !!c.staffBlocks?.length && <span className="block text-[10px] font-normal text-amber-600 truncate">חסום מ{c.staffBlocks.join(", ")}</span>}
              {c.whatsappName && <span className="block text-[10px] font-normal text-slate-400 truncate">בוואטסאפ: {c.whatsappName}</span>}
            </span>
          </span>
          <div className="flex items-center gap-1 shrink-0">
            {needsHandling && (
              <>
                <div className="relative">
                  <button
                    onClick={e => { e.stopPropagation(); setSnoozeFor(snoozeFor === c.id ? null : c.id); }}
                    className="text-[10px] bg-slate-50 text-slate-600 border border-slate-200 px-1.5 py-0.5 rounded-full font-medium hover:bg-slate-100 transition"
                    title="הזכר לי מאוחר יותר"
                  >
                    <AlarmClock size={18} strokeWidth={1.75} aria-hidden />
                  </button>
                  {snoozeFor === c.id && (
                    <div className="absolute left-0 top-6 z-20 bg-white border border-slate-200 rounded-lg shadow-lg p-1 w-36" onClick={e => e.stopPropagation()}>
                      {([["בעוד שעה", 1], ["הערב 18:00", hoursUntil(18, false)], ["מחר 09:00", hoursUntil(9, true)]] as const).map(([label, h]) => (
                        <button key={label} onClick={() => snooze(c.id, h)} className="w-full text-right text-xs px-2 py-1.5 rounded hover:bg-slate-50">{label}</button>
                      ))}
                    </div>
                  )}
                </div>
                <button
                  onClick={e => { e.stopPropagation(); markHandled(c.id); }}
                  className="text-[10px] bg-emerald-50 text-emerald-700 border border-emerald-200 px-1.5 py-0.5 rounded-full font-medium hover:bg-emerald-100 transition"
                  title="סמן כטופל — מסיר את ההתראה האדומה בלי לענות"
                >
                  טופל
                </button>
              </>
            )}
            {!needsHandling && c.snoozedUntil && (
              <span className="text-[10px] text-slate-400" title="נודניק">{new Date(c.snoozedUntil).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" })}</span>
            )}
            {handled && (
              <span className="text-[10px] bg-slate-100 text-slate-500 px-1.5 py-0.5 rounded-full font-medium">
                טופל
              </span>
            )}
          </div>
        </div>
        <p className={`text-xs truncate ${needsHandling ? "text-slate-700 font-medium" : "text-slate-500"}`} dir="auto">
          {c.lastMessageRole === "assistant" && <span className="text-slate-400">→ </span>}
          {c.lastMessageSnippet || "—"}
        </p>
        <p className="text-[10px] text-slate-400 mt-1">{timeAgo(c.lastMessageAt)}</p>
      </div>
    );
  };

  return (
    <div className="flex h-full bg-slate-50">

      {/* ── List ── */}
      <aside className={`${selId ? "hidden md:flex" : "flex"} flex-col w-full md:w-80 bg-white border-l border-slate-200`}>
        <div className="px-4 py-3 border-b border-slate-200">
          <div className="flex bg-slate-100 rounded-xl p-1 gap-1 mb-2">
            <button onClick={() => setTab("chats")} className={`flex-1 rounded-lg py-1.5 text-sm font-semibold transition ${tab === "chats" ? "bg-white shadow-sm text-slate-900" : "text-slate-500"}`}>צ׳אטים</button>
            <button onClick={() => setTab("calls")} className={`flex-1 rounded-lg py-1.5 text-sm font-semibold transition ${tab === "calls" ? "bg-white shadow-sm text-slate-900" : "text-slate-500"}`}>שיחות</button>
          </div>
          {tab === "chats" && <input
            type="search"
            placeholder="חיפוש לפי שם או טלפון..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="w-full px-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-400"
          />}
          {tab === "calls" && (
            <div className="flex items-center justify-between">
              <button onClick={() => shiftCallsDate(1)} className="w-7 h-7 rounded-lg hover:bg-slate-100 text-slate-500">‹</button>
              <span className="text-sm font-semibold text-slate-800">{new Date(callsDate + "T12:00:00").toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "numeric" })}</span>
              <button onClick={() => shiftCallsDate(-1)} className="w-7 h-7 rounded-lg hover:bg-slate-100 text-slate-500">›</button>
            </div>
          )}
        </div>
        <div className="flex-1 overflow-y-auto">
          {tab === "calls" ? (
            <CallsList rows={calls} onOpenChat={(phone, name) => { setTab("chats"); setPendingName(name); setPendingPhone(phone); }} />
          ) : loadingList ? (
            <div className="p-6 text-center text-slate-400 text-sm">טוען...</div>
          ) : filteredChats.length === 0 ? (
            <div className="p-6 text-center text-slate-400">
              <p className="text-3xl mb-2"><Inbox size={18} strokeWidth={1.75} aria-hidden /></p>
              <p className="text-sm">{search ? "לא נמצאו תוצאות" : "אין שיחות"}</p>
            </div>
          ) : (
            <>
              {humanChats.length > 0 && (
                <div className="px-4 py-1.5 bg-red-100/60 text-red-700 text-[11px] font-bold sticky top-0 z-10">
                  טיפול אנושי ({humanChats.length})
                </div>
              )}
              {humanChats.map(renderRow)}
              {agentChats.length > 0 && (
                <div className="px-4 py-1.5 bg-slate-100 text-slate-500 text-[11px] font-bold sticky top-0 z-10">
                  מטופל ע״י הסוכן ({agentChats.length})
                </div>
              )}
              {agentChats.map(renderRow)}
            </>
          )}
        </div>
      </aside>

      {/* ── Detail ── */}
      <section className={`${selId || virtualThread ? "flex" : "hidden md:flex"} flex-col flex-1 min-w-0 bg-white`}>
        {!activeThread ? (
          <div className="flex-1 flex items-center justify-center text-slate-400 text-sm">
            בחר שיחה מהרשימה
          </div>
        ) : (
          <>
            {/* Header (25.10.2026, Yair: on a small phone the buttons hid the name, and
                "back" kept opening the customer card because it sat on the name): a big
                back button apart from the name, the name no longer a link, one icon to
                book, and the rest in ⋯. The agent's state is a thin strip under it. */}
            <div className="flex items-center gap-2 px-3 py-2 border-b border-slate-200 shrink-0 bg-white">
              <button type="button" onClick={() => { setSelId(null); setVirtualThread(null); }} aria-label="חזרה לצ'אטים"
                className="md:hidden w-11 h-11 me-1.5 shrink-0 rounded-full bg-slate-100 text-slate-900 inline-flex items-center justify-center">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6" /></svg>
              </button>
              <div className="flex-1 min-w-0">
                <p className="font-semibold text-slate-900 truncate text-[16px] leading-tight">{activeThread.customerName || activeThread.phone}</p>
                {activeThread.customerName && <p className="text-xs text-slate-500 text-right" dir="ltr">{activeThread.phone}</p>}
              </div>
              <button type="button" onClick={() => router.push(`/admin?book=${encodeURIComponent(activeThread.phone)}${activeThread.customerName ? `&name=${encodeURIComponent(activeThread.customerName)}` : ""}`)}
                aria-label="קבע תור" title="קבע תור ללקוח הזה. האישור יופיע גם כאן בשיחה"
                className="w-11 h-11 shrink-0 rounded-xl inline-flex items-center justify-center bg-teal-50 border border-teal-100 text-teal-700 hover:bg-teal-100 transition">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></svg>
              </button>
              <div className="relative shrink-0">
                <button type="button" onClick={() => setHeadMenu(o => !o)} aria-label="עוד פעולות" aria-expanded={headMenu}
                  className={`w-11 h-11 rounded-xl inline-flex items-center justify-center border transition ${headMenu ? "bg-slate-100 border-slate-200" : "bg-white border-slate-200 hover:bg-slate-50"} text-slate-700`}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></svg>
                </button>
                {headMenu && (
                  <>
                    <div className="fixed inset-0 z-20" onClick={() => setHeadMenu(false)} />
                    <div role="menu" className="absolute top-12 end-0 z-30 w-56 bg-white rounded-2xl border border-slate-200 shadow-lg p-1.5 flex flex-col">
                      {selId && (
                        <button type="button" role="menuitem" onClick={() => { setHeadMenu(false); setReportOpen(true); }} className="min-h-[44px] px-3 rounded-xl text-right text-[15px] text-slate-800 hover:bg-slate-50 inline-flex items-center gap-2.5">
                          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 21V4M5 4h11l-2 4 2 4H5" /></svg>
                          דווח על השיחה
                        </button>
                      )}
                      <button type="button" role="menuitem" onClick={() => { setHeadMenu(false); router.push(`/admin/customers?customer=${encodeURIComponent(activeThread.phone)}`); }} className="min-h-[44px] px-3 rounded-xl text-right text-[15px] text-slate-800 hover:bg-slate-50 inline-flex items-center gap-2.5">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" /></svg>
                        כרטיס הלקוח
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
            {detail?.blocked ? (
              <div className="shrink-0 px-4 py-1.5 text-[13px] font-semibold bg-red-50 text-red-700">לקוח חסום: הסוכן לא עונה לו</div>
            ) : activeThread.id ? (
              <div className={`shrink-0 flex items-center justify-between gap-2 px-4 py-1.5 text-[13px] font-semibold ${activeThread.escalated ? "bg-amber-50 text-amber-800" : "bg-emerald-50 text-emerald-700"}`}>
                <span className="min-w-0 truncate">{offPick ? "לכבות את הסוכן ללקוח הזה?" : detail?.agentOff ? "הסוכן לא עונה ללקוח הזה, לתמיד" : activeThread.escalated ? "הסוכן כבוי בשיחה הזו" : "הסוכן עונה בשיחה הזו"}{!offPick && !!detail?.staffBlocks?.length && ` · חסום מ${detail.staffBlocks.join(", ")}`}</span>
                <span className="shrink-0 flex items-center gap-3">
                  {offPick ? (
                    <>
                      <button type="button" onClick={() => toggleAgent(false)} className="underline min-h-[32px]">24 שעות</button>
                      <button type="button" onClick={() => toggleAgent(false, true)} className="underline min-h-[32px]">לתמיד</button>
                      <button type="button" onClick={() => setOffPick(false)} className="underline min-h-[32px] font-normal">ביטול</button>
                    </>
                  ) : activeThread.escalated ? (
                    <>
                      {!detail?.agentOff && <button type="button" onClick={() => toggleAgent(false, true)} className="underline min-h-[32px]">כבה לתמיד</button>}
                      <button type="button" onClick={() => toggleAgent(true)} className="underline min-h-[32px]">הפעל</button>
                    </>
                  ) : (
                    <button type="button" onClick={() => setOffPick(true)} className="underline min-h-[32px]">כבה</button>
                  )}
                </span>
              </div>
            ) : null}

            {/* Messages */}
            <div className="flex-1 overflow-y-auto p-4 space-y-2 bg-slate-50">
              {activeThread.messages.length === 0 ? (
                <p className="text-center text-slate-400 text-sm py-12">אין הודעות</p>
              ) : (
                activeThread.messages.map((m, i) => {
                  const prev = i > 0 ? activeThread.messages[i - 1] : null;
                  const showDate = !prev || dateKey(prev.createdAt) !== dateKey(m.createdAt);
                  return (
                    <Fragment key={m.id}>
                      {showDate && (
                        <div className="flex justify-center my-2">
                          <span className="text-[11px] text-slate-500 bg-slate-200/80 rounded-full px-3 py-0.5">
                            {dateSeparator(m.createdAt)}
                          </span>
                        </div>
                      )}
                  {m.role === "system" ? (
                    <div className="flex justify-center my-1">
                      <span className="text-[11px] text-slate-600 bg-slate-200/80 rounded-full px-3 py-1 text-center">{m.content}</span>
                    </div>
                  ) : (
                  <div className={`flex ${m.role === "user" ? "justify-start" : "justify-end"}`}>
                    <div className={`max-w-[75%] rounded-2xl px-3.5 py-2 shadow-sm ${
                      m.role === "user"
                        ? "bg-white border border-slate-200 text-slate-800"
                        : m.source === "admin"
                          ? "bg-teal-600 text-white"
                          : "bg-emerald-100 text-emerald-900 border border-emerald-200"
                    }`}>
                      {m.role === "assistant" && (
                        <p className={`text-[10px] mb-0.5 ${m.source === "admin" ? "text-white/70" : "text-emerald-700"}`}>
                          {m.source === "admin" ? "אתה" : "סוכן"}
                        </p>
                      )}
                      {m.mediaUrl && m.mediaType === "image" && (
                        <a href={m.mediaUrl} target="_blank" rel="noreferrer"><img src={m.mediaUrl} alt="" className="rounded-xl max-w-[240px] max-h-[320px] object-cover mb-1" /></a>
                      )}
                      {m.mediaUrl && m.mediaType === "sticker" && <img src={m.mediaUrl} alt="" className="w-28 h-28 object-contain mb-1" />}
                      {m.mediaUrl && m.mediaType === "audio" && <VoiceBubble src={m.mediaUrl} mine={m.role === "assistant"} />}
                      {m.mediaUrl && m.mediaType === "video" && <video src={m.mediaUrl} controls playsInline className="rounded-xl max-w-[240px] mb-1" />}
                      {m.mediaUrl && m.mediaType === "document" && (
                        <a href={m.mediaUrl} target="_blank" rel="noreferrer" className="flex items-center gap-2 text-sm underline mb-1">{m.mediaName || "קובץ"}</a>
                      )}
                      {(!m.mediaUrl || !MEDIA_LABEL.test(m.content)) && <p className="text-sm whitespace-pre-wrap break-words">{m.content}</p>}
                      <div className="flex items-center justify-between gap-3 mt-1">
                        {/* Marked in a report on this chat (25.10.2026). */}
                        {m.role === "assistant" && reported[m.id] ? <span className="text-[10px] text-emerald-700">{reported[m.id] === "applied" ? "דיווחת · תוקן" : "דיווחת"}</span> : <span />}
                        <p className={`text-[10px] ${
                          m.role === "user" ? "text-slate-400"
                          : m.source === "admin" ? "text-white/60"
                          : "text-emerald-600"
                        }`} dir="ltr">
                          {timeOnly(m.createdAt)}
                        </p>
                      </div>
                    </div>
                  </div>
                  )}
                    </Fragment>
                  );
                })
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* Composer */}
            <div className="border-t border-slate-200 p-3 shrink-0 bg-white safe-bottom">
              {error && <p className="text-xs text-red-500 mb-2">{error}</p>}
              {detail?.window && (detail.window.openUntil ? (
                <p className="text-[11px] text-emerald-700 mb-1.5">החלון פתוח עוד {Math.max(1, Math.round((new Date(detail.window.openUntil).getTime() - Date.now()) / 3_600_000))} שעות: אפשר לכתוב חופשי</p>
              ) : (
                <div className="mb-2 space-y-2">
                  <p className="text-xs text-slate-600">הלקוח לא כתב ב־24 השעות האחרונות. שלחו פתיח, וכשהוא עונה אפשר לכתוב חופשי.</p>
                  <div className="flex flex-wrap gap-2">
                    {OPENERS.map(o => (
                      <button key={o.name} onClick={() => sendOpener(o.name)} disabled={sending}
                        className="border border-teal-600 text-teal-700 hover:bg-teal-50 disabled:opacity-40 rounded-full px-3 py-1.5 text-xs font-semibold transition">
                        {o.label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              {!(detail?.window && !detail.window.openUntil) && <div className="flex gap-2 items-end">
                {!voiceOpen && (
                  <textarea
                    value={draft}
                    onChange={e => setDraft(e.target.value)}
                    placeholder="כתוב הודעה..."
                    rows={2}
                    className="flex-1 resize-none border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-400"
                  />
                )}
                {draft.trim() || !selId ? (
                  <button
                    onClick={send}
                    disabled={!draft.trim() || sending}
                    className="bg-teal-600 hover:bg-teal-700 disabled:opacity-40 text-white font-semibold px-4 py-2 rounded-xl text-sm transition shrink-0"
                  >
                    {sending ? "..." : "שלח"}
                  </button>
                ) : (
                  <VoiceComposer onSend={sendVoice} onOpenChange={setVoiceOpen} busy={voiceBusy} />
                )}
              </div>}
              <p className="text-[10px] text-slate-400 mt-1.5 text-center">
                {detail?.agentOff
                  ? "הסוכן כבוי ללקוח הזה לתמיד, עד שתפעיל אותו בפס למעלה"
                  : activeThread.escalated
                  ? "הסוכן כבוי לשיחה זו (24 שעות מההודעה האחרונה שלך)"
                  : "שליחה ידנית תכבה את הסוכן ל-24 שעות"
                }
              </p>
            </div>
          </>
        )}
      </section>
      {reportOpen && selId && activeThread && (
        <ReportSheet conversationId={selId} messages={activeThread.messages} reported={reported} onClose={() => setReportOpen(false)}
          onSent={ids => setReported(r => ({ ...r, ...Object.fromEntries(ids.map(id => [id, "new"])) }))} />
      )}
    </div>
  );
}


// ── 📞 Calls tab — the day's calls to the shop number, newest first ──────────
function CallsList({ rows, onOpenChat }: { rows: CallRow[] | null; onOpenChat: (phone: string, name: string | null) => void }) {
  if (rows === null) return <div className="p-6 text-center text-slate-400 text-sm">טוען...</div>;
  const incoming = rows.filter(r => r.direction === "in");
  const missed = incoming.filter(r => r.outcome === "missed").length;
  const booked = incoming.filter(r => r.followUp === "booked").length;
  const fmtPhone = (p: string) => p.startsWith("972") ? "0" + p.slice(3).replace(/(\d{2})(\d{3})(\d{4})/, "$1-$2-$3") : p;
  return (
    <div>
      <div className="grid grid-cols-3 gap-2 px-4 py-3 border-b border-slate-100">
        <div className="bg-slate-50 rounded-xl py-2 text-center"><p className="text-lg font-extrabold text-slate-800 leading-none">{incoming.length}</p><p className="text-[10px] text-slate-500 mt-1">שיחות</p></div>
        <div className="bg-red-50 rounded-xl py-2 text-center"><p className="text-lg font-extrabold text-red-600 leading-none">{missed}</p><p className="text-[10px] text-red-600 mt-1">לא נענו</p></div>
        <div className="bg-teal-50 rounded-xl py-2 text-center"><p className="text-lg font-extrabold text-teal-700 leading-none">{booked}</p><p className="text-[10px] text-teal-700 mt-1">קבעו</p></div>
      </div>
      {incoming.length === 0 ? (
        <div className="p-6 text-center text-slate-400"><p className="text-3xl mb-2"><Phone size={18} strokeWidth={1.75} aria-hidden /></p><p className="text-sm">אין שיחות ביום הזה</p></div>
      ) : incoming.map(r => {
        const missedCall = r.outcome === "missed";
        const sentMsg = !!r.case && r.case !== "none";
        const reasonLabel: Record<string, string> = { sent_24h: "כבר נשלחה ב-24 השעות האחרונות", known_answered: "בלי הודעה", off: "האוטומציה כבויה", blocked: "חסום", opted_out: "ביקש להסיר", shabbat: "שבת", staff_number: "מספר של הצוות" };
        const after = r.followUp === "booked" ? <span className="text-teal-700 font-semibold">{r.followUpText}</span>
          : r.followUp === "replied" ? <span className="text-teal-700 font-semibold">ענה: <span className="font-normal text-slate-600">"{r.followUpText}"</span></span>
          : r.followUp === "called_back" ? <span className="text-teal-700 font-semibold">{r.followUpText}</span>
          : sentMsg ? <span className="text-amber-600 font-semibold">עדיין לא ענה</span>
          : <span className="text-slate-400">{reasonLabel[r.reason ?? ""] ?? (r.reason?.startsWith("case_") ? "סוג ההודעה כבוי" : r.reason?.startsWith("send_failed") ? "השליחה נכשלה" : "בלי הודעה")}</span>;
        return (
          <div key={r.id} className="px-4 py-3 border-b border-slate-100">
            <div className="flex items-start gap-2">
              <span className="text-[11px] text-slate-400 w-10 shrink-0 pt-0.5" dir="ltr">{timeOnly(r.at)}</span>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-sm font-bold text-slate-900 truncate" dir={r.customerName ? "auto" : "ltr"}>{r.customerName || fmtPhone(r.phone)}</span>
                  <span className={`text-[10px] font-bold px-1.5 py-px rounded-full ${missedCall ? "bg-red-50 text-red-600" : "bg-emerald-50 text-emerald-700"}`}>{missedCall ? "לא נענה" : "נענה"}</span>
                  {r.isNew
                    ? <span className="text-[10px] font-bold px-1.5 py-px rounded-full bg-amber-50 text-amber-600">חדש</span>
                    : r.upcoming
                      ? <span className="text-[10px] font-bold px-1.5 py-px rounded-full bg-slate-100 text-slate-500">תור {r.upcoming.date.slice(8, 10)}.{r.upcoming.date.slice(5, 7)} {r.upcoming.startTime}</span>
                      : <span className="text-[10px] font-bold px-1.5 py-px rounded-full bg-slate-100 text-slate-500">קיים</span>}
                </div>
                <p className="text-[11px] mt-0.5 truncate">{sentMsg && <span className="text-slate-400">נשלחה הודעה · </span>}{after}</p>
                <div className="flex gap-1.5 mt-1.5">
                  {(r.isNew || !r.upcoming) && (
                    <a href={`/admin?book=${encodeURIComponent(r.phone)}${r.customerName ? `&name=${encodeURIComponent(r.customerName)}` : ""}`}
                      className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-teal-600 text-white hover:bg-teal-700">קבע תור</a>
                  )}
                  <button onClick={() => onOpenChat(r.phone, r.customerName)} className="text-[11px] font-semibold px-2.5 py-1 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50">פתח צ׳אט</button>
                  <a href={`tel:+${r.phone}`} className="text-[11px] font-semibold px-2.5 py-1 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50">התקשר</a>
                </div>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// Placeholder text the webhook stores for media without a caption — hidden when the media itself renders.
const MEDIA_LABEL = /^(📷 תמונה|🎥 סרטון|🎤 הודעה קולית|📎 קובץ|😀 סטיקר)$/;
