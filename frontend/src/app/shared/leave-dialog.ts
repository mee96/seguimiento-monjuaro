import { ChangeDetectorRef, Component, ElementRef, inject, viewChild } from '@angular/core';
@Component({
  selector: 'app-leave-dialog',
  template: `<dialog #leave aria-labelledby="warning" (cancel)="decide(false)">
    <h2 id="warning">{{ warning }}</h2>
    <button type="button" (click)="decide(false)">Seguir editando</button>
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
  ask(warning = 'Se perderá lo que has escrito.', action = 'Salir sin añadir') {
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
  }
}
