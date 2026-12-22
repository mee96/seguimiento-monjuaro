import { TestBed } from '@angular/core/testing';
import { AuthApiError } from '@supabase/supabase-js';
import { firstValueFrom } from 'rxjs';
import { MemoryStore, SESSION_STORE } from '../supabase/session-storage';
import { SESSION_STORAGE_KEY } from '../supabase/supabase-config';
import { SUPABASE_CLIENT } from '../supabase/supabase-client';
import { AuthFailure } from './auth-failure';
import { NOW_SECONDS, SessionService } from './session.service';
import { fakeSupabase, FakeAuthState } from './testing/fake-supabase';
import { TOTP_MAX_AGE_S } from './totp-age';

const NOW = 1_800_000_000;

function setup(initial: Partial<FakeAuthState> = {}) {
  const store = new MemoryStore();
  const fake = fakeSupabase(store, initial);
  TestBed.configureTestingModule({
    providers: [
      { provide: SUPABASE_CLIENT, useValue: fake.client },
      { provide: SESSION_STORE, useValue: store },
      { provide: NOW_SECONDS, useValue: () => NOW },
    ],
  });
  return { service: TestBed.inject(SessionService), store, fake };
}

describe('SessionService', () => {
  it('starts as loading and settles as signed out without a session', async () => {
    const { service } = setup();
    expect(await service.refresh()).toBe('signed-out');
    expect(await firstValueFrom(service.state$)).toBe('signed-out');
  });

  it('password only gives needs-totp, a verified code gives ready', async () => {
    const { service, fake } = setup();
    expect(await service.signIn('user@example.test', 'Synthetic-pass')).toBe('needs-totp');
    expect(await service.verifyTotp('factor-1', '123456')).toBe('ready');
    expect(fake.calls).toEqual(['signIn:user@example.test', 'verify:factor-1']);
  });

  it('reports totp-expired for an aal2 session whose TOTP is older than 30 days', async () => {
    const { service } = setup({
      hasSession: true,
      level: 'aal2',
      methods: [{ method: 'totp', timestamp: NOW - TOTP_MAX_AGE_S - 1 }],
    });
    expect(await service.refresh()).toBe('totp-expired');
  });

  it('treats aal2 without a usable TOTP entry as needs-totp', async () => {
    const { service } = setup({ hasSession: true, level: 'aal2', methods: ['totp'] });
    expect(await service.refresh()).toBe('needs-totp');
  });

  it('updates the state when the client reports an auth change', async () => {
    const { service, fake } = setup();
    await service.refresh();
    fake.state.hasSession = true;
    fake.state.level = 'aal2';
    fake.state.methods = [{ method: 'totp', timestamp: NOW }];
    fake.emit();
    await new Promise((r) => setTimeout(r, 5));
    expect(service.state).toBe('ready');
  });

  it('rejects a code that is not six digits without calling the server', async () => {
    const { service, fake } = setup({ hasSession: true, level: 'aal1' });
    await expect(service.verifyTotp('factor-1', '12345a')).rejects.toBeInstanceOf(AuthFailure);
    expect(fake.calls).toEqual([]);
  });

  it('maps a wrong password and a wrong code to typed failures without the secret', async () => {
    const { service } = setup({
      signInError: new AuthApiError('Synthetic-pass is wrong', 400, 'invalid_credentials'),
      verifyError: new AuthApiError('bad code 123456', 422, 'mfa_verification_failed'),
    });
    const signIn = await service
      .signIn('user@example.test', 'Synthetic-pass')
      .catch((e: unknown) => e);
    expect(signIn).toBeInstanceOf(AuthFailure);
    expect((signIn as AuthFailure).kind).toBe('invalid-credentials');
    expect(String((signIn as AuthFailure).message)).not.toContain('Synthetic-pass');
    const verify = await service.verifyTotp('factor-1', '123456').catch((e: unknown) => e);
    expect((verify as AuthFailure).kind).toBe('invalid-code');
    expect((verify as AuthFailure).message).not.toContain('123456');
  });

  it('enrols a TOTP factor and returns the QR and secret only to the caller', async () => {
    const { service, store } = setup({ hasSession: true, level: 'aal1' });
    const enrolment = await service.enrolTotp('Phone');
    expect(enrolment).toEqual({ factorId: 'factor-1', qrCode: 'data:qr', secret: 'SECRET' });
    expect(store.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it('removes an unverified factor with the same name left by an interrupted enrolment, never a verified one', async () => {
    const { service, fake } = setup({
      hasSession: true,
      level: 'aal1',
      factors: [{ id: 'verified-1', friendly_name: 'Phone' }],
      unverified: [
        { id: 'stale-1', friendly_name: 'Phone', factor_type: 'totp', status: 'unverified' },
        { id: 'other-1', friendly_name: 'Laptop', factor_type: 'totp', status: 'unverified' },
      ],
    });
    await service.enrolTotp('Phone');
    expect(fake.calls).toEqual(['unenroll:stale-1', 'enroll:totp']);
    expect(fake.state.unverified.map((f) => f.id)).toEqual(['other-1']);
  });

  it('lists verified TOTP factors', async () => {
    const { service } = setup({ factors: [{ id: 'f1', friendly_name: 'Phone' }, { id: 'f2' }] });
    expect(await service.listTotpFactors()).toEqual([
      { id: 'f1', friendlyName: 'Phone' },
      { id: 'f2', friendlyName: null },
    ]);
  });

  it('signs out on the server with scope local and leaves no session data behind', async () => {
    const { service, store, fake } = setup();
    await service.signIn('user@example.test', 'Synthetic-pass');
    store.setItem(`${SESSION_STORAGE_KEY}-code-verifier`, 'x');
    store.setItem(`${SESSION_STORAGE_KEY}-user`, 'x');
    expect(await service.signOutLocal()).toEqual({ serverSignedOut: true });
    expect(fake.calls).toContain('signOut:local');
    expect(store.getItem(SESSION_STORAGE_KEY)).toBeNull();
    expect(store.getItem(`${SESSION_STORAGE_KEY}-code-verifier`)).toBeNull();
    expect(store.getItem(`${SESSION_STORAGE_KEY}-user`)).toBeNull();
    expect(service.state).toBe('signed-out');
  });

  it('still clears the device when the server cannot be reached, and says so', async () => {
    const { service, store } = setup({ signOutThrows: true });
    await service.signIn('user@example.test', 'Synthetic-pass');
    expect(await service.signOutLocal()).toEqual({ serverSignedOut: false });
    expect(store.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it('fails loudly if the storage keeps a session after sign-out', async () => {
    const store = new MemoryStore();
    const stubborn = {
      getItem: (k: string) => store.getItem(k) ?? (k === SESSION_STORAGE_KEY ? 'left' : null),
      setItem: (k: string, v: string) => store.setItem(k, v),
      removeItem: () => undefined,
    };
    const fake = fakeSupabase(store);
    TestBed.configureTestingModule({
      providers: [
        { provide: SUPABASE_CLIENT, useValue: fake.client },
        { provide: SESSION_STORE, useValue: stubborn },
        { provide: NOW_SECONDS, useValue: () => NOW },
      ],
    });
    await expect(TestBed.inject(SessionService).signOutLocal()).rejects.toBeInstanceOf(AuthFailure);
  });
});
