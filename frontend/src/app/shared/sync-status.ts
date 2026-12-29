import { SyncService } from '../core/sync/sync.service';
import { SyncError, PendingSummaryItem } from '../core/sync/sync-types';
import { LeaveDialog } from './leave-dialog';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  AfterViewInit,
  Component,
  input,
  signal,
  inject,
  viewChild,
  Injectable,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { ReadProblem, RecordStatus } from '../core/sync/records';
import { SyncTable } from '../core/sync/sync-types';

@Component({
  selector: 'app-read-status',
  imports: [RouterLink],
  template: `
    @if (store().loading()) {
      <p role="status">Cargando tus registros…</p>
    } @else {
      @switch (store().problem()) {
        @case ('offline') {
          <p role="status">Sin conexión. Puede que falten registros.</p>
        }
        @case ('error') {
          <p role="alert">No se han podido leer tus registros.</p>
          <button type="button" (click)="store().reload()">Reintentar</button>
        }
        @case ('needs-totp')
        @case ('needs-sign-in') {
          <a routerLink="/acceso">Vuelve a identificarte para ver tus registros.</a>
        }
      }
    }
  `,
  styles: `
    :host {
      display: block;
      overflow-wrap: anywhere;
    }
    :host:empty {
      display: none;
    }
    a {
      color: inherit;
      text-decoration: underline;
    }
  `,
})
export class ReadStatus {
  readonly store = input.required<{
    loading(): boolean;
    problem(): ReadProblem | null;
    reload(): Promise<void>;
  }>();
}
@Component({
  selector: 'app-save-status',
  imports: [RouterLink],
  template: `
    @switch (store().status(row())) {
      @case ('on-device') {
        <p>Guardado en este dispositivo. Pendiente de enviar.</p>
      }
      @case ('failed') {
        <p>El servidor no lo ha aceptado. Sigue guardado en este dispositivo.</p>
        <button type="button" [disabled]="busy()" (click)="retry()">Volver a intentar</button>
        <button
          type="button"
          [disabled]="busy() || discard.busy()"
          (click)="discard.ask(table(), row().id, store())"
        >
          Descartar este cambio
        </button>
        @if (error()) {
          <p role="alert">No se ha podido volver a intentar.</p>
        }
      }
      @case ('conflict') {
        <a routerLink="/sincronizacion/conflictos">Dos versiones, elige una</a>
      }
    }
  `,
  styles: `
    :host {
      display: block;
      overflow-wrap: anywhere;
      min-width: 0;
    }
    :host:empty {
      display: none;
    }
    a {
      color: inherit;
      text-decoration: underline;
    }
    button {
      max-width: 100%;
      white-space: normal;
    }
  `,
})
export class SaveStatus<Row extends { id: string }> {
  protected readonly discard = inject(Discard);
  readonly row = input.required<Row>();
  readonly table = input.required<SyncTable>();
  readonly store = input.required<{
    status(row: Row): RecordStatus | undefined;
    reload(): Promise<void>;
    retry(table: SyncTable, id: string): Promise<void>;
  }>();
  protected readonly busy = signal(false);
  protected readonly error = signal(false);
  protected async retry() {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(false);
    try {
      await this.store().retry(this.table(), this.row().id);
    } catch {
      this.error.set(true);
    } finally {
      this.busy.set(false);
    }
  }
}

const stale = 'Este cambio ya no está como lo viste. Revísalo otra vez.';
const discardFailure = 'No se ha podido descartar este cambio. Vuelve a intentarlo.';

// Keep the question on the page even if a refresh replaces the row underneath it.
@Injectable()
export class Discard {
  private readonly sync = inject(SyncService);
  readonly busy = signal(false);
  readonly message = signal('');
  dialog?: LeaveDialog;
  private generation = 0;
  constructor() {
    this.sync.sessionEnded$.pipe(takeUntilDestroyed()).subscribe(() => {
      this.generation++;
      this.dialog?.cancel();
      this.message.set('');
      this.busy.set(false);
    });
  }
  async ask(table: SyncTable, id: string, store: { reload(): Promise<void> }) {
    if (this.busy()) return;
    const generation = this.generation;
    this.busy.set(true);
    this.message.set('');
    try {
      const item = (await this.sync.pendingSummary()).find(
        (e) => e.table === table && e.rowId === id && e.state === 'failed',
      );
      if (generation !== this.generation) return;
      if (!item) throw new SyncError('not-found');
      const yes = await this.dialog?.ask(this.warning(item), 'Descartar este cambio', 'Volver');
      if (!yes || generation !== this.generation) return;
      await this.sync.discardFailed(item.opId, item.rev);
      if (generation === this.generation) await store.reload();
    } catch (error) {
      if (generation !== this.generation) return;
      const code = error instanceof SyncError ? error.code : '';
      if (code === 'has-dependents')
        this.message.set(
          'Hay otros cambios que dependen de este. Descarta o corrige antes esos cambios.',
        );
      else if (['conflict-changed', 'not-failed', 'not-found'].includes(code)) {
        this.message.set(stale);
        await store.reload();
      } else this.message.set(discardFailure);
    } finally {
      if (generation === this.generation) this.busy.set(false);
    }
  }
  private warning(item: PendingSummaryItem) {
    return item.kind === 'insert'
      ? 'Este registro no está en el servidor. Si lo descartas, se borrará de este dispositivo y no se podrá recuperar.'
      : 'Se perderá tu corrección. El registro volverá a ser el que hay en el servidor.';
  }
}

@Component({
  selector: 'app-discard-dialog',
  imports: [LeaveDialog],
  template: `@if (discard.message()) {
      <p role="alert">{{ discard.message() }}</p>
    }
    <app-leave-dialog />`,
  styles: ':host:not(:has(p)){display:contents}',
})
export class DiscardDialog implements AfterViewInit {
  protected readonly discard = inject(Discard);
  private readonly dialog = viewChild.required(LeaveDialog);
  ngAfterViewInit() {
    this.discard.dialog = this.dialog();
  }
}
