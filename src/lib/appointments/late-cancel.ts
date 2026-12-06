/**
 * A customer asks to cancel inside the policy window (Yair 6.12.2026): he is
 * told it can't be done in the chat, his barber hears about it, and the
 * appointment stays in the calendar.
 */
import { pushToStaff } from "@/lib/native/push";
import { notifyStaffWeb } from "@/lib/native/web-push";
import { getBusinessNow } from "@/lib/utils";
import { underHours } from "@/lib/cancellation-policy";

const firstName = (name: string | null | undefined) => (name ?? "").trim().split(/\s+/)[0] || "הספר";

/** How the agent's cancel tool starts a refusal inside the window (the code-made flow answers it with lateCancelReply). */
export const LATE_CANCEL_REFUSED = "שגיאה: לא ביטלתי.";

export const lateCancelReply = (staffName: string | null | undefined) =>
  `כבר אי אפשר לבטל את התור דרך הצ'אט. אם קרה משהו, תכתוב לי כאן ואעדכן את ${firstName(staffName)}.`;

export function notifyLateCancel(appt: { id: string; staffId: string; date: Date; startTime: string; customerName: string | null | undefined }, minHours: number): void {
  const today = appt.date.toISOString().slice(0, 10) === getBusinessNow().date;
  const day = today ? "של היום" : `של ${appt.date.toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "numeric", timeZone: "UTC" })}`;
  const title = "בקשת ביטול מאוחרת";
  const body = `${appt.customerName?.trim() || "לקוח"} ביקש לבטל את התור ${day} ב־${appt.startTime}, פחות ${underHours(minHours)} לפני. התור נשאר ביומן.`;
  pushToStaff(appt.staffId, { title, body, data: { type: "late_cancel_request", appointmentId: appt.id } }).catch(() => {});
  notifyStaffWeb(appt.staffId, "cancellation", { title, body, url: "/admin", tag: `late-cancel-${appt.id}` }).catch(() => {});
}
