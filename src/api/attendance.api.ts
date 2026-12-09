import { Platform } from 'react-native';
import { apiClient } from './client';
import { withSelfieUpload } from './selfieUpload';
import { isLocationServicesOff } from '../utils/locationProbe';
import type {
  AttendanceMark,
  LocationCheckResult,
  MonthlySummary,
  PunchResult,
  Regularisation,
  RegularisationRequestType,
} from '../types/attendance';
import type { PickedFile } from './documents.api';

type PunchInput = {
  employee_id: string;
  store_code: string;
  /**
   * Sent with a clock-in only. A clock-out carries no location — that is
   * what the permission screen promises ("your location when you clock in")
   * and the server discards coordinates on a clock-out anyway, so sending
   * them would be a request the API is documented to ignore.
   */
  latitude?: number;
  longitude?: number;
  /** The fix's accuracy in metres; the server allows for it at the fence. */
  accuracy_m?: number | null;
  device_id?: string;
  selfieFilePath: string; // filesystem path from VisionCamera's capturePhotoToFile
};

// Async because the web branch has to read the captured image off a
// blob:/data: URL before it can be attached.
/**
 * How long a punch may take.
 *
 * The client's default is 15s, which is right for reading JSON and wrong for
 * pushing a photo off a phone: on shop-floor mobile data a selfie upload
 * regularly runs past it, and an aborted upload looks to the employee exactly
 * like a mark that did not happen -- it IS a mark that did not happen. The
 * request is idempotent enough to be worth waiting for, and waiting beats a
 * missing attendance record.
 */
const PUNCH_TIMEOUT_MS = 60000;

function buildPunchFormData(input: PunchInput): FormData {
  const form = new FormData();
  form.append('employee_id', input.employee_id);
  form.append('store_code', input.store_code);
  if (input.latitude != null && input.longitude != null) {
    form.append('latitude', String(input.latitude));
    form.append('longitude', String(input.longitude));
    if (input.accuracy_m != null) form.append('accuracy_m', String(Math.round(input.accuracy_m)));
  }
  form.append('client_timestamp', new Date().toISOString());
  if (input.device_id) form.append('device_id', input.device_id);

  return form;
}

export function clockIn(input: PunchInput) {
  const form = buildPunchFormData(input);
  return withSelfieUpload(form, 'selfie', input.selfieFilePath, `selfie_${Date.now()}.jpg`, async () => {
    const res = await apiClient.post<{ success: true; message: string; data: PunchResult }>(
      '/attendance/clock-in',
      form,
      { headers: { 'Content-Type': 'multipart/form-data' }, timeout: PUNCH_TIMEOUT_MS }
    );
    return res.data.data;
  });
}

export function clockOut(input: PunchInput) {
  const form = buildPunchFormData(input);
  return withSelfieUpload(form, 'selfie', input.selfieFilePath, `selfie_${Date.now()}.jpg`, async () => {
    // Read the services switch only. Clock-out sends no position.
    if (Platform.OS === 'ios' && (await isLocationServicesOff()) === false) {
      form.append('location_services_on', 'true');
    }
    const res = await apiClient.post<{ success: true; message: string; data: PunchResult }>(
      '/attendance/clock-out',
      form,
      { headers: { 'Content-Type': 'multipart/form-data' }, timeout: PUNCH_TIMEOUT_MS }
    );
    return res.data.data;
  });
}

/** No location: a break is not judged against the fence — see PunchInput. */
type BreakInput = {
  employee_id: string;
  store_code: string;
  device_id?: string;
};

// Breaks are geofence-only -- no selfie, so no multipart/FormData, unlike
// clock-in/clock-out above.
export async function startBreak(input: BreakInput) {
  const res = await apiClient.post<{ success: true; message: string; data: PunchResult }>(
    '/attendance/break-start',
    { ...input, client_timestamp: new Date().toISOString() }
  );
  return res.data.data;
}

export async function endBreak(input: BreakInput) {
  const res = await apiClient.post<{ success: true; message: string; data: PunchResult }>(
    '/attendance/break-end',
    { ...input, client_timestamp: new Date().toISOString() }
  );
  return res.data.data;
}

export async function getAttendanceHistory(employeeId: string, fromDate?: string, toDate?: string) {
  const res = await apiClient.get<{ success: true; data: AttendanceMark[] }>(
    `/attendance/${employeeId}`,
    { params: { from_date: fromDate, to_date: toDate } }
  );
  return res.data.data;
}

export async function locationCheck(input: {
  employee_id: string;
  store_code: string;
  latitude: number;
  longitude: number;
  /** The fix's accuracy in metres; the server allows for it at the fence. */
  accuracy_m?: number | null;
}) {
  const res = await apiClient.post<{ success: true; data: LocationCheckResult; alert: string | null; alertTitle?: string | null }>(
    '/attendance/location-check',
    {
      ...input,
      client_timestamp: new Date().toISOString(),
    }
  );
  return res.data;
}

// Present/absent day counts for one calendar month. Sunday-exclusion and the
// date_of_joining/today clipping all happen server-side (attendance.service.js
// #getMonthlySummary) -- this call just displays whatever it's given.
export async function getMonthlySummary(employeeId: string, month?: string) {
  const res = await apiClient.get<{ success: true; data: MonthlySummary }>(
    `/attendance/${employeeId}/summary`,
    { params: { month } }
  );
  return res.data.data;
}

type RegularisationInput = {
  store_code: string;
  mark_date: string; // YYYY-MM-DD
  request_type: RegularisationRequestType;
  requested_clock_in?: string; // ISO datetime -- only meaningful for 'adjust'
  requested_clock_out?: string;
  reason: string;
  // Required for a self-submission (the server enforces this); there is no
  // console/on-behalf path from this app, so it is always sent here.
  photo: PickedFile;
};

async function buildRegularisationFormData(input: RegularisationInput): Promise<FormData> {
  const form = new FormData();
  form.append('store_code', input.store_code);
  form.append('mark_date', input.mark_date);
  form.append('request_type', input.request_type);
  if (input.requested_clock_in) form.append('requested_clock_in', input.requested_clock_in);
  if (input.requested_clock_out) form.append('requested_clock_out', input.requested_clock_out);
  form.append('reason', input.reason);

  if (Platform.OS === 'web') {
    // See buildPunchFormData above -- the browser's real FormData stringifies
    // RN's {uri,name,type} shape instead of sending bytes, so it has to go
    // through fetch().blob() here too.
    const blob = await (await fetch(input.photo.uri)).blob();
    form.append('photo', blob, input.photo.name);
    return form;
  }

  form.append('photo', {
    uri: input.photo.uri,
    name: input.photo.name,
    type: input.photo.mimeType,
  } as unknown as Blob);

  return form;
}

// employee_id is NOT sent -- omitting it raises the request under the
// caller's own id. Sending someone else's id here would need reviewer
// authority the mobile app's own employee session never has, so there is
// nothing this app could gain by sending one.
export async function submitRegularisation(input: RegularisationInput) {
  const form = await buildRegularisationFormData(input);
  const res = await apiClient.post<{ success: true; data: Regularisation }>('/regularisation', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return res.data.data;
}

// No employeeId param, and no path segment for one: GET /regularisation is
// self-scoped exactly like every other endpoint in this app -- a
// field-employee calling it with no filters gets only their own requests,
// newest-pending-first. `data` is the flat array; paging rides in `meta`
// (this app doesn't page its own request list, so meta is ignored).
/**
 * This month's correction allowance, alongside the requests themselves.
 *
 * The cap has always been enforced -- submit() refuses the request that would
 * exceed it -- but the employee only ever met it as a refusal AFTER filling in
 * the form. The server now returns the figures in the list envelope, so the
 * screen can say how many are left before anybody types anything.
 *
 * Optional in the type on purpose: an app on a newer build talking to a server
 * that predates this must show no allowance line, not "undefined of undefined".
 */
export type RegularisationAllowance = {
  monthlyLimit?: number;
  usedThisMonth?: number;
  remainingThisMonth?: number;
};

/**
 * Withdraw a request you raised.
 *
 * The server takes it only while the request is still pending and only from
 * the employee who owns it -- a decided request is part of the attendance
 * record and is not the employee's to remove. A 404 here therefore means
 * "somebody decided it while you were looking at it", not "no such request".
 */
export async function cancelRegularisation(id: string) {
  const res = await apiClient.post<{ success: true; data: Regularisation }>(
    `/regularisation/${id}/cancel`
  );
  return res.data.data;
}

// Same reasoning as getMyLeave: the server scopes by level, so a scoped role
// asking for "my requests" was handed the whole store's.
export async function getMyRegularisations(employeeId: string, month?: string) {
  const res = await apiClient.get<{
    success: true;
    data: Regularisation[];
    meta?: RegularisationAllowance;
  }>('/regularisation', {
    params: month ? { month, employee_id: employeeId } : { employee_id: employeeId },
  });
  return { items: res.data.data, allowance: res.data.meta ?? {} };
}

/**
 * Days in the last week that still need the employee to do something: a
 * punch-out never made, a punch-in never made, or no punch at all. The server
 * already leaves out any day with a pending or approved correction, or any
 * leave request, so every item here is genuinely unanswered.
 *
 *   missed-out  clocked in, never clocked out
 *   missed-in   a clock-out with no clock-in
 *   no-punch    an expected working day with no punch at all
 */
export type AttentionKind = 'missed-out' | 'missed-in' | 'no-punch';
export type AttentionDay = {
  date: string;
  kind: AttentionKind;
  in: string | null;
  out: string | null;
};
export type AttendanceAttention = {
  from: string;
  to: string;
  lookbackDays: number;
  items: AttentionDay[];
};

export async function getMyAttention(): Promise<AttendanceAttention> {
  const res = await apiClient.get<{ success: true; data: AttendanceAttention }>('/attendance/me/attention');
  return res.data.data;
}
