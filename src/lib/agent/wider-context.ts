/** What the agent reads and handles beyond the first flow: the 25.11.2026 additions and the 27.11.2026 trial fixes.
 *  DOMINANT too since 29.11.2026 (Yair's yes, after a replay of its last two weeks), so every business runs them. */
export const widerContext = (_businessId: string): boolean => true;

/** A fix on trial: only the test businesses (settings.vtest) run it until the whole re-test passes (27.11.2026). */
export const onTrial = (settings: string | null | undefined): boolean => { try { return JSON.parse(settings ?? "{}").vtest === true; } catch { return false; } };
