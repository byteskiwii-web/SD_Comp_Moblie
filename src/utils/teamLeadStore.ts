import AsyncStorage from '@react-native-async-storage/async-storage';
import type { AssignedStore } from '../api/auth.api';
import type { StoreSnapshot } from '../stores/authStore';

/**
 * Which store a team lead is working at.
 *
 * A team lead looks after several stores and can visit any of them at any time,
 * so unlike a field employee they are not tied to one site. Each punch names the
 * store; the server answers 403 STORE_NOT_ASSIGNED for one that is not theirs.
 * Their location is recorded against the chosen store (geo-tagged), but never
 * judged against its fence.
 */

type Site = NonNullable<StoreSnapshot>;

/** An assigned store in the shape the rest of the app already draws (login's `store`). */
export function assignedToSite(a: AssignedStore): Site {
  return {
    store_code: a.storeCode,
    name: a.name,
    lat: a.lat == null ? null : String(a.lat),
    lng: a.lng == null ? null : String(a.lng),
    geofence_radius_m: a.geofenceRadiusM ?? 150,
  };
}

/**
 * The stores a person may punch at, in the order to offer them.
 *
 * A team lead: what /auth/me says, or -- from a server that does not say yet --
 * their own site. Anyone else: their own site, as before.
 */
export function punchableSites(
  role: string | undefined,
  home: StoreSnapshot,
  assigned: AssignedStore[] | undefined
): Site[] {
  if (role === 'team-lead' && assigned) return assigned.map(assignedToSite);
  return home ? [home] : [];
}

/**
 * Where to start. The store of the open shift beats the last one used, which
 * beats the lead's own site, which beats the first on the list -- each only if
 * the person may still punch there.
 */
export function defaultStoreCode(
  sites: Site[],
  prefer: { open?: string | null; last?: string | null; home?: string | null }
): string | null {
  const has = (code?: string | null) => !!code && sites.some((s) => s.store_code === code);
  for (const code of [prefer.open, prefer.last, prefer.home]) {
    if (has(code)) return code as string;
  }
  return sites[0]?.store_code ?? null;
}

const KEY = 'zip_hrms_tl_store:';

/** The store this lead last punched at, kept per person so a shared phone does not mix them up. */
export async function loadLastStore(employeeId: string): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(KEY + employeeId);
  } catch {
    return null;
  }
}

export async function saveLastStore(employeeId: string, storeCode: string): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY + employeeId, storeCode);
  } catch {
    // A remembered default is a convenience; failing to keep it must not stop a punch.
  }
}

/** On sign-out: nobody inherits the previous person's remembered store. */
export async function clearLastStores(): Promise<void> {
  const keys = (await AsyncStorage.getAllKeys()).filter((k) => k.startsWith(KEY));
  if (keys.length) await AsyncStorage.multiRemove(keys);
}
