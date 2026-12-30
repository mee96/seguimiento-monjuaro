import { inject, Injectable } from '@angular/core';
import { SUPABASE_CLIENT } from '../supabase/supabase-client';
import { AuthFailure } from './auth-failure';

const TIMEOUT_MS = 15_000;

/** The two database functions about the account itself, called with a Firebase token. */
@Injectable({ providedIn: 'root' })
export class AccountApi {
  private readonly loadClient = inject(SUPABASE_CLIENT);

  /** Creates the account the first time. Returns the id that owns the rows. */
  async open(token: string): Promise<string> {
    const id = await this.call('open_account', token);
    if (typeof id !== 'string' || !id) {
      throw new AuthFailure('unexpected');
    }
    return id;
  }

  /** Deletes the account with every row. It cannot be undone. */
  async delete(token: string): Promise<void> {
    await this.call('delete_account', token);
  }

  private async call(name: string, token: string): Promise<unknown> {
    const client = await this.loadClient().catch(() => {
      throw new AuthFailure('network');
    });
    const { data, error, status } = await client
      .rpc(name)
      .setHeader('Authorization', `Bearer ${token}`)
      .abortSignal(AbortSignal.timeout(TIMEOUT_MS));
    if (error) {
      // Status 0 is a request without an answer. 401 and 403 are a session that is not accepted.
      const refused = status === 401 || status === 403;
      const offline = status === 0 || status === 429 || status >= 500;
      throw new AuthFailure(refused ? 'sign-in-again' : offline ? 'network' : 'unexpected');
    }
    return data;
  }
}
