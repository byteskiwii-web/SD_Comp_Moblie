import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useNavigation } from '@react-navigation/native';
import { useThemeStore } from '../../stores/themeStore';
import { ColorScheme, radii } from '../../theme/tokens';
import { useJoiningTerms } from '../../hooks/useJoiningTerms';
import { useT } from '../../i18n';

/**
 * A quiet reminder, not a gate: somebody already working has been asked to
 * sign the joining terms. Clock-in is never held for it. Absent when there is
 * nothing to sign, when it is already signed, while loading, and on any
 * failure -- a reminder that cannot load simply is not shown.
 *
 * A new sign-up (`required`) never sees this: they are on the onboarding
 * checklist, where signing is one of the steps.
 */
export function JoiningTermsBanner() {
  const navigation = useNavigation<any>();
  const colors = useThemeStore((s) => s.colors);
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const t = useT();
  const { data } = useJoiningTerms();
  if (data?.state !== 'reminder') return null;

  return (
    <Pressable
      onPress={() => navigation.navigate('Profile', { screen: 'JoiningTerms' })}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
      accessibilityRole="button"
    >
      <Ionicons name="document-text-outline" size={20} color={colors.brand[700]} />
      <View style={styles.body}>
        <Text style={styles.title}>{t('terms.reminderTitle')}</Text>
        <Text style={styles.text}>{t('terms.reminderBody')}</Text>
      </View>
      <Ionicons name="chevron-forward" size={18} color={colors.slate500} />
    </Pressable>
  );
}

function makeStyles(colors: ColorScheme) {
  return StyleSheet.create({
    card: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.brand[50], borderRadius: radii.md, padding: 12 },
    pressed: { opacity: 0.7 },
    body: { flex: 1 },
    title: { fontSize: 13, fontWeight: '800', color: colors.textLight },
    text: { fontSize: 12, color: colors.slate600, marginTop: 2, lineHeight: 17 },
  });
}
