import { apiClient } from './client';
import type { Employee, StoreSnapshot } from '../stores/authStore';

// Backend's raw session shape (src/modules/auth/auth.service.js#issueSession).
type SessionResponse = {
  success: true;
  data: {
    sessionId: string;
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
    tokenType: string;
    employee: Employee;
    store: StoreSnapshot;
    /**
     * An administrator issued this password, so the API will refuse every
     * route but change-password until the employee replaces it. Sent here so
     * the app can go straight to that screen rather than finding out by
     * getting a 403 from the first thing it tries to draw.
     */
    mustChangePassword?: boolean;
  };
  meta: { requestId: string; timestamp: string };
};

export async function login(employee_id: string, password: string) {
  const res = await apiClient.post<SessionResponse>('/auth/login', { employee_id, password });
  const { accessToken, refreshToken, employee, store, mustChangePassword } = res.data.data;
  // Normalized to {token, ...} here so the rest of the app (authStore, the
  // axios interceptor) doesn't need to know the backend calls it accessToken.
  return { token: accessToken, refreshToken, employee, store, mustChangePassword: Boolean(mustChangePassword) };
}

/**
 * Replace the password on this account.
 *
 * The only route an account holding an administrator-issued password may
 * reach, besides /auth/me and logout — which is why this lives here rather
 * than in a profile module: it is part of signing in, not part of the profile.
 */
export async function changeOwnPassword(current_password: string, new_password: string) {
  const res = await apiClient.post<{ data: { otherSessionsRevoked?: number } }>(
    '/auth/me/password',
    { current_password, new_password }
  );
  return res.data.data;
}

/**
 * The acting principal, straight from the session.
 *
 * Deliberately NOT the same shape as login's `employee`: this returns a single
 * `name` and carries the shift window and joining date, but no phone or email.
 * So it refreshes what it can answer for and leaves the rest of the cached
 * record alone rather than blanking fields it was never asked about.
 */
/**
 * A store a team lead may punch at: their own, plus the ones HR assigned.
 *
 * Coordinates arrive as numbers here (login's `store` carries them as strings),
 * and null for a store HR has not pinned yet -- a team lead is geo-tagged, never
 * fence-checked, so a store without a pin still works; only the distance line
 * has nothing to measure.
 */
export type AssignedStore = {
  storeCode: string;
  name: string;
  city: string | null;
  state: string | null;
  lat: number | null;
  lng: number | null;
  geofenceRadiusM: number | null;
};

export type Me = {
  id: string;
  name: string | null;
  role: string;
  /** Still holding a password somebody else chose. See login(). */
  mustChangePassword?: boolean;
  storeCode: string | null;
  /**
   * The stores a TEAM LEAD may punch at, their own site first. Always an array
   * from a current server (empty for every other role); absent from an older
   * one, which is why it is optional -- absent means "not said", and the lead's
   * own site stands as their only choice.
   */
  assignedStores?: AssignedStore[];
  /**
   * The site, in the same shape login returns. Absent from a server older
   * than this field, which is why it is optional: absent means "not said",
   * and the cached snapshot stands; null means the employee has no site.
   */
  store?: StoreSnapshot;
  dateOfJoining: string | null;
  /** Whether a profile picture exists, and when it last changed (cache bust). */
  hasPhoto?: boolean;
  photoUpdatedAt?: string | null;
  shiftStart: string | null;
  shiftEnd: string | null;
  /** The fixed weekly off, ISO weekday (1 = Monday); null for office roles or an older server. */
  weekOffDay?: number | null;
  /**
   * The rostered shift, when the employee is on a template.
   *
   * NULL breakAllowanceMinutes means NO POLICY, never zero minutes -- an
   * employee on no template must not be told every break is an overrun.
   */
  shift: {
    code: string;
    name: string;
    shortBreakMinutes: number;
    shortBreakCount: number;
    lunchBreakMinutes: number;
    breakAllowanceMinutes: number | null;
  } | null;
  /** null means not asked yet; `undisclosed` means asked and declined. */
  gender: Gender | null;
  /** Contact details, not a link -- this person often has no account here. */
  deptManager: { name: string | null; email: string | null; phone: string | null } | null;

  /**
   * The reporting line, which is NOT deptManager.
   *
   * deptManager is a contact card for somebody who may have no account here.
   * These two are links to real employee records, so they carry an id an
   * escalation can follow, and they routinely name different people.
   *
   * directReports is [] rather than null when nobody reports to this person,
   * so a screen can map it without a guard.
   */
  reportingManager: Colleague | null;
  directReports: Colleague[];

  zoneCode: string | null;
  /** Joining kit. shirtSize is the employee's own; the kit fields are HR's. */
  shirtSize: string | null;
  /**
   * Whether the size has already been submitted.
   *
   * The size is a one-time answer: it drives a purchase order, and changing it
   * after the shirt is bought only makes the record disagree with the garment.
   * The server enforces it; this flag exists so the app can show the reason
   * instead of a selector that would be refused.
   */
  shirtSizeLocked: boolean;
  welcomeKitIssued: boolean;
  welcomeKitIssuedAt: string | null;

  dateOfBirth: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  zipcode: string | null;

  /**
   * Whether HR has signed this record off yet.
   *
   * null on any account that predates migration 020's backfill (never
   * happens in practice -- that backfill ran once, immediately, against
   * every existing row). The onboarding checklist
   * (useOnboardingGate.ts) shows it as the last step.
   */
  /** 'on-hold': waiting on HR's decision after a check that needs a human (e.g. PAN not linked to Aadhaar). */
  approvalStatus: 'pending-approval' | 'on-hold' | 'approved' | 'rejected' | null;
  approvalRejectionReason: string | null;
};

/** Somebody else on the roster, resolved to a name rather than a bare id. */
export type Colleague = {
  id: string;
  name: string;
  role: string | null;
  phone: string | null;
  email: string | null;
};

export const SHIRT_SIZES = ['XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'] as const;
/**
 * `undisclosed` is a CHOICE; null means nobody has asked yet. Keeping them
 * apart is what stops an unfilled record reading as a statement the employee
 * never made.
 */
export type Gender = 'male' | 'female' | 'other' | 'undisclosed';

export const GENDERS: Gender[] = ['male', 'female', 'other', 'undisclosed'];

export const GENDER_LABEL: Record<Gender, string> = {
  male: 'Male',
  female: 'Female',
  other: 'Other',
  undisclosed: 'Prefer not to say',
};

export type ShirtSize = (typeof SHIRT_SIZES)[number];

/**
 * Self-service edit of your own record.
 *
 * On /auth/me, not /users/me: the users router is gated at SITE scope, so a
 * field employee is refused there before any handler runs -- which is exactly
 * how this first shipped, and it returned 403 to the only people who need it.
 */
/**
 * Partial by design -- only what is sent is written, so setting a shirt size
 * does not blank the department manager. Explicit null CLEARS a field; omitting
 * it leaves it alone.
 */
export async function updateMyProfile(input: {
  shirt_size?: ShirtSize | null;
  dept_manager_name?: string | null;
  dept_manager_email?: string | null;
  dept_manager_phone?: string | null;
  gender?: Gender | null;
  date_of_birth?: string | null;
  address_line1?: string | null;
  address_line2?: string | null;
  city?: string | null;
  state?: string | null;
  zipcode?: string | null;
}) {
  const res = await apiClient.patch<{ success: true; data: unknown }>('/auth/me', input);
  return res.data.data;
}

export async function getMe() {
  const res = await apiClient.get<{ success: true; data: Me }>('/auth/me');
  return res.data.data;
}

export async function requestPasswordResetOtp(employee_id: string) {
  const res = await apiClient.post<{ success: true; data: { maskedEmail: string } }>(
    '/auth/forgot-password/request-otp',
    { employee_id }
  );
  return res.data.data;
}

export async function verifyPasswordResetOtp(employee_id: string, otp: string) {
  const res = await apiClient.post<{ success: true; data: { resetToken: string } }>(
    '/auth/forgot-password/verify-otp',
    { employee_id, otp }
  );
  return res.data.data;
}

export async function resetPassword(resetToken: string, new_password: string) {
  const res = await apiClient.post<{ success: true; data: { employeeId: string } }>(
    '/auth/forgot-password/reset-password',
    { reset_token: resetToken, new_password }
  );
  return res.data;
}

/* -------------------------------------------------------------------------- */
/* Account deletion                                                           */
/*                                                                            */
/* Neither call takes an employee id: the server reads it from the session.   */
/* Sending one would let a signed-in employee start somebody else's deletion. */
/* -------------------------------------------------------------------------- */

export async function getDeletionStatus() {
  const res = await apiClient.get<{ success: true; data: { pending: boolean; requestedAt: string | null } }>(
    '/auth/me/deletion'
  );
  return res.data.data;
}

/**
 * The word the employee types to confirm. The server compares it trimmed and
 * case-insensitively, and it is the same Latin word in every language so the
 * server has one thing to check.
 */
export const DELETION_CONFIRMATION_WORD = 'DELETE';

/**
 * Files the deletion request. Confirmed by the typed word rather than an
 * emailed code (29 Sep 2026): field staff often have no working mailbox, and
 * the code blocked exactly the people the right exists for. The server still
 * accepts `{ otp }` from builds already installed.
 */
export async function confirmDeletion(confirmation: string, reason?: string) {
  const res = await apiClient.post<{
    success: true;
    // requestId is a bigint id, so it arrives as a string (see AttendanceMark.id).
    // It is absent on a concurrent duplicate, which returns alreadyRequested instead
    // and is still a success.
    data: { requestId?: string; sessionsRevoked?: number; alreadyRequested?: boolean };
  }>(
    '/auth/me/deletion/confirm',
    reason ? { confirmation, reason } : { confirmation }
  );
  return res.data.data;
}

/**
 * The steps that stand between a new field employee and their first clock-in.
 * `terms` is the signed joining terms: required only of a new sign-up while a
 * joining-terms policy is published, so it is absent from `required` for
 * everybody else (and on a server older than the step).
 */
export type OnboardingStep = 'profile' | 'pan' | 'aadhaar' | 'link' | 'bank' | 'face' | 'terms' | 'approval';

export type OnboardingStatus = {
  /** false for office roles, who never clock in and are never onboarding */
  applies: boolean;
  complete: boolean;
  /** everything but HR's approval is done */
  selfComplete: boolean;
  steps: Record<OnboardingStep, boolean>;
  /**
   * The steps this deployment actually enforces. The four KYC rows drop out
   * when the server has verification switched off -- nobody can complete a
   * check whose routes are not mounted, so showing those rows would be four
   * lines that never tick. Absent on a server older than this field, which is
   * why every reader falls back to the full list.
   */
  required?: OnboardingStep[];
  missing: OnboardingStep[];
  approvalStatus: string | null;
  approvalRejectionReason: string | null;
  /**
   * The PAN grace: a field employee may clock in for 30 days without a
   * verified PAN. null when PAN is verified or it does not apply; absent on a
   * server older than this field (so every reader treats a missing value as
   * "no grace"). `grace` and `overdue` still clock in (HR decides what happens
   * after the date); `blocked` is HR's confirmed pause -- `missing` then
   * contains 'pan'. `daysLeft` is negative once overdue.
   */
  panGrace?: PanGrace | null;
  /**
   * Where this person stands on the joining terms. Absent on a server older
   * than the step, which every reader treats as `none`. Only `required` ever
   * blocks anything -- `reminder` and `none` never do.
   */
  terms?: { state: 'none' | 'required' | 'reminder' | 'signed' };
};

export type PanGrace = {
  state: 'grace' | 'overdue' | 'blocked';
  dueAt: string;
  daysLeft: number;
  blockedAt: string | null;
};

export async function getMyOnboarding() {
  // Shorter than the client's 15s default: this is a background gate check
  // retried twice (useOnboardingGate), not a user-triggered upload -- the
  // 15s default times three attempts into a visibly long wait on a
  // genuinely unreachable server.
  const res = await apiClient.get<{ success: true; data: OnboardingStatus }>('/auth/me/onboarding', { timeout: 6000 });
  return res.data.data;
}

/**
 * This month's sales target, and the achieved figure if one has been uploaded.
 *
 * `null` is a real answer — no target filed — and the card simply does not
 * appear. `achievedAmount` and `percent` are null until a figure is uploaded:
 * zero would claim a sales count nobody has reported, and a bar at 0% for
 * three weeks reads as failure rather than as silence.
 */
export type SalesTarget = {
  employeeId: string;
  month: string;
  targetAmount: number;
  achievedAmount: number | null;
  /** When the achieved figure was uploaded. Shown as "as of <date>". */
  achievedAt: string | null;
  percent: number | null;
  updatedAt: string | null;
};

export async function getMyTarget(month?: string) {
  const res = await apiClient.get<{ success: true; data: SalesTarget | null }>('/targets/me', {
    params: month ? { month } : undefined,
  });
  return res.data.data;
}
