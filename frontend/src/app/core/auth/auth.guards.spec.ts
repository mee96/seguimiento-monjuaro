import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, UrlTree } from '@angular/router';
import { BehaviorSubject, firstValueFrom, Observable } from 'rxjs';
import { requireNotReady, requireReady } from './auth.guards';
import { SessionService, SessionState } from './session.service';

function run(guard: typeof requireReady, state: SessionState) {
  const subject = new BehaviorSubject<SessionState>(state);
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: SessionService, useValue: { state$: subject.asObservable() } },
    ],
  });
  const result = TestBed.runInInjectionContext(() => guard({} as never, {} as never)) as Observable<
    boolean | UrlTree
  >;
  return { result, subject, router: TestBed.inject(Router) };
}

describe('auth guards', () => {
  it('requireReady lets through only a ready session', async () => {
    expect(await firstValueFrom(run(requireReady, 'ready').result)).toBe(true);
  });

  it('requireReady sends every other state to sign-in', async () => {
    for (const state of ['signed-out', 'needs-totp', 'totp-expired'] as const) {
      TestBed.resetTestingModule();
      const { result, router } = run(requireReady, state);
      const value = await firstValueFrom(result);
      expect(router.serializeUrl(value as UrlTree)).toBe('/sign-in');
    }
  });

  it('waits while the session is loading', async () => {
    const { result, subject } = run(requireReady, 'loading');
    const pending = firstValueFrom(result);
    subject.next('ready');
    expect(await pending).toBe(true);
  });

  it('requireNotReady sends a ready session home and lets the rest sign in', async () => {
    const ready = run(requireNotReady, 'ready');
    expect(ready.router.serializeUrl((await firstValueFrom(ready.result)) as UrlTree)).toBe('/');
    TestBed.resetTestingModule();
    expect(await firstValueFrom(run(requireNotReady, 'needs-totp').result)).toBe(true);
  });
});
