import { InjectionToken } from '@angular/core';

/** The three storage methods the Supabase client uses. */
export interface SessionStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Keeps the session in memory only: a reload, a restored tab or a new tab starts signed out (P3-A). */
export class MemoryStore implements SessionStore {
  private readonly items = new Map<string, string>();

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

/**
 * Desktop: the session in memory, and only the verifiers of a sign-in in progress in the tab's
 * own storage, because going to Google and back reloads the page. A verifier opens nothing
 * without the matching one-time code.
 */
export class DesktopStore implements SessionStore {
  private readonly memory = new MemoryStore();

  constructor(private readonly tab: SessionStore) {}

  getItem(key: string): string | null {
    return this.storeFor(key).getItem(key);
  }

  setItem(key: string, value: string): void {
    this.storeFor(key).setItem(key, value);
  }

  removeItem(key: string): void {
    this.storeFor(key).removeItem(key);
  }

  private storeFor(key: string): SessionStore {
    return key.endsWith('-code-verifier') ? this.tab : this.memory;
  }
}

/** What the app knows about how it is running. */
export interface DeviceTraits {
  /** Installed app (display mode standalone). */
  readonly standalone: boolean;
  /** Touch screen as the main pointer. */
  readonly coarsePointer: boolean;
}

export type DeviceKind = 'phone' | 'desktop';

/** Only the installed app on a touch device counts as the phone. Anything else is desktop. */
export function deviceKind(traits: DeviceTraits): DeviceKind {
  return traits.standalone && traits.coarsePointer ? 'phone' : 'desktop';
}

export function readDeviceTraits(win: Pick<Window, 'matchMedia'>): DeviceTraits {
  return {
    standalone: win.matchMedia('(display-mode: standalone)').matches,
    coarsePointer: win.matchMedia('(pointer: coarse)').matches,
  };
}

/**
 * Phone: persistent storage; the server stops returning data 30 days after the last sign-in
 * (P2). Desktop: memory only (P3-A), see DesktopStore.
 */
export function chooseSessionStore(
  kind: DeviceKind,
  persistent: SessionStore,
  tab: SessionStore,
): SessionStore {
  return kind === 'phone' ? persistent : new DesktopStore(tab);
}

export const SESSION_STORE = new InjectionToken<SessionStore>('SESSION_STORE');
