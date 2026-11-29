import { AsyncLocalStorage } from "node:async_hooks";
import { SUPER_ADMIN_BUSINESS_ID } from "@/lib/super-admin";

/** A sandbox run (variant "wider") that tries all of it on DOMINANT before Yair's yes (29.11.2026). Real traffic never sets it. */
export const widerTrial = new AsyncLocalStorage<boolean>();

/** What the agent reads and handles beyond DOMINANT's own flow: the 25.11.2026 additions and the 27.11.2026 trial fixes, which
 *  Yair approved for every business (27.11.2026). DOMINANT keeps its own until Yair says yes. */
export const widerContext = (businessId: string): boolean => businessId !== SUPER_ADMIN_BUSINESS_ID || widerTrial.getStore() === true;

/** A fix on trial: only the test businesses (settings.vtest) run it until the whole re-test passes (27.11.2026). */
export const onTrial = (settings: string | null | undefined): boolean => { try { return JSON.parse(settings ?? "{}").vtest === true; } catch { return false; } };
