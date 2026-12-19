import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useNavigation } from '@react-navigation/native';
import { useThemeStore } from '../../stores/themeStore';
import { ColorScheme, radii } from '../../theme/tokens';
import { useOnboardingGate } from '../../hooks/useOnboardingGate';
import { panGraceOf, shouldRemindPan } from '../../utils/panGrace';
import { formatDateLong } from '../../utils/datetime';
import { useT } from '../../i18n';

/**
 * A quiet reminder, not a gate: the PAN is due within a week, or the date has
 * passed. Clock-in works either way until HR confirms a pause. Absent when the
 * server sends no grace (PAN verified, an office role, or an older server).
 */
export function PanGraceBanner() {
  const navigation = useNavigation<any>();
  const { status } = useOnboardingGate();
  const colors = useThemeStore((s) => s.colors);
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const t = useT();
  const grace = panGraceOf(status);
  if (!grace || !shouldRemindPan(grace)) return null;
  const overdue = grace.state === 'overdue';

  return (
    <Pressable
      onPress={() => navigation.navigate('Profile', { screen: 'PanVerify' })}
      style={({ pressed }) => [styles.card, overdue && styles.cardOverdue, pressed && styles.pressed]}
      accessibilityRole="button"
    >
      <Ionicons name={overdue ? 'alert-circle' : 'time-outline'} size={20} color={overdue ? colors.warningText : colors.brand[700]} />
      <View style={styles.body}>
        <Text style={styles.title}>{overdue ? t('pan.reminderOverdueTitle') : t('pan.reminderTitle', { days: Math.max(0, grace.daysLeft) })}</Text>
        <Text style={styles.text}>
          {overdue ? t('pan.reminderOverdueBody') : t('pan.reminderBody', { date: formatDateLong(grace.dueAt) })}
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={18} color={colors.slate500} />
    </Pressable>
  );
}

function makeStyles(colors: ColorScheme) {
  return StyleSheet.create({
    card: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.brand[50], borderRadius: radii.md, padding: 12 },
    cardOverdue: { backgroundColor: colors.warningBg },
    pressed: { opacity: 0.7 },
    body: { flex: 1 },
    title: { fontSize: 13, fontWeight: '800', color: colors.textLight },
    text: { fontSize: 12, color: colors.slate600, marginTop: 2, lineHeight: 17 },
  });
}
