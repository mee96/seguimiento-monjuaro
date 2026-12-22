import { InjectionToken } from '@angular/core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { SESSION_STORAGE_KEY, SupabaseConfig } from './supabase-config';
import { SessionStore } from './session-storage';

/**
 * The Supabase client, loaded on first use. The library is a separate chunk, so the first
 * screen does not wait for it and the initial bundle stays under its budget.
 */
export const SUPABASE_CLIENT = new InjectionToken<Promise<SupabaseClient>>('SUPABASE_CLIENT');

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
      // Tokens never travel in the URL.
      detectSessionInUrl: false,
    },
  });
}
