/**
 * Shop details printed on bills. Defaults come from frontend/.env (see .env.example); once an admin
 * saves them in Settings they are loaded from the server and replace the defaults.
 */
import { useSyncExternalStore } from 'react';
import { api } from './api';

const env = import.meta.env;

export interface StoreDetails {
  name: string;
  address: string;
  phone: string;
  email: string;
  gstin: string;
}

const DEFAULTS: StoreDetails = {
  name: (env.VITE_STORE_NAME as string) || 'SMJ Jewellery',
  address: (env.VITE_STORE_ADDRESS as string) || '',
  phone: (env.VITE_STORE_PHONE as string) || '',
  email: (env.VITE_STORE_EMAIL as string) || '',
  gstin: (env.VITE_STORE_GSTIN as string) || '',
};

/** Current shop details. Kept up to date in place, so code outside React (PDF export) reads the latest. */
export const STORE: StoreDetails = { ...DEFAULTS };

const listeners = new Set<() => void>();
let snapshot: StoreDetails = { ...STORE };

function apply(data: Partial<Record<keyof StoreDetails, string | null>> | null) {
  const next: StoreDetails = data
    ? {
        name: data.name || DEFAULTS.name,
        address: data.address ?? '',
        phone: data.phone ?? '',
        email: data.email ?? '',
        gstin: data.gstin ?? '',
      }
    : { ...DEFAULTS };
  Object.assign(STORE, next);
  snapshot = next;
  listeners.forEach((l) => l());
}

/** Loads the saved shop details (after login). Keeps the defaults if they can't be loaded. */
export async function loadStoreDetails() {
  try {
    const r = await api.get<{ data: StoreDetails | null }>('/settings/store');
    apply(r.data);
  } catch {
    // Offline or not signed in: the defaults stay.
  }
}

/** Saves the shop details (admin) and updates every screen showing them. */
export async function saveStoreDetails(details: StoreDetails) {
  const r = await api.put<{ data: StoreDetails }>('/settings/store', {
    name: details.name.trim(),
    address: details.address.trim() || null,
    phone: details.phone.trim() || null,
    email: details.email.trim() || null,
    gstin: details.gstin.trim().toUpperCase() || null,
  });
  apply(r.data);
}

/** The shop details, re-rendering when they change. */
export function useStoreDetails(): StoreDetails {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => snapshot,
  );
}
