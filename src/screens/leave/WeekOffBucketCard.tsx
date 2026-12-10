import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Card } from '../../components/ui';
import { ColorScheme, radii } from '../../theme/tokens';
import { useThemeStore } from '../../stores/themeStore';
import { useT } from '../../i18n';
import type { LeaveSummary } from '../../api/leave.api';

/**
 * The week-off bucket, in one place, always visible.
 *
 * Everybody earns one week off every week, to spend on any day inside the same
 * month; what is left at month end lapses. So the card answers, in order:
 *   1. what I have   -- week offs left this month, with earned / used / waiting beside it
 *   2. how it works  -- the rules, in words
 */
export function WeekOffBucketCard({ summary, onApply }: { summary?: LeaveSummary; onApply: () => void }) {
  const colors = useThemeStore((s) => s.colors);
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const t = useT();

  const bucket = summary?.weekOffBucket;
  const left = bucket?.available ?? 0;
  const earned = bucket?.earned ?? 0;
  const used = bucket?.used ?? 0;
  const pending = bucket?.pending ?? 0;

  return (
    <Card>
      <View style={styles.head}>
        <View style={styles.iconWrap}>
          <Ionicons name="calendar-outline" size={18} color={colors.successText} />
        </View>
        <Text style={styles.title}>{t('bucket.title')}</Text>
        {left > 0 ? (
          <Pressable onPress={onApply} hitSlop={8} accessibilityRole="button" style={({ pressed }) => [styles.use, pressed && styles.pressed]}>
            <Text style={styles.useText}>{t('bucket.use')}</Text>
          </Pressable>
        ) : null}
      </View>

      <View style={styles.balance}>
        <Text style={[styles.big, left > 0 && styles.bigOn]}>{left}</Text>
        <View style={styles.balanceText}>
          <Text style={styles.leftLabel}>{t('bucket.leftLabel')}</Text>
          <Text style={styles.breakdown}>{t('bucket.breakdown', { earned, used, pending })}</Text>
        </View>
      </View>

      <Text style={styles.section}>{t('bucket.howTitle')}</Text>
      <View style={styles.rule}>
        <Ionicons name="repeat-outline" size={14} color={colors.slate500} style={styles.ruleIcon} />
        <Text style={styles.ruleText}>{t('bucket.howEarn')}</Text>
      </View>
      <View style={styles.rule}>
        <Ionicons name="calendar-outline" size={14} color={colors.slate500} style={styles.ruleIcon} />
        <Text style={styles.ruleText}>{t('bucket.howAny')}</Text>
      </View>
      <View style={styles.rule}>
        <Ionicons name="time-outline" size={14} color={colors.slate500} style={styles.ruleIcon} />
        <Text style={styles.ruleText}>{t('bucket.howMonth')}</Text>
      </View>
    </Card>
  );
}

const makeStyles = (colors: ColorScheme) =>
  StyleSheet.create({
    head: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    iconWrap: {
      width: 32, height: 32, borderRadius: radii.md, backgroundColor: colors.successBg,
      alignItems: 'center', justifyContent: 'center',
    },
    title: { flex: 1, fontSize: 14, fontWeight: '800', color: colors.textLight },
    use: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: radii.sm, backgroundColor: colors.brand[50] },
    useText: { fontSize: 11.5, fontWeight: '800', color: colors.brand[700] },
    pressed: { opacity: 0.75 },

    balance: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 12 },
    big: { fontSize: 30, fontWeight: '800', color: colors.slate400, letterSpacing: -0.5, fontVariant: ['tabular-nums'] },
    bigOn: { color: colors.successText },
    balanceText: { flex: 1 },
    leftLabel: { fontSize: 12.5, fontWeight: '800', color: colors.textLight },
    breakdown: { fontSize: 11.5, fontWeight: '600', color: colors.slate500, marginTop: 2 },

    section: {
      fontSize: 10.5, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.3,
      color: colors.slate400, marginTop: 14, marginBottom: 6,
    },
    rule: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', marginBottom: 5 },
    ruleIcon: { marginTop: 2 },
    ruleText: { flex: 1, fontSize: 12.5, lineHeight: 18, color: colors.slate600 },
  });
