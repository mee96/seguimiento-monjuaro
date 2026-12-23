import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { SessionService, SessionState } from '../auth/session.service';
import { MemoryStore, SESSION_STORE } from '../supabase/session-storage';
import { SESSION_STORAGE_KEY } from '../supabase/supabase-config';
import { memoryOutboxFactory } from './outbox-store';
import { RecordsService } from './records.service';
import { OUTBOX_STORE_FACTORY, SYNC_TRANSPORT, SyncService } from './sync.service';
import { FakeServer } from './testing/fake-server';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const ROW = '33333333-3333-4333-8333-333333333333';
const NEW = '44444444-4444-4444-8444-444444444444';

function storeSession(store: MemoryStore, sub: string): void {
  const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '');
  store.setItem(
    SESSION_STORAGE_KEY,
    JSON.stringify({
      access_token: `${b64({ alg: 'none' })}.${b64({ sub })}.`,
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

async function setup(state: SessionState = 'ready') {
  const store = new MemoryStore();
  const session = new FakeSession();
  const server = new FakeServer();
  TestBed.configureTestingModule({
    providers: [
      { provide: SessionService, useValue: session },
      { provide: SESSION_STORE, useValue: store },
      { provide: OUTBOX_STORE_FACTORY, useValue: memoryOutboxFactory().factory },
      { provide: SYNC_TRANSPORT, useValue: server },
    ],
  });
  storeSession(store, A);
  const sync = TestBed.inject(SyncService);
  const records = TestBed.inject(RecordsService);
  session.subject.next(state);
  await settle();
  return { sync, records, session, server, store };
}

describe('RecordsService', () => {
  it('reads the server and marks the result as read from it', async () => {
    const { records, server } = await setup();
    server.seed('body_reading', { id: ROW, weight_kg: 70 });
    const result = await records.load('body_reading');
    expect(result).toMatchObject({ fromServer: true, problem: null });
    expect(result.rows).toEqual([
      expect.objectContaining({ id: ROW, status: 'synced', version: 1 }),
    ]);
  });

  it('shows changes saved on this device on top of what was read', async () => {
    const { records, sync, server, session } = await setup();
    server.seed('body_reading', { id: ROW, weight_kg: 70 });
    await records.load('body_reading');
    session.subject.next('totp-expired');
    await settle();
    await sync.enqueueSave('body_reading', ROW, 1, { weight_kg: 69 });
    await sync.enqueueInsert('body_reading', { id: NEW, weight_kg: 68 });
    const result = await records.load('body_reading');
    expect(result).toMatchObject({ fromServer: false, problem: 'needs-totp' });
    expect(result.rows.map((r) => [r.id, r.row['weight_kg'], r.version, r.status])).toEqual([
      [ROW, 69, 1, 'on-device'],
      [NEW, 68, 1, 'on-device'],
    ]);
  });

  it('without network, says it could not read and keeps what this session read', async () => {
    const { records, server } = await setup();
    server.seed('body_reading', { id: ROW, weight_kg: 70 });
    await records.load('body_reading');
    server.failNext('list', { httpStatus: 0 });
    const result = await records.load('body_reading');
    expect(result).toMatchObject({ fromServer: false, problem: 'offline' });
    expect(result.rows.map((r) => r.id)).toEqual([ROW]);
  });

  it('with an old TOTP does not read: an empty answer would look like no data', async () => {
    const { records, server } = await setup('totp-expired');
    const result = await records.load('body_reading');
    expect(result).toEqual({ rows: [], fromServer: false, problem: 'needs-totp' });
    expect(server.calls.filter((c) => c.call === 'list')).toEqual([]);
  });

  it('drops what it read when the session ends and never shows it to the next user', async () => {
    const { records, server, session, store } = await setup();
    let ended = 0;
    records.sessionEnded$.subscribe(() => (ended += 1));
    server.seed('body_reading', { id: ROW, weight_kg: 70 });
    await records.load('body_reading');
    session.subject.next('signed-out');
    await settle();
    expect(ended).toBe(1);
    storeSession(store, B);
    session.subject.next('ready');
    await settle();
    server.failNext('list', { httpStatus: 0 });
    const result = await records.load('body_reading');
    expect(result.rows).toEqual([]);
  });

  it('announces changes of a table', async () => {
    const { records, sync } = await setup('totp-expired');
    const tables: string[] = [];
    records.changes$.subscribe((t) => tables.push(t));
    await sync.enqueueInsert('body_reading', { id: NEW, weight_kg: 68 });
    expect(tables).toContain('body_reading');
  });
});
