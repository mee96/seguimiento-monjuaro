import { ChangeDetectorRef, Component, ElementRef, inject, viewChild } from '@angular/core';
@Component({
  selector: 'app-leave-dialog',
  template: `<dialog #leave [attr.aria-label]="warning" (cancel)="decide(false)">
    <h2>{{ warning }}</h2>
    <button type="button" (click)="decide(false)">{{ back }}</button>
    <button type="button" class="secondary" (click)="decide(true)">{{ action }}</button>
  </dialog> `,
  styleUrl: './leave-dialog.scss',
})
export class LeaveDialog {
  private readonly detector = inject(ChangeDetectorRef);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('leave');
  private answer?: (leave: boolean) => void;
  protected warning = '';
  protected action = '';
  protected back = '';
  cancel() {
    if (this.answer) this.decide(false);
  }
  ask(
    warning = 'Se perderá lo que has escrito.',
    action = 'Salir sin añadir',
    back = 'Seguir editando',
  ) {
    this.back = back;
    this.warning = warning;
    this.action = action;
    this.detector.detectChanges();
    const dialog = this.dialog().nativeElement;
    if (!dialog.open) dialog.showModal();
    return new Promise<boolean>((resolve) => {
      this.answer = resolve;
    });
  }
  protected decide(leave: boolean) {
    this.dialog().nativeElement.close();
    this.answer?.(leave);
    this.answer = undefined;
    this.warning = '';
    this.action = '';
    this.back = '';
  }
}
