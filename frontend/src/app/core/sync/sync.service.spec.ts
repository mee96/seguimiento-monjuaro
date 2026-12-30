import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { SessionService, SessionState } from '../auth/session.service';
import { MemoryStore, SESSION_STORE } from '../supabase/session-storage';
import { SESSION_STORAGE_KEY } from '../supabase/supabase-config';
import { memoryOutboxFactory } from './outbox-store';
import { OUTBOX_STORE_FACTORY, SYNC_TRANSPORT, SyncService } from './sync.service';
import { FakeServer } from './testing/fake-server';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const DAY = '11111111-1111-4111-8111-111111111111';

function storeSession(store: MemoryStore, sub: string): void {
  const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '');
  store.setItem(
    SESSION_STORAGE_KEY,
    JSON.stringify({
      access_token: `${b64({ alg: 'none' })}.${b64({ sub, aal: 'aal2' })}.`,
      refresh_token: 'x',
    }),
  );
}

class FakeSession {
  readonly subject = new BehaviorSubject<SessionState>('loading');
  readonly state$ = this.subject.asObservable();
  get state(): SessionState {
    return this.subject.value;
  }
  async refresh(): Promise<SessionState> {
    return this.subject.value;
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function setup(options: { failOpens?: number } = {}) {
  const store = new MemoryStore();
  const session = new FakeSession();
  const outbox = memoryOutboxFactory();
  const server = new FakeServer();
  let failOpens = options.failOpens ?? 0;
  const opens = { count: 0 };
  // IndexedDB can refuse to open for a moment (private mode, storage pressure, an upgrade).
  const factory: typeof outbox.factory = async (userId) => {
    opens.count += 1;
    if (failOpens > 0) {
      failOpens -= 1;
      throw new Error('IndexedDB unavailable');
    }
    return outbox.factory(userId);
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: SessionService, useValue: session },
      { provide: SESSION_STORE, useValue: store },
      { provide: OUTBOX_STORE_FACTORY, useValue: factory },
      { provide: SYNC_TRANSPORT, useValue: server },
    ],
  });
  const service = TestBed.inject(SyncService);
  return { service, session, store, outbox, server, opens };
}

describe('SyncService', () => {
  it('refuses changes while no one is signed in', async () => {
    const { service, session } = setup();
    session.subject.next('signed-out');
    await settle();
    await expect(
      service.enqueueInsert('diary_day', { id: DAY, local_date: '2027-01-04' }),
    ).rejects.toMatchObject({
      code: 'closed',
    });
  });

  it("opens the signed-in user's outbox and sends when the session is ready", async () => {
    const { service, session, store, outbox, server } = setup();
    storeSession(store, A);
    session.subject.next('ready');
    await settle();
    await service.enqueueInsert('diary_day', { id: DAY, local_date: '2027-01-04' });
    await service.flush();
    expect(outbox.opened).toEqual([A]);
    expect(server.rows('diary_day').has(DAY)).toBe(true);
    expect(service.state().complete).toBe(true);
  });

  it('keeps changes with an old TOTP and sends them after a new one', async () => {
    const { service, session, store, server } = setup();
    storeSession(store, A);
    session.subject.next('totp-expired');
    await settle();
    await service.enqueueInsert('diary_day', { id: DAY, local_date: '2027-01-04' });
    await service.flush();
    expect(server.calls).toEqual([]);
    expect(service.state()).toMatchObject({ pending: 1, paused: ['needs-totp'], complete: false });
    session.subject.next('ready');
    await settle();
    await service.flush();
    expect(service.state().complete).toBe(true);
  });

  it("switches to the other user's outbox and never sends the first one's entries", async () => {
    const { service, session, store, outbox, server } = setup();
    storeSession(store, A);
    session.subject.next('needs-totp');
    await settle();
    await service.enqueueInsert('diary_day', { id: DAY, local_date: '2027-01-04' });
    session.subject.next('signed-out');
    await settle();
    storeSession(store, B);
    session.subject.next('ready');
    await settle();
    await service.flush();
    expect(outbox.opened).toEqual([A, B]);
    expect(server.calls).toEqual([]);
    expect(outbox.data.get(A)?.rows.size).toBe(1);
  });

  it('opens the outbox again after it failed to open, once for calls made together', async () => {
    const { service, session, store, outbox, opens } = setup({ failOpens: 1 });
    storeSession(store, A);
    session.subject.next('needs-totp');
    await settle();
    expect(opens.count).toBe(1);
    const [first, second, summary] = await Promise.all([
      service.enqueueInsert('diary_day', { id: DAY, local_date: '2027-01-04' }),
      service.enqueueInsert('body_reading', { id: '33333333-3333-4333-8333-333333333333' }),
      service.beginSignOut(),
    ]);
    expect(opens.count).toBe(2);
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(summary.length).toBeLessThanOrEqual(2);
    expect(outbox.data.get(A)?.rows.size).toBe(2);
  });

  it('opens it again when the session of the same user changes after a failed opening', async () => {
    const { service, session, store, opens } = setup({ failOpens: 1 });
    storeSession(store, A);
    session.subject.next('needs-totp');
    await settle();
    session.subject.next('ready');
    await settle();
    expect(opens.count).toBe(2);
    expect(service.userId).toBe(A);
    expect(await service.pendingSummary()).toEqual([]);
    expect(opens.count).toBe(2);
  });

  it('does not open a failed outbox again once another user is stored or she signed out', async () => {
    const { service, session, store, opens } = setup({ failOpens: 1 });
    storeSession(store, A);
    session.subject.next('needs-totp');
    await settle();
    storeSession(store, B); // another sign-in, before the session reports it
    await expect(service.pendingSummary()).rejects.toMatchObject({ code: 'closed' });
    expect(opens.count).toBe(1);
    session.subject.next('signed-out');
    await settle();
    storeSession(store, A);
    await expect(service.beginSignOut()).rejects.toMatchObject({ code: 'closed' });
    expect(opens.count).toBe(1);
  });
});
