import { computed, inject, Injectable } from '@angular/core';
import { LoadResult } from '../../core/sync/records';
import { RowRef, SyncTable } from '../../core/sync/sync-types';
import { RecordStore, Step } from '../../shared/record-store';
import { NOW, ZONE } from '../../shared/clock';
import { local } from '../../shared/dates';
import { Measurement, Entries } from './measurements';
import { Zone, readZone, readValue, writeZone, writeValue } from './measurement-mapping';

function empty() {
  return {
    rows: [] as Measurement[],
    zones: new Map<string, Zone>(),
    parents: new Map<string, Zone>(),
  };
}
@Injectable({ providedIn: 'root' })
export class MeasurementStore extends RecordStore<Measurement | Zone, ReturnType<typeof empty>> {
  private readonly now = inject(NOW);
  private readonly zone = inject(ZONE);
  constructor() {
    super(['measurement_zone', 'measurement_value'], empty);
  }
  today() {
    return local(this.now(), this.zone()).day;
  }
  readonly rows = computed(() => this.snapshot().rows);
  protected decode([areas, values]: LoadResult[]) {
    const data = empty();
    const zones = new Map(this.map(areas, readZone).map((z) => [z.id, z]));
    for (const [id, z] of zones) if (z.key) data.zones.set(id, z);
    // Keep the actual parent id even when two devices created the same zone.
    const rows = values.rows.filter(({ row, id }) => {
      const parent = row['zone_id'];
      if (typeof parent !== 'string' || !parent.trim()) throw new Error();
      const z = zones.get(parent);
      if (!z && areas.fromServer && values.fromServer) throw new Error();
      if (!z?.key) return false;
      data.parents.set(id, z);
      return true;
    });
    data.rows = this.map({ ...values, rows }, (r) =>
      readValue(r, data.parents.get(String(r['id']))!.key!),
    );
    return data;
  }
  zoneName(id: string) {
    return this.snapshot().zones.get(id)?.name;
  }
  parent(row: Measurement) {
    return this.snapshot().parents.get(row.id);
  }
  override editable(row: Measurement | Zone) {
    if (!super.editable(row)) return false;
    if (!('zoneId' in row)) return true;
    const parent = this.parent(row);
    return (
      !!parent &&
      super.editable(parent) &&
      !this.rows().some(
        (other) =>
          other.id !== row.id && other.zoneId === row.zoneId && other.measuredOn === row.measuredOn,
      )
    );
  }
  override async retry(table: SyncTable, id: string) {
    const row = this.rows().find((r) => r.id === id);
    if (table === 'measurement_value' && row) {
      const parent = this.parent(row);
      if (parent) await super.retry('measurement_zone', parent.id);
      if (!this.metadata.has(row)) return;
    }
    await super.retry(table, id);
  }
  prepare(changes: Omit<Measurement, 'id'>[], entries: Entries = {}) {
    const steps: Step[] = [];
    const targets: RowRef[] = [];
    for (const change of changes) {
      const original = entries[change.zoneId]?.correction;
      if (original) {
        const parent = this.parent(original);
        const refs: RowRef[] = [{ table: 'measurement_value', id: original.id }];
        if (parent) refs.push({ table: 'measurement_zone', id: parent.id });
        targets.push(...refs);
        steps.push(async () => {
          await this.checkRows(refs);
          const current = this.rows().find((r) => r.id === original.id);
          const version = this.base('measurement_value', original);
          if (
            !version ||
            !current ||
            !this.editable(current) ||
            current.zoneId !== original.zoneId ||
            current.measuredOn !== original.measuredOn
          )
            throw new Error();
          return this.sync.enqueueSave('measurement_value', original.id, version, {
            value_cm: change.valueCm,
          });
        });
        continue;
      }
      const zone = [...this.snapshot().zones.values()].find((z) => z.key === change.zoneId);
      const zoneId = zone?.id ?? crypto.randomUUID();
      let dependency: string | undefined;
      if (!zone)
        steps.push(async () => {
          dependency = await this.sync.enqueueInsert(
            'measurement_zone',
            writeZone(change.zoneId, zoneId),
          );
          return dependency;
        });
      const value = writeValue({ ...change, id: crypto.randomUUID() }, zoneId);
      steps.push(async () => {
        if (zone) {
          dependency = (await this.sync.localEntries('measurement_zone')).find(
            (e) => e.rowId === zoneId && e.kind === 'insert',
          )?.opId;
          if (!this.metadata.has(zone) || this.snapshot().zones.get(zoneId)?.key !== change.zoneId)
            throw new Error();
        }
        if (
          this.rows().some((r) => r.zoneId === change.zoneId && r.measuredOn === change.measuredOn)
        )
          throw new Error();
        return this.sync.enqueueInsert(
          'measurement_value',
          value,
          dependency ? { dependsOn: [dependency] } : undefined,
        );
      });
    }
    return this.batch(steps, targets);
  }
}
