import { JsonObject, OutboxEntry } from './sync-types';

/**
 * synced: as on the server.
 * on-device: has changes saved on this device and not yet confirmed.
 * failed: a change the server refused; kept and shown.
 * conflict: a change waiting for her choice between two versions.
 */
export type RecordStatus = 'synced' | 'on-device' | 'failed' | 'conflict';

export interface RecordView {
  readonly id: string;
  /** The server row with this device's pending changes applied on top. */
  readonly row: JsonObject;
  /**
   * The version to pass to enqueueSave or enqueueDelete: the server version, or 1 for a row
   * created on this device and not yet confirmed.
   */
  readonly version: number;
  readonly status: RecordStatus;
  /** A delete is waiting on this device: the screen may hide the row or show it as being removed. */
  readonly deleting: boolean;
}

/**
 * Why the server could not be read. offline: no network. needs-totp / needs-sign-in: the
 * session cannot read data (the server would return no rows, which is not the same as none).
 */
export type ReadProblem = 'offline' | 'needs-totp' | 'needs-sign-in' | 'error';

export interface LoadResult {
  readonly rows: readonly RecordView[];
  /**
   * true when the rows come from a server read just made. false: they come from what this session
   * read before and from this device's changes, so an empty list does not mean there is no data.
   */
  readonly fromServer: boolean;
  readonly problem: ReadProblem | null;
}

const RANK: Record<RecordStatus, number> = { synced: 0, 'on-device': 1, failed: 2, conflict: 3 };

function worse(a: RecordStatus, b: RecordStatus): RecordStatus {
  return RANK[b] > RANK[a] ? b : a;
}

function statusOf(entry: OutboxEntry): RecordStatus {
  switch (entry.state) {
    case 'pending':
      return 'on-device';
    case 'failed':
      return 'failed';
    case 'conflict':
      return 'conflict';
  }
}

function matches(row: JsonObject, filter: JsonObject): boolean {
  return Object.entries(filter).every(([k, v]) => row[k] === v);
}

/**
 * Puts this device's pending entries of one table on top of the server rows, in creation order.
 * Nothing is dropped: a failed or conflicting insert still shows, with its status.
 */
export function overlay(
  serverRows: readonly JsonObject[],
  entries: readonly OutboxEntry[],
  filter: JsonObject,
): RecordView[] {
  const views = new Map<
    string,
    { row: JsonObject; version: number; status: RecordStatus; deleting: boolean }
  >();
  for (const row of serverRows) {
    const id = row['id'];
    const version = row['version'];
    if (typeof id === 'string') {
      views.set(id, {
        row,
        version: typeof version === 'number' ? version : 1,
        status: 'synced',
        deleting: false,
      });
    }
  }
  for (const entry of entries) {
    const current = views.get(entry.rowId);
    const status = statusOf(entry);
    if (entry.kind === 'insert') {
      if (current) {
        // Already on the server (its confirmation is on the way): the server row wins.
        current.status = worse(current.status, status);
      } else if (entry.payload && matches(entry.payload, filter)) {
        views.set(entry.rowId, { row: entry.payload, version: 1, status, deleting: false });
      }
    } else if (current) {
      if (entry.kind === 'save' && entry.payload) {
        current.row = { ...current.row, ...entry.payload };
      }
      if (entry.kind === 'delete') {
        current.deleting = true;
      }
      current.status = worse(current.status, status);
    }
  }
  return [...views.entries()]
    .filter(([, v]) => matches(v.row, filter))
    .map(([id, v]) => ({
      id,
      row: v.row,
      version: v.version,
      status: v.status,
      deleting: v.deleting,
    }));
}
