import { inject, Injectable, computed } from '@angular/core';
import { LoadResult } from '../../core/sync/records';
import { SyncTable } from '../../core/sync/sync-types';
import { NOW, ZONE } from '../../shared/clock';
import { RecordStore, Step } from '../../shared/record-store';
import { Reading, ordered, first, scales } from './weight';
import { Device, readDevice, readReading, writeReading } from './weight-mapping';

function empty() {
  return { rows: [] as Reading[], devices: [] as Device[] };
}
function created(device: Device) {
  const time = device.createdAt;
  if (!time) return Infinity;
  // Postgres timestamps can differ within one millisecond.
  return Date.parse(time) + Number('0.' + (time.match(/\.(?:\d{3})(\d+)/)?.[1] ?? '0'));
}
@Injectable({ providedIn: 'root' })
export class WeightStore extends RecordStore<Reading | Device, ReturnType<typeof empty>> {
  readonly now = inject(NOW);
  readonly zone = inject(ZONE);
  constructor() {
    super(['body_reading', 'device'], empty, false);
  }
  protected decode([readings, devices]: LoadResult[]) {
    return {
      rows: ordered(this.map(readings, readReading)),
      devices: this.map(devices, readDevice).sort(
        (a, b) => created(a) - created(b) || a.id.localeCompare(b.id),
      ),
    };
  }
  readonly rows = computed(() => this.snapshot().rows);
  readonly firsts = computed(() => (this.known() ? this.rows().filter(first) : []));
  device(id: string | null) {
    return this.snapshot().devices.find((d) => d.id === id);
  }
  scale(r: Reading) {
    return r.deviceId ? (this.device(r.deviceId)?.name ?? 'Báscula') : scales.none;
  }
  override editable(row: Reading | Device) {
    if (!super.editable(row)) return false;
    if (!('deviceId' in row) || !row.deviceId) return true;
    const device = this.device(row.deviceId);
    return !!device?.gym && super.editable(device);
  }
  override async retry(table: SyncTable, id: string) {
    const row = this.rows().find((r) => r.id === id);
    if (table === 'body_reading' && row?.deviceId) {
      await super.retry('device', row.deviceId);
      if (!this.metadata.has(row)) return;
    }
    await super.retry(table, id);
  }
  prepare(reading: Reading, original?: Reading) {
    const steps: Step[] = [];
    const gym = this.snapshot().devices.find((d) => d.gym && d.active);
    const deviceId = reading.deviceId
      ? (original?.deviceId ?? gym?.id ?? crypto.randomUUID())
      : null;
    let dependency: string | undefined;
    if (deviceId && !original?.deviceId && !gym) {
      steps.push(async () => {
        dependency = await this.sync.enqueueInsert('device', {
          id: deviceId,
          kind: 'gym_scale',
          name: scales.gym,
          active: true,
        });
        return dependency;
      });
    }
    const row = writeReading({ ...reading, deviceId });
    const before = original ? writeReading(original) : undefined;
    const changes = Object.fromEntries(
      Object.entries(row).filter(([key, value]) => before?.[key] !== value),
    );
    if (!Object.keys(changes).length) return;

    steps.push(async () => {
      if (deviceId && !dependency) {
        const device = this.device(deviceId);
        dependency = (await this.sync.localEntries('device')).find(
          (e) => e.rowId === deviceId && e.kind === 'insert',
        )?.opId;
        if (!device || !this.metadata.has(device)) throw new Error();
      }
      const options = dependency ? { dependsOn: [dependency] } : undefined;
      if (!original) return this.sync.enqueueInsert('body_reading', row, options);
      await this.checkRows([
        { table: 'body_reading', id: original.id },
        ...(original.deviceId ? [{ table: 'device' as const, id: original.deviceId }] : []),
      ]);
      const version = this.base('body_reading', original);
      const current = this.rows().find((r) => r.id === original.id);
      if (!version || !current || !this.editable(current)) throw new Error();
      return this.sync.enqueueSave('body_reading', original.id, version, changes, options);
    });
    return this.batch(steps, original ? [{ table: 'body_reading', id: original.id }] : []);
  }
}
