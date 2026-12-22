import { EnvironmentProviders, inject, makeEnvironmentProviders } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { environment } from '../../../environments/environment';
import { SUPABASE_CONFIG } from './supabase-config';
import { chooseSessionStore, deviceKind, readDeviceTraits, SESSION_STORE } from './session-storage';
import { createSupabaseClient, SUPABASE_CLIENT } from './supabase-client';

/**
 * Registers the Supabase client. This is the only file that reads the generated environment,
 * so the code under test receives its configuration by injection.
 */
export function provideSupabase(): EnvironmentProviders {
  return makeEnvironmentProviders([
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
        return chooseSessionStore(deviceKind(readDeviceTraits(win)), win.localStorage);
      },
    },
    {
      provide: SUPABASE_CLIENT,
      useFactory: () => createSupabaseClient(inject(SUPABASE_CONFIG), inject(SESSION_STORE)),
    },
  ]);
}
