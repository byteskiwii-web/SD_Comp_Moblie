import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { getMyAttention, type AttentionDay } from '../api/attendance.api';
import { useAuthStore } from '../stores/authStore';
import { useOnboardingGate } from './useOnboardingGate';

export const attendanceAttentionKey = (employeeId?: string) => ['attendance-attention', employeeId] as const;

/**
 * The days from the last week that still need a punch correction or a leave
 * request, newest first. Empty while loading and after any failure: a request
 * that did not come back must never accuse anybody of a missed day.
 *
 * Asked only once the employee is signed in and past onboarding (nobody can
 * punch before that, so there is nothing to have missed). The server decides
 * who is expected at work, so an office role simply gets an empty list.
 *
 * Re-read when the app returns to the foreground, and invalidated by the two
 * screens that settle a day (a correction request, a leave request) so the
 * list shrinks the moment one is sent.
 */
export function useAttendanceAttention(): AttentionDay[] {
  const employee = useAuthStore((s) => s.employee);
  const { gateRequired, isLoading: gateLoading } = useOnboardingGate();
  const enabled = !!employee && !gateRequired && !gateLoading;

  const query = useQuery({
    queryKey: attendanceAttentionKey(employee?.id),
    queryFn: getMyAttention,
    enabled,
    retry: 1,
  });

  useEffect(() => {
    if (!enabled) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void query.refetch();
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  if (!enabled || query.isError) return [];
  return query.data?.items ?? [];
}
