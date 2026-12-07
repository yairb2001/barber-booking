"use client";

/**
 * "אישור בוואטסאפ": the customer sends us the code (src/lib/wa-verify.ts).
 * The ready message is prepared while the form is filled, so the button is a
 * real link (a tap opens WhatsApp even on iPhone). On a computer a QR of the
 * same link shows too. The page polls and calls onDone once the message arrived.
 */
import { useEffect, useRef, useState } from "react";
import { apiWithSlug } from "@/lib/public-nav";

export type WaVerified = {
  status: "verified" | "booked";
  token: string;
  phone: string;
  customerName: string | null;
  result: Record<string, unknown> | null;
};
type Started = { id: string; nonce: string; link: string; qrSvg: string };

/** What the message is bound to: a new code only when these change (not on every note keystroke). */
const coreOf = (d?: Record<string, unknown>) => d && { staffId: d.staffId, serviceId: d.serviceId, date: d.date, startTime: d.startTime };

/** On a phone, open the WhatsApp app itself instead of the wa.me web page. */
function appLink(link: string) {
  const m = link.match(/^https:\/\/wa\.me\/(\d+)\?text=(.*)$/);
  return m ? `whatsapp://send?phone=${m[1]}&text=${m[2]}` : link;
}

export function WaVerify({ slug, businessId, purpose, name, draft, ready, label = "אישור בוואטסאפ", onDone, onOpen }: {
  slug: string | null;
  businessId?: string;
  purpose: "book" | "login";
  name?: string;
  /** The booking request; its slot fields bind the code, the rest is sent on the tap. */
  draft?: Record<string, unknown>;
  /** The form is complete: prepare the message. */
  ready: boolean;
  label?: string;
  onDone: (v: WaVerified) => void;
  /** The customer tapped through to WhatsApp. */
  onOpen?: () => void;
}) {
  const [started, setStarted] = useState<Started | null>(null);
  const [waiting, setWaiting] = useState(false); // tapped: polling for the message
  const [error, setError] = useState("");
  const [callPhone, setCallPhone] = useState(""); // the business line is down: call instead
  const [desktop, setDesktop] = useState(false);
  const [round, setRound] = useState(0); // a new message after the old one expired
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const prevRef = useRef<Started | null>(null); // the message a new one replaces
  const key = ready ? JSON.stringify({ purpose, name: name?.trim(), core: coreOf(draft), businessId }) : "";

  useEffect(() => { setDesktop(window.matchMedia("(hover: hover) and (pointer: fine)").matches); }, []);

  // (Re)prepare the message whenever what it is bound to changes.
  useEffect(() => {
    setStarted(null); setWaiting(false);
    if (!key) return;
    let live = true;
    const t = setTimeout(async () => {
      const prev = prevRef.current;
      const res = await fetch(apiWithSlug("/api/otp/wa/start", slug), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ purpose, name, draft: draftRef.current, businessId, replaces: prev && { id: prev.id, nonce: prev.nonce } }),
      }).catch(() => null);
      const d = await res?.json().catch(() => null);
      if (!live) return;
      if (res?.ok && d?.link) { prevRef.current = d; setCallPhone(""); setStarted(d); }
      else if (d?.callPhone) setCallPhone(d.callPhone);
      else setError(d?.error || "משהו השתבש, רענן את הדף ונסה שוב");
    }, 600);
    return () => { live = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, slug, round]);

  // Poll after the tap (or all along on a computer, where the QR may be scanned
  // without a tap); right away when the customer comes back from WhatsApp.
  const polling = waiting || desktop;
  useEffect(() => {
    if (!polling || !started) return;
    let stop = false;
    let busy = false; // the timer and the return-to-tab check must not both finish it
    const poll = async () => {
      if (stop || busy || document.visibilityState !== "visible") return;
      busy = true;
      const r = await fetch(apiWithSlug(`/api/otp/wa/status?id=${started.id}&nonce=${started.nonce}`, slug), { cache: "no-store" }).catch(() => null);
      const d = await r?.json().catch(() => null);
      busy = false;
      if (stop || !d) return;
      if (d.status === "verified" || d.status === "booked") { stop = true; setWaiting(false); doneRef.current(d); }
      // Expired (15 min): prepare a fresh message; say so only if he had tapped.
      else if (d.status === "expired") { stop = true; if (waiting) setError("עבר יותר מדי זמן. לחץ שוב כדי לשלוח הודעה חדשה."); setRound(r => r + 1); }
    };
    const iv = setInterval(poll, 2500);
    document.addEventListener("visibilitychange", poll);
    void poll();
    return () => { stop = true; clearInterval(iv); document.removeEventListener("visibilitychange", poll); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [polling, started, slug]);

  // The note sits under the button, so it may be typed after the tap: keep the
  // prepared message's draft in sync until the customer's message arrives.
  const draftJson = JSON.stringify(draft ?? null);
  useEffect(() => {
    if (purpose !== "book" || !started) return;
    const t = setTimeout(() => pushDraft(false), 800);
    return () => clearTimeout(t);
  }, [draftJson, started]); // eslint-disable-line react-hooks/exhaustive-deps

  function pushDraft(keepalive: boolean) {
    if (!started) return;
    void fetch(apiWithSlug("/api/otp/wa/start", slug), {
      method: "POST", headers: { "Content-Type": "application/json" }, keepalive,
      body: JSON.stringify({ update: { id: started.id, nonce: started.nonce }, draft: draftRef.current }),
    }).catch(() => {});
  }

  function onTap(e: React.MouseEvent) {
    if (!started) { e.preventDefault(); return; }
    setError(""); setWaiting(true); onOpen?.();
    // The final note / referral onto the prepared message (the link opens meanwhile).
    if (purpose === "book") pushDraft(true);
  }

  const disabled = !started;
  if (callPhone) return (
    <div className="space-y-2">
      <p className="text-[13px] text-center" style={{ color: "var(--text-muted, #6b7280)" }}>הוואטסאפ שלנו לא זמין כרגע. מתקשרים ונקבע יחד.</p>
      <a href={`tel:${callPhone}`}
        className="flex items-center justify-center gap-2 w-full py-3.5 rounded-2xl font-bold text-white text-[15px] active:scale-[0.98] transition-transform"
        style={{ background: "var(--brand, #0a1633)" }}>
        התקשרו לקביעת תור
      </a>
    </div>
  );
  return (
    <div className="space-y-2">
      {error && <p className="text-[12px] text-center" style={{ color: "#dc2626" }}>{error}</p>}
      <a
        href={(started && (desktop ? started.link : appLink(started.link))) || undefined}
        target={desktop ? "_blank" : undefined}
        rel="noopener noreferrer"
        aria-disabled={disabled}
        onClick={onTap}
        className="flex items-center justify-center gap-2 w-full py-3.5 rounded-2xl font-bold text-white text-[15px] active:scale-[0.98] transition-transform"
        style={{ background: "#1fa855", opacity: disabled ? 0.5 : 1 }}>
        {ready && !started && !error ? "מכין הודעה…" : label}
      </a>
      <p className="text-[12px] text-center" style={{ color: "var(--text-muted, #6b7280)" }}>
        {waiting ? "מחכים להודעה שלך בוואטסאפ… המסך יתעדכן לבד." : purpose === "book" ? "לוחצים לשליחה והתור מאושר" : "ייפתח וואטסאפ עם הודעה מוכנה. רק לוחצים שליחה."}
      </p>
      {desktop && started && (
        <div className="flex flex-col items-center gap-1 pt-2">
          <div className="w-52 h-52 bg-white p-1 rounded-xl" aria-label="קוד QR לוואטסאפ" dangerouslySetInnerHTML={{ __html: started.qrSvg }} />
          <p className="text-[12px]" style={{ color: "var(--text-muted, #6b7280)" }}>מהמחשב? סרוק עם הטלפון ושלח</p>
        </div>
      )}
    </div>
  );
}
