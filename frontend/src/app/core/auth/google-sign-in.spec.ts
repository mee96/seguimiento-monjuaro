import { DOCUMENT } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { MemoryStore, SESSION_STORE } from '../supabase/session-storage';
import { GoogleSignIn, REQUEST_KEY } from './google-sign-in';

function setup() {
  const store = new MemoryStore();
  const location = {
    origin: 'https://app.invalid',
    pathname: '/acceso',
    hash: '',
    assign: vi.fn(),
  };
  const history = { state: null, replaceState: vi.fn() };
  TestBed.configureTestingModule({
    providers: [
      { provide: SESSION_STORE, useValue: store },
      {
        provide: DOCUMENT,
        useValue: { defaultView: { location, history }, querySelectorAll: () => [] },
      },
    ],
  });
  const google = TestBed.inject(GoogleSignIn);
  async function leave() {
    await google.leave();
    return new URL(location.assign.mock.lastCall![0]).searchParams;
  }
  return { store, location, history, google, leave };
}

describe('GoogleSignIn', () => {
  it('asks Google for this app only and keeps the nonce on the device', async () => {
    const { store, leave } = setup();
    const query = await leave();
    expect(query.get('redirect_uri')).toBe('https://app.invalid/acceso');
    expect(query.get('response_type')).toBe('id_token');
    const [{ nonce, state }] = JSON.parse(store.getItem(REQUEST_KEY)!);
    expect(query.get('state')).toBe(state);
    expect(query.get('nonce')).toMatch(/^[0-9a-f]{64}$/);
    expect(query.toString()).not.toContain(nonce);
  });

  it('takes the answer once and cleans the address', async () => {
    const { location, history, google, leave, store } = setup();
    const query = await leave();
    location.hash = `#id_token=synthetic&state=${query.get('state')}`;
    expect(google.take()).toEqual({ idToken: 'synthetic', nonce: expect.any(String) });
    expect(history.replaceState).toHaveBeenCalledExactlyOnceWith(null, '', '/acceso');
    expect(store.getItem(REQUEST_KEY)).toBeNull();
    expect(google.take()).toEqual({ failure: 'unexpected' });
  });

  it('refuses an answer this device did not ask for, or asked for long ago', async () => {
    const { location, google, leave, history } = setup();
    location.hash = '#id_token=invented&state=invented';
    expect(google.take()).toEqual({ failure: 'unexpected' });
    expect(history.replaceState).toHaveBeenCalled();
    await leave();
    expect(google.take()).toEqual({ failure: 'unexpected' });
    const query = await leave();
    location.hash = `#id_token=synthetic&state=${query.get('state')}`;
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 11 * 60_000);
    expect(google.take()).toEqual({ failure: 'unexpected' });
    vi.restoreAllMocks();
  });

  it('lets two tabs sign in at the same time, and an invented answer uses up neither', async () => {
    const { location, google, leave } = setup();
    const states = [(await leave()).get('state'), (await leave()).get('state')];
    location.hash = '#id_token=invented&state=invented';
    expect(google.take()).toEqual({ failure: 'unexpected' });
    const nonces = states.map((state) => {
      location.hash = `#id_token=synthetic&state=${state}`;
      const answer = google.take();
      expect(answer).toEqual({ idToken: 'synthetic', nonce: expect.any(String) });
      return (answer as { nonce: string }).nonce;
    });
    expect(nonces[0]).not.toBe(nonces[1]);
  });

  it('says when she cancelled', async () => {
    const { location, google, leave } = setup();
    const query = await leave();
    location.hash = `#error=access_denied&state=${query.get('state')}`;
    expect(google.take()).toEqual({ failure: 'cancelled' });
  });

  it('ignores any other address', () => {
    const { location, google, history } = setup();
    expect(google.take()).toBeNull();
    location.hash = '#contenido';
    expect(google.take()).toBeNull();
    location.pathname = '/diario';
    location.hash = '#id_token=invented';
    expect(google.take()).toBeNull();
    expect(history.replaceState).not.toHaveBeenCalled();
  });
});
