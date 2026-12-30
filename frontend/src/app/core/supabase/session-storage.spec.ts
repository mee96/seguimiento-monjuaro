import {
  chooseSessionStore,
  DesktopStore,
  deviceKind,
  MemoryStore,
  readDeviceTraits,
  SessionStore,
} from './session-storage';

class RecordingStore implements SessionStore {
  readonly items = new Map<string, string>();
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
}

describe('session storage per device (P3)', () => {
  it('counts only the installed app on a touch device as the phone', () => {
    expect(deviceKind({ standalone: true, coarsePointer: true })).toBe('phone');
    expect(deviceKind({ standalone: true, coarsePointer: false })).toBe('desktop');
    expect(deviceKind({ standalone: false, coarsePointer: true })).toBe('desktop');
    expect(deviceKind({ standalone: false, coarsePointer: false })).toBe('desktop');
  });

  it('reads the traits from media queries', () => {
    const queries: string[] = [];
    const traits = readDeviceTraits({
      matchMedia: (q: string) => {
        queries.push(q);
        return { matches: q === '(pointer: coarse)' } as MediaQueryList;
      },
    });
    expect(traits).toEqual({ standalone: false, coarsePointer: true });
    expect(queries).toEqual(['(display-mode: standalone)', '(pointer: coarse)']);
  });

  it('keeps the desktop session in memory only, never in persistent storage', () => {
    const persistent = new RecordingStore();
    const store = chooseSessionStore('desktop', persistent, new RecordingStore());
    store.setItem('k', 'token');
    expect(store).toBeInstanceOf(DesktopStore);
    expect(store.getItem('k')).toBe('token');
    expect(persistent.items.size).toBe(0);
  });

  it('a new memory store (a reload) starts empty', () => {
    const first = chooseSessionStore('desktop', new RecordingStore(), new RecordingStore());
    first.setItem('k', 'token');
    expect(
      chooseSessionStore('desktop', new RecordingStore(), new RecordingStore()).getItem('k'),
    ).toBeNull();
  });

  it('keeps only the verifier of a sign-in in progress in the tab, never the session', () => {
    const tab = new RecordingStore();
    const store = chooseSessionStore('desktop', new RecordingStore(), tab);
    store.setItem('monjuaro-auth', 'token');
    store.setItem('monjuaro-auth-code-verifier', 'v');
    store.setItem('monjuaro-auth-flow-1-code-verifier', 'v');
    expect([...tab.items.keys()]).toEqual([
      'monjuaro-auth-code-verifier',
      'monjuaro-auth-flow-1-code-verifier',
    ]);
    const reloaded = chooseSessionStore('desktop', new RecordingStore(), tab);
    expect(reloaded.getItem('monjuaro-auth')).toBeNull();
    expect(reloaded.getItem('monjuaro-auth-code-verifier')).toBe('v');
    reloaded.removeItem('monjuaro-auth-code-verifier');
    expect(tab.items.has('monjuaro-auth-code-verifier')).toBe(false);
  });

  it('uses persistent storage on the phone', () => {
    const persistent = new RecordingStore();
    chooseSessionStore('phone', persistent, new RecordingStore()).setItem('k', 'token');
    expect(persistent.items.get('k')).toBe('token');
  });

  it('memory store removes items', () => {
    const store = new MemoryStore();
    store.setItem('k', 'v');
    store.removeItem('k');
    expect(store.getItem('k')).toBeNull();
  });
});
