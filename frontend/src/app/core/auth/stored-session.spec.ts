import { MemoryStore } from '../supabase/session-storage';
import { SESSION_STORAGE_KEY } from '../supabase/supabase-config';
import { readStoredClaims } from './stored-session';
import { storeFakeSession } from './testing/fake-supabase';

describe('readStoredClaims', () => {
  it('reads the level and the methods of the stored token', () => {
    const store = new MemoryStore();
    storeFakeSession(store, {
      aal: 'aal2',
      amr: [{ method: 'totp', timestamp: 1_800_000_000 }, 'password'],
    });
    expect(readStoredClaims(store)).toEqual({
      aal: 'aal2',
      amr: [{ method: 'totp', timestamp: 1_800_000_000 }, 'password'],
    });
  });

  it('drops method entries with the wrong shape', () => {
    const store = new MemoryStore();
    storeFakeSession(store, {
      aal: 'aal2',
      amr: [
        { method: 'totp', timestamp: '1800000000' } as unknown as {
          method: string;
          timestamp: number;
        },
      ],
    });
    expect(readStoredClaims(store)?.amr).toEqual([]);
  });

  it('returns null for anything that is not a stored session with a token', () => {
    for (const raw of [
      null,
      '',
      'not json',
      '42',
      '{}',
      '{"access_token": 7}',
      '{"access_token": "a"}',
      '{"access_token": "a.%%%.c"}',
    ]) {
      const store = new MemoryStore();
      if (raw !== null) {
        store.setItem(SESSION_STORAGE_KEY, raw);
      }
      expect(readStoredClaims(store)).toBeNull();
    }
  });
});
