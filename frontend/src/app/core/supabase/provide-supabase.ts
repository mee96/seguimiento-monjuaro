import {
  EnvironmentProviders,
  inject,
  makeEnvironmentProviders,
  provideAppInitializer,
} from '@angular/core';
import { SessionService } from '../auth/session.service';
import { DOCUMENT } from '@angular/common';
import { environment } from '../../../environments/environment';
import { SUPABASE_CONFIG } from './supabase-config';
import { SESSION_STORE } from './session-storage';
import { createSupabaseClient, retryingLoader, SUPABASE_CLIENT } from './supabase-client';

/**
 * Registers the Supabase client. This is the only file that reads the generated environment,
 * so the code under test receives its configuration by injection.
 */
export function provideSupabase(): EnvironmentProviders {
  return makeEnvironmentProviders([
    provideAppInitializer(() => {
      // Reads the answer of Google, and cleans the address, before the router looks at it.
      inject(SessionService);
      // What the sign-in with codes kept on this device until December 2026.
      inject(SESSION_STORE).removeItem('monjuaro-auth');
    }),
    {
      provide: SUPABASE_CONFIG,
      useValue: { url: environment.supabaseUrl, anonKey: environment.supabaseAnonKey },
    },
    {
      provide: SESSION_STORE,
      useFactory: () => {
        const win = inject(DOCUMENT).defaultView;
        if (!win) {
          throw new Error('The app needs a browser window');
        }
        return win.localStorage;
      },
    },
    {
      provide: SUPABASE_CLIENT,
      useFactory: () => {
        const config = inject(SUPABASE_CONFIG);
        return retryingLoader(() => createSupabaseClient(config));
      },
    },
  ]);
}
