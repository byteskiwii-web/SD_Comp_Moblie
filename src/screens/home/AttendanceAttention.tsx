import React, { useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '../../components/ui';
import { useAttendanceAttention } from '../../hooks/useAttendanceAttention';
import { useAttentionStore } from '../../stores/attentionStore';
import { useAuthStore } from '../../stores/authStore';
import { useThemeStore } from '../../stores/themeStore';
import { ColorScheme, radii } from '../../theme/tokens';
import { formatClockTime, formatDate, toLocalDateKey } from '../../utils/datetime';
import type { AttentionDay } from '../../api/attendance.api';
import { useT } from '../../i18n';

/** The server looks back a week, so this is a ceiling, not a trim. */
const MAX_ROWS = 7;

/**
 * Days that still need the employee to act: they never punched out, never
 * punched in, or did not punch at all. Two ways to settle a day, said plainly:
 * were you at the store (ask for a correction), or were you away (apply for
 * past leave).
 *
 * TWO PIECES, ONE LIST.
 *  - A card on Home that stays until every day is settled.
 *  - A sheet that opens BY ITSELF once per calendar day per person (persisted,
 *    so a restart or a return to the app does not ask again), and any time
 *    from the card's Review button.
 *
 * Nothing renders while the list is empty, loading, or failed to load: a
 * request that did not come back is never a reason to tell somebody they
 * missed a day.
 */
export function AttendanceAttention() {
  const items = useAttendanceAttention();
  const employee = useAuthStore((s) => s.employee);
  const shownOn = useAttentionStore((s) => (employee ? s.shownOn[employee.id] : undefined));
  const markShown = useAttentionStore((s) => s.markShown);
  const [open, setOpen] = useState(false);
  const hydrated = useStoreHydrated();
  const colors = useThemeStore((s) => s.colors);
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const navigation = useNavigation<any>();
  const t = useT();

  // Open by itself, once a day. Waits for the stored "already shown today" to
  // load first, or every cold start would look like the first one of the day.
  useEffect(() => {
    if (!hydrated || !employee || items.length === 0) return;
    const day = toLocalDateKey();
    if (shownOn === day) return;
    markShown(employee.id, day);
    setOpen(true);
  }, [hydrated, employee, items.length, shownOn, markShown]);

  if (items.length === 0) return null;

  const regularise = (date: string) => {
    setOpen(false);
    navigation.navigate('Attendance', { screen: 'AttendanceHome', params: { tab: 'regularise', date } });
  };
  const applyLeave = (date: string) => {
    setOpen(false);
    navigation.navigate('Leave', { applyDate: date });
  };

  const first = items.slice(0, 2).map((d) => formatDate(`${d.date}T12:00:00`)).join(', ');
  const rest = items.length > 2 ? ` +${items.length - 2}` : '';

  return (
    <>
      <View style={styles.card} accessibilityRole="alert">
        <View style={styles.cardHead}>
          <Ionicons name="alert-circle" size={20} color={colors.warningText} />
          <Text style={styles.cardTitle}>{t('attn.cardTitle')}</Text>
        </View>
        <Text style={styles.cardBody}>
          {t('attn.cardBody', { count: items.length, days: `${first}${rest}` })}
        </Text>
        <Button title={t('attn.review')} onPress={() => setOpen(true)} />
      </View>

      <AttentionSheet
        visible={open}
        items={items}
        onClose={() => setOpen(false)}
        onRegularise={regularise}
        onApplyLeave={applyLeave}
      />
    </>
  );
}

function AttentionSheet({
  visible,
  items,
  onClose,
  onRegularise,
  onApplyLeave,
}: {
  visible: boolean;
  items: AttentionDay[];
  onClose: () => void;
  onRegularise: (date: string) => void;
  onApplyLeave: (date: string) => void;
}) {
  const colors = useThemeStore((s) => s.colors);
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const t = useT();

  const reason = (d: AttentionDay) => {
    if (d.kind === 'missed-out') return t('attn.missedOut', { time: formatClockTime(d.in) });
    if (d.kind === 'missed-in') return t('attn.missedIn', { time: formatClockTime(d.out) });
    return t('attn.noPunch');
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} />
      <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 16) }]}>
        <View style={styles.sheetHead}>
          <Text style={styles.sheetTitle}>{t('attn.title')}</Text>
          <Pressable onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('attn.later')}>
            <Ionicons name="close" size={22} color={colors.slate500} />
          </Pressable>
        </View>
        <Text style={styles.intro}>{t('attn.intro')}</Text>

        <ScrollView style={styles.list} showsVerticalScrollIndicator={false}>
          {items.slice(0, MAX_ROWS).map((d) => (
            <View key={d.date} style={styles.row}>
              <Text style={styles.rowDate}>{formatDate(`${d.date}T12:00:00`)}</Text>
              <Text style={styles.rowReason}>{reason(d)}</Text>
              <View style={styles.rowButtons}>
                <View style={styles.rowButton}>
                  <Button title={t('attn.regularise')} onPress={() => onRegularise(d.date)} />
                </View>
                <View style={styles.rowButton}>
                  <Button title={t('attn.applyLeave')} variant="outline" onPress={() => onApplyLeave(d.date)} />
                </View>
              </View>
            </View>
          ))}
        </ScrollView>

        <Pressable onPress={onClose} style={styles.later} accessibilityRole="button">
          <Text style={styles.laterText}>{t('attn.later')}</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

/** True once the persisted "already shown" record has been read from storage. */
function useStoreHydrated(): boolean {
  const [hydrated, setHydrated] = useState(() => useAttentionStore.persist.hasHydrated());
  useEffect(() => {
    if (useAttentionStore.persist.hasHydrated()) setHydrated(true);
    return useAttentionStore.persist.onFinishHydration(() => setHydrated(true));
  }, []);
  return hydrated;
}

function makeStyles(colors: ColorScheme) {
  return StyleSheet.create({
    card: { backgroundColor: colors.warningBg, borderRadius: radii.lg, padding: 16, gap: 6 },
    cardHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    cardTitle: { flex: 1, fontSize: 14, fontWeight: '800', color: colors.warningText },
    cardBody: { fontSize: 12.5, lineHeight: 18, color: colors.warningText, marginBottom: 6 },

    backdrop: {
      position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
      backgroundColor: 'rgba(15,23,42,0.35)',
    },
    sheet: {
      position: 'absolute', left: 0, right: 0, bottom: 0, maxHeight: '88%',
      backgroundColor: colors.surface, borderTopLeftRadius: radii.xl, borderTopRightRadius: radii.xl,
      paddingHorizontal: 20, paddingTop: 18,
    },
    sheetHead: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 },
    sheetTitle: { flex: 1, fontSize: 16, fontWeight: '800', color: colors.textLight, letterSpacing: -0.2 },
    intro: { fontSize: 13, lineHeight: 19, color: colors.slate600, marginTop: 8 },
    list: { marginTop: 14 },
    row: { backgroundColor: colors.slate100, borderRadius: radii.md, padding: 12, marginBottom: 10, gap: 4 },
    rowDate: { fontSize: 13, fontWeight: '800', color: colors.textLight },
    rowReason: { fontSize: 12.5, lineHeight: 18, color: colors.slate600, marginBottom: 6 },
    rowButtons: { flexDirection: 'row', gap: 8 },
    rowButton: { flex: 1 },
    later: { alignItems: 'center', paddingVertical: 12 },
    laterText: { fontSize: 13, fontWeight: '700', color: colors.slate500 },
  });
}
