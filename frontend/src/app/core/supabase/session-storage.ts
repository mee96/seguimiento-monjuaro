import { InjectionToken } from '@angular/core';

/** The three storage methods the session uses. */
export interface SessionStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Keeps the session in memory only. For tests. */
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
 * Where the session is kept: the browser's persistent storage, on the phone and on the computer,
 * so she stays signed in until she signs out (it replaces P3-A).
 */
export const SESSION_STORE = new InjectionToken<SessionStore>('SESSION_STORE');
