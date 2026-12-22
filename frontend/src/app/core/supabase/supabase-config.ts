import { InjectionToken } from '@angular/core';

/** Public values of the Supabase project. Never a secret or service role key. */
export interface SupabaseConfig {
  readonly url: string;
  readonly anonKey: string;
}

export const SUPABASE_CONFIG = new InjectionToken<SupabaseConfig>('SUPABASE_CONFIG');

/** Storage key for the session. One key per project, so nothing else is read or removed. */
export const SESSION_STORAGE_KEY = 'monjuaro-auth';
