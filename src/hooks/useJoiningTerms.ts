import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useAuthStore } from '../stores/authStore';
import { DEFAULT_TERMS_LANGUAGE, useJoiningTermsStore } from '../stores/joiningTermsStore';
import { getJoiningTerms } from '../api/joiningTerms.api';

export const joiningTermsQueryKey = ['joining-terms'] as const;

/**
 * The joining terms for the signed-in employee, in the language they last
 * chose (English the first time). `language` is what the server actually
 * served -- it can differ from the request when that language is not
 * published -- and `requested` is what is remembered.
 *
 * A failed or older-server answer is treated as "nothing to sign": this is
 * never a gate on its own (the server's onboarding rule is), so an error here
 * must not hide the app behind a screen.
 */
export function useJoiningTerms(enabled = true) {
  const employeeId = useAuthStore((s) => s.employee?.id);
  const requested = useJoiningTermsStore((s) => (employeeId ? s.languages[employeeId] : undefined)) ?? DEFAULT_TERMS_LANGUAGE;
  const setLanguage = useJoiningTermsStore((s) => s.setLanguage);
  const query = useQuery({
    queryKey: [...joiningTermsQueryKey, employeeId, requested],
    queryFn: () => getJoiningTerms(requested),
    enabled: enabled && !!employeeId,
    placeholderData: keepPreviousData,
    retry: 1,
    staleTime: 60 * 1000,
  });
  return {
    ...query,
    requested,
    selectLanguage: (code: string) => { if (employeeId) setLanguage(employeeId, code); },
  };
}
