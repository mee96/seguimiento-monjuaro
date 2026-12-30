import { InjectionToken } from '@angular/core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { SESSION_STORAGE_KEY, SupabaseConfig } from './supabase-config';
import { SessionStore } from './session-storage';

/**
 * Returns the Supabase client, loading it on first use. The library is a separate chunk, so
 * the first screen does not wait for it and the initial bundle stays under its budget.
 */
export type SupabaseClientLoader = () => Promise<SupabaseClient>;

export const SUPABASE_CLIENT = new InjectionToken<SupabaseClientLoader>('SUPABASE_CLIENT');

/**
 * Keeps the first successful result. A failed load (usually no network) is not kept, so the
 * next call tries again instead of failing until the app is reloaded.
 */
export function retryingLoader<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => {
    pending ??= load().catch((error: unknown) => {
      pending = null;
      throw error;
    });
    return pending;
  };
}

export async function createSupabaseClient(
  config: SupabaseConfig,
  store: SessionStore,
): Promise<SupabaseClient> {
  const { createClient } = await import('@supabase/supabase-js');
  return createClient(config.url, config.anonKey, {
    auth: {
      storage: store,
      storageKey: SESSION_STORAGE_KEY,
      persistSession: true,
      autoRefreshToken: true,
      // The address only carries a one-time code, useless without the verifier this device
      // keeps. Tokens never travel in it. The session service reads the code itself.
      flowType: 'pkce',
      detectSessionInUrl: false,
    },
  });
}
