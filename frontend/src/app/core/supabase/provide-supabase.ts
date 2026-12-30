import {
  EnvironmentProviders,
  inject,
  makeEnvironmentProviders,
  provideAppInitializer,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { environment } from '../../../environments/environment';
import { SIGN_IN_CALLBACK } from '../auth/sign-in-callback';
import { SUPABASE_CONFIG } from './supabase-config';
import { chooseSessionStore, deviceKind, readDeviceTraits, SESSION_STORE } from './session-storage';
import { createSupabaseClient, retryingLoader, SUPABASE_CLIENT } from './supabase-client';

/**
 * Registers the Supabase client. This is the only file that reads the generated environment,
 * so the code under test receives its configuration by injection.
 */
export function provideSupabase(): EnvironmentProviders {
  return makeEnvironmentProviders([
    // Read the answer of a sign-in, and clean the address, before the router looks at it.
    provideAppInitializer(() => void inject(SIGN_IN_CALLBACK)),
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
        return chooseSessionStore(
          deviceKind(readDeviceTraits(win)),
          win.localStorage,
          win.sessionStorage,
        );
      },
    },
    {
      provide: SUPABASE_CLIENT,
      useFactory: () => {
        const config = inject(SUPABASE_CONFIG);
        const store = inject(SESSION_STORE);
        return retryingLoader(() => createSupabaseClient(config, store));
      },
    },
  ]);
}
