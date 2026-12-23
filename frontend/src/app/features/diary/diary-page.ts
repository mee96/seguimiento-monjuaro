import {
  afterNextRender,
  Component,
  computed,
  ElementRef,
  inject,
  InjectionToken,
  Injector,
  signal,
} from '@angular/core';
import { ScreenHeader } from '../../shared/screen-header';
import { RecordStatus } from '../../shared/record-status';
import { dateLabel, shift, TODAY } from './dates';
import { dayInfo, type Entry, type Section, sections } from './diary';
import { examples } from './example-data';
import { DiaryMonth } from './diary-month';
import { difference } from '../treatment/dates';
import { WeekStrip } from './week-strip';
import { SectionTile } from './section-tile';
import { SectionEditor } from './section-editor';

// Keep edits across route changes for the lifetime of this app.
const ENTRIES = new InjectionToken('Diary entries', {
  factory: () => signal(examples(inject(TODAY)())),
});
@Component({
  selector: 'app-diary-page',
  imports: [DiaryMonth, ScreenHeader, RecordStatus, WeekStrip, SectionTile, SectionEditor],
  templateUrl: './diary-page.html',
  styleUrl: './diary-page.scss',
})
export class DiaryPage {
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly entries = inject(ENTRIES);
  protected readonly today = inject(TODAY)();
  protected readonly selected = signal(this.today);
  protected readonly monthly = signal(false);
  protected readonly end = computed(() =>
    shift(this.today, -7 * Math.floor(difference(this.today, this.selected()) / 7)),
  );
  protected showMonth() {
    this.active.set(null);
    this.monthly.set(true);
  }
  protected openDay(day: string) {
    this.select(day);
    this.monthly.set(false);
    afterNextRender(
      () => this.host.nativeElement.querySelector<HTMLElement>('.summary h2')?.focus(),
      { injector: this.injector },
    );
  }
  protected readonly day = computed(() => this.entries()[this.selected()] ?? {});
  protected readonly count = computed(() => dayInfo(this.day()).count);
  protected readonly sections = sections;
  protected readonly dateLabel = dateLabel;
  protected readonly active = signal<Section | null>(null);
  private opener?: HTMLButtonElement;
  protected select(date: string) {
    if (date > this.today) return;
    this.active.set(null);
    this.selected.set(date);
  }
  protected move(delta: number) {
    const end = shift(this.end(), delta);
    if (end > this.today) return;
    this.select(shift(this.selected(), delta));
  }
  protected toggle(section: Section, button: HTMLButtonElement) {
    if (this.active() === section) {
      this.close();
      return;
    }
    this.opener = button;
    this.active.set(section);
    afterNextRender(
      () => this.host.nativeElement.querySelector<HTMLElement>('#editor-heading')?.focus(),
      { injector: this.injector },
    );
  }
  protected close() {
    this.active.set(null);
    afterNextRender(() => this.opener?.focus(), { injector: this.injector });
  }
  protected update(section: Section, entry: Entry) {
    this.entries.update((all) => ({
      ...all,
      [this.selected()]: { ...this.day(), [section.id]: entry },
    }));
  }
}
