// ── Types shared across messaging providers ──────────────────────────────────

export type MessageKind =
  | "confirmation"
  | "reminder_24h"
  | "reminder_2h"
  | "waitlist_notify"
  | "otp"
  | "broadcast"
  | "manual"
  | "agent_broadcast" // owner/CEO-agent free message to a customer (mirrored into the conversation thread)
  | "agent_reply"
  | "sales_reply"      // stage 1: the sales agent in the demo shop's WhatsApp (src/lib/agent/sales-agent.ts)
  | "token_alert_80"   // stage 1: token package at 80% — one alert to the owner per month (token-budget.ts)
  | "token_alert_90"   // חבילת הסוכן ב־90%, פעם אחת בחודש
  | "token_alert_98"   // חבילת הסוכן ב־98%, פעם אחת בחודש
  | "token_alert_100"  // stage 1: package used up — agent stops answering until next month
  | "free_alert_80"    // the free package (free-package.ts) is 80% used
  | "free_alert_90"    // החבילה החינמית ב־90%
  | "free_alert_98"    // החבילה החינמית ב־98%
  | "free_alert_100"   // the free package is used up — agent stops until he joins a plan
  | "wa_down_alert"    // the business's WhatsApp went down — owner (push + Chator's number) and Yair (wa-alerts.ts)
  | "wa_up_alert"      // …and it is linked again
  | "wa_link_stuck"    // owner stuck on the linking screen for minutes — Yair only
  | "crm_message"      // CRM automation / rep message to a lead, from Chator's number (src/lib/crm/automations.ts)
  | "crm_rep_alert"    // CRM internal alert to a sales rep
  | "agent_unavailable" // stage 1: the fixed message a customer gets while the package is used up (once a day per phone)
  | "agent_followup"   // nudge sent when a chat went quiet without a booking
  | "agent_question_followup" // fast nudge (~1h) when the agent asked a question and got no reply
  | "greeting_link"    // link-first: fixed greeting + booking link on first contact (0 tokens)
  | "link_nudge"       // link-first: 30-min "didn't book / didn't reply" nudge (0 tokens)
  | "qa_report" // daily QA digest sent to the owner (not a customer)
  | "agent_escalation" // alert sent to a barber/owner when the agent hands a customer off
  | "agent_question"   // the agent did not know; the owner is asked (10.10.2026, src/lib/agent/learn.ts)
  | "owner_answer"     // the owner's answer to that question, sent to the customer
  | "agent_error"      // the agent threw on a customer message (ledger only, never sent)
  | "reengage"
  | "post_first_visit"
  | "post_every_visit"
  // Swap-flow messages
  | "swap_proposal"      // sent to candidate customers asking if they'd trade
  | "swap_followup"      // 1-hour nudge when a candidate hasn't replied to a swap/move proposal
  | "swap_staff_request" // sent to a barber asking approval to bother a customer (agent flow)
  | "move_proposal"      // sent to a customer asking if they'd move to a free slot
  | "cancel_proposal"    // sent to a customer asking if it's ok to cancel their appointment
  | "swap_confirmation"  // sent to both customers when admin approves the swap
  | "swap_cancelled"     // sent when a proposal is cancelled
  // Drag-to-move follow-up
  | "appointment_moved"  // sent to a customer when their appointment is moved by admin
  // Delay notifications
  | "delay_notification" // sent to a customer when the barber is running late
  // Appointment cancelled by the business
  | "appointment_cancelled" // sent to a customer when staff cancels their appointment
  // Customer marked as a no-show for their appointment
  | "appointment_no_show" // sent to a customer when staff marks them as not having shown up
  // First-time customer booking — replaces the regular confirmation
  | "first_booking"
  // Walk-in customers — thank-you + booking link after appointment ends
  | "walk_in"
  // Referral thank-you — sent to the friend who referred a new customer
  // Calendar closure (specs/calendar-closure.md)
  | "closure_notice"      // barber closed the day: cancelled + two alternatives, in the barber's voice
  | "closure_reminder"    // resend when the customer did not answer
  | "closure_escalation"  // WhatsApp to the closing barber: customer still silent, call them
  | "closure_summary"     // WhatsApp to the closing barber when every customer is handled
  | "referral_thankyou"
  // Internal business reports (sent to manager/staff, not customers)
  | "report_daily"
  | "report_weekly"
  | "report_monthly"
  // Internal staff summaries
  | "barber_daily_summary"
  // Public /for-business live demo widget (see src/lib/demo-widget.ts)
  | "demo_sales_pitch"      // personalized "want this for your business?" pitch after demo interaction
  | "demo_lead_captured"    // dedupe marker once a demo visitor's contact info was captured as a lead
  | "rhythm_nudge"          // "הגיע הזמן לתור": first nudge when the customer's rhythm says it's time and they have no appointment
  | "rhythm_nudge_2"        // second (and last) nudge 5 days later
  | "rhythm_nudge_new"      // the one-off nudge to a single-visit customer (kept apart so the dashboard can split new vs regular)
  // "התקשרת? אני כאן" — sent right after a phone call to the shop (specs/call-automation.md)
  | "call_new_missed"        // unknown number, we missed the call
  | "call_new_answered"      // unknown number, we answered
  | "call_known_missed_upcoming" // known customer with an appointment in the next 24h, missed
  | "call_known_missed"     // known customer, missed
  // Group classes (16.10.2026)
  | "class_booked"           // she got a spot
  | "class_waitlist"         // the class is full: she is in line
  | "class_promoted"         // a spot opened and went to her
  | "class_cancelled";       // the session was cancelled

export type MessageStatus =
  | "scheduled" // enqueued in the drip queue, waiting for its scheduledFor time
  | "queued"
  | "sending"   // claimed by the drip cron, mid-send (prevents double-send)
  | "sent"
  | "delivered"
  | "read"
  | "skipped"  // claimed but not sent — the appointment was cancelled/removed before its reminder was due
  | "failed";

export type SendResult = {
  ok: boolean;
  /** Not sent yet: back in the drip queue (spacing / live conversation, line-policy.ts). */
  deferred?: boolean;
  providerId?: string;
  error?: string;
};

export type ProviderConfig = {
  whatsappNumber?: string | null;
  greenApiInstanceId?: string | null;
  greenApiToken?: string | null;
  /** Our own WhatsApp server (Evolution API): the business's instance name. */
  evolutionInstance?: string | null;
};

export interface MessagingProvider {
  /** Returns true when this provider is correctly configured and can send. */
  isConfigured(): boolean;
  /** Send a plain WhatsApp text message to a phone (E.164 or local). */
  sendText(phone: string, body: string): Promise<SendResult>;
  /** Send a file by public URL (audio .ogg arrives as a WhatsApp voice note). */
  sendFileByUrl?(phone: string, file: { urlFile: string; fileName: string; caption?: string }): Promise<SendResult>;
}
