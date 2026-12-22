import { InjectionToken } from '@angular/core';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { SESSION_STORAGE_KEY, SupabaseConfig } from './supabase-config';
import { SessionStore } from './session-storage';

export const SUPABASE_CLIENT = new InjectionToken<SupabaseClient>('SUPABASE_CLIENT');

export function createSupabaseClient(config: SupabaseConfig, store: SessionStore): SupabaseClient {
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
