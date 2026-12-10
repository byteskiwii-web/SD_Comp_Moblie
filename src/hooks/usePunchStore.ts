import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuthStore, type StoreSnapshot } from '../stores/authStore';
import { useShiftStore } from '../stores/shiftStore';
import { defaultStoreCode, loadLastStore, punchableSites, saveLastStore } from '../utils/teamLeadStore';

type Site = NonNullable<StoreSnapshot>;

/**
 * The store a punch is made at, and the stores that are on offer.
 *
 * For everyone but a team lead this is exactly what the app always did: the one
 * site on the employee's record. A team lead may punch at any store assigned to
 * them, so `sites` is their list and `current` is the one in use -- the open
 * shift's store while clocked in, else the one they used last, else their own.
 * `choose` changes it and remembers it for next time.
 */
export function usePunchStore() {
  const employee = useAuthStore((s) => s.employee);
  const home = useAuthStore((s) => s.store);
  const profile = useAuthStore((s) => s.profile);
  const shiftOpen = useShiftStore((s) => s.isClockedIn);
  const shiftStoreCode = useShiftStore((s) => s.storeCode);

  const isLead = employee?.role === 'team-lead';
  const sites = useMemo(
    () => punchableSites(employee?.role, home, profile?.assignedStores),
    [employee?.role, home, profile?.assignedStores]
  );

  const [last, setLast] = useState<string | null>(null);
  useEffect(() => {
    if (!isLead || !employee?.id) return;
    let live = true;
    void loadLastStore(employee.id).then((code) => { if (live) setLast(code); });
    return () => { live = false; };
  }, [isLead, employee?.id]);

  const open = shiftOpen ? shiftStoreCode : null;
  const code = defaultStoreCode(sites, { open, last, home: home?.store_code ?? employee?.store_code });
  const current: Site | null = sites.find((s) => s.store_code === code) ?? null;

  const choose = useCallback(
    (storeCode: string) => {
      setLast(storeCode);
      if (employee?.id) void saveLastStore(employee.id, storeCode);
    },
    [employee?.id]
  );

  return { isLead, sites, current, choose, openStoreCode: open };
}
