import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthFailure } from '../core/auth/auth-failure';
import { SessionService } from '../core/auth/session.service';
import { fakeUser } from '../core/auth/testing/fake-identity';
import { SyncService } from '../core/sync/sync.service';
import { LeaveDialog } from '../shared/leave-dialog';
import { settle } from './treatment/treatment-testing';
import { Account } from './account';

async function setup(deleteAccount: (uid: string, local: () => Promise<void>) => Promise<void>) {
  const calls: string[] = [];
  const call = (name: string) => vi.fn(async () => void calls.push(name));
  const session = {
    user: async () => fakeUser(),
    canDeleteAccount: async () => true,
    deleteAccount: vi.fn(deleteAccount),
  };
  const sync = {
    beginSignOut: call('begin'),
    finishSignOut: call('finish'),
    cancelSignOut: call('cancel'),
  };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: SessionService, useValue: session },
      { provide: SyncService, useValue: sync },
    ],
  });
  const ask = vi.spyOn(LeaveDialog.prototype, 'ask').mockResolvedValue(true);
  const fixture = TestBed.createComponent(Account);
  const root = fixture.nativeElement as HTMLElement;
  fixture.detectChanges();
  await settle();
  async function remove() {
    Array.from(root.querySelectorAll('button'))
      .find((b) => b.textContent.trim() === 'Borrar mi cuenta')!
      .click();
    await settle();
    fixture.detectChanges();
    return root.querySelector('[role=alert]')?.textContent ?? '';
  }
  return { calls, session, sync, ask, remove };
}

describe('Account', () => {
  afterEach(() => vi.restoreAllMocks());

  it('deletes the user on the screen, with sending stopped', async () => {
    const { calls, session, remove } = await setup((_, local) => local());
    expect(await remove()).toBe('');
    expect(session.deleteAccount.mock.lastCall![0]).toBe(fakeUser().uid);
    expect(calls).toEqual(['begin', 'finish']);
  });

  it('sends again when nothing was deleted', async () => {
    const { calls, remove } = await setup(async () => {
      throw new AuthFailure('network');
    });
    expect(await remove()).toContain('No hay conexión');
    expect(calls).toEqual(['begin', 'cancel']);
  });

  it('keeps sending stopped when only this device is left, and goes on without asking', async () => {
    let failed = false;
    const { calls, ask, remove } = await setup(async (_, local) => {
      if (!failed) {
        failed = true;
        throw new AuthFailure('device-left');
      }
      await local();
    });
    expect(await remove()).toContain('ya están borrados del servidor');
    expect(calls).toEqual(['begin']);
    expect(await remove()).toBe('');
    expect(calls).toEqual(['begin', 'begin', 'finish']);
    expect(ask).toHaveBeenCalledTimes(1);
  });
});
