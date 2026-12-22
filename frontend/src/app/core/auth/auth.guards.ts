import { inject, InjectionToken } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { filter, map, take } from 'rxjs';
import { SessionService } from './session.service';

/** Where the guards send the user. The routes are added with the sign-in screens (#4). */
export interface AuthRoutes {
  readonly signIn: string;
  readonly home: string;
}

export const AUTH_ROUTES = new InjectionToken<AuthRoutes>('AUTH_ROUTES', {
  providedIn: 'root',
  factory: () => ({ signIn: '/sign-in', home: '/' }),
});

/** Lets through only a session that can read data: aal2 with a TOTP from the last 30 days. */
export const requireReady: CanActivateFn = () => {
  const router = inject(Router);
  const routes = inject(AUTH_ROUTES);
  return inject(SessionService).state$.pipe(
    filter((s) => s !== 'loading'),
    take(1),
    map((s) => (s === 'ready' ? true : router.parseUrl(routes.signIn))),
  );
};

/** For the sign-in screen: a ready session goes home; any other state may sign in or verify TOTP. */
export const requireNotReady: CanActivateFn = () => {
  const router = inject(Router);
  const routes = inject(AUTH_ROUTES);
  return inject(SessionService).state$.pipe(
    filter((s) => s !== 'loading'),
    take(1),
    map((s) => (s === 'ready' ? router.parseUrl(routes.home) : true)),
  );
};
