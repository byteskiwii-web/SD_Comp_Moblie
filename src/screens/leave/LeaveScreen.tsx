import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ColorScheme, radii } from '../../theme/tokens';
import { useThemeStore } from '../../stores/themeStore';
import { useAuthStore } from '../../stores/authStore';
import { Card } from '../../components/ui';
import { SkeletonList, SkeletonRows } from '../../components/Skeleton';
import { TourScrollView, TourTarget } from '../../components/tour/TourTarget';
import { getApiErrorMessage } from '../../api/client';
import { newestFirst } from '../../utils/datetime';
import {
  cancelLeave,
  getLeaveSummary,
  getMyLeave,
  LEAVE_TYPE_LABEL_KEY,
  type LeaveRequest,
  type LeaveStatus,
  type LeaveType,
} from '../../api/leave.api';
import { ApplyLeaveSheet } from './ApplyLeaveSheet';
import { WeekOffBucketCard } from './WeekOffBucketCard';
import { GreetingHeader } from '../../components/GreetingHeader';
import { t as tr, useT, type TKey } from '../../i18n';
import { ConfirmDialog } from '../../components/ConfirmDialog';

/**
 * Leave.
 *
 * Two things, in the order they are wanted: how much has been taken, and what
 * has been asked for. Applying is a sheet rather than a screen — it is a short
 * form, and coming back to a list that already shows the new pending row is
 * the confirmation, so there is nothing to navigate to afterwards.
 *
 * The top card says TAKEN, not "balance". The server has no entitlement to
 * subtract from, so a "days left" figure would be invented, and invented is
 * the worst thing a number on this screen could be — somebody reads it to
 * decide whether they can afford to be off.
 */

const SHOWN_TYPES: LeaveType[] = ['unpaid', 'bucket-off'];

const monthShort = (m: number) => tr(('monthShort.' + (m + 1)) as TKey);

const shortDate = (key: string) => {
  const d = new Date(`${String(key).slice(0, 10)}T00:00:00`);
  return `${d.getDate()} ${monthShort(d.getMonth())}`;
};

/** "12 Sep" for one day, "12 – 15 Sep" for a range. */
function rangeLabel(r: LeaveRequest) {
  const from = String(r.startDate).slice(0, 10);
  const to = String(r.endDate).slice(0, 10);
  if (from === to) return `${shortDate(from)}${r.halfDay ? tr('leave.halfDaySuffix') : ''}`;
  return `${shortDate(from)} – ${shortDate(to)}`;
}

function statusTone(colors: ColorScheme): Record<LeaveStatus, { bg: string; fg: string; key: TKey }> {
  return {
    pending: { bg: colors.warningBg, fg: colors.warningText, key: 'status.pending' as TKey },
    approved: { bg: colors.successBg, fg: colors.successText, key: 'status.approved' as TKey },
    rejected: { bg: colors.dangerBg, fg: colors.dangerText, key: 'status.rejected' as TKey },
    cancelled: { bg: colors.slate100, fg: colors.slate500, key: 'status.withdrawn' as TKey },
  };
}

const monthLong = (m: number) => tr(('month.' + (m + 1)) as TKey);

const thisMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const monthLabel = (key: string) => {
  const [y, m] = key.split('-').map(Number);
  return `${monthLong((m || 1) - 1)} ${y}`;
};

/** Steps a YYYY-MM key, rolling the year over rather than producing month 13. */
function shiftMonth(key: string, by: number) {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function LeaveScreen() {
  const queryClient = useQueryClient();
  const [applyOpen, setApplyOpen] = useState(false);
  /* Which type the form opens on: Unpaid from the header button, Week off from
     the week-off card's "Use" -- the person already said what they want. */
  const [applyType, setApplyType] = useState<LeaveType>('unpaid');
  /* A day to open the form on, sent from Home's "days that need your
     attention" as `applyDate`. Taken once and cleared from the route, so
     coming back to this tab later does not reopen the form. */
  const [applyDate, setApplyDate] = useState<string | null>(null);
  const route = useRoute<any>();
  const navigation = useNavigation<any>();
  const arrivedFor: string | undefined = route.params?.applyDate;
  useEffect(() => {
    if (!arrivedFor) return;
    setApplyType('unpaid');
    setApplyDate(arrivedFor);
    setApplyOpen(true);
    navigation.setParams({ applyDate: undefined });
  }, [arrivedFor, navigation]);
  const [error, setError] = useState<string | null>(null);
  const employee = useAuthStore((st) => st.employee);
  const colors = useThemeStore((s) => s.colors);
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const STATUS_TONE = useMemo(() => statusTone(colors), [colors]);
  const t = useT();

  const listQuery = useQuery({
    // Keyed on the employee too: a different sign-in on the same device must
    // not read the previous holder's list out of the cache.
    queryKey: ['leave', employee?.id],
    queryFn: () => getMyLeave(employee!.id),
    enabled: !!employee,
  });
  // Which month the card is showing. Leave is discussed by the month, so the
  // month is the unit -- and being able to step back through it is the history
  // the figures belong to.
  const [month, setMonth] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  });

  const summaryQuery = useQuery({
    queryKey: ['leave-summary', month],
    queryFn: () => getLeaveSummary(month),
  });

  /** Which request the confirmation is asking about; null when closed. */
  const [withdrawId, setWithdrawId] = useState<string | null>(null);

  const withdraw = useMutation({
    mutationFn: (id: string) => cancelLeave(id),
    onSuccess: () => {
      setError(null);
      queryClient.invalidateQueries({ queryKey: ['leave'] });
      queryClient.invalidateQueries({ queryKey: ['leave-summary'] });
    },
    onError: (err) => setError(getApiErrorMessage(err)),
  });

  // Newest first, and re-sorted here rather than trusting the order the server
  // happened to send.
  const requests = useMemo(
    () => newestFirst(listQuery.data ?? [], 'startDate', 'createdAt'),
    [listQuery.data]
  );

  const refreshLeaveQueries = useCallback(
    () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ['leave'] }),
        queryClient.invalidateQueries({ queryKey: ['leave-summary'] }),
      ]),
    [queryClient]
  );

  // A decision (approve/reject/withdraw-elsewhere) already arrives as a push
  // and refreshes this live while the app is foregrounded -- see
  // usePushNotifications.ts. This is the other half: the tab stays mounted,
  // so simply returning to it after it was backgrounded for a while (the push
  // having been missed, or the app having been closed) must still show what
  // changed, not whatever this screen last fetched.
  useFocusEffect(
    useCallback(() => {
      void refreshLeaveQueries();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
  );

  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await refreshLeaveQueries();
    setRefreshing(false);
  }, [refreshLeaveQueries]);

  return (
    <SafeAreaView style={styles.flex} edges={['top']}>
      {/* Withdrawing was a single tap on an irreversible action, with the
          button sitting directly beneath the request's own text -- the
          easiest kind of mis-tap to make and the hardest to undo, since a
          withdrawn request cannot be reinstated and the dates may no longer
          be free. At the screen root, never inside a scroll container. */}
      <ConfirmDialog
        visible={withdrawId !== null}
        tone="danger"
        title={t('leave.withdrawTitle')}
        body={t('leave.withdrawBody')}
        confirmLabel={t('leave.withdraw')}
        pending={withdraw.isPending}
        onCancel={() => setWithdrawId(null)}
        onConfirm={() => {
          if (withdrawId !== null) withdraw.mutate(withdrawId);
          setWithdrawId(null);
        }}
      />

      <GreetingHeader />
      <View style={styles.header}>
        <Text style={styles.headerTitle}>{t('leave.title')}</Text>
        <TourTarget id="leave-apply">
          <Pressable
            onPress={() => { setApplyType('unpaid'); setApplyOpen(true); }}
            style={({ pressed }) => [styles.applyBtn, pressed && styles.pressed]}
            accessibilityRole="button"
          >
            <Ionicons name="add" size={17} color={colors.white} />
            <Text style={styles.applyBtnText}>{t('leave.apply')}</Text>
          </Pressable>
        </TourTarget>
      </View>

      <TourScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.brand[700]} />}
      >
        <Card>
          {/* The month leads, and can be stepped through. A bare figure with no
              month attached is the thing people misread. */}
          <View style={styles.monthBar}>
            <Pressable onPress={() => setMonth(shiftMonth(month, -1))} hitSlop={10} accessibilityLabel={t('leave.prevMonth')}>
              <Ionicons name="chevron-back" size={18} color={colors.brand[700]} />
            </Pressable>
            <Text style={styles.monthLabel}>{monthLabel(month)}</Text>
            <Pressable
              onPress={() => setMonth(shiftMonth(month, 1))}
              hitSlop={10}
              disabled={month >= thisMonth()}
              accessibilityLabel={t('leave.nextMonth')}
            >
              <Ionicons
                name="chevron-forward"
                size={18}
                color={month >= thisMonth() ? colors.slate300 : colors.brand[700]}
              />
            </Pressable>
          </View>

          {summaryQuery.isLoading ? (
            <SkeletonRows count={2} />
          ) : (
            <>
              <View style={styles.tiles}>
                <View style={styles.tile}>
                  <Text style={styles.tileValue}>{summaryQuery.data?.takenTotal ?? 0}</Text>
                  <Text style={styles.tileLabel}>{t('leave.daysTaken')}</Text>
                </View>
                <View style={styles.tile}>
                  <Text style={[styles.tileValue, styles.tilePending]}>
                    {summaryQuery.data?.pendingTotal ?? 0}
                  </Text>
                  <Text style={styles.tileLabel}>{t('leave.awaiting')}</Text>
                </View>
              </View>

              <View style={styles.byType}>
                {/* Leave taken is unpaid leave and week offs. The weekly off has its own
                    line below; retired paid leave and comp off are history in the list only. */}
                {SHOWN_TYPES.map((kind) => (
                  <View key={kind} style={styles.typeChip}>
                    <Text style={styles.typeChipLabel}>{t(LEAVE_TYPE_LABEL_KEY[kind])}</Text>
                    <Text style={styles.typeChipValue}>{summaryQuery.data?.taken[kind] ?? 0}</Text>
                  </View>
                ))}
              </View>
              {/* Week offs left, and how they work, live in WeekOffBucketCard
                  below -- one place for everything about them. */}

              {summaryQuery.data?.weekOffDay ? (
                <Text style={styles.weekOff}>
                  {t('leave.weekOffIs', { day: t(`weekday.${summaryQuery.data.weekOffDay % 7}` as TKey) })}
                </Text>
              ) : null}

              {/* Said plainly rather than implied by the absence of a balance. */}
              <Text style={styles.footnote}>
                {t('leave.takenNote')}
              </Text>
            </>
          )}
        </Card>

        <WeekOffBucketCard
          summary={summaryQuery.data}
          onApply={() => { setApplyType('bucket-off'); setApplyOpen(true); }}
        />

        <TourTarget id="leave-list">
          <Text style={styles.sectionTitle}>{t('leave.myRequests')}</Text>
        </TourTarget>

        {error ? <Text style={styles.error}>{error}</Text> : null}

        {listQuery.isLoading ? (
          <SkeletonList count={3} lines={1} />
        ) : listQuery.error ? (
          <Text style={styles.error}>{getApiErrorMessage(listQuery.error)}</Text>
        ) : requests.length === 0 ? (
          <Card>
            <Text style={styles.empty}>{t('leave.none')}</Text>
          </Card>
        ) : (
          requests.map((r) => {
            const tone = STATUS_TONE[r.status];
            return (
              <Card key={r.id} style={styles.reqCard}>
                <View style={styles.reqHead}>
                  <Text style={styles.reqDates}>{rangeLabel(r)}</Text>
                  <View style={[styles.badge, { backgroundColor: tone.bg }]}>
                    <Text style={[styles.badgeText, { color: tone.fg }]}>{t(tone.key)}</Text>
                  </View>
                </View>

                <Text style={styles.reqMeta}>
                  {r.weekOffScope
                    ? `${t('leaveType.weekOffChange')} · ${t(r.weekOffScope === 'week' ? 'apply.scopeWeek' : 'apply.scopePermanent')}`
                    : `${t(LEAVE_TYPE_LABEL_KEY[r.leaveType])} · ${t('apply.days', { count: r.workingDays ?? r.totalDays ?? 0 })}`}
                </Text>

                <Text style={styles.reqReason} numberOfLines={2}>
                  {r.reason}
                </Text>

                {r.decisionNote ? <Text style={styles.reqNote}>“{r.decisionNote}”</Text> : null}

                {r.status === 'pending' && (
                  <Pressable
                    onPress={() => setWithdrawId(r.id)}
                    disabled={withdraw.isPending}
                    style={({ pressed }) => [styles.withdraw, withdraw.isPending && styles.busy, pressed && styles.pressed]}
                    accessibilityRole="button"
                    accessibilityState={{ disabled: withdraw.isPending, busy: withdraw.isPending }}
                  >
                    <Ionicons name="arrow-undo-outline" size={13} color={colors.dangerText} />
                    <Text style={styles.withdrawText}>{t('leave.withdraw')}</Text>
                  </Pressable>
                )}

                {/* A worked day claimed before comp off became automatic (history only). */}
                {r.compOffEarned > 0 ? (
                  <View style={styles.compRow}>
                    <Ionicons name="swap-horizontal-outline" size={13} color={'#047857'} />
                    <Text style={styles.compText}>
                      {t('leave.workedClaim', {
                        day: r.workedOn ? shortDate(r.workedOn) : t('leave.aDay'),
                        count: r.compOffEarned,
                      })}
                    </Text>
                  </View>
                ) : null}
              </Card>
            );
          })
        )}
      </TourScrollView>

      <ApplyLeaveSheet
        visible={applyOpen}
        initialType={applyType}
        initialDate={applyDate}
        // Always this month's bucket: it is the only one that can be spent.
        bucketAvailable={summaryQuery.data?.weekOffBucket?.available ?? 0}
        weekOffDay={summaryQuery.data?.weekOffDay ?? null}
        onClose={() => { setApplyOpen(false); setApplyDate(null); }}
        onApplied={() => {
          setApplyOpen(false);
          setApplyDate(null);
          // The day is settled -- drop it from Home's list.
          queryClient.invalidateQueries({ queryKey: ['attendance-attention'] });
          queryClient.invalidateQueries({ queryKey: ['leave'] });
          queryClient.invalidateQueries({ queryKey: ['leave-summary'] });
        }}
      />
    </SafeAreaView>
  );
}

function makeStyles(colors: ColorScheme) {
  return StyleSheet.create({
    flex: { flex: 1, backgroundColor: colors.bgLight },
    header: {
      flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
      paddingHorizontal: 20, paddingTop: 6, paddingBottom: 4,
    },
    headerTitle: { fontSize: 21, fontWeight: '800', color: colors.textLight, letterSpacing: -0.3 },
    applyBtn: {
      flexDirection: 'row', alignItems: 'center', gap: 4,
      backgroundColor: colors.brand[700], paddingHorizontal: 13, paddingVertical: 8,
      borderRadius: radii.pill,
    },
    applyBtnText: { color: colors.white, fontSize: 11.5, fontWeight: '800' },
    pressed: { opacity: 0.75 },
    // A link that is waiting on its own request, greyed so it reads as not now.
    busy: { opacity: 0.45 },

    content: { padding: 20, paddingTop: 12, gap: 12, paddingBottom: 28 },

    cardTitle: {
      fontSize: 11, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.4,
      color: colors.slate500, marginBottom: 12,
    },
    tiles: { flexDirection: 'row', gap: 10 },
    tile: {
      flex: 1, borderWidth: 1, borderColor: colors.slate200, borderRadius: radii.md,
      paddingVertical: 12, paddingHorizontal: 12,
    },
    tileValue: { fontSize: 19, fontWeight: '800', color: colors.textLight, letterSpacing: -0.5 },
    tilePending: { color: colors.warningText },
    tileLabel: { fontSize: 11, color: colors.slate500, fontWeight: '700', marginTop: 3 },

    byType: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
    typeChip: {
      flexDirection: 'row', alignItems: 'center', gap: 6,
      backgroundColor: colors.slate50, borderRadius: radii.sm,
      paddingHorizontal: 10, paddingVertical: 6,
    },
    typeChipLabel: { fontSize: 10.5, color: colors.slate500, fontWeight: '700' },
    typeChipValue: { fontSize: 11.5, color: colors.textLight, fontWeight: '800' },

    footnote: { fontSize: 11, color: colors.slate400, marginTop: 10, lineHeight: 15 },
    weekOff: { fontSize: 11.5, color: colors.textLight, fontWeight: '700', marginTop: 10 },

    monthBar: {
      flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
      marginBottom: 12,
    },
    monthLabel: { fontSize: 13, fontWeight: '800', color: colors.textLight, letterSpacing: -0.2 },

    sectionTitle: {
      fontSize: 11, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.4,
      color: colors.slate500, marginTop: 6, marginLeft: 2,
    },
    empty: { fontSize: 11.5, color: colors.slate400, fontWeight: '600' },
    error: { color: colors.dangerText, fontSize: 11.5, fontWeight: '600' },

    reqCard: { padding: 14, gap: 7 },
    reqHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    reqDates: { flex: 1, fontSize: 13, fontWeight: '800', color: colors.textLight, letterSpacing: -0.2 },
    badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: radii.sm },
    badgeText: { fontSize: 10, fontWeight: '800' },
    reqMeta: { fontSize: 10.5, color: colors.slate500, fontWeight: '700' },
    reqReason: { fontSize: 11.5, color: colors.slate600, lineHeight: 17 },
    reqNote: { fontSize: 11, color: colors.slate500, fontStyle: 'italic' },
    /* A BORDER AND A GROUND, so it reads as a control rather than a label.
       Bare red text sat under other bare text in a card whose only other
       coloured element is the status badge -- which is exactly what it looked
       like. Outlined rather than filled, because a filled red chip in a list
       of filled status chips would swap one confusion for another. */
    withdraw: {
      alignSelf: 'flex-start',
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      marginTop: 4,
      paddingHorizontal: 11,
      paddingVertical: 7,
      borderRadius: radii.sm,
      borderWidth: 1,
      borderColor: colors.danger,
      backgroundColor: colors.dangerBg,
    },
    compRow: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 4 },
    compText: { fontSize: 11, fontWeight: '700', color: '#047857' },

    withdrawText: { fontSize: 11.5, fontWeight: '800', color: colors.dangerText },
  });
}
