import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import * as Location from 'expo-location';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Card } from '../../components/ui';
import { TourTarget } from '../../components/tour/TourTarget';
import { ColorScheme, radii } from '../../theme/tokens';
import { useThemeStore } from '../../stores/themeStore';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useAuthStore } from '../../stores/authStore';
import { clockInWindow, formatDuration, isWithinShiftWindow, summariseDay } from '../../utils/attendanceDay';
import { Skeleton } from '../../components/Skeleton';
import { useShiftStore } from '../../stores/shiftStore';
import { cancelBreakReminder, cancelClockOutReminder } from '../../utils/notifications';
import { haversineDistance, isWithinFence } from '../../utils/haversine';
import { clockIn, clockOut, endBreak, getAttendanceHistory, startBreak } from '../../api/attendance.api';
import { CameraCaptureScreen } from './CameraCaptureScreen';
import { hasMidShiftChecks, noMidShiftCheckLabel } from '../../native/runtime';
import { getApiErrorCode, getApiErrorMessage } from '../../api/client';
import { onboardingGateQueryKey } from '../../hooks/useOnboardingGate';
import { getLatestMarkOfTypes, SHIFT_TYPES, BREAK_TYPES } from '../../utils/attendanceStatus';
import { formatDate, formatTime, formatTimeWithSeconds, toLocalDateKey, formatClockTime, formatShift } from '../../utils/datetime';
import { t as tr, useT } from '../../i18n';
import { StatusBanner } from '../../components/StatusBanner';
import { GeofenceMap } from '../../components/GeofenceMap';
import { Toast, type ToastState } from '../../components/Toast';
import { PunchResult, type PunchOutcome } from '../../components/PunchResult';
import { PunchTiles } from './PunchTiles';
import { InfoNote } from '../../components/InfoNote';
import { useConnectivityStore } from '../../stores/connectivityStore';
import { useConsentStore } from '../../stores/consentStore';
import { useTicker } from '../../hooks/useTicker';
import { useMissedPunchOut } from '../../hooks/useMissedPunchOut';
import { BackgroundLocationDisclosure } from '../../components/BackgroundLocationDisclosure';
import { useLocationReadiness, type Coords, type LocationStatus } from '../../hooks/useLocationReadiness';
import { useNavigation } from '@react-navigation/native';
import { isPhoneBlocked, phoneStatusQueryKey, usePhoneStatus } from '../../hooks/usePhoneStatus';
import { PhoneBlockedCard } from './PhoneBlockedCard';
import { formatDistance } from '../../utils/haversine';
import { usePunchStore } from '../../hooks/usePunchStore';
import { StorePickerSheet } from '../../components/StorePickerSheet';
import { storeLabel } from '../../utils/store';

const today = () => toLocalDateKey();

type Props = {
  // Set by Home's "Start/End shift with live photo" CTA, which already knows
  // the direction from its own attendance query. Consumed at most once --
  // see onAutoPunchStarted.
  autoPunch?: 'clock-in' | 'clock-out';
  // Fired the moment autoPunch is acted on, so the caller can drop it from
  // state it owns. Without this, re-passing the same prop value across an
  // unrelated re-render is indistinguishable from a fresh request to
  // auto-punch again.
  onAutoPunchStarted?: () => void;
  /**
   * 'compact' is the Home copy: the punch itself and the two things that
   * decide whether it can land, and nothing else. Punching is the reason
   * almost everybody opens this app, so it lives on the first screen rather
   * than one tab away -- but the map, the break allowance, the rules note and
   * today's marks belong to the Attendance tab, which is where somebody goes
   * to READ about their day rather than to record it.
   *
   * The same component both times on purpose: the permissions, the camera,
   * the liveness step, the geofence read and the mutations are one flow with
   * one set of edge cases, and a second implementation on Home would be a
   * second set of bugs.
   */
  variant?: 'full' | 'compact';
};

export function ClockPanel({ autoPunch, onAutoPunchStarted, variant = 'full' }: Props = {}) {
  const compact = variant === 'compact';
  const colors = useThemeStore((s) => s.colors);
  const t = useT();
  // Whether the server can be reached. Read from what the API client has
  // actually observed, not from a radio flag -- a phone with full bars behind
  // a captive portal cannot record a punch.
  const reachability = useConnectivityStore((s) => s.status);
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const employee = useAuthStore((s) => s.employee);
  /*
   * THE STORE A PUNCH IS MADE AT. For everyone but a team lead it is the one
   * site on their record, exactly as before. A team lead looks after several
   * stores and can visit any assigned to them, so `store` here is the one they
   * are working at (see usePunchStore) and each punch asks which.
   */
  const punchStore = usePunchStore();
  const store = punchStore.current;
  const isLead = punchStore.isLead;
  const profile = useAuthStore((s) => s.profile);
  const setClockedIn = useShiftStore((s) => s.setClockedIn);
  const setOnBreak = useShiftStore((s) => s.setOnBreak);
  const setOffBreak = useShiftStore((s) => s.setOffBreak);
  const setClockedOut = useShiftStore((s) => s.setClockedOut);
  const queryClient = useQueryClient();
  const navigation = useNavigation<any>();

  /*
   * The phone check (backend: modules/devices/phone.*). Only an ENFORCED
   * refusal stops a punch here -- before the camera opens, so nobody does the
   * face check just to be refused. Record mode, an unknown status or no
   * signal leave every punch exactly as it was; the server decides.
   */
  const phoneStatus = usePhoneStatus();
  const phoneBlocked = isPhoneBlocked(phoneStatus.data);
  const refreshPhone = useCallback(
    () => queryClient.invalidateQueries({ queryKey: phoneStatusQueryKey(employee?.id) }),
    [queryClient, employee?.id]
  );
  const openPhone = useCallback(() => navigation.navigate('Profile', { screen: 'Phone' }), [navigation]);
  const phoneRefusalText = phoneStatus.data?.state === 'other-employee'
    ? tr('err.PHONE_REGISTERED_TO_OTHER')
    : tr('err.PHONE_NOT_REGISTERED');

  /*
   * Location lives in its own hook now, and keeps itself current: it re-reads
   * when the app returns to the foreground, every few seconds while this
   * panel is up, and on every punch. See useLocationReadiness.
   */
  const location = useLocationReadiness();
  const coords = location.coords;
  const [pendingAction, setPendingAction] = useState<'clock-in' | 'clock-out' | null>(null);
  /*
   * The few hundred milliseconds to few seconds between the tap and the
   * camera, while location is re-checked. Shown on the tile as a spinner so
   * the tap visibly registered, and blocks a second tap meanwhile.
   */
  const [preparing, setPreparing] = useState<'clock-in' | 'clock-out' | null>(null);
  // The position checked at the moment Punch In was tapped -- what the punch
  // is judged on, rather than whichever fix happens to be in state when the
  // selfie finishes uploading.
  const punchCoords = useRef<Coords | null>(null);
  /* Team leads: which store the punch in flight is for, and the sheet that asks. */
  const [pickerFor, setPickerFor] = useState<'clock-in' | 'clock-out' | 'change' | null>(null);
  const pickerResolve = useRef<((code: string | null) => void) | null>(null);
  const punchStoreCode = useRef<string | null>(null);
  /* "Try again" after a failed punch keeps the store already chosen, rather than asking twice. */
  const reuseStore = useRef(false);
  const askStore = useCallback(
    (action: 'clock-in' | 'clock-out' | 'change') =>
      new Promise<string | null>((resolve) => {
        pickerResolve.current = resolve;
        setPickerFor(action);
      }),
    []
  );
  const settleStore = useCallback((code: string | null) => {
    setPickerFor(null);
    pickerResolve.current?.(code);
    pickerResolve.current = null;
  }, []);
  // Whether mid-shift checks will run for this clock-in -- asked before the
  // camera opens (STORE-008), read after the punch lands to say so if not.
  const bgGranted = useRef(true);
  // The banner's fix button, while it is working (Android's dialog, a fresh fix).
  const [fixing, setFixing] = useState(false);
  /*
   * THE CAMERA IS DONE THE MOMENT THERE IS A FRAME ON DISK.
   *
   * Two React Native Modals cannot be stacked. The camera is presented while
   * pendingAction is set, and BackgroundLocationDisclosure -- also a Modal --
   * then tried to open UNDERNEATH it. Its promise only settles when somebody
   * taps Accept or Decline, so on a device that had not yet seen the
   * disclosure the punch stopped dead on "Liveness verified", waiting on a
   * dialog nobody could see or reach. It survived because the camera itself
   * was unreachable until the permission fix, so nothing ever got this far.
   *
   * Tracking the capture separately from the action lets the camera close
   * before that conversation starts, while pendingAction stays set because the
   * mutation still needs to know which way the punch goes. It also means any
   * later failure returns the employee to the panel, where the banner is,
   * rather than stranding them on a dead camera screen.
   */
  const [captured, setCaptured] = useState(false);
  /*
   * THE ANSWER HAS TO BE WHERE THE QUESTION WAS ASKED.
   *
   * The punch result was only ever a banner at the TOP of this panel, and the
   * buttons that trigger it are at the bottom -- past the shift card, the
   * geofence card and a 190px map, inside a ScrollView. So a punch taken from
   * the tiles put its outcome several hundred pixels above the viewport: a
   * refusal rendered, correctly worded, entirely off screen. The employee saw
   * the tiles unchanged and concluded nothing had happened, which is exactly
   * what was reported -- liveness passed, no mark, no explanation.
   *
   * The toast is pinned to the bottom of the window, so it cannot be scrolled
   * away from. The banner stays: it is still the right thing for somebody
   * looking at the top of the screen, and it persists after the toast fades.
   */
  const [toast, setToast] = useState<ToastState>(null);
  /*
   * Closing the camera is not the same as it being CLOSED.
   *
   * On iOS a Modal presented while another is still animating out is dropped
   * silently -- the disclosure would never appear and the punch would hang
   * again, just a few hundred milliseconds later and far harder to see. So the
   * next step waits for the dismissal to actually finish.
   *
   * onDismiss is iOS-only, hence the timer: on Android it never fires, and
   * there is no presentation conflict there to wait for anyway, so the timer
   * is the normal path on that platform and the safety net on this one.
   */
  const cameraDismissed = useRef<(() => void) | null>(null);

  const waitForCameraToClose = useCallback(
    () =>
      new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          cameraDismissed.current = null;
          resolve();
        };
        cameraDismissed.current = finish;
        setTimeout(finish, 400);
      }),
    []
  );
  const [banner, setBanner] = useState<{ tone: 'success' | 'warning'; text: string } | null>(null);
  /*
   * A punch's answer as a big tick or cross, in the same card that said
   * "Checking your face…" -- the place the person is already looking. It
   * replaces the bottom toast for punches; the banner keeps the full words.
   */
  const [outcome, setOutcome] = useState<PunchOutcome | null>(null);
  /* "Try again" runs after the render that started the punch, whose
     openPunch still sees that punch as pending -- so it calls the latest. */
  const openPunchRef = useRef<(action: 'clock-in' | 'clock-out') => void>(() => {});

  /**
   * The background-location disclosure, as a promise the punch flow can await.
   *
   * A modal cannot be awaited directly, so the resolver is parked in a ref and
   * called by whichever button the employee presses. Play requires this screen
   * to appear BEFORE the system permission prompt; parking the resolver is
   * what lets an async handler stop at that point rather than racing past it.
   */
  const [disclosureVisible, setDisclosureVisible] = useState(false);
  const disclosureResolve = useRef<((ok: boolean) => void) | null>(null);
  const bgAccepted = useConsentStore((s) => s.backgroundLocationAcceptedAt);
  const acceptBg = useConsentStore((s) => s.acceptBackgroundLocation);

  const askDisclosure = useCallback(() => {
    // Shown once per device. Repeating it at every clock-in would train people
    // to dismiss it, which defeats the point of a disclosure.
    if (bgAccepted) return Promise.resolve(true);
    setDisclosureVisible(true);
    return new Promise<boolean>((resolve) => {
      disclosureResolve.current = resolve;
    });
  }, [bgAccepted]);

  const settleDisclosure = useCallback(
    (ok: boolean) => {
      if (ok) acceptBg();
      setDisclosureVisible(false);
      disclosureResolve.current?.(ok);
      disclosureResolve.current = null;
    },
    [acceptBg]
  );

  const historyQuery = useQuery({
    queryKey: ['attendance-today', employee?.id],
    queryFn: () => getAttendanceHistory(employee!.id, today(), today()),
    enabled: !!employee,
  });

  // Marks come back most-recent-first. Employees can clock in/out multiple
  // times per day (e.g. lunch breaks), so only the LATEST mark today
  // determines current status -- not "does a clock-in exist today". Shift
  // and break are independent timelines sharing this table, so each status
  // is derived from its OWN type-filtered latest mark, not the overall
  // most-recent mark (which could be a break event either way).
  const marks = historyQuery.data ?? [];

  /**
   * Break used against the allowance, and what that costs.
   *
   * The rule is the server's (shared/shiftPolicy.js) and this mirrors its
   * arithmetic rather than inventing a second one: overrun is owed back minute
   * for minute, never rounded up to a block.
   *
   * profile.shift is null for an employee on no template, and so is the
   * allowance. That means NO POLICY, not zero minutes -- the whole card stays
   * hidden rather than telling somebody unrostered that they owe back their
   * lunch.
   */
  const breakUsage = useMemo(() => {
    const allowance = profile?.shift?.breakAllowanceMinutes ?? null;
    if (allowance === null || allowance === undefined) return null;

    // Closed breaks only. The one running now is not spent yet.
    const today = summariseDay(toLocalDateKey(), marks);
    const used = today.breakMinutes ?? 0;
    const overrun = Math.max(0, used - allowance);

    let endsAt: string | null = profile?.shiftEnd ? String(profile.shiftEnd).slice(0, 5) : null;
    if (endsAt && overrun > 0) {
      const [h, m] = endsAt.split(':').map(Number);
      const total = (h * 60 + m + overrun) % 1440;
      endsAt = `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
    }
    return { allowance, used, overrun, endsAt, remaining: Math.max(0, allowance - used) };
  }, [marks, profile?.shift?.breakAllowanceMinutes, profile?.shiftEnd]);
  const latestShiftMark = getLatestMarkOfTypes(marks, SHIFT_TYPES);
  const latestBreakMark = getLatestMarkOfTypes(marks, BREAK_TYPES);
  const missedDay = useMissedPunchOut();
  const isCurrentlyClockedIn = latestShiftMark?.mark_type === 'clock-in';
  const isCurrentlyOnBreak = latestBreakMark?.mark_type === 'break-start';
  const lastClockIn = marks.find((m) => m.mark_type === 'clock-in');
  const lastClockOut = marks.find((m) => m.mark_type === 'clock-out');
  /* The store of the shift in progress: where a team lead's break, and by default their punch out, belongs. */
  const openShiftStoreCode = isCurrentlyClockedIn ? (punchStore.openStoreCode ?? lastClockIn?.store_code ?? null) : null;
  const pickerInitial = pickerFor === 'clock-out' ? (openShiftStoreCode ?? store?.store_code ?? null) : (store?.store_code ?? null);
  /*
   * THE FENCE IS A SHIFT-HOURS QUESTION.
   *
   * "Outside geo-fence · 6.5 km from Ahmedabad-Devarc · needs HR approval",
   * read at half past midnight by somebody at home, is not a warning about
   * anything. Nothing is being punched, so the distance decides nothing; all
   * it does is dress where a person lives as a problem with their attendance,
   * in amber, on the first screen they see.
   *
   * During the shift it is the opposite -- it is the single most useful line
   * on the panel, because it answers whether clocking in from where you are
   * standing will go through cleanly or land on an HR queue.
   *
   * So it shows while that answer can still change something:
   *
   *   - inside the rostered window, with a lead-in for arriving early;
   *   - any time the employee is actually clocked in, which covers both
   *     running past the rostered end and starting before it;
   *   - always, for somebody on no roster at all, since there is no window to
   *     judge them against and location is all their punch is judged on.
   *
   * and it stops once the day's two marks are done, when nothing remains that
   * the answer could change.
   *
   * Hiding it loses nothing: a punch taken off-hours still comes back saying
   * it was outside the radius and is pending HR approval (clock.outsidePending),
   * so the fact arrives at the moment it means something rather than sitting
   * on screen all evening. Background location tracking is a separate thing
   * and already stops at clock-out -- shiftTimerTask bails unless the shift
   * store says clocked in and off break.
   */
  const now = useTicker();
  /*
   * Effective hours and total break so far today, for everyone -- not only
   * shifts with a break allowance. From today's marks already loaded above,
   * re-read on the same ticker, so a running shift or break keeps counting:
   * no extra request, no extra timer.
   */
  const todayTotals = useMemo(() => {
    const day = summariseDay(toLocalDateKey(now), marks, now);
    return day.firstIn ? { effective: day.effectiveMinutes, breakTaken: day.breakMinutes } : null;
  }, [marks, now]);
  const dayFinishedToday = !isCurrentlyClockedIn && !!lastClockOut;
  const shiftWindowOpen = isWithinShiftWindow(profile?.shiftStart, profile?.shiftEnd, now);
  /* The Clock In button follows the shift: closed before the window opens
     and once the shift is over, with the reason on screen. The server
     enforces the same rule, so this is the polite version, not the lock. */
  const clockWindow = !isCurrentlyClockedIn && !dayFinishedToday ? clockInWindow(profile?.shiftStart, profile?.shiftEnd, now) : null;
  const clockInBlocked = clockWindow !== null && clockWindow.state !== 'open';
  const clockInBlockedText =
    clockWindow?.state === 'not-started'
      ? t('clock.notYet', { shift: profile?.shift?.name ?? '', opensAt: formatClockTime(clockWindow.opensAt) })
      : clockWindow?.state === 'over'
        ? t('clock.shiftOver')
        : null;
  const fenceMatters =
    !dayFinishedToday && (isCurrentlyClockedIn || shiftWindowOpen !== false);
  const lastBreakStart = marks.find((m) => m.mark_type === 'break-start');
  const lastBreakEnd = marks.find((m) => m.mark_type === 'break-end');

  /*
   * WHAT IS WRONG WITH LOCATION, IN WORDS THAT FIT THIS PHONE.
   *
   * The switched-off message used to give the iPhone path (Settings › Privacy
   * & Security › Location Services) on every phone, Android included, where
   * no such page exists. Android now gets its own sentence and a Turn on
   * button that shows the system dialog in place; iOS keeps the path, because
   * iOS will not let an app switch Location on or link to that page.
   */
  type LocationProblem = Exclude<LocationStatus, 'ready' | 'checking' | 'not-asked'>;
  const locationProblem: LocationProblem | null =
    location.status === 'ready' || location.status === 'checking' || location.status === 'not-asked'
      ? null
      : location.status;
  const locationCopy = (st: LocationProblem) => {
    switch (st) {
      case 'services-off':
        return {
          title: t('clock.locationOff'),
          detail: Platform.OS === 'android' ? t('clock.servicesOffAndroid') : t('clock.servicesOff'),
          action: Platform.OS === 'android' ? t('clock.turnOn') : t('common.openSettings'),
        };
      case 'denied':
        return { title: t('clock.permissionNeeded'), detail: t('clock.locationDenied'), action: t('clock.allow') };
      case 'blocked':
        return { title: t('clock.permissionNeeded'), detail: t('clock.blockedSteps'), action: t('common.openSettings') };
      default:
        return { title: t('clock.locationUnavailable'), detail: t('clock.locationFailed'), action: t('common.retry') };
    }
  };
  const fixLocation = useCallback(async () => {
    setFixing(true);
    try {
      return await location.fix();
    } finally {
      setFixing(false);
    }
  }, [location]);

  const distanceMetres =
    coords && store?.lat && store?.lng
      ? haversineDistance(coords.latitude, coords.longitude, parseFloat(store.lat), parseFloat(store.lng))
      : null;
  // Same accuracy-aware rule as the server, so a rough indoor fix does not
  // show "outside" for a punch the server will accept.
  const insideFence =
    distanceMetres != null && store ? isWithinFence(distanceMetres, store.geofence_radius_m, coords?.accuracy) : null;
  /*
   * TEAM LEADS ARE GEO-TAGGED ONLY. Their punches are approved wherever they
   * are (the server's fence-exempt roles) and being away from the store is
   * not an alert for them -- they move between stores. So the panel records
   * where they are without the in/out verdict, and never says "needs HR
   * approval" about a punch that will not need it.
   */
  const geoTagOnly = isLead;
  // The drawing needs a definite inside/outside. Before a fix arrives there
  // is no answer, and `false` would draw the dot as OUT of the fence -- an
  // amber ring and a warning tint for a state that is merely unknown. For a
  // geo-tagged-only lead, anywhere is fine, so the dot is never drawn amber.
  const insideForMap = insideFence === true || (geoTagOnly && distanceMetres != null);

  // A deep link that already knows the direction: open the camera the moment
  // it is safe to, rather than landing here and asking for a decision the
  // caller has made. Home used to be the only caller and now punches in place,
  // so nothing passes this today -- kept because the param is part of the
  // Attendance route's contract and a notification or shortcut is the obvious
  // next caller.
  //
  // "Safe to" is exactly the condition the button below disables itself on --
  // this mirrors that check rather than skipping it, so autoPunch can never
  // fire a punch the manual button would have refused (already clocked in,
  // no fix yet, mid-break on an end-shift). It waits for today's history to
  // load rather than trusting Home's snapshot of it, because the two screens
  // read that state independently and a moment can pass between them.
  //
  // The ref makes this a true one-shot within this mount: without it, every
  // re-render while still waiting on a condition (e.g. no coords yet) would
  // re-enter the effect, and the moment the condition clears it could double
  // fire before React commits the state update that is meant to prevent that.
  const autoPunchFired = useRef(false);
  useEffect(() => {
    if (!autoPunch || autoPunchFired.current || pendingAction || phoneBlocked) return;
    if (!coords || historyQuery.isLoading) return;
    const wouldBeDisabled =
      autoPunch === 'clock-in' ? isCurrentlyClockedIn : !isCurrentlyClockedIn || isCurrentlyOnBreak;
    if (wouldBeDisabled) return;
    autoPunchFired.current = true;
    onAutoPunchStarted?.();
    punchCoords.current = coords;
    setPendingAction(autoPunch);
  }, [autoPunch, coords, historyQuery.isLoading, isCurrentlyClockedIn, isCurrentlyOnBreak, onAutoPunchStarted, pendingAction, phoneBlocked]);

  const punchMutation = useMutation({
    mutationFn: async (filePath: string) => {
      if (!employee || !store) throw new Error('Missing required data');
      /* Location goes with a clock-in and with nothing else. The permission
         screen says "your location when you clock in", and the server would
         discard a clock-out's coordinates regardless — so a clock-out neither
         waits for a fix nor sends one. */
      const at = punchCoords.current ?? coords;
      if (pendingAction === 'clock-in' && !at) throw new Error('Missing required data');
      const input = {
        employee_id: employee.id,
        // A team lead's punch names the store they picked for it.
        store_code: isLead ? (punchStoreCode.current ?? store.store_code) : store.store_code,
        ...(pendingAction === 'clock-in' && at
          ? { latitude: at.latitude, longitude: at.longitude, accuracy_m: at.accuracy ?? null }
          : {}),
        device_id: 'mobile-app',
        selfieFilePath: filePath,
      };
      return pendingAction === 'clock-in' ? clockIn(input) : clockOut(input);
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['attendance-today', employee?.id] });
      if (pendingAction === 'clock-in') {
        setClockedIn(result.attendance.store_code, result.attendance.timestamp);
      } else {
        setClockedOut();
        // Directly, as well as through useClockOutReminderEffect: a reminder
        // for a shift that has just ended must not depend on a re-render.
        void cancelClockOutReminder().catch(() => {});
        void cancelBreakReminder().catch(() => {});
      }
      const isPending = result.attendance.approval_status === 'pending-approval';
      // No mid-shift geofence polling in this runtime (Expo Go, web, and iOS,
      // which has no shift timer). Said on the receipt rather than left for
      // someone to infer later from an attendance report with holes in it.
      const unverified = noMidShiftCheckLabel
        ? ' ' + tr('clock.noMidShift', { runtime: noMidShiftCheckLabel })
        : '';
      const tone = isPending || noMidShiftCheckLabel ? 'warning' : 'success';
      // Told now, not found by HR later: how late the clock-in was, or how
      // far past the rostered end the clock-out is.
      const late = pendingAction === 'clock-in' && (result.lateByMinutes ?? 0) > 0
        ? ' ' + tr('clock.lateBy', { duration: formatDuration(result.lateByMinutes ?? 0) })
        : '';
      const over = pendingAction === 'clock-out' && (result.pastEndMinutes ?? 0) > 0
        ? ' ' + tr('clock.pastEnd', { duration: formatDuration(result.pastEndMinutes ?? 0) })
        : '';
      // This clock-in registered the phone (it had none): said once, here.
      const phoneJustRegistered =
        pendingAction === 'clock-in' && phoneStatus.data?.state === 'unregistered' && phoneStatus.data.mode !== 'off';
      const registered = phoneJustRegistered ? ' ' + tr('phone.nowRegistered') : '';
      if (phoneJustRegistered) setTimeout(() => void refreshPhone(), 1500);
      const text =
        (isPending
          ? tr('clock.outsidePending')
          : pendingAction === 'clock-in'
            ? tr('clock.shiftStarted')
            : tr('clock.shiftEnded')) + late + over + unverified + registered;
      setBanner({ tone: late ? 'warning' : tone, text });
      const note = [
        late.trim(),
        over.trim(),
        isPending ? tr('result.sentForApproval') : '',
      ].filter(Boolean).join(' ');
      setOutcome({
        ok: true,
        title: tr(pendingAction === 'clock-in' ? 'result.punchedIn' : 'result.punchedOut'),
        time: formatTime(result.attendance.timestamp),
        note: note || undefined,
      });
      setPendingAction(null);
    },
    onError: (err) => {
      // The one that was invisible. A punch that did not land is the single
      // most important thing this screen ever has to say.
      const code = getApiErrorCode(err);
      // HR took that store off the lead since the list was read: re-read it, so the next pick is right.
      if (code === 'STORE_NOT_ASSIGNED') {
        punchStoreCode.current = null;
        void useAuthStore.getState().refreshProfile();
      }
      // A genuine appearance change reads exactly like these two codes on
      // the phone -- a mismatch, or the lockout a run of them trips -- and
      // "try again" is not the fix for either. Point at the one self-service
      // door left now that enrolFace() refuses to silently replace a
      // registered face (see KycCard.tsx / FaceChangeRequestScreen.tsx).
      const faceChangeHint =
        code === 'FACE_NOT_RECOGNISED' || code === 'FACE_LOCKED_OUT' ? ' ' + tr('clock.faceChangeHint') : '';
      const text = getApiErrorMessage(err) + faceChangeHint;

      /*
       * Refused because the server's day has moved on: this screen, or a selfie
       * taken before midnight, still believed in yesterday's shift. Trying again
       * cannot work; a correction can. The open day is the one this panel is
       * still showing, or yesterday's once it has refreshed.
       */
      if (code === 'NO_CLOCK_IN') {
        const openDay = isCurrentlyClockedIn ? latestShiftMark?.mark_date.slice(0, 10) : missedDay;
        const title = tr('clock.noPunchInTitle');
        setBanner({ tone: 'warning', text: title });
        setOutcome({
          ok: false,
          title,
          ...(openDay
            ? {
                reason: tr('clock.missedOutBody', { date: formatDate(`${openDay}T12:00:00`) }),
                action: {
                  label: tr('clock.raiseCorrection'),
                  onPress: () => {
                    setOutcome(null);
                    navigation.navigate('Attendance', {
                      screen: 'AttendanceHome',
                      params: { tab: 'regularise', date: openDay },
                    });
                  },
                },
              }
            : {}),
        });
        setPendingAction(null);
        queryClient.invalidateQueries({ queryKey: ['attendance-today'] });
        return;
      }

      setBanner({ tone: 'warning', text });
      const action = pendingAction === 'clock-out' ? 'clock-out' : 'clock-in';
      // Retrying cannot fix these: HR, the phone check, an update or onboarding can.
      const retryable = !(
        code === 'FACE_LOCKED_OUT' || code === 'APP_UPDATE_REQUIRED' || code === 'ONBOARDING_INCOMPLETE' || code?.startsWith('PHONE_')
      );
      setOutcome({
        ok: false,
        title: tr(
          code === 'FACE_NOT_RECOGNISED' ? 'result.faceNotMatched'
            : code === 'FACE_NOT_DETECTED' ? 'result.noFace'
              : code === 'FACE_LOCKED_OUT' ? 'result.lockedOut'
                : action === 'clock-in' ? 'result.notIn' : 'result.notOut'
        ),
        reason: text,
        onRetry: retryable
          ? () => {
              setOutcome(null);
              reuseStore.current = code !== 'STORE_NOT_ASSIGNED';
              // After this card has faded out: a camera Modal presented while
              // another is still closing is dropped on iOS (see cameraDismissed).
              setTimeout(() => openPunchRef.current(action), 450);
            }
          : undefined,
      });

      /**
       * Always the full close, for every error code including
       * FACE_NOT_DETECTED/FACE_NOT_RECOGNISED -- same as every punch
       * failure before face verification existed.
       *
       * This used to reopen the camera immediately on those two codes
       * (clearing `captured` while leaving `pendingAction` set), reasoning
       * that a same-second retry can plausibly fix a bad-light or wrong-
       * angle mismatch. Reverted: that remounts CameraCaptureScreen right
       * behind the previous instance's teardown, on Android, with no delay
       * -- a real camera-resource race, and the one plausible explanation
       * for a crash a live device test hit immediately after a face
       * mismatch. The saved tap is not worth a flow that can crash instead
       * of showing the refusal. The banner already set above still tells
       * the employee why, and tapping Clock In again is the same one extra
       * step every other punch failure already asks for.
       */
      setPendingAction(null);

      // Onboarding regressed since the tabs opened (HR un-approved the
      // record, a check was reset). Re-asking the gate swaps the tabs for
      // the checklist, which is the screen that says what to do about it.
      if (code === 'ONBOARDING_INCOMPLETE') {
        queryClient.invalidateQueries({ queryKey: onboardingGateQueryKey(employee?.id) });
      }
      // The phone check refused it: re-ask, so the panel shows why and what to do.
      if (code?.startsWith('PHONE_')) void refreshPhone();
      // This build is too old: re-read the minimum, so the update screen takes over.
      if (code === 'APP_UPDATE_REQUIRED') void queryClient.invalidateQueries({ queryKey: ['health-deps'] });
    },
  });

  // Breaks carry no selfie and no location -- so no camera step, no wait for
  // a fix, and no background-permission gate (that gate exists to support the
  // mid-shift location poll, which is already running once the employee is
  // clocked in and is what still confirms presence during a break).
  const breakMutation = useMutation({
    mutationFn: async (action: 'break-start' | 'break-end') => {
      if (!employee || !store) throw new Error('Missing required data');
      const input = {
        employee_id: employee.id,
        // A break belongs to the store the shift is at, which for a team lead may not be the one on screen.
        store_code: isLead ? (openShiftStoreCode ?? store.store_code) : store.store_code,
        device_id: 'mobile-app',
      };
      return action === 'break-start' ? startBreak(input) : endBreak(input);
    },
    onSuccess: (result, action) => {
      queryClient.invalidateQueries({ queryKey: ['attendance-today', employee?.id] });
      // Stops/resumes background location polling immediately -- tracking
      // should only run while the employee is expected to be inside the
      // store, not while on a break.
      if (action === 'break-start') {
        setOnBreak();
      } else {
        setOffBreak();
      }
      const isPending = result.attendance.approval_status === 'pending-approval';
      setBanner({
        tone: isPending ? 'warning' : 'success',
        text: isPending
          ? tr('clock.outsidePending')
          : action === 'break-start'
            ? tr('clock.breakStarted')
            : tr('clock.breakEnded'),
      });
    },
    onError: (err) => {
      setBanner({ tone: 'warning', text: getApiErrorMessage(err) });
      if (getApiErrorCode(err)?.startsWith('PHONE_')) void refreshPhone();
      if (getApiErrorCode(err) === 'STORE_NOT_ASSIGNED') void useAuthStore.getState().refreshProfile();
    },
  });

  /**
   * A tap on Punch In or Punch Out: check Location first, THEN the camera.
   *
   * Checked on every tap, not trusted from the last read -- Location can be
   * switched off from the quick-settings panel at any moment without the app
   * hearing about it, and finding out after the selfie means taking it again.
   *
   * Punch In needs a position and stops without one, saying why and offering
   * the fix; when the fix works (Android's dialog accepted, permission
   * granted, a fix found) it carries straight on to the camera, so fixing it
   * costs no second tap. Punch Out is not judged on position -- the server
   * discards a clock-out's coordinates -- so Location being off is said, with
   * the fix offered, but never stands between somebody and ending their shift.
   */
  const openPunch = useCallback(
    async (action: 'clock-in' | 'clock-out') => {
      if (preparing || pendingAction || punchMutation.isPending || pickerFor) return;
      if (phoneBlocked) {
        setToast({ tone: 'warning', text: phoneRefusalText });
        return;
      }
      /*
       * TEAM LEADS: WHICH STORE, BEFORE ANYTHING ELSE.
       *
       * Asked before the location check and the camera, so nobody takes a
       * selfie for the wrong store. One store: no question. Cancelling the
       * sheet cancels the punch. The answer is remembered as the next default.
       */
      let siteName = store?.name;
      if (isLead) {
        const keep = reuseStore.current && !!punchStoreCode.current;
        reuseStore.current = false;
        if (!keep) {
          const code = punchStore.sites.length === 1 ? punchStore.sites[0].store_code : await askStore(action);
          if (!code) return;
          punchStoreCode.current = code;
        }
        const picked = punchStore.sites.find((s) => s.store_code === punchStoreCode.current);
        siteName = picked?.name ?? siteName;
        if (punchStoreCode.current) punchStore.choose(punchStoreCode.current);
      }
      setPreparing(action);
      try {
        if (action === 'clock-in') {
          const result = await location.ensureFix();
          if (result.status === 'ready' && result.coords) {
            punchCoords.current = result.coords;
            // Asked here, before the camera, rather than after the selfie
            // (STORE-008): whatever the answer, the clock-in goes ahead.
            bgGranted.current = await askBackgroundLocation();
            setPendingAction('clock-in');
            return;
          }
          if (result.status === 'ready') return;
          const problem: LocationProblem =
            result.status === 'checking' || result.status === 'not-asked' ? 'no-fix' : result.status;
          const copy = locationCopy(problem);
          Alert.alert(
            t('clock.inNeedsLocationTitle'),
            t('clock.inNeedsLocationBody', { site: siteName ?? t('clock.yourSite') }) + '\n\n' + copy.detail,
            [
              { text: t('common.cancel'), style: 'cancel' },
              {
                text: copy.action,
                onPress: async () => {
                  const after = await fixLocation();
                  // Fixed in place (Android dialog, permission, a fix) -- carry
                  // on to the camera rather than asking for another tap.
                  if (after === 'ready') void openPunch('clock-in');
                },
              },
            ]
          );
          return;
        }

        const access = await location.checkAccess();
        if (access === 'ok') {
          punchCoords.current = null;
          bgGranted.current = true;
          setPendingAction('clock-out');
          return;
        }
        const copy = locationCopy(
          access === 'ready' || access === 'checking' || access === 'not-asked' ? 'no-fix' : access
        );
        Alert.alert(t('clock.outLocationOffTitle'), t('clock.outLocationOffBody'), [
          { text: copy.action, onPress: () => void fixLocation() },
          {
            text: t('clock.punchOutAnyway'),
            onPress: () => {
              punchCoords.current = null;
              bgGranted.current = true;
              setPendingAction('clock-out');
            },
          },
        ]);
      } finally {
        setPreparing(null);
      }
    },
    // locationCopy and t are plain render-scoped helpers, so they are always
    // current; the state and values the handler itself reads are listed.
    [preparing, pendingAction, punchMutation.isPending, pickerFor, location, fixLocation, store?.name, phoneBlocked, phoneRefusalText, isLead, punchStore.sites, punchStore.choose, askStore]
  );
  openPunchRef.current = (action) => void openPunch(action);

  // "Allow all the time" location access powers the periodic mid-shift
  // geofence check (useLocationPollingEffect) once the employee is clocked in.
  // Android only lets an app prompt for background access once foreground
  // access is granted, which is why this runs after ensureFix has succeeded.
  // iOS has the same two-step rule, and runs the same check through
  // background location updates (src/tasks/iosShiftLocationTask.ts).
  /**
   * Background location, for a clock-in, BEFORE the camera (STORE-008).
   *
   * This used to run after the selfie, and "Not now" on the disclosure then
   * cancelled the punch and threw the selfie away -- for a clock-out too.
   * Google's reviewer checks exactly that decline, and a clock-out blocked by
   * a permission it does not even use is worse still. Now:
   *
   *   - it is asked only when clocking IN, since the mid-shift check is the
   *     only thing that uses it and a clock-out ends that check;
   *   - it is asked before the camera, so nobody has done the liveness step
   *     only to be stopped at a dialog;
   *   - "Not now", or refusing the system prompt, still records the punch.
   *     The mid-shift checks simply do not run, and the receipt says so.
   *
   * The disclosure still comes before the system prompt, as Play requires,
   * and only where the check exists (the Android shift timer, the iOS
   * background location task): Expo Go and web have nothing to disclose and
   * nothing to ask for.
   *
   * Returns whether the checks will run.
   */
  const askBackgroundLocation = async (): Promise<boolean> => {
    if (!hasMidShiftChecks) return true;
    try {
      const existing = await Location.getBackgroundPermissionsAsync();
      if (existing.status === 'granted') return true;
      const agreed = await askDisclosure();
      if (!agreed) return false;
      const bg = await Location.requestBackgroundPermissionsAsync();
      return bg.status === 'granted';
    } catch (err) {
      // No background location in this runtime -- a denial, not a failure.
      console.warn('[ClockPanel] background location is unavailable in this runtime', err);
      return false;
    }
  };

  const handleCaptured = async (filePath: string) => {
    // First statement, before anything that can await: the frame is saved, so
    // the camera has no further job and must not block what comes next.
    setCaptured(true);
    // The face-check overlay is a Modal too, and on iOS one presented while
    // another is still animating out is dropped.
    await waitForCameraToClose();

    const action = pendingAction;
    punchMutation.mutate(filePath);

    // Said now rather than discovered later: this shift will have no
    // mid-shift presence checks. The punch itself has been sent regardless.
    if (action === 'clock-in' && !bgGranted.current && hasMidShiftChecks) {
      Alert.alert(tr('clock.bgOffTitle'), tr('clock.bgOffBody'), [
        { text: tr('common.close'), style: 'cancel' },
        { text: tr('common.openSettings'), onPress: () => Linking.openSettings() },
      ]);
    }
  };

  useEffect(() => {
    if (!pendingAction) setCaptured(false);
  }, [pendingAction]);

  /*
   * Location is worth raising while a clock-in is still on offer -- including
   * before the window opens, so it can be fixed before it is needed -- and not
   * once the day's punching is done or the shift is over.
   */
  const showLocationBanner =
    !!locationProblem && !isCurrentlyClockedIn && !dayFinishedToday && clockWindow?.state !== 'over';
  const locationBanner = showLocationBanner && locationProblem ? (
    <StatusBanner
      tone="bad"
      icon="location-outline"
      title={locationCopy(locationProblem).title}
      detail={locationCopy(locationProblem).detail}
      action={{
        label: locationCopy(locationProblem).action,
        onPress: () => void fixLocation(),
        busy: fixing,
      }}
    />
  ) : null;

  /* What each tile says when it cannot be pressed -- the reason, not the
     usual hint, so a greyed tile is never a mystery. */
  const clockInNote =
    clockWindow?.state === 'not-started'
      ? t('clock.opensAt', { time: formatClockTime(clockWindow.opensAt) })
      : clockWindow?.state === 'over'
        ? t('clock.shiftOverShort')
        : locationProblem
          ? t('clock.tapFixLocation')
          : null;
  const clockOutNote = !isCurrentlyClockedIn
    ? t('clock.punchInFirst')
    : isCurrentlyOnBreak
      ? t('clock.endBreakShort')
      : null;
  const busyAction = preparing ?? (punchMutation.isPending ? pendingAction : null);
  const busyLabel =
    preparing === 'clock-in' ? t('clock.locating') : t('common.checking');

  if (!employee) return null;
  /* A team lead with no store yet cannot punch: HR assigns the stores they visit. */
  if (isLead && punchStore.sites.length === 0) {
    return (
      <View style={styles.wrap}>
        <StatusBanner tone="warn" icon="storefront-outline" title={t('clock.noStoresTitle')} detail={t('clock.noStoresBody')} />
      </View>
    );
  }
  if (!store) return null;

  return (
    <View style={styles.wrap}>
      {isLead ? (
        <StorePickerSheet
          visible={pickerFor !== null}
          action={pickerFor ?? 'clock-in'}
          sites={punchStore.sites}
          initial={pickerInitial}
          openStoreCode={openShiftStoreCode}
          onConfirm={settleStore}
          onCancel={() => settleStore(null)}
        />
      ) : null}

      <BackgroundLocationDisclosure
        visible={disclosureVisible}
        onAccept={() => settleDisclosure(true)}
        onDecline={() => settleDisclosure(false)}
      />

      {banner && (
        <View style={[styles.banner, banner.tone === 'success' ? styles.bannerSuccess : styles.bannerWarning]}>
          <Text style={styles.bannerText}>{banner.text}</Text>
        </View>
      )}

      {/* CAN THIS PUNCH LAND? Two lines, before anything else.
          The connection and the fence are the two things that decide whether a
          mark is recorded cleanly, and both are worth knowing before the
          camera opens rather than after it closes. */}
      <StatusBanner
        tone={reachability === 'offline' ? 'bad' : reachability === 'online' ? 'ok' : 'muted'}
        icon={
          reachability === 'offline'
            ? 'cloud-offline-outline'
            : reachability === 'online'
              ? 'checkmark-circle'
              : 'ellipsis-horizontal-circle-outline'
        }
        title={
          reachability === 'offline'
            ? t('net.offline')
            : reachability === 'online'
              ? t('net.online')
              : t('net.checking')
        }
        detail={reachability === 'offline' ? t('net.offlineDetail') : null}
      />

      {/* TEAM LEADS: the store this punch is for, and the way to change it. The
          location is recorded against it, never judged by its fence. While a
          shift is open it is that shift's store (changed at punch out). */}
      {isLead ? (
        <View style={styles.storeRow}>
          <View style={styles.storeRowText}>
            <Text style={styles.storeRowLabel}>
              {isCurrentlyClockedIn ? t('clock.shiftAt') : t('clock.workingAt')}
            </Text>
            <Text style={styles.storeRowName} numberOfLines={1}>{storeLabel(store)}</Text>
            <Text style={styles.storeRowNote}>{t('clock.recordedAtStore')}</Text>
          </View>
          {!isCurrentlyClockedIn && punchStore.sites.length > 1 ? (
            <Pressable
              onPress={() => void askStore('change').then((code) => { if (code) punchStore.choose(code); })}
              accessibilityRole="button"
              accessibilityLabel={t('clock.changeStore')}
              style={({ pressed }) => [styles.storeRowChange, pressed && { opacity: 0.7 }]}
            >
              <Text style={styles.storeRowChangeText}>{t('clock.changeStore')}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {/* Kept, but folded into the shift line below the tiles rather than
          leading the screen -- which shift you are on is context, not the
          question you opened the page to answer. On Home the hero above
          already says both, so this would be the same sentence twice. */}
      {compact ? null : (
      <View style={[styles.hero, isCurrentlyClockedIn && styles.heroOn, styles.heroCompact]}>
        <View style={styles.heroTop}>
          <View style={[styles.heroDot, isCurrentlyClockedIn ? styles.heroDotOn : styles.heroDotOff]} />
          <Text style={[styles.heroState, isCurrentlyClockedIn && styles.heroStateOn]}>
            {isCurrentlyOnBreak
              ? t('shift.onBreak')
              : isCurrentlyClockedIn
                ? t('shift.onShift')
                : t('shift.notClockedIn')}
          </Text>
        </View>
        <Text style={styles.heroShift}>
          {formatShift(profile?.shift?.name, profile?.shiftStart, profile?.shiftEnd, t('shift.noRoster'))}
        </Text>
        {lastClockIn && isCurrentlyClockedIn ? (
          <Text style={styles.heroSince}>
            {t('clock.since', { time: formatTime(lastClockIn.timestamp) })}
          </Text>
        ) : null}
      </View>
      )}

      {compact ? null : (
      <TourTarget id="clock-location">
      <View style={styles.geoBlock}>
        {/* The error outranks the fence, but only while a fix still buys
            something. A missing fix disables Start Shift (End Shift no longer
            waits on one -- a clock-out is not judged on location), so for as
            long as a clock-in is still on offer this has to say why: a dead
            button with no explanation is worse than the banner. Once the
            employee is clocked in nothing is waiting on a fix except the
            periodic check, which reports for itself. */}
        {locationBanner ? (
          locationBanner
        ) : !fenceMatters ? null : (
          <>
            <StatusBanner
              tone={distanceMetres == null ? 'muted' : insideFence || geoTagOnly ? 'ok' : 'warn'}
              icon={
                distanceMetres == null
                  ? 'ellipsis-horizontal-circle-outline'
                  : geoTagOnly
                    ? 'location'
                    : insideFence
                      ? 'checkmark-circle'
                      : 'location-outline'
              }
              title={
                distanceMetres == null
                  ? t('map.locating')
                  : geoTagOnly
                    ? t('clock.geoTagged')
                    : insideFence
                      ? t('clock.insideFence')
                      : t('clock.outsideFence')
              }
              // Formatted, because "438636m from" is a number nobody can read
              // at a glance and the distance is the whole point of the line.
              detail={
                distanceMetres == null
                  ? null
                  : t(geoTagOnly ? 'clock.geoTaggedDetail' : insideFence ? 'clock.insideDetail' : 'clock.outsideDetail', {
                      distance: formatDistance(distanceMetres),
                      site: store?.name ?? t('clock.yourSite'),
                    })
              }
            />

            {/* The fence over a real map, falling back to the drawn one when
                the site has no coordinates. GeofenceMap picks; both take the
                same distance, so the card always agrees with the line above
                it. lat/lng arrive as strings from the API -- Number() on an
                absent one gives NaN, so check before converting, not after. */}
            <GeofenceMap
              distanceMetres={distanceMetres}
              radiusMetres={store?.geofence_radius_m ?? 0}
              inside={insideForMap}
              siteName={store?.name ?? t('clock.yourSite')}
              siteLat={store?.lat != null ? Number(store.lat) : null}
              siteLng={store?.lng != null ? Number(store.lng) : null}
              userLat={coords?.latitude ?? null}
              userLng={coords?.longitude ?? null}
            />
          </>
        )}
      </View>
      </TourTarget>
      )}

      {/* What the break allowance is, and what it has cost so far. Shown
          whenever a policy exists -- an employee who has not taken a break
          yet still benefits from knowing the ceiling before they start one,
          which is the whole reason this moved here from Profile: it is an
          attendance fact, read where a break is actually taken, not a
          three-part breakdown (lunch/tea/tea) that reads as furniture on a
          profile page nobody opens mid-shift. */}
      {(breakUsage || todayTotals) && !compact && (
        <View style={[styles.breakCard, breakUsage && breakUsage.overrun > 0 && styles.breakCardOver]}>
          {todayTotals && (
            <View style={styles.breakCardRow}>
              <Text style={styles.breakCardLabel}>{t('day.effectiveHours')}</Text>
              <Text style={styles.breakCardValue}>{formatDuration(todayTotals.effective)}</Text>
            </View>
          )}
          {/* With an allowance, "Break used X of Y" below already says it. */}
          {todayTotals && !breakUsage && (
            <View style={styles.breakCardRow}>
              <Text style={styles.breakCardLabel}>{t('day.totalBreak')}</Text>
              <Text style={styles.breakCardValue}>{formatDuration(todayTotals.breakTaken)}</Text>
            </View>
          )}
          {breakUsage && (
            <>
              <View style={styles.breakCardRow}>
                <Text style={styles.breakCardLabel}>
                  {breakUsage.used > 0 ? t('clock.breakUsed') : t('clock.breakMax')}
                </Text>
                <Text style={styles.breakCardValue}>
                  {breakUsage.used > 0
                    ? t('clock.breakUsedOf', { used: breakUsage.used, allowance: breakUsage.allowance })
                    : t('clock.breakMaxMinutes', { allowance: breakUsage.allowance })}
                </Text>
              </View>
              {breakUsage.used > 0 &&
                (breakUsage.overrun > 0 ? (
                  <Text style={styles.breakCardOverText}>
                    {t('clock.breakOver', { overrun: breakUsage.overrun, endsAt: formatClockTime(breakUsage.endsAt) })}
                  </Text>
                ) : (
                  <Text style={styles.breakCardLeft}>
                    {t('clock.breakLeft', { remaining: breakUsage.remaining })}
                  </Text>
                ))}
            </>
          )}
        </View>
      )}

      {/* On Home the map and the fence block are left out, but a Location
          problem is not: it is the reason Punch In will stop, and it has to
          be said where Punch In is. */}
      {compact ? locationBanner : null}

      {/* BOTH ENDS OF THE SHIFT, side by side. The finished one keeps its
          answer on screen instead of disappearing -- see PunchTiles. */}
      {phoneBlocked && phoneStatus.data ? (
        <PhoneBlockedCard status={phoneStatus.data} onOpen={openPhone} />
      ) : null}

      {clockInBlockedText ? (
        <View style={[styles.banner, styles.bannerMuted]}>
          <Text style={styles.bannerText}>{clockInBlockedText}</Text>
        </View>
      ) : null}

      {/* One registration only: Home and Attendance can both be mounted, and
          two views claiming `clock-action` would leave the tour spotlighting
          whichever registered last -- possibly the one on the other tab. */}
      {compact ? (
        <View>
      <PunchTiles
        clockedIn={isCurrentlyClockedIn}
        clockInAt={lastClockIn ? formatTime(lastClockIn.timestamp) : null}
        clockOutAt={lastClockOut ? formatTime(lastClockOut.timestamp) : null}
        // Both go through openPunch, which re-checks Location on every tap.
        onClockIn={() => void openPunch('clock-in')}
        onClockOut={() => void openPunch('clock-out')}
        // Only the shift window greys Punch In out. A Location problem leaves
        // it pressable -- the tap is how it gets fixed -- and marks it instead.
        clockInDisabled={clockInBlocked}
        clockInAttention={!!locationProblem}
        clockInNote={clockInNote}
        // A break must be ended before the shift can be.
        clockOutDisabled={isCurrentlyClockedIn && isCurrentlyOnBreak}
        clockOutNote={clockOutNote}
        // Busy from the tap (location check) until the request answers.
        pending={busyAction}
        pendingLabel={busyLabel}
        labels={{
          /* The BUTTONS say punch; the day detail keeps clock-in/clock-out
             for the marks themselves, which is what the stored mark_type is
             called and what a dispute is read out from. */
          clockIn: t('punch.in'),
          clockOut: t('punch.out'),
          doneAt: (time) => t('clock.doneAt', { time }),
          startHint: t('clock.startHint'),
          endHint: t('clock.endHint'),
          processing: t('common.checking'),
        }}
      />
        </View>
      ) : (
        <TourTarget id="clock-action">
      <PunchTiles
        clockedIn={isCurrentlyClockedIn}
        clockInAt={lastClockIn ? formatTime(lastClockIn.timestamp) : null}
        clockOutAt={lastClockOut ? formatTime(lastClockOut.timestamp) : null}
        // Both go through openPunch, which re-checks Location on every tap.
        onClockIn={() => void openPunch('clock-in')}
        onClockOut={() => void openPunch('clock-out')}
        // Only the shift window greys Punch In out. A Location problem leaves
        // it pressable -- the tap is how it gets fixed -- and marks it instead.
        clockInDisabled={clockInBlocked}
        clockInAttention={!!locationProblem}
        clockInNote={clockInNote}
        // A break must be ended before the shift can be.
        clockOutDisabled={isCurrentlyClockedIn && isCurrentlyOnBreak}
        clockOutNote={clockOutNote}
        // Busy from the tap (location check) until the request answers.
        pending={busyAction}
        pendingLabel={busyLabel}
        labels={{
          /* The BUTTONS say punch; the day detail keeps clock-in/clock-out
             for the marks themselves, which is what the stored mark_type is
             called and what a dispute is read out from. */
          clockIn: t('punch.in'),
          clockOut: t('punch.out'),
          doneAt: (time) => t('clock.doneAt', { time }),
          startHint: t('clock.startHint'),
          endHint: t('clock.endHint'),
          processing: t('common.checking'),
        }}
      />
        </TourTarget>
      )}

      {isCurrentlyClockedIn && (
        <View style={styles.actionsRow}>
          <Button
            title={isCurrentlyOnBreak ? t('clock.endBreak') : t('clock.startBreak')}
            variant="outline"
            onPress={() =>
              phoneBlocked
                ? setToast({ tone: 'warning', text: phoneRefusalText })
                : breakMutation.mutate(isCurrentlyOnBreak ? 'break-end' : 'break-start')
            }
            disabled={breakMutation.isPending}
          />
        </View>
      )}

      {isCurrentlyOnBreak && (
        <Text style={styles.geoWarning}>{t('clock.endBreakFirst')}</Text>
      )}

      {/* WHAT THE RULES ARE, said once, at the bottom.
          The design's version says "two marks a day — nothing else is required
          during your shift", which is not true of this product: breaks are
          punched too, and the shift policy counts them. The lead sentence
          therefore follows whether this employee actually has a break
          allowance, rather than repeating a line that would be wrong for
          anyone on a template. */}
      {compact ? null : (
        <InfoNote
          lead={breakUsage ? t('clock.noteLeadBreaks') : t('clock.noteLead')}
          body={t('clock.note', { tab: t('attendance.regularise') })}
        />
      )}

      {/* TODAY'S MARKS, laid out the way the day detail screen lays them out.
          This was four sentences of running text under a screen made of
          labelled figures, which made the one card carrying exact times read
          as a footnote. Same two-column shape, same arrows and colours, so
          moving between the two screens is not a change of language.

          Seconds stay. The tiles above already say "Done at 6:36 PM"; being
          able to see 6:36:51 is the entire reason this card exists, and it is
          what somebody reads out when a mark is disputed. */}
      {!compact && (lastClockIn || lastClockOut || lastBreakStart || lastBreakEnd) && (
        <Card style={styles.marksCard}>
          {(lastClockIn || lastClockOut) && (
            <View style={styles.markRow}>
              <View style={styles.markCol}>
                <Text style={styles.markLabel}>{t('mark.clock-in')}</Text>
                <View style={styles.markValue}>
                  <Ionicons name="arrow-down-outline" size={14} color={colors.success} />
                  <Text style={styles.markTime}>
                    {lastClockIn ? formatTimeWithSeconds(lastClockIn.timestamp) : '—'}
                  </Text>
                </View>
              </View>
              <View style={[styles.markCol, styles.markColRight]}>
                <Text style={styles.markLabel}>{t('mark.clock-out')}</Text>
                <View style={styles.markValue}>
                  <Ionicons name="arrow-up-outline" size={14} color={colors.danger} />
                  <Text style={styles.markTime}>
                    {lastClockOut ? formatTimeWithSeconds(lastClockOut.timestamp) : '—'}
                  </Text>
                </View>
              </View>
            </View>
          )}

          {/* The break row only appears on a day that had one, rather than
              sitting there as two em dashes on every other day. */}
          {(lastBreakStart || lastBreakEnd) && (
            <>
              {(lastClockIn || lastClockOut) && <View style={styles.markDivider} />}
              <View style={styles.markRow}>
                <View style={styles.markCol}>
                  <Text style={styles.markLabel}>{t('mark.break-start')}</Text>
                  <View style={styles.markValue}>
                    <Ionicons name="pause-outline" size={14} color={colors.warning} />
                    <Text style={styles.markTime}>
                      {lastBreakStart ? formatTimeWithSeconds(lastBreakStart.timestamp) : '—'}
                    </Text>
                  </View>
                </View>
                <View style={[styles.markCol, styles.markColRight]}>
                  <Text style={styles.markLabel}>{t('mark.break-end')}</Text>
                  <View style={styles.markValue}>
                    <Ionicons name="play-outline" size={14} color={colors.success} />
                    <Text style={styles.markTime}>
                      {lastBreakEnd ? formatTimeWithSeconds(lastBreakEnd.timestamp) : '—'}
                    </Text>
                  </View>
                </View>
              </View>
            </>
          )}
        </Card>
      )}

      <Toast state={toast} onHide={() => setToast(null)} />

      {/* THE FACE CHECK TAKES A MOMENT, AND SAYS SO.
          Matching the selfie runs on the server and takes a second or two.
          A small "Checking…" on the tile was easy to miss, and a punch that
          looks frozen gets tapped again or abandoned. So the whole screen says
          what is happening until the answer arrives. Nothing can be tapped
          underneath it, which is also what stops a second punch. */}
      <Modal
        visible={punchMutation.isPending || !!outcome}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => {
          /* Not dismissable while the punch is on its way; the answer is. */
          if (!punchMutation.isPending) setOutcome(null);
        }}
      >
        <View style={styles.overlay}>
          {outcome && !punchMutation.isPending ? (
            <PunchResult outcome={outcome} onClose={() => setOutcome(null)} />
          ) : (
            <View style={styles.overlayCard} accessibilityLiveRegion="polite" accessible>
              <ActivityIndicator size="large" color={colors.brand[700]} />
              <Text style={styles.overlayTitle}>
                {pendingAction === 'clock-out' ? t('clock.verifyingOut') : t('clock.verifyingIn')}
              </Text>
              <Text style={styles.overlayHint}>{t('clock.verifyingHint')}</Text>
            </View>
          )}
        </View>
      </Modal>

      <Modal
        visible={!!pendingAction && !captured}
        animationType="slide"
        onRequestClose={() => setPendingAction(null)}
        onDismiss={() => cameraDismissed.current?.()}
      >
        <CameraCaptureScreen
          onCancel={() => setPendingAction(null)}
          onCaptured={handleCaptured}
        />
      </Modal>
    </View>
  );
}

function makeStyles(colors: ColorScheme) {
  return StyleSheet.create({
  wrap: { gap: 12 },
  banner: { borderRadius: radii.md, padding: 12 },
  bannerSuccess: { backgroundColor: colors.successBg },
  bannerWarning: { backgroundColor: colors.warningBg },
  bannerMuted: { backgroundColor: colors.slate100 },
  bannerText: { fontSize: 11, fontWeight: '600', color: colors.slate800 },
  geoCard: { alignItems: 'center' },
  geoActions: { alignSelf: 'stretch', gap: 8, marginTop: 12 },
  geoLoading: { fontSize: 11.5, color: colors.slate500 },
  geoError: { fontSize: 11.5, color: colors.dangerText, textAlign: 'center' },
  geoStatus: { fontSize: 12.5, fontWeight: '800' },
  geoInside: { color: colors.successText },
  geoOutside: { color: colors.dangerText },
  geoDetail: { fontSize: 11, color: colors.slate500, marginTop: 4 },
  storeRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    backgroundColor: colors.brand[50], borderRadius: radii.md, padding: 12,
  },
  storeRowText: { flex: 1 },
  storeRowLabel: { fontSize: 10.5, fontWeight: '800', letterSpacing: 0.6, textTransform: 'uppercase', color: colors.slate500 },
  storeRowName: { fontSize: 15, fontWeight: '800', color: colors.textLight, marginTop: 2 },
  storeRowNote: { fontSize: 11.5, color: colors.slate500, marginTop: 2 },
  storeRowChange: { paddingVertical: 8, paddingHorizontal: 14, borderRadius: radii.pill, backgroundColor: colors.brand[700] },
  storeRowChangeText: { fontSize: 12.5, fontWeight: '800', color: colors.white },
  geoWarning: { fontSize: 11, color: colors.warningText, marginTop: 8, textAlign: 'center', fontWeight: '600' },
  actionsRow: { width: '100%' },
  breakRow: { flexDirection: 'row', gap: 12 },
  hero: {
    borderRadius: radii.lg, padding: 16, marginBottom: 12,
    backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.slate200,
  },
  heroOn: { borderColor: colors.success, backgroundColor: colors.successBg },
  // Demoted from the lead of the screen to a context row, so it loses the
  // padding that made it read as the headline.
  heroCompact: { padding: 13, marginBottom: 0 },
  heroTop: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  heroDot: { width: 8, height: 8, borderRadius: 4 },
  heroDotOn: { backgroundColor: colors.success },
  heroDotOff: { backgroundColor: colors.slate300 },
  heroState: { fontSize: 11, fontWeight: '800', color: colors.slate500, textTransform: 'uppercase', letterSpacing: 0.4 },
  heroStateOn: { color: '#047857' },
  heroShift: { fontSize: 17, fontWeight: '800', color: colors.textLight, marginTop: 6, letterSpacing: -0.3 },
  heroSince: { fontSize: 11.5, color: colors.slate500, fontWeight: '600', marginTop: 3 },

  geoRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: colors.surface, borderRadius: radii.md,
    borderWidth: 1, borderColor: colors.slate200,
    paddingHorizontal: 12, paddingVertical: 11, marginBottom: 12,
  },
  // The fence banner and its drawing are one unit; the gap is between them,
  // not around each.
  geoBlock: { gap: 10 },
  geoText: { flex: 1 },
  geoTitleOk: { fontSize: 12.5, fontWeight: '800', color: '#047857' },
  geoTitleWarn: { fontSize: 12.5, fontWeight: '800', color: '#B45309' },
  geoTitleBad: { fontSize: 12.5, fontWeight: '800', color: colors.danger },
  geoSub: { fontSize: 10.5, color: colors.slate500, fontWeight: '600', marginTop: 2 },

  breakCard: {
    borderWidth: 1, borderColor: colors.slate200, borderRadius: radii.md,
    padding: 12, marginBottom: 10, gap: 4,
  },
  breakCardOver: { borderColor: '#B45309', backgroundColor: colors.warningBg },
  breakCardRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  breakCardLabel: { fontSize: 11, fontWeight: '700', color: colors.slate500 },
  breakCardValue: { fontSize: 13, fontWeight: '800', color: colors.textLight },
  breakCardLeft: { fontSize: 11, color: colors.slate400, fontWeight: '600' },
  breakCardOverText: { fontSize: 11.5, color: '#B45309', fontWeight: '800' },
  breakButton: { flex: 1 },
  marksCard: { gap: 12 },
  markRow: { flexDirection: 'row' },
  markCol: { flex: 1, gap: 5 },
  markColRight: { alignItems: 'flex-end' },
  markLabel: { fontSize: 10.5, color: colors.slate400, fontWeight: '700' },
  markValue: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  // Tabular figures so the two columns line up rather than drifting with the
  // width of a 1 against a 7 -- these are read side by side.
  markTime: {
    fontSize: 15, fontWeight: '800', color: colors.textLight,
    letterSpacing: -0.3, fontVariant: ['tabular-nums'],
  },
  markDivider: { height: 1, backgroundColor: colors.slate100 },

  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15,23,42,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
  },
  overlayCard: {
    width: '100%',
    maxWidth: 320,
    alignItems: 'center',
    gap: 10,
    paddingVertical: 28,
    paddingHorizontal: 24,
    borderRadius: radii.xl,
    backgroundColor: colors.surface,
  },
  overlayTitle: { fontSize: 16, fontWeight: '800', color: colors.textLight, textAlign: 'center', marginTop: 6 },
  overlayHint: { fontSize: 12.5, lineHeight: 18, color: colors.slate500, textAlign: 'center' },
  });
}
