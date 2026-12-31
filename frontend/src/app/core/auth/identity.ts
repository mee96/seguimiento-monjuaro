import { inject, InjectionToken } from '@angular/core';
import type { Auth } from 'firebase/auth';
import { retryingLoader } from '../supabase/supabase-client';
import { FIREBASE_CONFIG, FirebaseConfig } from './firebase-config';

/** The person Firebase says is signed in. */
export interface IdentityUser {
  readonly uid: string;
  readonly name: string | null;
  readonly email: string | null;
  /** When she last typed the password or chose the Google account (milliseconds). */
  readonly signedInAt: number;
}

/** The part of Firebase Authentication the app uses. Tests replace it. */
export interface Identity {
  /** The signed-in user, once the stored session has been read. */
  user(): Promise<IdentityUser | null>;
  /** A valid token of that user, renewed when it is about to expire or when forced. */
  token(force?: boolean): Promise<{ readonly uid: string; readonly token: string } | null>;
  onChange(listener: () => void): () => void;
  signIn(email: string, password: string): Promise<void>;
  register(name: string, email: string, password: string): Promise<void>;
  signInWithGoogle(idToken: string, nonce: string): Promise<void>;
  sendPasswordReset(email: string): Promise<void>;
  signOut(): Promise<void>;
  /** Only if that user is still the signed-in one: another tab may have changed it. */
  deleteUser(uid: string): Promise<void>;
}

/** Loads the library on first use, as SUPABASE_CLIENT does. */
export const IDENTITY = new InjectionToken<() => Promise<Identity>>('IDENTITY', {
  providedIn: 'root',
  factory: () => {
    const config = inject(FIREBASE_CONFIG);
    return retryingLoader(() => loadFirebase(config));
  },
});

async function loadFirebase(config: FirebaseConfig): Promise<Identity> {
  const [{ initializeApp }, sdk] = await Promise.all([
    import('firebase/app'),
    import('firebase/auth'),
  ]);
  // No popup or redirect helper: they load scripts from Google, which the content policy blocks.
  const auth: Auth = sdk.initializeAuth(initializeApp(config), {
    persistence: sdk.browserLocalPersistence,
  });
  // The language of the password message.
  auth.languageCode = 'es';
  return {
    async user() {
      await auth.authStateReady();
      const user = auth.currentUser;
      return (
        user && {
          uid: user.uid,
          name: user.displayName,
          email: user.email,
          signedInAt: Date.parse(user.metadata.lastSignInTime ?? '') || 0,
        }
      );
    },
    async token(force) {
      await auth.authStateReady();
      const user = auth.currentUser;
      return user && { uid: user.uid, token: await user.getIdToken(force) };
    },
    onChange: (listener) => auth.onIdTokenChanged(listener),
    async signIn(email, password) {
      await sdk.signInWithEmailAndPassword(auth, email, password);
    },
    async register(name, email, password) {
      const { user } = await sdk.createUserWithEmailAndPassword(auth, email, password);
      // The account already exists: without its name it works just the same.
      await sdk.updateProfile(user, { displayName: name }).catch(() => undefined);
    },
    async signInWithGoogle(idToken, nonce) {
      const provider = new sdk.OAuthProvider('google.com');
      await sdk.signInWithCredential(auth, provider.credential({ idToken, rawNonce: nonce }));
    },
    sendPasswordReset: (email) => sdk.sendPasswordResetEmail(auth, email),
    signOut: () => auth.signOut(),
    async deleteUser(uid) {
      const user = auth.currentUser;
      if (user?.uid !== uid) {
        throw new Error('another user is signed in');
      }
      await user.delete();
    },
  };
}
