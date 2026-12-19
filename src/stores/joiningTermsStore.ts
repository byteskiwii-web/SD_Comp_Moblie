import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * The language each person last read their joining terms in -- per employee,
 * so a second sign-in on the same phone starts from English like anybody new.
 *
 * Deliberately separate from preferencesStore.language: that one is the
 * language of the app, this is the language of one legal document, and
 * reading the agreement in Kannada must not turn the whole app Kannada.
 */
type JoiningTermsPrefs = {
  languages: Record<string, string>;
  setLanguage: (employeeId: string, code: string) => void;
};

export const DEFAULT_TERMS_LANGUAGE = 'en';

export const useJoiningTermsStore = create<JoiningTermsPrefs>()(
  persist(
    (set) => ({
      languages: {},
      setLanguage: (employeeId, code) => set((s) => ({ languages: { ...s.languages, [employeeId]: code } })),
    }),
    {
      name: 'zip_hrms_joining_terms_language',
      storage: createJSONStorage(() => AsyncStorage),
    }
  )
);
