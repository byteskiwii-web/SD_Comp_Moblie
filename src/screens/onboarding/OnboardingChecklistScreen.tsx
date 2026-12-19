import React from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useNavigation } from '@react-navigation/native';
import { useQuery } from '@tanstack/react-query';
import { Button, Card } from '../../components/ui';
import { LanguageChips } from '../../components/LanguageChips';
import { LegalLinks } from '../../components/LegalLinks';
import { DeleteAccountCard } from '../profile/DeleteAccountCard';
import { ColorScheme, radii } from '../../theme/tokens';
import { useThemeStore } from '../../stores/themeStore';
import { useAuthStore } from '../../stores/authStore';
import { useOnboardingGate } from '../../hooks/useOnboardingGate';
import type { OnboardingStep } from '../../api/auth.api';
import { getKycStatus } from '../../api/verification.api';
import { useT, type TKey } from '../../i18n';
import { formatDateLong } from '../../utils/datetime';
import { isPanWaived, panGraceOf } from '../../utils/panGrace';
import { useJoiningTerms } from '../../hooks/useJoiningTerms';

/**
 * The one screen a new employee sees until they can clock in.
 *
 * In the order they are done: profile, PAN + Aadhaar verification (one row --
 * see toDisplayRows below), bank, a face photo, the signed joining terms (only
 * for a new sign-up while one is published), HR approval. Each open row is
 * a button to the screen that completes it; the last one is HR's and says so.
 * The line at the top says plainly why the rest of the app is not here yet.
 *
 * Replaces the profile-completion gate and the KYC gate, which showed one
 * step at a time with no sense of how many were left.
 */
const ORDER: OnboardingStep[] = ['profile', 'pan', 'aadhaar', 'link', 'bank', 'face', 'terms', 'approval'];

/**
 * Where each open row goes. Both providers verify PAN and Aadhaar together
 * (capabilities.combinedPanAadhaar), so there is no separate OTP step and
 * the PAN screen verifies both, and the row points there instead.
 */
function routesFor(combinedPanAadhaar: boolean): Partial<Record<OnboardingStep, string>> {
  return {
    profile: 'CompleteProfile',
    pan: 'PanVerify',
    aadhaar: combinedPanAadhaar ? 'PanVerify' : 'AadhaarOtpRequest',
    link: 'PanVerify',
    bank: 'BankVerify',
    face: 'FaceRegister',
    terms: 'JoiningTerms',
  };
}

/**
 * A row on screen, which is either a real onboarding step or the merged
 * PAN+Aadhaar row below.
 */
type DisplayStep = OnboardingStep | 'panAadhaar';

/** The three server-side steps a single PAN-screen submission satisfies together. */
const PAN_GROUP: OnboardingStep[] = ['pan', 'aadhaar', 'link'];

/**
 * Collapses `pan` + `aadhaar` + `link` into one row: under
 * capabilities.combinedPanAadhaar they are the same screen and the same
 * submission, so three separate rows all leading to an identical form read
 * as broken, not thorough. Steps this employee's `required` list does not
 * include are already absent from `rows` and stay absent here.
 */
function toDisplayRows(rows: OnboardingStep[], combinedPanAadhaar: boolean): DisplayStep[] {
  if (!combinedPanAadhaar) return rows;
  const result: DisplayStep[] = [];
  let mergedIn = false;
  for (const step of rows) {
    if (PAN_GROUP.includes(step)) {
      if (!mergedIn) {
        result.push('panAadhaar');
        mergedIn = true;
      }
    } else {
      result.push(step);
    }
  }
  return result;
}

export function OnboardingChecklistScreen() {
  const navigation = useNavigation<any>();
  const signOut = useAuthStore((s) => s.signOut);
  const employee = useAuthStore((s) => s.employee);
  const { status, isError, isFetching, refetch } = useOnboardingGate();
  const colors = useThemeStore((s) => s.colors);
  const styles = React.useMemo(() => makeStyles(colors), [colors]);
  const t = useT();
  // Same query Profile's KYC card uses, for the provider's capabilities only.
  const kyc = useQuery({ queryKey: ['profile-kyc-status', employee?.id], queryFn: getKycStatus, enabled: !!employee, retry: false });
  const combinedPanAadhaar = kyc.data?.capabilities.combinedPanAadhaar ?? false;
  const ROUTE = React.useMemo(() => routesFor(combinedPanAadhaar), [combinedPanAadhaar]);

  const steps = status?.steps;
  /* The PAN grace: while it runs (or is overdue and HR has not acted) PAN,
     Aadhaar and the link between them do not hold anyone back -- the provider
     only verifies Aadhaar together with PAN. Bank and face still do. */
  const grace = panGraceOf(status);
  const panWaived = isPanWaived(grace);
  const termsState = status?.terms?.state ?? 'none';
  const stepDone = (s: OnboardingStep): boolean =>
    Boolean(steps?.[s]) || (panWaived && (s === 'pan' || s === 'aadhaar' || s === 'link')) || (s === 'terms' && termsState === 'signed');
  /* `terms` is the one row that only some people have. A server older than the
     step never sends it, and a reminder or `none` is never a step at all, so it
     shows only when the server lists it, holds this person to it, or they have
     just signed it (the row then ticks instead of vanishing mid-checklist). */
  const showTerms = Boolean(status?.required?.includes('terms')) || termsState === 'required' || termsState === 'signed';
  /* Only what the server is holding them to, in checklist order. A server with
     verification switched off enforces profile and HR approval alone, and the
     four KYC rows would otherwise sit here forever with no way to tick them. */
  const rows = React.useMemo(
    () => (status?.required ? ORDER.filter((s) => status.required!.includes(s) || (s === 'terms' && showTerms)) : ORDER.filter((s) => s !== 'terms' || showTerms)),
    [status?.required, showTerms]
  );
  /* The date they signed, for the row's second line. */
  const terms = useJoiningTerms(termsState === 'signed');
  const displayRows = React.useMemo(() => toDisplayRows(rows, combinedPanAadhaar), [rows, combinedPanAadhaar]);
  /** The merged row is done only once every underlying step it stands in for is done. */
  const isDisplayDone = (step: DisplayStep): boolean =>
    step === 'panAadhaar' ? PAN_GROUP.every((s) => !rows.includes(s) || stepDone(s)) : stepDone(step);
  const displayRoute = (step: DisplayStep): string | undefined => (step === 'panAadhaar' ? ROUTE.pan : ROUTE[step]);
  const done = displayRows.filter((s) => isDisplayDone(s)).length;
  const rejected = status?.approvalStatus === 'rejected';
  /* Held for HR -- today, when the PAN turned out not to be linked to an
     Aadhaar. Not a rejection: the account stays, HR has been told, and the
     person can still fix the cause and re-run the check. */
  const held = status?.approvalStatus === 'on-hold';
  /* The next thing to do, so the big button at the bottom always goes somewhere. */
  const next = displayRows.find((s) => !isDisplayDone(s) && displayRoute(s));

  // A connectivity failure is a different situation from "still setting up",
  // not a smaller version of it -- showing a dedicated screen instead of an
  // error card wedged above the half-built checklist (which still says
  // "Finish these steps..." about steps it couldn't even check).
  if (isError) {
    return (
      <SafeAreaView style={styles.flex} edges={['top', 'bottom']}>
        <ScrollView contentContainerStyle={styles.offlineContent}>
          <View style={styles.langRow}><LanguageChips /></View>
          <View style={styles.offlineBody}>
            <View style={styles.offlineIconWrap}>
              <Ionicons name="cloud-offline-outline" size={48} color={colors.brand[700]} />
            </View>
            <Text style={styles.offlineTitle}>{t('checklist.offlineTitle')}</Text>
            <Text style={styles.offlineText}>{t('checklist.offlineBody')}</Text>
            <View style={styles.offlineActions}>
              <Button title={t('common.retry')} onPress={() => refetch()} loading={isFetching} />
              <Button title={t('common.signOut')} variant="outline" onPress={() => signOut()} />
            </View>
          </View>
          <LegalLinks compact />
        </ScrollView>
      </SafeAreaView>
    );
  }

  return (
    // 'bottom' too: onboarding has no tab bar under it.
    <SafeAreaView style={styles.flex} edges={['top', 'bottom']}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={isFetching} onRefresh={refetch} tintColor={colors.brand[700]} />}
      >
        <View style={styles.langRow}><LanguageChips /></View>

        <Text style={styles.hello}>{t('checklist.hello', { name: employee?.first_name ?? '' })}</Text>
        <Text style={styles.title}>{t('checklist.title')}</Text>
        <Text style={styles.body}>{t('checklist.body')}</Text>

        {grace?.state === 'blocked' ? (
          <View style={styles.holdCard} accessibilityRole="alert">
            <Ionicons name="pause-circle" size={22} color={colors.warningText} />
            <View style={styles.holdBody}>
              <Text style={styles.holdTitle}>{t('checklist.panBlockedTitle')}</Text>
              <Text style={styles.holdText}>{t('checklist.panBlockedBody')}</Text>
              <View style={styles.noticeAction}>
                <Button title={t('checklist.panAddNow')} onPress={() => navigation.navigate('PanVerify')} />
              </View>
            </View>
          </View>
        ) : grace ? (
          <View style={styles.graceCard}>
            <Ionicons name="time-outline" size={22} color={colors.brand[700]} />
            <View style={styles.holdBody}>
              <Text style={styles.graceTitle}>
                {grace.state === 'overdue' ? t('checklist.panOverdueTitle') : t('checklist.panGraceTitle')}
              </Text>
              <Text style={styles.holdText}>
                {grace.state === 'overdue'
                  ? t('checklist.panOverdueBody')
                  : t('checklist.panGraceBody', { date: formatDateLong(grace.dueAt), days: Math.max(0, grace.daysLeft) })}
              </Text>
            </View>
          </View>
        ) : null}

        {held ? (
          <View style={styles.holdCard} accessibilityRole="alert">
            <Ionicons name="pause-circle" size={22} color={colors.warningText} />
            <View style={styles.holdBody}>
              <Text style={styles.holdTitle}>{t('checklist.onHoldTitle')}</Text>
              <Text style={styles.holdText}>
                {t('checklist.onHoldBody', { reason: status?.approvalRejectionReason || t('checklist.onHoldNoReason') })}
              </Text>
            </View>
          </View>
        ) : null}

        <Card>
            <View style={styles.progressRow}>
              <Text style={styles.progressText}>{t('checklist.progress', { done, total: displayRows.length })}</Text>
              <View style={styles.bar}><View style={[styles.barFill, { width: `${(done / Math.max(1, displayRows.length)) * 100}%` }]} /></View>
            </View>

            {displayRows.map((step, i) => {
              const ok = isDisplayDone(step);
              const isApproval = step === 'approval';
              const route = displayRoute(step);
              const waiting = isApproval && !ok;
              const inner = (
                <>
                  <View style={[styles.mark, ok ? styles.markDone : waiting ? styles.markWait : styles.markTodo]}>
                    <Ionicons
                      name={ok ? 'checkmark' : waiting ? 'time-outline' : 'chevron-forward'}
                      size={15}
                      color={ok ? colors.white : waiting ? colors.warningText : colors.brand[700]}
                    />
                  </View>
                  <View style={styles.rowText}>
                    <Text style={[styles.rowTitle, ok && styles.rowTitleDone]}>{t(`checklist.step.${step}` as TKey)}</Text>
                    <Text style={styles.rowSub}>
                      {ok
                        ? step === 'terms' && terms.data?.signed
                          ? t('checklist.termsSigned', { date: formatDateLong(terms.data.signed.signedAt) })
                          : t('checklist.done')
                        : waiting
                          ? rejected
                            ? t('checklist.rejected', { reason: status?.approvalRejectionReason ?? '' })
                            : held
                              ? t('checklist.onHold')
                              : status?.selfComplete ? t('checklist.waitingHr') : t('checklist.afterSteps')
                          : t(`checklist.hint.${step}` as TKey)}
                    </Text>
                  </View>
                </>
              );
              const rowStyle = [styles.row, i === displayRows.length - 1 && styles.rowLast];
              return ok || !route ? (
                <View key={step} style={rowStyle}>{inner}</View>
              ) : (
                <Pressable
                  key={step}
                  onPress={() => navigation.navigate(route)}
                  style={({ pressed }) => [...rowStyle, pressed && styles.pressed]}
                  accessibilityRole="button"
                >
                  {inner}
                </Pressable>
              );
            })}
        </Card>

        {next ? (
          <View style={styles.cta}>
            <Button title={t('checklist.continue')} onPress={() => navigation.navigate(displayRoute(next)!)} />
          </View>
        ) : status?.selfComplete && !status.complete && !held ? (
          <View style={styles.waitCard}>
            <Ionicons name="checkmark-circle" size={20} color={colors.successText} />
            <Text style={styles.waitText}>{t('checklist.allSent')}</Text>
          </View>
        ) : null}

        <Button title={t('common.signOut')} variant="outline" onPress={() => signOut()} />

        {/* STORE-022: a signed-in account must be able to reach the privacy
            policy and ask for deletion from every screen it can land on --
            and somebody who changes their mind halfway through onboarding is
            exactly who is most likely to want to. */}
        <DeleteAccountCard />
        <LegalLinks compact />
      </ScrollView>
    </SafeAreaView>
  );
}

function makeStyles(colors: ColorScheme) {
  return StyleSheet.create({
    flex: { flex: 1, backgroundColor: colors.bgLight },
    content: { padding: 20, gap: 14, paddingBottom: 32 },
    langRow: { marginBottom: 4 },
    hello: { fontSize: 12, fontWeight: '600', color: colors.slate500 },
    title: { fontSize: 21, fontWeight: '800', color: colors.textLight, letterSpacing: -0.3, marginTop: -8 },
    body: { fontSize: 13, color: colors.slate600, lineHeight: 19 },
    progressRow: { marginBottom: 6 },
    progressText: { fontSize: 11.5, fontWeight: '800', color: colors.slate500, textTransform: 'uppercase', letterSpacing: 0.4 },
    bar: { height: 6, borderRadius: 3, backgroundColor: colors.slate100, marginTop: 8, overflow: 'hidden' },
    barFill: { height: '100%', backgroundColor: colors.brand[700] },
    row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.slate100 },
    rowLast: { borderBottomWidth: 0 },
    pressed: { opacity: 0.6 },
    mark: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
    markDone: { backgroundColor: colors.success },
    markTodo: { backgroundColor: colors.brand[50] },
    markWait: { backgroundColor: colors.warningBg },
    rowText: { flex: 1 },
    rowTitle: { fontSize: 14, fontWeight: '700', color: colors.textLight },
    rowTitleDone: { color: colors.slate500 },
    rowSub: { fontSize: 11.5, color: colors.slate500, marginTop: 2, lineHeight: 16 },
    cta: { marginTop: 4 },
    waitCard: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.successBg, borderRadius: radii.md, padding: 14 },
    waitText: { flex: 1, fontSize: 12.5, fontWeight: '600', color: colors.slate700, lineHeight: 18 },
    graceCard: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, backgroundColor: colors.brand[50], borderRadius: radii.md, padding: 14, marginBottom: 14 },
    graceTitle: { fontSize: 13.5, fontWeight: '800', color: colors.brand[700], marginBottom: 3 },
    noticeAction: { marginTop: 10 },
    holdCard: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, backgroundColor: colors.warningBg, borderRadius: radii.md, padding: 14, marginBottom: 14 },
    holdBody: { flex: 1 },
    holdTitle: { fontSize: 13.5, fontWeight: '800', color: colors.warningText, marginBottom: 3 },
    holdText: { fontSize: 12.5, color: colors.slate700, lineHeight: 18 },
    offlineContent: { flexGrow: 1, padding: 20, gap: 14 },
    offlineBody: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14, paddingVertical: 32 },
    offlineIconWrap: {
      width: 88, height: 88, borderRadius: 44, backgroundColor: colors.brand[50],
      alignItems: 'center', justifyContent: 'center',
    },
    offlineTitle: { fontSize: 20, fontWeight: '800', color: colors.textLight, letterSpacing: -0.3 },
    offlineText: { fontSize: 13.5, color: colors.slate600, lineHeight: 20, textAlign: 'center', maxWidth: 280 },
    offlineActions: { width: '100%', gap: 10, marginTop: 10 },
  });
}
