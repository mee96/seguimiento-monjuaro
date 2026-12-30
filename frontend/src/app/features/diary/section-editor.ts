import {
  afterNextRender,
  ElementRef,
  inject,
  Injector,
  Component,
  input,
  output,
  linkedSignal,
} from '@angular/core';
import {
  type Entry,
  type Section,
  changes,
  edit,
  hasValues,
  hours,
  intensities,
  resetEntry,
  scales,
  scores,
  severity,
  sleepStep,
  symptoms,
  symptomPatch,
} from './diary';
@Component({
  selector: 'app-section-editor',
  templateUrl: './section-editor.html',
  styleUrl: './section-editor.scss',
})
export class SectionEditor {
  readonly blocked = input(false);
  readonly message = input('');
  readonly protectedData = input(false);
  readonly failed = input(false);
  readonly retry = output<void>();
  readonly section = input.required<Section>();
  readonly entry = input.required<Entry>();
  readonly update = output<Entry>();
  readonly done = output<void>();
  protected readonly scales = scales;
  protected readonly scores = scores;
  protected readonly changes = changes;
  protected readonly options = Object.keys(changes) as (keyof typeof changes)[];
  protected readonly symptoms = symptoms;
  protected readonly severity = severity;
  protected readonly intensities = intensities;
  protected readonly hours = hours;
  protected readonly sleepStep = sleepStep;
  protected readonly symptomPatch = symptomPatch;
  protected readonly hasValues = hasValues;
  protected readonly confirmation = linkedSignal<Section, 'quick' | 'remove' | null>({
    source: this.section,
    computation: () => null,
  });
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private focus(selector: string) {
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(), {
      injector: this.injector,
    });
  }
  protected cancel() {
    this.confirmation.set(null);
    this.focus('h2');
  }
  protected score(field: keyof typeof scales, value: (typeof scores)[number]) {
    this.change({ [field]: this.entry()[field] === value ? undefined : value });
  }
  protected change(patch: Partial<Entry>) {
    this.confirmation.set(null);
    this.update.emit(edit(this.section(), this.entry(), patch));
  }
  protected request(action: 'quick' | 'remove') {
    if (hasValues(this.entry())) {
      this.confirmation.set(action);
      this.focus('.confirm p');
    } else this.apply(action);
  }
  protected apply(action: 'quick' | 'remove') {
    this.update.emit(
      resetEntry(this.entry(), action === 'quick' ? this.section().quick : undefined),
    );
    this.cancel();
  }
}
