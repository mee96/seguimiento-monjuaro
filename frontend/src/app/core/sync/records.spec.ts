import { overlay } from './records';
import { OutboxEntry } from './sync-types';

const A = '00000000-0000-4000-8000-0000000000a1';
const B = '00000000-0000-4000-8000-0000000000b2';

let seq = 0;
function entry(patch: Partial<OutboxEntry>): OutboxEntry {
  seq += 1;
  return {
    opId: `op-${seq}`,
    seq,
    rev: 1,
    userId: 'u',
    kind: 'save',
    table: 'body_reading',
    rowId: A,
    baseVersion: 1,
    payload: null,
    dayId: null,
    parents: [],
    dependsOn: [],
    createdAt: seq,
    attempts: 0,
    missingDayAttempts: 0,
    refreshedAt: null,
    nextAttemptAt: 0,
    state: 'pending',
    lastError: null,
    conflict: null,
    ...patch,
  };
}

describe('overlay', () => {
  const server = [{ id: A, weight_kg: 70, version: 3, measured_on: '2027-01-04' }];

  it('shows server rows as synced, with their version', () => {
    expect(overlay(server, [], {})).toEqual([
      { id: A, row: server[0], version: 3, status: 'synced', deleting: false },
    ]);
  });

  it('puts pending changes on top and keeps the server version for the next save', () => {
    const [view] = overlay(server, [entry({ payload: { weight_kg: 69 } })], {});
    expect(view).toMatchObject({ row: { weight_kg: 69 }, version: 3, status: 'on-device' });
  });

  it('shows a row created on this device, with version 1', () => {
    const views = overlay(
      server,
      [entry({ kind: 'insert', rowId: B, baseVersion: null, payload: { id: B, weight_kg: 68 } })],
      {},
    );
    expect(views.map((v) => [v.id, v.status, v.version])).toEqual([
      [A, 'synced', 3],
      [B, 'on-device', 1],
    ]);
  });

  it('marks a pending delete without hiding it, and keeps the worst status', () => {
    const views = overlay(
      server,
      [
        entry({ payload: { weight_kg: 1 }, state: 'conflict' }),
        entry({ kind: 'delete', payload: null }),
      ],
      {},
    );
    expect(views[0]).toMatchObject({ status: 'conflict', deleting: true });
  });

  it('keeps a failed insert visible', () => {
    const views = overlay(
      [],
      [entry({ kind: 'insert', rowId: B, payload: { id: B }, state: 'failed' })],
      {},
    );
    expect(views).toEqual([expect.objectContaining({ id: B, status: 'failed' })]);
  });

  it('applies the filter to rows created on this device', () => {
    const views = overlay(
      [],
      [
        entry({ kind: 'insert', rowId: A, payload: { id: A, measured_on: '2027-01-04' } }),
        entry({ kind: 'insert', rowId: B, payload: { id: B, measured_on: '2027-01-05' } }),
      ],
      { measured_on: '2027-01-05' },
    );
    expect(views.map((v) => v.id)).toEqual([B]);
  });
});
