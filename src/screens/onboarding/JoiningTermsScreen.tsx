import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Sharing from 'expo-sharing';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useNavigation } from '@react-navigation/native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button, Card } from '../../components/ui';
import { ScreenHeader } from '../../components/ScreenHeader';
import { ColorScheme, radii } from '../../theme/tokens';
import { useThemeStore } from '../../stores/themeStore';
import { useAuthStore } from '../../stores/authStore';
import { onboardingGateQueryKey } from '../../hooks/useOnboardingGate';
import { joiningTermsQueryKey, useJoiningTerms } from '../../hooks/useJoiningTerms';
import {
  downloadJoiningTermsFileToCache, sameName, signJoiningTerms, signatureProblem,
  type SignJoiningTermsResult,
} from '../../api/joiningTerms.api';
import { getApiErrorMessage } from '../../api/client';
import { formatDateLong, formatTime } from '../../utils/datetime';
import { useT, type TKey } from '../../i18n';

/** `Tuesday, 8 Sep 2026` -- a signed date needs its year. */
function fullDate(value: string | Date): string {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : `${formatDateLong(d)} ${d.getFullYear()}`;
}

/**
 * Sign the joining terms by typing your full name, in English.
 *
 * The same screen serves three people: a new sign-up (required -- clock-in is
 * held until it is done), somebody already working (a reminder, never a block)
 * and somebody who has signed (a read-only record). It is hosted by both
 * OnboardingStack and ProfileStack, as the verification screens are.
 *
 * The document language is its own choice, remembered per employee and
 * separate from the app's language (see joiningTermsStore). Whatever name is
 * typed is what is stored as the signature and printed on the signed copy HR
 * receives, so it must be English letters: the server enforces the same rule.
 */
export function JoiningTermsScreen() {
  const navigation = useNavigation<any>();
  const queryClient = useQueryClient();
  const employee = useAuthStore((s) => s.employee);
  const token = useAuthStore((s) => s.token);
  const colors = useThemeStore((s) => s.colors);
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const t = useT();

  const { data, isLoading, isError, isFetching, isPlaceholderData, refetch, requested, selectLanguage } = useJoiningTerms();

  const [fullName, setFullName] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState('');
  const [fileError, setFileError] = useState('');
  const [opening, setOpening] = useState(false);
  const [justSigned, setJustSigned] = useState<SignJoiningTermsResult | null>(null);

  const policy = data?.policy ?? null;
  const language = data?.language ?? requested;
  const languageLabel = (code: string | null | undefined) => data?.languages.find((l) => l.code === code)?.label ?? code ?? '';

  const problem = fullName.trim() ? signatureProblem(fullName) : null;
  const problemText = problem && problem !== 'empty'
    ? t(`terms.problem.${problem}` as TKey)
    : undefined;
  const recordName = data?.recordName?.trim() ?? '';
  const nameDiffers = !problem && fullName.trim().length > 0 && recordName.length > 0 && !sameName(fullName, recordName);
  const normalised = fullName.trim().replace(/\s+/g, ' ');
  const canSign = Boolean(policy) && !isPlaceholderData && agreed && signatureProblem(fullName) === null;

  const sign = useMutation({
    mutationFn: () => signJoiningTerms({ policyId: policy!.id, fullName: normalised, language }),
    onSuccess: (result) => {
      setError('');
      setJustSigned(result);
      queryClient.invalidateQueries({ queryKey: joiningTermsQueryKey });
      // The checklist's gate and the Home card both read these.
      queryClient.invalidateQueries({ queryKey: onboardingGateQueryKey(employee?.id) });
    },
    onError: (err) => setError(getApiErrorMessage(err)),
  });

  const openDocument = async () => {
    if (!policy || !token || opening) return;
    setFileError('');
    setOpening(true);
    try {
      const uri = await downloadJoiningTermsFileToCache(policy.id, policy.fileName, token);
      if (!(await Sharing.isAvailableAsync())) {
        setFileError(t('docs.cannotOpen'));
        return;
      }
      const isPdf = !policy.contentType || policy.contentType === 'application/pdf';
      await Sharing.shareAsync(uri, {
        mimeType: policy.contentType ?? 'application/pdf',
        ...(isPdf ? { UTI: 'com.adobe.pdf' } : {}),
        dialogTitle: policy.title,
      });
    } catch (err) {
      setFileError(getApiErrorMessage(err));
    } finally {
      setOpening(false);
    }
  };

  const chips = data && data.languages.length > 1 ? (
    <View style={styles.chipsWrap}>
      <Text style={styles.sectionLabel}>{t('terms.language')}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} keyboardShouldPersistTaps="handled">
        {data.languages.map((l) => {
          const on = l.code === language;
          return (
            <Pressable
              key={l.code}
              onPress={() => selectLanguage(l.code)}
              style={({ pressed }) => [styles.chip, on && styles.chipOn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              accessibilityLabel={l.label}
            >
              <Text style={[styles.chipText, on && styles.chipTextOn]}>{l.label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  ) : null;

  const documentCard = policy ? (
    <Card>
      <Text style={styles.policyTitle}>{policy.title}</Text>
      {policy.summary?.trim() ? <Text style={styles.summary}>{policy.summary.trim()}</Text> : null}
      {policy.hasFile ? (
        <Pressable
          onPress={openDocument}
          disabled={opening}
          style={({ pressed }) => [styles.readBtn, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel={t('terms.read')}
        >
          {opening
            ? <ActivityIndicator size="small" color={colors.brand[700]} />
            : <Ionicons name="document-text-outline" size={18} color={colors.brand[700]} />}
          <Text style={styles.readText}>{t('terms.read')}</Text>
        </Pressable>
      ) : null}
      {fileError ? <Text style={styles.errorText}>{fileError}</Text> : null}
    </Card>
  ) : null;

  let body: React.ReactNode;
  if (isLoading) {
    body = <ActivityIndicator style={styles.loader} color={colors.brand[700]} />;
  } else if (isError && !data) {
    body = (
      <View style={styles.centre}>
        <Text style={styles.muted}>{t('terms.loadFailed')}</Text>
        <Button title={t('common.retry')} onPress={() => refetch()} loading={isFetching} />
      </View>
    );
  } else if (!data || data.state === 'none' || (!policy && data.state !== 'signed')) {
    body = <Text style={styles.muted}>{t('terms.nothing')}</Text>;
  } else if (data.state === 'signed' && data.signed) {
    const s = data.signed;
    body = (
      <>
        {justSigned ? (
          <View style={styles.successCard} accessibilityRole="alert">
            <Ionicons name="checkmark-circle" size={22} color={colors.successText} />
            <View style={styles.flex}>
              <Text style={styles.successTitle}>{t('terms.signedTitle')}</Text>
              {justSigned.emailed ? <Text style={styles.successText}>{t('terms.signedEmailed')}</Text> : null}
            </View>
          </View>
        ) : null}
        <Card>
          <Text style={styles.sectionLabel}>{t('terms.signedRecord')}</Text>
          <Text style={styles.signedName}>{s.signedName}</Text>
          <Text style={styles.recordLine}>{t('terms.signedOn', { date: fullDate(s.signedAt), time: formatTime(s.signedAt) })}</Text>
          {s.language ? <Text style={styles.recordLine}>{t('terms.signedIn', { language: languageLabel(s.language) })}</Text> : null}
        </Card>
        {documentCard}
        <Button title={t('terms.done')} onPress={() => navigation.goBack()} variant="outline" />
      </>
    );
  } else {
    body = (
      <>
        {data.state === 'reminder' ? <Text style={styles.reminderNote}>{t('terms.reminderNote')}</Text> : null}
        {chips}
        {documentCard}

        <Card>
          <Text style={styles.sectionLabel}>{t('terms.signature')}</Text>
          <View style={styles.signatureBox}>
            <TextInput
              value={fullName}
              onChangeText={(v) => { setFullName(v); setError(''); }}
              placeholder={t('terms.namePlaceholder')}
              placeholderTextColor={colors.slate400}
              autoCapitalize="words"
              autoCorrect={false}
              autoComplete="off"
              maxLength={120}
              style={styles.nameInput}
              accessibilityLabel={t('terms.fullName')}
            />
          </View>
          {fullName.trim() ? (
            <Text style={styles.preview} numberOfLines={2} accessibilityElementsHidden importantForAccessibility="no">
              {normalised}
            </Text>
          ) : null}
          {problemText ? <Text style={styles.errorText}>{problemText}</Text> : <Text style={styles.hint}>{t('terms.nameHint')}</Text>}
          {recordName ? <Text style={styles.hint}>{t('terms.asOnRecords', { name: recordName })}</Text> : null}
          {nameDiffers ? <Text style={styles.softNote}>{t('terms.nameDiffers')}</Text> : null}
          <Text style={styles.dateLine}>{t('terms.date', { date: fullDate(new Date()) })}</Text>
        </Card>

        <Pressable style={styles.consentRow} onPress={() => setAgreed((v) => !v)} accessibilityRole="checkbox" accessibilityState={{ checked: agreed }}>
          <View style={[styles.checkbox, agreed && styles.checkboxChecked]}>
            {agreed ? <Text style={styles.checkmark}>✓</Text> : null}
          </View>
          <Text style={styles.consentText}>{t('terms.agree')}</Text>
        </Pressable>

        {error ? <Text style={styles.errorText}>{error}</Text> : null}
        <Button title={t('terms.sign')} onPress={() => sign.mutate()} disabled={!canSign} loading={sign.isPending} />
      </>
    );
  }

  return (
    <SafeAreaView style={styles.flex} edges={['top', 'bottom']}>
      <ScreenHeader title={t('terms.title')} />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          {body}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function makeStyles(colors: ColorScheme) {
  return StyleSheet.create({
    flex: { flex: 1, backgroundColor: colors.bgLight },
    scroll: { padding: 20, gap: 14, paddingBottom: 32 },
    loader: { marginTop: 40 },
    centre: { alignItems: 'center', gap: 14, paddingVertical: 32 },
    muted: { fontSize: 13, color: colors.slate600, lineHeight: 19, textAlign: 'center' },
    pressed: { opacity: 0.6 },
    chipsWrap: { gap: 6 },
    chips: { gap: 6, paddingRight: 8 },
    chip: {
      paddingHorizontal: 12, paddingVertical: 7, borderRadius: radii.pill,
      backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.slate200,
    },
    chipOn: { backgroundColor: colors.brand[700], borderColor: colors.brand[700] },
    chipText: { fontSize: 12.5, fontWeight: '700', color: colors.slate700 },
    chipTextOn: { color: colors.white },
    sectionLabel: { fontSize: 11.5, fontWeight: '800', color: colors.slate500, textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 6 },
    policyTitle: { fontSize: 15, fontWeight: '800', color: colors.textLight },
    summary: { fontSize: 12.5, color: colors.slate600, lineHeight: 18, marginTop: 6 },
    readBtn: {
      flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12, paddingVertical: 11, paddingHorizontal: 12,
      borderRadius: radii.md, backgroundColor: colors.brand[50],
    },
    readText: { fontSize: 13, fontWeight: '700', color: colors.brand[700] },
    signatureBox: { borderBottomWidth: 1.5, borderBottomColor: colors.slate400, paddingBottom: 2 },
    nameInput: { fontSize: 17, color: colors.textLight, paddingVertical: 10 },
    preview: {
      fontSize: 26, fontStyle: 'italic', color: colors.brand[700], marginTop: 10,
      fontFamily: Platform.select({ ios: 'Georgia', android: 'serif', default: undefined }),
    },
    hint: { fontSize: 11.5, color: colors.slate500, marginTop: 6, lineHeight: 16 },
    softNote: { fontSize: 11.5, color: colors.warningText, marginTop: 6, lineHeight: 16 },
    dateLine: { fontSize: 12, fontWeight: '700', color: colors.slate600, marginTop: 12 },
    errorText: { fontSize: 12, color: colors.dangerText, marginTop: 6, lineHeight: 17 },
    reminderNote: { fontSize: 12.5, color: colors.slate700, lineHeight: 18, backgroundColor: colors.brand[50], borderRadius: radii.md, padding: 12 },
    consentRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
    checkbox: {
      width: 20, height: 20, borderRadius: 5, borderWidth: 1.5, borderColor: colors.slate300,
      alignItems: 'center', justifyContent: 'center', marginTop: 1,
    },
    checkboxChecked: { backgroundColor: colors.brand[700], borderColor: colors.brand[700] },
    checkmark: { color: colors.white, fontSize: 11.5, fontWeight: '800' },
    consentText: { flex: 1, fontSize: 12, color: colors.slate700, lineHeight: 18 },
    successCard: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, backgroundColor: colors.successBg, borderRadius: radii.md, padding: 14 },
    successTitle: { fontSize: 13.5, fontWeight: '800', color: colors.successText },
    successText: { fontSize: 12, color: colors.slate700, marginTop: 2, lineHeight: 17 },
    signedName: {
      fontSize: 24, fontStyle: 'italic', color: colors.brand[700], marginBottom: 8,
      fontFamily: Platform.select({ ios: 'Georgia', android: 'serif', default: undefined }),
    },
    recordLine: { fontSize: 12.5, color: colors.slate600, lineHeight: 19 },
  });
}
