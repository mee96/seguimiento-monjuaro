import { InjectionToken } from '@angular/core';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { SupabaseConfig } from './supabase-config';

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

/** Only for the data: accounts live in Firebase, and each request carries its own token. */
export async function createSupabaseClient(config: SupabaseConfig): Promise<SupabaseClient> {
  const { createClient } = await import('@supabase/supabase-js');
  return createClient(config.url, config.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
