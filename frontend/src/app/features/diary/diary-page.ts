import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { SyncService } from '../../core/sync/sync.service';
import { ScreenHeader } from '../../shared/screen-header';
import { RecordStatus } from '../../shared/record-status';
import { Discard, DiscardDialog, ReadStatus, SaveStatus } from '../../shared/sync-status';
import { LeaveDialog } from '../../shared/leave-dialog';
import { dateLabel, shift, TODAY } from './dates';
import { dayInfo, type Entry, type Section, sections } from './diary';
import { complete, incomplete } from './diary-mapping';
import { DiaryStore, ProtectedData } from './diary-store';
import { DiaryMonth } from './diary-month';
import { difference } from '../treatment/dates';
import { WeekStrip } from './week-strip';
import { SectionTile } from './section-tile';
import { SectionEditor } from './section-editor';

@Component({
  selector: 'app-diary-page',
  providers: [Discard],
  imports: [
    DiaryMonth,
    ScreenHeader,
    RecordStatus,
    WeekStrip,
    SectionTile,
    SectionEditor,
    ReadStatus,
    SaveStatus,
    DiscardDialog,
    LeaveDialog,
  ],
  templateUrl: './diary-page.html',
  styleUrl: './diary-page.scss',
  host: { '(document:visibilitychange)': 'background()', '(window:pagehide)': 'flush()' },
})
export class DiaryPage {
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly dialog = viewChild.required(LeaveDialog);
  protected readonly store = inject(DiaryStore);
  protected readonly entries = this.store.entries;
  protected readonly today = inject(TODAY)();
  protected readonly selected = signal(this.today);
  protected readonly monthly = signal(false);
  protected readonly end = computed(() =>
    shift(this.today, -7 * Math.floor(difference(this.today, this.selected()) / 7)),
  );
  protected readonly day = computed(() => {
    const day = this.entries()[this.selected()] ?? {};
    const section = this.active();
    return section
      ? { ...day, [section.id]: { ...this.draft(), pending: day[section.id]?.pending } }
      : day;
  });
  protected readonly count = computed(() => dayInfo(this.day()).count);
  protected readonly sections = sections;
  protected readonly dateLabel = dateLabel;
  protected readonly active = signal<Section | null>(null);
  protected readonly draft = signal<Entry>({});
  protected readonly message = signal('');
  protected readonly failed = signal(false);
  protected readonly protectedData = signal(false);
  private readonly unfinished = new Map<string, Entry['symptoms']>();
  private opener?: HTMLButtonElement;
  private save?: ReturnType<DiaryStore['open']>;
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private dirty = false;
  private leaving = false;
  constructor() {
    this.store.start();
    inject(SyncService)
      .sessionEnded$.pipe(takeUntilDestroyed())
      .subscribe(() => {
        this.dialog().cancel();
        this.unfinished.clear();
        this.reset();
        this.selected.set(this.today);
        this.monthly.set(false);
      });
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }
  private reset() {
    clearTimeout(this.timer);
    this.save = undefined;
    this.running = undefined;
    this.dirty = false;
    this.message.set('');
    this.failed.set(false);
    this.protectedData.set(false);
    this.active.set(null);
    this.draft.set({});
  }
  protected update(entry: Entry) {
    if (this.protectedData()) {
      this.failed.set(false);
      this.protectedData.set(false);
    }
    this.draft.set(entry);
    this.dirty = true;
    this.message.set('');
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), 2000);
  }
  protected background() {
    if (document.hidden) void this.flush();
  }
  protected async flush(retry = false): Promise<void> {
    clearTimeout(this.timer);
    const save = this.save;
    if (!save) return;
    while (this.running) await this.running;
    if (save !== this.save || !this.dirty || (this.failed() && !retry)) return;
    this.dirty = false;
    this.failed.set(false);
    this.message.set('Guardando…');
    const entry = this.draft();
    this.running = save(entry)
      .then((changed) => {
        if (save === this.save && !this.dirty)
          this.message.set(changed ? 'Guardado en este dispositivo.' : '');
      })
      .catch((error) => {
        if (save !== this.save) return;
        this.message.set('');
        this.protectedData.set(error instanceof ProtectedData);
        this.failed.set(true);
        this.dirty = true;
      })
      .finally(() => {
        if (save === this.save) this.running = undefined;
      });
    await this.running;
  }
  async canLeave() {
    if (this.leaving) return false;
    const section = this.active();
    if (!section) return true;
    this.leaving = true;
    try {
      do {
        await this.flush();
      } while (this.dirty && !this.failed());
      if (this.active() !== section) return true;
      if (
        this.failed() &&
        !(await this.dialog().ask(
          'No se ha podido guardar en este dispositivo. Se perderán los cambios sin guardar.',
          'Salir sin guardar',
        ))
      )
        return false;
      const key = this.selected() + section.id;
      if (incomplete(section, this.draft())) {
        if (
          !(await this.dialog().ask(
            'Este síntoma está incompleto y no se guardará.',
            'Salir sin guardar',
          ))
        )
          return false;
        const pending: Entry['symptoms'] = {};
        for (const k of section.symptoms ?? [])
          if (this.draft().symptoms?.[k] && !complete(this.draft(), k))
            pending[k] = this.draft().symptoms?.[k];
        this.unfinished.set(key, pending);
      } else this.unfinished.delete(key);
      return true;
    } finally {
      this.leaving = false;
    }
  }
  private async leave(action: () => void) {
    if (this.active() && !(await this.canLeave())) return;
    this.reset();
    action();
  }
  protected showMonth() {
    void this.leave(() => this.monthly.set(true));
  }
  protected openDay(day: string) {
    this.select(day);
    this.monthly.set(false);
    afterNextRender(
      () => this.host.nativeElement.querySelector<HTMLElement>('.summary h2')?.focus(),
      { injector: this.injector },
    );
  }
  protected select(date: string) {
    if (date > this.today) return;
    void this.leave(() => this.selected.set(date));
  }
  protected move(delta: number) {
    if (shift(this.end(), delta) > this.today) return;
    this.select(shift(this.selected(), delta));
  }
  protected toggle(section: Section, button: HTMLButtonElement) {
    if (this.active() === section) {
      this.close();
      return;
    }
    void this.leave(() => {
      const date = this.selected();
      if (!this.store.canEdit(date, section)) return;
      this.opener = button;
      this.save = this.store.open(date, section);
      const entry = this.entries()[date]?.[section.id] ?? {};
      this.draft.set({
        ...entry,
        symptoms: { ...entry.symptoms, ...this.unfinished.get(date + section.id) },
      });
      this.active.set(section);
      afterNextRender(
        () => this.host.nativeElement.querySelector<HTMLElement>('#editor-heading')?.focus(),
        { injector: this.injector },
      );
    });
  }
  protected close() {
    void this.leave(() => afterNextRender(() => this.opener?.focus(), { injector: this.injector }));
  }
}
