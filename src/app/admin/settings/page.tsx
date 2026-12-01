"use client";
import { BUILD_LABEL } from "@/lib/build-id";

import Link from "next/link";
import { useEffect, useState } from "react";
import PlanSummary from "./PlanSummary";
import { useVocab } from "@/components/VocabProvider";
import type { Vocab } from "@/lib/vocab";
import { BarChart3, Bell, Bot, Building2, CalendarDays, ChevronLeft, Clock, DoorOpen, FileText, Gift, LayoutTemplate, Lightbulb, Link2, UserPlus, Megaphone, MessageCircle, Scissors, ShieldCheck, Tag, UserCog, Users, Workflow, type LucideIcon } from "lucide-react";

type Card = { href: string; icon: LucideIcon; title: string; desc: string };
type Group = { label: string; cards: Card[] };

// Four groups, rendered as four open panels — the categories are visible as
// containers, but every setting is still one click away (no drill-down level).
// A function of the vocabulary so a nail studio reads "מניקוריסטיות", not "ספרים".
const groupsFor = (v: Vocab, referralOn: boolean): Group[] => [
  // The AI agent moved here from the side menu (Yair, 1.12.2026), first because it is the most used.
  {
    label: "סוכן AI",
    cards: [
      { href: "/admin/agent", icon: Bot, title: "הסוכן בוואטסאפ", desc: "איך הוא עונה, מה הוא יודע, כללים ובדיקה" },
      { href: "/admin/settings/automations", icon: Workflow, title: "אוטומציות", desc: "החזרת לקוחות וקידום אחרי ביקור" },
    ],
  },
  {
    label: "זהות העסק",
    cards: [
      { href: "/admin/settings/storefront", icon: LayoutTemplate, title: "עיצוב דף הבית", desc: "סטוריז, מוצרים, עדכונים, גלריה ובועת וואטסאפ" },
      { href: "/admin/settings/business", icon: Building2, title: "פרטי עסק", desc: "שם, פרטי קשר, תמונות וערכת עיצוב" },
      { href: "/admin/settings/social", icon: Link2, title: "רשתות חברתיות", desc: "וואטסאפ, אינסטגרם, פייסבוק, ווייז" },
      { href: "/admin/settings/access", icon: ShieldCheck, title: "גישה ואבטחה", desc: "טלפון כניסה למנהל, החלפת סיסמה" },
      { href: "/admin/settings/notifications", icon: Bell, title: "התראות", desc: "מי מקבל התראה, ועל אילו אירועים" },
      { href: "/admin/settings/reports", icon: BarChart3, title: "דוחות", desc: "סיכום יומי, שבועי וחודשי — אליך ולצוות" },
    ],
  },
  {
    label: "יומן וצוות",
    cards: [
      { href: "/admin/settings/calendar", icon: CalendarDays, title: "יומן ותורים", desc: "טווח הזמנה, זמן מראש, שעות תצוגה ומדיניות ביטולים" },
      { href: "/admin/settings/notices", icon: Megaphone, title: "הודעה חשובה ללקוחות", desc: `פופ-אפ בקביעת תור: הודעה כללית והודעה לכל ${v.staff}` },
      { href: "/admin/settings/hours", icon: Clock, title: "שעות עבודה", desc: `לוח שעות והפסקות לכל ${v.staff}` },
      { href: "/admin/settings/permissions", icon: UserCog, title: `הרשאות ${v.staffPlural}`, desc: `מה ${v.staffPlural} ${v.staffFem ? "יכולות" : "יכולים"} לראות ולעשות` },
      { href: "/admin/staff", icon: Scissors, title: v.staffPlural, desc: "ניהול צוות, גישה ופרופילים" },
      { href: "/admin/services", icon: Tag, title: "שירותים", desc: "קטלוג השירותים — שם, מחיר, משך" },
      ...(v.type !== "barber_men" ? [{ href: "/admin/settings/rooms", icon: DoorOpen, title: "חדרים", desc: "באיזה חדר נעשה כל טיפול (פנימי)" }] : []),
      ...(v.type !== "barber_men" ? [{ href: "/admin/settings/classes", icon: Users, title: "שיעורים קבוצתיים", desc: "שיעורים עם מקומות ומערכת שעות" }] : []),
    ],
  },
  {
    label: "תקשורת עם לקוחות",
    cards: [
      { href: "/admin/settings/whatsapp", icon: MessageCircle, title: "וואטסאפ", desc: "חיבור, הודעת פתיחה, שיחות ובדיקה" },
      { href: "/admin/templates", icon: FileText, title: "תבניות הודעות", desc: "כל נוסחי ההודעות ללקוחות" },
    ],
  },
  {
    label: "שיווק",
    cards: [
      ...(referralOn ? [{ href: "/admin/referrals", icon: UserPlus, title: "חבר מביא חבר", desc: "מי הביא את מי, ומי זכה במתנה" }] : []),
      { href: "/admin/settings/marketing", icon: Gift, title: "שיווק והפניות", desc: "הגדרות חבר מביא חבר, מקורות הגעה, פיקסל פייסבוק" },
    ],
  },
  // Out of the side menu (Yair, 1.12.2026), still here so every business can write to Chator.
  {
    label: "צ'אטור",
    cards: [
      { href: "/admin/requests", icon: Lightbulb, title: "בקשות ושיפורים", desc: "מה חסר לך או מה היית רוצה לשנות" },
    ],
  },
];

export default function SettingsHubPage() {
  const v = useVocab();
  // The referral card shows only while the program is on (as the side-menu item did).
  const [referralOn, setReferralOn] = useState(false);
  useEffect(() => {
    fetch("/api/admin/me").then(r => (r.ok ? r.json() : null)).then(me => setReferralOn(!!me?.referralProgramEnabled)).catch(() => {});
  }, []);
  const GROUPS = groupsFor(v, referralOn);
  return (
    <div className="p-6 sm:p-8 overflow-auto h-full">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-neutral-900">הגדרות</h1>
        <p className="text-neutral-500 text-sm mt-1">כל ההגדרות של המערכת, מסודרות לפי נושא</p>
      </div>

      <PlanSummary />

      {/* Each group is a labeled white list of rows (the Kito line, 1.12.2026): icon, title, one line, chevron. */}
      <div className="max-w-3xl space-y-6">
        {GROUPS.map(group => (
          <section key={group.label}>
            <h2 className="text-[13px] font-semibold text-neutral-500 px-1 mb-2">{group.label}</h2>
            <div className="grid sm:grid-cols-2 gap-px bg-neutral-100 rounded-2xl overflow-hidden shadow-[0_1px_2px_rgba(10,22,51,.06),0_6px_20px_rgba(10,22,51,.06)]">
              {group.cards.map(c => (
                <Link key={c.href} href={c.href}
                  className="flex items-center gap-3 bg-white px-4 py-3.5 min-h-[64px] hover:bg-neutral-50 transition group">
                  <span className="w-9 h-9 rounded-xl bg-teal-50 text-teal-700 flex items-center justify-center shrink-0"><c.icon size={18} strokeWidth={1.75} aria-hidden /></span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[15px] font-semibold text-neutral-900">{c.title}</p>
                    <p className="text-[13px] text-neutral-500 mt-0.5 leading-snug">{c.desc}</p>
                  </div>
                  <ChevronLeft size={18} className="text-neutral-300 group-hover:text-neutral-500 transition shrink-0" aria-hidden />
                </Link>
              ))}
            </div>
          </section>
        ))}
        {/* Which build this device is running — the first question when
            "something looks old" after a deploy. */}
        <p className="text-[11px] text-neutral-400 text-center pt-2" dir="ltr">Chator · build {BUILD_LABEL}</p>
      </div>
    </div>
  );
}
