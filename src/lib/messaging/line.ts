import { isOfficial } from "@/lib/msg-flow";

/**
 * A linked-device WhatsApp line (our GOWA server), not Meta's official API.
 * Every anti-block measure of 1.12.2026 (customer-sent verification, spacing,
 * fewer cold messages) applies only to these lines.
 */
export const isUnofficialLine = (b: { messagingProvider?: string | null }): boolean => !isOfficial(b);
