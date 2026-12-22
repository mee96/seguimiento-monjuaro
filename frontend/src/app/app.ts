import {
  afterNextRender,
  signal,
  computed,
  DestroyRef,
  Component,
  ElementRef,
  inject,
  Injector,
} from '@angular/core';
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
  private readonly wide = signal(false);
  protected readonly destinations = computed(() =>
    this.wide()
      ? [destinations[2], destinations[0], destinations[1], ...destinations.slice(3)]
      : destinations,
  );

  constructor() {
    const media = window.matchMedia?.('(min-width: 1024px)');
    if (!media) return;
    const sync = () => this.wide.set(media.matches);
    sync();
    media.addEventListener('change', sync);
    inject(DestroyRef).onDestroy(() => media.removeEventListener('change', sync));
  }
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
        const main = this.host.nativeElement.querySelector('main');
        if (main) main.scrollTop = 0;
        window.scrollTo(0, 0);
      },
      { injector: this.injector },
    );
  }
}
