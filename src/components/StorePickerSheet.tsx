import React, { useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ColorScheme, radii } from '../theme/tokens';
import { useThemeStore } from '../stores/themeStore';
import { useT } from '../i18n';
import type { StoreSnapshot } from '../stores/authStore';
import { storeLabel } from '../utils/store';

type Site = NonNullable<StoreSnapshot>;

/**
 * "Which store?", asked of a team lead at every punch in and punch out.
 *
 * A bottom sheet rather than a dropdown: it is read standing up, one-handed,
 * and every store is a full-width target with its code beside the name -- the
 * code is what is read out on the phone when a punch is queried. The one the
 * lead is already clocked in at is marked, because that is nearly always the
 * right answer for a punch out.
 */
export function StorePickerSheet({
  visible,
  action,
  sites,
  initial,
  openStoreCode,
  onConfirm,
  onCancel,
}: {
  visible: boolean;
  action: 'clock-in' | 'clock-out' | 'change';
  sites: Site[];
  initial: string | null;
  /** The store of the shift in progress, marked on the list. */
  openStoreCode: string | null;
  onConfirm: (storeCode: string) => void;
  onCancel: () => void;
}) {
  const colors = useThemeStore((s) => s.colors);
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const t = useT();
  const insets = useSafeAreaInsets();
  const [picked, setPicked] = useState<string | null>(initial);

  // Starts on the default every time it opens, not on whatever was ticked last time.
  useEffect(() => {
    if (visible) setPicked(initial);
  }, [visible, initial]);

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onCancel}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
            <View style={styles.badge}>
              <Ionicons name="storefront-outline" size={24} color={colors.brand[700]} />
            </View>
            <Text style={styles.title}>
              {action === 'clock-in' ? t('clock.storePickIn') : action === 'clock-out' ? t('clock.storePickOut') : t('clock.storePickChange')}
            </Text>
            <Text style={styles.sub}>{t('clock.storePickBody')}</Text>

            {sites.map((s) => {
              const on = picked === s.store_code;
              return (
                <Pressable
                  key={s.store_code}
                  onPress={() => setPicked(s.store_code)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={storeLabel(s)}
                  style={({ pressed }) => [styles.option, on && styles.optionOn, pressed && styles.pressed]}
                >
                  <View style={[styles.ring, on && styles.ringOn]}>{on ? <View style={styles.dot} /> : null}</View>
                  <View style={styles.optionText}>
                    <Text style={[styles.name, on && styles.nameOn]}>{s.name}</Text>
                    <Text style={styles.code}>{s.store_code}</Text>
                  </View>
                  {openStoreCode === s.store_code ? (
                    <View style={styles.tag}>
                      <Text style={styles.tagText}>{t('clock.storeCurrent')}</Text>
                    </View>
                  ) : null}
                </Pressable>
              );
            })}
          </ScrollView>

          <View style={[styles.actions, { paddingBottom: Math.max(18, insets.bottom + 12) }]}>
            <Pressable
              onPress={onCancel}
              accessibilityRole="button"
              style={({ pressed }) => [styles.btn, styles.btnGhost, pressed && styles.pressed]}
            >
              <Text style={styles.btnGhostText}>{t('common.cancel')}</Text>
            </Pressable>
            <Pressable
              onPress={() => picked && onConfirm(picked)}
              disabled={!picked}
              accessibilityRole="button"
              style={({ pressed }) => [styles.btn, styles.btnPrimary, !picked && styles.disabled, pressed && styles.pressed]}
            >
              <Text style={styles.btnPrimaryText}>{t('clock.storeContinue')}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const makeStyles = (colors: ColorScheme) =>
  StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: 'rgba(2,6,23,0.55)', justifyContent: 'flex-end' },
    sheet: {
      backgroundColor: colors.surface,
      borderTopLeftRadius: radii.xl,
      borderTopRightRadius: radii.xl,
      maxHeight: '88%',
    },
    body: { padding: 22, paddingBottom: 8 },
    badge: {
      width: 48, height: 48, borderRadius: radii.pill,
      backgroundColor: colors.brand[50],
      alignItems: 'center', justifyContent: 'center',
      marginBottom: 14,
    },
    title: { fontSize: 19, fontWeight: '800', color: colors.textLight, letterSpacing: -0.3, marginBottom: 6 },
    sub: { fontSize: 13.5, lineHeight: 19, color: colors.slate500, marginBottom: 16 },
    option: {
      flexDirection: 'row', alignItems: 'center', gap: 12,
      borderWidth: 1.5, borderColor: colors.slate100, borderRadius: radii.md,
      paddingVertical: 13, paddingHorizontal: 14, marginBottom: 10,
    },
    optionOn: { borderColor: colors.brand[700], backgroundColor: colors.brand[50] },
    ring: {
      width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: colors.slate300,
      alignItems: 'center', justifyContent: 'center',
    },
    ringOn: { borderColor: colors.brand[700] },
    dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.brand[700] },
    optionText: { flex: 1 },
    name: { fontSize: 15, fontWeight: '700', color: colors.textLight },
    nameOn: { fontWeight: '800' },
    code: { fontSize: 12, color: colors.slate500, marginTop: 2, fontVariant: ['tabular-nums'] },
    tag: { backgroundColor: colors.brand[50], borderRadius: radii.pill, paddingHorizontal: 9, paddingVertical: 3 },
    tagText: { fontSize: 10.5, fontWeight: '800', color: colors.brand[700], letterSpacing: 0.3 },
    actions: {
      flexDirection: 'row', gap: 10, padding: 18, paddingTop: 12,
      borderTopWidth: 1, borderTopColor: colors.slate100,
    },
    btn: { flex: 1, paddingVertical: 14, borderRadius: radii.md, alignItems: 'center' },
    btnGhost: { backgroundColor: colors.slate100 },
    btnGhostText: { fontSize: 14.5, fontWeight: '700', color: colors.textLight },
    btnPrimary: { backgroundColor: colors.brand[700] },
    btnPrimaryText: { fontSize: 14.5, fontWeight: '800', color: colors.white },
    disabled: { opacity: 0.5 },
    pressed: { opacity: 0.8 },
  });
