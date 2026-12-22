import { afterNextRender, Component, ElementRef, inject, Injector } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { destinations } from './app.routes';
import { Icon } from './shared/icon';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, Icon],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App {
  protected readonly destinations = destinations;
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private initial = true;

  protected onActivate() {
    if (this.initial) {
      this.initial = false;
      return;
    }
    afterNextRender(
      () => {
        this.host.nativeElement.querySelector('h1')?.focus({ preventScroll: true });
        window.scrollTo(0, 0);
      },
      { injector: this.injector },
    );
  }
}
