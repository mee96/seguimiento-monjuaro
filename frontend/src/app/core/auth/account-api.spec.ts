import { TestBed } from '@angular/core/testing';
import { createSupabaseClient, SUPABASE_CLIENT } from '../supabase/supabase-client';
import { AccountApi } from './account-api';

/** The real Supabase client. Only fetch is replaced. */
function setup(answer: () => Promise<Response>) {
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(answer);
  const client = createSupabaseClient({
    url: 'https://example.invalid',
    anonKey: 'sb_publishable_synthetic',
  });
  TestBed.configureTestingModule({
    providers: [{ provide: SUPABASE_CLIENT, useValue: () => client }],
  });
  return { api: TestBed.inject(AccountApi), fetchSpy };
}
const json =
  (body: unknown, status = 200) =>
  async () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('AccountApi', () => {
  afterEach(() => vi.restoreAllMocks());

  it('opens the account with the Firebase token', async () => {
    const { api, fetchSpy } = setup(json('account-id'));
    expect(await api.open('firebase-token')).toBe('account-id');
    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).toBe('https://example.invalid/rest/v1/rpc/open_account');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer firebase-token');
  });

  it('tells a refused session from a server that does not answer', async () => {
    for (const [answer, kind] of [
      [json({ code: '42501', message: 'x' }, 401), 'sign-in-again'],
      [json({ code: '42501', message: 'x' }, 403), 'sign-in-again'],
      [json({ message: 'x' }, 503), 'network'],
      [() => Promise.reject(new TypeError('Failed to fetch')), 'network'],
      [json({ code: 'PGRST202', message: 'x' }, 404), 'unexpected'],
      [json(null), 'unexpected'],
    ] as const) {
      TestBed.resetTestingModule();
      await expect(setup(answer).api.open('t')).rejects.toMatchObject({ kind });
    }
  });
});
