import { AppUpdates } from './app-updates';
import { toSignal } from '@angular/core/rxjs-interop';
import { SessionService } from './core/auth/session.service';
import {
  afterNextRender,
  effect,
  signal,
  computed,
  DestroyRef,
  Component,
  ElementRef,
  inject,
  Injector,
} from '@angular/core';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { destinations } from './app.routes';
import { Icon } from './shared/icon';

@Component({
  host: {
    '[class.access]': 'entering()',
    '(document:visibilitychange)': 'onVisibilityChange()',
  },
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

  private readonly router = inject(Router);
  private readonly updates = inject(AppUpdates);
  private readonly session = inject(SessionService);
  private readonly state = toSignal(this.session.state$, { requireSync: true });
  protected readonly path = computed(
    () =>
      this.router.lastSuccessfulNavigation()?.finalUrl?.root.children['primary']?.segments[0]
        ?.path ?? '',
  );
  /** The screens before signing in, without the navigation. */
  protected readonly entering = computed(
    () =>
      ['acceso', 'registro'].includes(this.path()) ||
      (this.path() === 'privacidad' && this.state() !== 'ready'),
  );
  protected readonly blocked = computed(
    () => !this.entering() && this.path() !== 'estilos' && this.state() !== 'ready',
  );

  protected onVisibilityChange() {
    if (document.visibilityState === 'visible') {
      void this.session.refresh();
      this.updates.check();
    }
  }

  constructor() {
    effect(() => {
      if (this.router.lastSuccessfulNavigation() && this.blocked())
        void this.router.navigateByUrl('/acceso', { replaceUrl: true });
    });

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
