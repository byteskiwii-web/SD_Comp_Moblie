import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { storeLabel } from '../../utils/store';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge, Button, Card, TextField } from '../../components/ui';
import { DatePickerField, TimePickerField } from '../../components/PickerField';
import { TourTarget } from '../../components/tour/TourTarget';
import { Toast, ToastState } from '../../components/Toast';
import { ColorScheme, radii } from '../../theme/tokens';
import { useThemeStore } from '../../stores/themeStore';
import { useAuthStore } from '../../stores/authStore';
import { usePunchStore } from '../../hooks/usePunchStore';
import {
  cancelRegularisation,
  getAttendanceHistory,
  getMyRegularisations,
  submitRegularisation,
} from '../../api/attendance.api';
import { getApiErrorMessage } from '../../api/client';
import { formatDuration, summariseDay } from '../../utils/attendanceDay';
import { formatTime, newestFirst, toLocalDateKey, formatShiftWindow } from '../../utils/datetime';
import type { Regularisation, RegularisationRequestType, RegularisationStatus } from '../../types/attendance';
import { SkeletonRows } from '../../components/Skeleton';
import { t as tr, useT, type TKey } from '../../i18n';
import { RadioRow } from '../../components/RadioRow';
import { pickImage, chooseImageSource } from '../../utils/pickImage';
import type { PickedFile } from '../../api/documents.api';

/**
 * The latest day a correction may target: yesterday, locally.
 *
 * The server refuses anything that is not "a day that has already finished",
 * so today is never a valid answer -- an employee still on shift has hours
 * yet to record, and correcting a day while it is running would be correcting
 * a half-written record.
 *
 * toLocalDateKey, not toISOString().slice(0, 10). ISO is UTC, and for IST that
 * is wrong for the first five and a half hours of every day: at 04:00 local it
 * would name the day before yesterday. Everything else on this screen already
 * works in local date keys, and the picker's own bound is computed the same
 * way, so this keeps the form and its limit in agreement.
 */
const latestCorrectableDay = () => toLocalDateKey(new Date(Date.now() - 24 * 60 * 60 * 1000));

const STATUS_TONE: Record<RegularisationStatus, 'warning' | 'success' | 'danger' | 'slate'> = {
  pending: 'warning',
  approved: 'success',
  rejected: 'danger',
  cancelled: 'slate',
};
const STATUS_KEY: Record<RegularisationStatus, TKey> = {
  pending: 'status.pending',
  approved: 'status.approved',
  rejected: 'status.rejected',
  cancelled: 'status.cancelled',
};

function fmtDate(dateStr: string) {
  const d = new Date(`${String(dateStr).slice(0, 10)}T00:00:00`);
  const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/**
 * Combines a YYYY-MM-DD date with an HH:MM wall-clock time into a UTC ISO
 * instant, the way every other punch in this app is timestamped — never an
 * offset-less string whose timezone the server would have to guess.
 */
function combineDateTime(markDate: string, hhmm: string): string | null {
  const [y, mo, d] = markDate.split('-').map(Number);
  const [h, mi] = hhmm.split(':').map(Number);
  if (!y || !mo || !d || Number.isNaN(h) || Number.isNaN(mi)) return null;
  const dt = new Date(y, mo - 1, d, h, mi, 0);
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
}

const pad = (n: number) => String(n).padStart(2, '0');
const hhmmOf = (iso: string) => {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
/** 'HH:MM:SS' from /auth/me down to 'HH:MM'; falls back when there is no roster. */
const shiftHHMM = (v: string | null | undefined, fallback: string) =>
  v && /^\d{2}:\d{2}/.test(v) ? v.slice(0, 5) : fallback;

type StampRow = { key: string; inTime: string; outTime: string };

let rowSeq = 0;
const newKey = () => `r${++rowSeq}`;

export function RegularisePanel({ initialDate }: { initialDate?: string } = {}) {
  const colors = useThemeStore((s) => s.colors);
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const t = useT();
  const employee = useAuthStore((s) => s.employee);
  /* A team lead has no single site: the store they are working at stands in (see usePunchStore). */
  const store = usePunchStore().current;
  const profile = useAuthStore((s) => s.profile);
  const queryClient = useQueryClient();

  // Defaults to YESTERDAY, since today is not correctable yet.
  const [markDate, setMarkDate] = useState(initialDate ?? latestCorrectableDay());
  const [requestType, setRequestType] = useState<RegularisationRequestType>('adjust');
  const [rows, setRows] = useState<StampRow[]>([]);
  const [reason, setReason] = useState('');
  const [photo, setPhoto] = useState<PickedFile | null>(null);
  const [errors, setErrors] = useState<{ time?: string; reason?: string; photo?: string }>({});
  // Replaces the old top-of-card banner, which sat above whatever the person
  // had scrolled down the form to reach in order to press Request in the
  // first place -- see components/Toast.tsx. justSubmitted is the button's
  // own echo of the same event, cleared in lockstep with the toast so the
  // two read as one acknowledgement rather than two independently-timed ones.
  const [toast, setToast] = useState<ToastState>(null);
  const [justSubmitted, setJustSubmitted] = useState(false);

  // No shift assigned yet: start from Morning, the earlier of the two shifts.
  const dayStart = shiftHHMM(profile?.shiftStart, '11:00');
  const dayEnd = shiftHHMM(profile?.shiftEnd, '20:00');

  const dayQuery = useQuery({
    queryKey: ['attendance-day', employee?.id, markDate],
    queryFn: () => getAttendanceHistory(employee!.id, markDate, markDate),
    enabled: !!employee,
  });
  const day = useMemo(() => summariseDay(markDate, dayQuery.data ?? []), [markDate, dayQuery.data]);

  /**
   * Seed the editable rows from what was actually recorded that day.
   *
   * Never blank: a correction form that opens empty makes somebody retype times
   * the system already knows, and the commonest case — a missed clock-out — is
   * one where the clock-IN is on file and correct. A missing half is filled
   * with the rostered time as a starting point to adjust, not left for the user
   * to invent.
   */
  useEffect(() => {
    if (dayQuery.isLoading) return;
    const seeded: StampRow[] = day.pairs.map((p) => ({
      key: newKey(),
      inTime: hhmmOf(p.inAt),
      outTime: p.outAt ? hhmmOf(p.outAt) : dayEnd,
    }));
    setRows(seeded.length > 0 ? seeded : [{ key: newKey(), inTime: dayStart, outTime: dayEnd }]);
  }, [markDate, dayQuery.isLoading, dayQuery.data]);

  // Keyed on the MONTH being corrected, not just the employee: the allowance
  // that comes back with the list is a per-month figure, so a request filed
  // against September must not be judged against October's count.
  const listQuery = useQuery({
    queryKey: ['regularisation-mine', employee?.id, markDate.slice(0, 7)],
    queryFn: () => getMyRegularisations(employee!.id, markDate.slice(0, 7)),
    enabled: !!employee,
  });

  const allowance = listQuery.data?.allowance ?? {};

  /**
   * What the server will actually store.
   *
   * The API takes ONE corrected clock-in and ONE corrected clock-out per
   * request, so several rows collapse to the day's span: earliest in, latest
   * out. Shown on the form rather than done quietly, because a row someone
   * edited that turns out not to be submitted separately is worse than one they
   * were told about.
   */
  const submitted = useMemo(() => {
    const ins = rows.map((r) => r.inTime).filter(Boolean).sort();
    const outs = rows.map((r) => r.outTime).filter(Boolean).sort();
    return { inTime: ins[0] ?? '', outTime: outs[outs.length - 1] ?? '' };
  }, [rows]);

  const submitMutation = useMutation({
    mutationFn: async () =>
      submitRegularisation({
        // A team lead's correction belongs to the store that day was worked at, when the day says.
        store_code: day.storeCode ?? store!.store_code,
        mark_date: markDate,
        request_type: requestType,
        requested_clock_in:
          requestType === 'adjust' && submitted.inTime
            ? combineDateTime(markDate, submitted.inTime) ?? undefined
            : undefined,
        requested_clock_out:
          requestType === 'adjust' && submitted.outTime
            ? combineDateTime(markDate, submitted.outTime) ?? undefined
            : undefined,
        reason: reason.trim(),
        photo: photo!,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['regularisation-mine', employee?.id] });
      queryClient.invalidateQueries({ queryKey: ['attendance-day', employee?.id, markDate] });
      // The day no longer needs sorting out -- drop it from Home's list.
      queryClient.invalidateQueries({ queryKey: ['attendance-attention'] });
      setToast({ tone: 'success', text: tr('reg.submitted') });
      setJustSubmitted(true);
      setReason('');
      setPhoto(null);
    },
    onError: (err) => setToast({ tone: 'warning', text: getApiErrorMessage(err) }),
  });

  /*
   * WITHDRAWING, which the server has always allowed and nothing ever offered.
   *
   * Until a reviewer decides it, the request is entirely the employee's --
   * raised on the wrong day, raised twice, or simply no longer needed. Without
   * this the only way out was to ask a manager to reject it, which puts a
   * refusal on a record that should just have been taken back, and burns one
   * of the month's three corrections either way.
   */
  const withdrawMutation = useMutation({
    mutationFn: (id: string) => cancelRegularisation(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['regularisation-mine', employee?.id] });
      // A withdrawn request puts the day back on Home's list.
      queryClient.invalidateQueries({ queryKey: ['attendance-attention'] });
      setToast({ tone: 'success', text: tr('reg.withdrawn') });
    },
    onError: (err) => setToast({ tone: 'warning', text: getApiErrorMessage(err) }),
  });

  function confirmWithdraw(r: Regularisation) {
    Alert.alert(tr('reg.withdrawConfirm'), tr('reg.withdrawConfirmBody'), [
      { text: tr('common.cancel'), style: 'cancel' },
      {
        text: tr('reg.withdraw'),
        style: 'destructive',
        onPress: () => withdrawMutation.mutate(r.id),
      },
    ]);
  }

  // Mirrors the server's own REGULARISATION_REASON_MIN_LENGTH (5) -- without
  // this, a reason short enough to clear the "not empty" check below still
  // bounced back from the server with no warning until submit.
  const MIN_REASON_LENGTH = 5;

  function validate(): boolean {
    const next: typeof errors = {};
    if (!reason.trim()) next.reason = tr('reg.needNote');
    else if (reason.trim().length < MIN_REASON_LENGTH) {
      next.reason = tr('reg.noteTooShort', { min: MIN_REASON_LENGTH });
    }
    if (!photo) next.photo = tr('reg.photo.required');
    if (requestType === 'adjust') {
      if (!submitted.inTime && !submitted.outTime) next.time = tr('reg.needTime');
      else if (submitted.inTime && submitted.outTime && submitted.outTime <= submitted.inTime) {
        next.time = tr('reg.outBeforeIn');
      }
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  const pickPhoto = async (from: 'camera' | 'library') => {
    // quality/maxEdgePx match the existing selfie-shrink numbers used for
    // punch photos; allowsEditing stays off -- this is often a screenshot or
    // a slip, and forcing a square crop would cut real evidence off it.
    const file = await pickImage(from, { quality: 0.7, maxEdgePx: 1600 });
    if (file) {
      setPhoto(file);
      setErrors((e) => (e.photo ? { ...e, photo: undefined } : e));
    }
  };
  const choosePhotoSource = () =>
    chooseImageSource(
      t('reg.photo.label'),
      t('reg.photo.take'),
      t('reg.photo.choose'),
      t('common.cancel'),
      pickPhoto
    );

  const updateRow = (key: string, patch: Partial<StampRow>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const removeRow = (key: string) => setRows((rs) => rs.filter((r) => r.key !== key));
  const addRow = () =>
    setRows((rs) => [
      ...rs,
      // Seeded, not blank: a new row opens on the rostered window so it is
      // adjusted rather than authored from nothing.
      { key: newKey(), inTime: rs.length ? rs[rs.length - 1].outTime : dayStart, outTime: dayEnd },
    ]);

  // markDate leads so the dates on screen descend; createdAt breaks ties for
  // two corrections raised against the same day.
  const myRequests = useMemo(
    () => newestFirst(listQuery.data?.items ?? [], 'markDate', 'createdAt'),
    [listQuery.data]
  );

  /*
   * IS THE CHOSEN DAY ALREADY SETTLED?
   *
   * The server refuses a second correction for a day it has already approved,
   * and a pending one blocks a duplicate too. Both are correct as a last
   * line, but meeting either as a 409 after filling in times and a mandatory
   * note is the worst moment to learn it -- the same reason the monthly cap
   * moved above the form rather than staying a rejection.
   *
   * Read off the list this screen already loads, so it costs no extra
   * request. If the list has not arrived the form stays open: guessing
   * "blocked" from missing data would be the same mistake in the other
   * direction, and the server is still there to refuse it.
   */
  const dayBlocker = useMemo(
    () =>
      myRequests.find(
        (r) => r.markDate === markDate && (r.status === 'approved' || r.status === 'pending')
      ),
    [myRequests, markDate]
  );

  if (!employee || !store) return null;

  return (
    <View style={styles.wrap}>
      <Toast state={toast} onHide={() => { setToast(null); setJustSubmitted(false); }} />

      <Card style={styles.formCard}>
        <View style={styles.hoursRow}>
          <View style={styles.hoursTile}>
            <Text style={styles.hoursValue}>{formatDuration(day.grossMinutes)}</Text>
            <Text style={styles.hoursLabel}>{t('day.grossHours')}</Text>
          </View>
          <View style={styles.hoursTile}>
            <Text style={styles.hoursValue}>{formatDuration(day.effectiveMinutes)}</Text>
            <Text style={styles.hoursLabel}>{t('day.effectiveHours')}</Text>
          </View>
        </View>

        <TourTarget id="regularise-form">
          {/* Yesterday is the latest selectable day. A correction is a claim
            about a day that has FINISHED, and the server refuses today along
            with the future -- offering it here would only produce an error
            after the form was filled in. */}
        <DatePickerField
          label={t('common.date')}
          value={markDate}
          onChange={setMarkDate}
          maximumDate={new Date(`${latestCorrectableDay()}T12:00:00`)}
        />
        </TourTarget>

        {/*
          A DAY THAT IS ALREADY SPOKEN FOR.

          Filing a request leaves the form on the same day, and the list this
          screen loads now contains that request -- so the very next thing
          the employee saw, right after "submitted successfully", was a red
          lock saying a request was already pending. Their own. Two people
          in a row read it as the submission having failed.

          A pending request for the chosen day is not a fault to warn about;
          it is the state the form just created. So instead of the form with
          an error on it, the day gets a calm receipt: what was sent, that it
          is waiting on review, and what to do if it was a mistake. An
          approved day keeps its firmer wording -- that one really is
          closed. The date picker stays above so another day is one tap away.
        */}
        {dayBlocker ? (
          <View style={[styles.settled, dayBlocker.status === 'approved' ? styles.settledApproved : styles.settledPending]}>
            <Ionicons
              name={dayBlocker.status === 'approved' ? 'lock-closed-outline' : 'checkmark-circle'}
              size={20}
              color={dayBlocker.status === 'approved' ? colors.slate500 : colors.successText}
            />
            <View style={styles.settledText}>
              <Text style={[styles.settledTitle, dayBlocker.status === 'approved' && styles.settledTitleApproved]}>
                {dayBlocker.status === 'approved'
                  ? t('reg.dayApproved')
                  : t('reg.dayPendingTitle', { date: fmtDate(dayBlocker.markDate) })}
              </Text>
              <Text style={styles.settledBody}>
                {dayBlocker.status === 'approved' ? t('reg.pickAnotherDay') : t('reg.dayPendingBody')}
              </Text>
            </View>
          </View>
        ) : (
          <>
          {/* WHICH SHIFT THAT DAY WAS. A correction is judged against the
              rostered window, so the window belongs on the form -- otherwise
              somebody is guessing at the times they are meant to be correcting
              towards. */}
          <View style={styles.shiftRow}>
            <Text style={styles.shiftLabel} numberOfLines={1}>
              {profile?.shift?.name ?? t('shift.noRoster')}
            </Text>
            <Text style={styles.shiftWindow}>
              {profile?.shiftStart && profile?.shiftEnd
                ? formatShiftWindow(profile.shiftStart, profile.shiftEnd)
                : '—'}
            </Text>
          </View>

          <Text style={styles.fieldLabel}>{t('reg.requestType')}</Text>
          {/* Full sentences, because the choice decides what the rest of the
              form becomes and two words could not say that. See RadioRow. */}
          <View style={styles.radios}>
            <RadioRow
              selected={requestType === 'adjust'}
              label={t('reg.typeAdjustLong')}
              onPress={() => setRequestType('adjust')}
            />
            <RadioRow
              selected={requestType === 'other'}
              label={t('reg.typeOtherLong')}
              onPress={() => setRequestType('other')}
            />
          </View>

          {requestType === 'adjust' && (
            <>
              <Text style={styles.fieldLabel}>{t('reg.title')}</Text>
              <Text style={styles.help}>
                {dayQuery.isLoading
                  ? t('reg.loadingDay')
                  : day.pairs.length > 0
                    ? t('reg.recordedHint')
                    : t('reg.nothingRecordedHint')}
              </Text>

              <View style={styles.stampBox}>
                <Text style={styles.stampBoxTitle}>{day.storeName ? storeLabel({ name: day.storeName, store_code: day.storeCode }) : storeLabel(store)}</Text>
                {rows.map((row) => (
                  <View key={row.key} style={styles.stampRow}>
                    <Ionicons name="arrow-down-outline" size={15} color={colors.success} />
                    <View style={styles.stampCell}>
                      <TimePickerField
                        label=""
                        value={row.inTime}
                        onChange={(v) => updateRow(row.key, { inTime: v })}
                      />
                    </View>
                    <Ionicons name="arrow-up-outline" size={15} color={colors.danger} />
                    <View style={styles.stampCell}>
                      <TimePickerField
                        label=""
                        value={row.outTime}
                        onChange={(v) => updateRow(row.key, { outTime: v })}
                      />
                    </View>
                    {/* The reason most people are on this screen is that ONE
                        half of a pair never registered. Saying which half is
                        missing turns a blank box into a diagnosis. */}
                    {(!row.inTime || !row.outTime) && (
                      <View style={styles.missingChip}>
                        <Text style={styles.missingChipText}>{t('reg.missing')}</Text>
                      </View>
                    )}
                    <Pressable
                      onPress={() => removeRow(row.key)}
                      disabled={rows.length === 1}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel={t('reg.removePair')}
                    >
                      <Ionicons
                        name="remove-circle-outline"
                        size={22}
                        color={rows.length === 1 ? colors.slate200 : colors.danger}
                      />
                    </Pressable>
                  </View>
                ))}

                <Pressable onPress={addRow} style={styles.addRow} accessibilityRole="button">
                  <Ionicons name="add-circle-outline" size={26} color={colors.brand[700]} />
                </Pressable>
              </View>

              {rows.length > 1 && submitted.inTime && submitted.outTime && (
                <View style={styles.submitNote}>
                  <Ionicons name="information-circle-outline" size={15} color={colors.slate500} />
                  <Text style={styles.submitNoteText}>
                    {t('reg.sentAsOne', {
                      from: formatTime(new Date(`${markDate}T${submitted.inTime}:00`)),
                      to: formatTime(new Date(`${markDate}T${submitted.outTime}:00`)),
                    })}
                  </Text>
                </View>
              )}

              {errors.time ? <Text style={styles.errorText}>{errors.time}</Text> : null}
            </>
          )}

          {/* THE CAP, BEFORE THE FORM. The server has always refused the
              request that would exceed this month's limit; until now the
              employee met that rule as a 409 after typing everything, which is
              the worst possible moment to learn it. Hidden entirely when the
              server does not report it, rather than guessed at. */}
          {typeof allowance.monthlyLimit === 'number' && (
            <View
              style={[
                styles.allowance,
                allowance.remainingThisMonth === 0 && styles.allowanceSpent,
              ]}
            >
              <Ionicons
                name={allowance.remainingThisMonth === 0 ? 'alert-circle-outline' : 'information-circle-outline'}
                size={14}
                color={allowance.remainingThisMonth === 0 ? colors.dangerText : colors.slate500}
              />
              <Text
                style={[
                  styles.allowanceText,
                  allowance.remainingThisMonth === 0 && styles.allowanceTextSpent,
                ]}
              >
                {allowance.remainingThisMonth === 0
                  ? t('reg.allowanceNone', { limit: allowance.monthlyLimit })
                  : t('reg.allowance') + ': '}
                {allowance.remainingThisMonth !== 0 && (
                  <Text style={styles.allowanceValue}>
                    {t('reg.allowanceValue', {
                      remaining: allowance.remainingThisMonth ?? 0,
                      limit: allowance.monthlyLimit,
                    })}
                  </Text>
                )}
              </Text>
            </View>
          )}

          <TextField
            label={t('reg.note')}
            value={reason}
            onChangeText={setReason}
            placeholder={t('reg.notePlaceholder')}
            multiline
            error={errors.reason}
          />

          <View style={styles.photoSection}>
            <Text style={styles.fieldLabel}>{t('reg.photo.label')}</Text>
            <Text style={styles.help}>{t('reg.photo.hint')}</Text>
            {photo ? (
              <View style={styles.photoPreviewRow}>
                <Image source={{ uri: photo.uri }} style={styles.photoThumb} />
                <View style={styles.photoPreviewActions}>
                  <Pressable onPress={choosePhotoSource} style={styles.photoActionBtn}>
                    <Ionicons name="camera-outline" size={16} color={colors.brand[600]} />
                    <Text style={styles.photoActionText}>{t('reg.photo.replace')}</Text>
                  </Pressable>
                  <Pressable onPress={() => setPhoto(null)} style={styles.photoActionBtn}>
                    <Ionicons name="trash-outline" size={16} color={colors.dangerText} />
                    <Text style={[styles.photoActionText, styles.photoActionDanger]}>
                      {t('reg.photo.remove')}
                    </Text>
                  </Pressable>
                </View>
              </View>
            ) : (
              <Pressable
                style={[styles.photoTile, errors.photo && styles.photoTileError]}
                onPress={choosePhotoSource}
              >
                <Ionicons name="camera-outline" size={22} color={colors.slate500} />
                <Text style={styles.photoTileText}>
                  {t('reg.photo.take')} / {t('reg.photo.choose')}
                </Text>
              </Pressable>
            )}
            {errors.photo ? <Text style={styles.errorText}>{errors.photo}</Text> : null}
          </View>

          <View style={styles.actions}>
            <View style={styles.actionHalf}>
              <Button
                title={t('common.cancel')}
                variant="outline"
                onPress={() => {
                  setToast(null);
                  setJustSubmitted(false);
                  setErrors({});
                  setReason('');
                  setPhoto(null);
                  setMarkDate(latestCorrectableDay());
                }}
              />
            </View>
            <View style={styles.actionHalf}>
              <Button
                // The label change is the confirmation staying put on the one
                // thing that cannot scroll out of view -- the control the
                // person's thumb is already on. Disabled with it so the same
                // request cannot be fired again while that's still on screen;
                // it re-enables the moment the toast clears (see onHide above),
                // by which point "Request" reads as the next request, not this
                // one repeated.
                title={justSubmitted ? t('reg.sent') : t('reg.submit')}
                onPress={() => {
                  setToast(null);
                  if (validate()) submitMutation.mutate();
                }}
                loading={submitMutation.isPending}
                disabled={justSubmitted}
              />
            </View>
          </View>
          </>
        )}
      </Card>

      <TourTarget id="regularise-list">
      <Card style={styles.listCard}>
        <Text style={styles.listTitle}>{t('reg.yourRequests')}</Text>
        {listQuery.isLoading ? (
          <SkeletonRows count={3} />
        ) : myRequests.length === 0 ? (
          <Text style={styles.empty}>{t('reg.none')}</Text>
        ) : (
          myRequests.map((r: Regularisation, i: number) => (
            <View
              key={r.id}
              style={[styles.reqRow, i === myRequests.length - 1 && styles.reqRowLast]}
            >
              <View style={styles.reqMain}>
                <Text style={styles.reqDate}>{fmtDate(r.markDate)}</Text>
                <Text style={styles.reqReason} numberOfLines={2}>
                  {r.reason}
                </Text>
                {r.decisionNote ? <Text style={styles.reqNote}>“{r.decisionNote}”</Text> : null}
              </View>
              <View style={styles.reqSide}>
                <Badge tone={STATUS_TONE[r.status]}>{t(STATUS_KEY[r.status])}</Badge>
                {/* Pending only. Everything else has been decided by somebody
                    else and is no longer the employee's to take back. */}
                {r.status === 'pending' && (
                  <Pressable
                    onPress={() => confirmWithdraw(r)}
                    disabled={withdrawMutation.isPending}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel={t('reg.withdraw')}
                    accessibilityState={{ disabled: withdrawMutation.isPending, busy: withdrawMutation.isPending }}
                  >
                    <View style={[styles.withdrawBtn, withdrawMutation.isPending && styles.withdrawBusy]}>
                      <Ionicons name="arrow-undo-outline" size={13} color={colors.dangerText} />
                      <Text style={styles.withdraw}>{t('reg.withdraw')}</Text>
                    </View>
                  </Pressable>
                )}
              </View>
            </View>
          ))
        )}
      </Card>
      </TourTarget>
    </View>
  );
}

function makeStyles(colors: ColorScheme) {
  return StyleSheet.create({
  wrap: { gap: 14 },

  formCard: {},
  hoursRow: { flexDirection: 'row', gap: 12, marginBottom: 16 },
  hoursTile: {
    flex: 1, borderWidth: 1, borderColor: colors.slate200, borderRadius: radii.md,
    paddingVertical: 12, paddingHorizontal: 14,
  },
  hoursValue: { fontSize: 15.5, fontWeight: '800', color: colors.textLight },
  hoursLabel: { fontSize: 10.5, color: colors.slate500, fontWeight: '600', marginTop: 2 },

  shiftRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    gap: 10, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 4,
    borderRadius: radii.sm, backgroundColor: colors.slate50,
  },
  shiftLabel: { flex: 1, fontSize: 11.5, fontWeight: '700', color: colors.slate600 },
  // Tabular figures so 10:00 and 11:30 line up when the roster changes.
  shiftWindow: { fontSize: 12, fontWeight: '800', color: colors.textLight, fontVariant: ['tabular-nums'] },

  radios: { marginBottom: 6 },

  missingChip: {
    paddingHorizontal: 7, paddingVertical: 3,
    borderRadius: radii.sm, backgroundColor: colors.dangerBg,
  },
  missingChipText: {
    fontSize: 9, fontWeight: '900', letterSpacing: 0.4,
    color: colors.dangerText, textTransform: 'uppercase',
  },

  allowance: {
    flexDirection: 'row', alignItems: 'center', gap: 7,
    paddingHorizontal: 12, paddingVertical: 10, marginBottom: 12,
    borderRadius: radii.sm, backgroundColor: colors.slate50,
  },
  allowanceSpent: { backgroundColor: colors.dangerBg },
  allowanceText: { flex: 1, fontSize: 11, color: colors.slate500, fontWeight: '600' },
  allowanceTextSpent: { color: colors.dangerText },
  allowanceValue: { fontWeight: '900', color: colors.textLight },

  settled: {
    flexDirection: 'row', alignItems: 'flex-start', gap: 10,
    padding: 14, borderRadius: radii.md, marginTop: 4,
  },
  settledPending: { backgroundColor: colors.successBg },
  settledApproved: { backgroundColor: colors.slate50 },
  settledText: { flex: 1 },
  settledTitle: { fontSize: 13, fontWeight: '800', color: colors.successText },
  settledTitleApproved: { color: colors.textLight },
  settledBody: { fontSize: 11.5, color: colors.slate600, fontWeight: '600', marginTop: 4, lineHeight: 17 },

  fieldLabel: {
    fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.4,
    color: colors.slate500, marginBottom: 6,
  },
  help: { fontSize: 11, color: colors.slate500, marginBottom: 10, lineHeight: 17 },

  photoSection: { marginBottom: 14 },
  // Dashed = not attached yet, same convention PunchTiles uses for "not
  // available right now" -- reads as "tap to add" rather than a filled button.
  photoTile: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    paddingVertical: 16, borderRadius: radii.md, borderWidth: 1.5,
    borderStyle: 'dashed', borderColor: colors.slate300, backgroundColor: colors.slate50,
  },
  photoTileError: { borderColor: colors.danger },
  photoTileText: { fontSize: 12.5, fontWeight: '700', color: colors.slate500 },
  photoPreviewRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  photoThumb: { width: 64, height: 64, borderRadius: radii.md, backgroundColor: colors.slate100 },
  photoPreviewActions: { flex: 1, gap: 8 },
  photoActionBtn: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  photoActionText: { fontSize: 12.5, fontWeight: '700', color: colors.brand[600] },
  photoActionDanger: { color: colors.dangerText },

  segment: { flexDirection: 'row', backgroundColor: colors.slate100, borderRadius: radii.md, padding: 4, marginBottom: 14 },
  segmentItem: { flex: 1, alignItems: 'center', paddingVertical: 9, borderRadius: radii.sm },
  segmentItemActive: { backgroundColor: colors.surface },
  segmentText: { fontSize: 11, fontWeight: '700', color: colors.slate500 },
  segmentTextActive: { color: colors.brand[700] },

  stampBox: { backgroundColor: colors.slate50, borderRadius: radii.md, padding: 12, marginBottom: 10 },
  stampBoxTitle: {
    fontSize: 10.5, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.4,
    color: colors.slate500, marginBottom: 6,
  },
  stampRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  stampCell: { flex: 1 },
  addRow: { alignItems: 'center', paddingTop: 4 },

  submitNote: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: colors.brand[50], borderRadius: radii.sm, padding: 10, marginBottom: 10,
  },
  submitNoteText: { flex: 1, fontSize: 10.5, color: colors.slate600, fontWeight: '600', lineHeight: 16 },

  errorText: { color: colors.dangerText, fontSize: 11, fontWeight: '600', marginBottom: 8 },

  actions: { flexDirection: 'row', gap: 12, marginTop: 4 },
  actionHalf: { flex: 1 },

  listCard: {},
  listTitle: {
    fontSize: 11, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.4,
    color: colors.slate500, marginBottom: 4,
  },
  spacer: { marginVertical: 12 },
  empty: { fontSize: 11.5, color: colors.slate400, paddingVertical: 8 },
  reqSide: { alignItems: 'flex-end', gap: 8 },
  // Matches the Leave list's control exactly: the same action in two places
  // should not be two different shapes.
  withdrawBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.danger,
    backgroundColor: colors.dangerBg,
  },
  // Understated on purpose: taking a request back is ordinary, not an alarm,
  // but it is still the only destructive control in this list.
  withdraw: { fontSize: 11, fontWeight: '700', color: colors.dangerText },
  withdrawBusy: { opacity: 0.45 },

  reqRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12,
    borderBottomWidth: 1, borderBottomColor: colors.slate100,
  },
  reqRowLast: { borderBottomWidth: 0 },
  reqMain: { flex: 1 },
  reqDate: { fontSize: 12, fontWeight: '800', color: colors.textLight },
  reqReason: { fontSize: 11.5, color: colors.slate600, marginTop: 3 },
  reqNote: { fontSize: 11, color: colors.slate500, marginTop: 4, fontStyle: 'italic' },
  });
}
