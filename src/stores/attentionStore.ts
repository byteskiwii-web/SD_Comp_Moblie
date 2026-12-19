import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * The last local day the "some days need your attention" pop-up opened by
 * itself, per employee -- so it asks once a day, not on every cold start or
 * every return to the app, and a different sign-in on the same phone is not
 * silenced by the previous person's dismissal.
 */
type AttentionState = {
  shownOn: Record<string, string>;
  markShown: (employeeId: string, day: string) => void;
};

export const useAttentionStore = create<AttentionState>()(
  persist(
    (set) => ({
      shownOn: {},
      markShown: (employeeId, day) => set((s) => ({ shownOn: { ...s.shownOn, [employeeId]: day } })),
    }),
    {
      name: 'zip_hrms_attendance_attention',
      storage: createJSONStorage(() => AsyncStorage),
    }
  )
);
