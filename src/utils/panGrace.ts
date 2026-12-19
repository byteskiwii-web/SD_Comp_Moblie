import type { OnboardingStatus, PanGrace } from '../api/auth.api';

/**
 * The PAN grace, read from the onboarding status (an older server omits it).
 * `waived` = PAN does not hold the employee back right now: inside the 30
 * days, or past them with HR yet to act. `blocked` = HR paused clock-in.
 */
export function panGraceOf(status: OnboardingStatus | null | undefined): PanGrace | null {
  const g = status?.panGrace;
  return g && (g.state === 'grace' || g.state === 'overdue' || g.state === 'blocked') ? g : null;
}

export const isPanWaived = (g: PanGrace | null): boolean => g != null && g.state !== 'blocked';

/** Worth a nudge on Home: the last week of the window, or past it. */
export const shouldRemindPan = (g: PanGrace | null): boolean =>
  g != null && (g.state === 'overdue' || (g.state === 'grace' && g.daysLeft <= 7));
