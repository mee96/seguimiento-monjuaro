import { Component, ElementRef, viewChild } from '@angular/core';
@Component({
  selector: 'app-leave-dialog',
  template: `<dialog #leave aria-labelledby="warning" (cancel)="decide(false)">
    <h2 id="warning">Se perderá lo que has escrito.</h2>
    <button type="button" (click)="decide(false)">Seguir editando</button>
    <button type="button" class="secondary" (click)="decide(true)">Salir sin añadir</button>
  </dialog> `,
  styleUrl: './leave-dialog.scss',
})
export class LeaveDialog {
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('leave');
  private answer?: (leave: boolean) => void;
  ask() {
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
