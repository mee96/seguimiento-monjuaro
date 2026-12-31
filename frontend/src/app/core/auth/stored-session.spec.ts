import { MemoryStore } from '../supabase/session-storage';
import { ACCOUNT_KEY, readStoredAccount, readStoredUserId } from './stored-session';
import { storeFakeSession } from './testing/fake-identity';

describe('the stored account', () => {
  it('reads the account of this device', () => {
    const store = new MemoryStore();
    storeFakeSession(store);
    expect(readStoredUserId(store)).toBe('synthetic-user');
    expect(readStoredAccount(store)?.uid).toBe('firebase-synthetic-user');
  });

  it('is null for anything else', () => {
    for (const raw of [
      null,
      '',
      'not json',
      '42',
      'null',
      '{}',
      '{"uid":"a"}',
      '{"uid":"a","account":7}',
      '{"uid":"","account":"b"}',
      '{"uid":"a","account":""}',
    ]) {
      const store = new MemoryStore();
      if (raw !== null) store.setItem(ACCOUNT_KEY, raw);
      expect(readStoredUserId(store)).toBeNull();
    }
  });
});
