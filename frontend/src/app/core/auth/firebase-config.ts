import { InjectionToken } from '@angular/core';

/**
 * The Firebase project that holds the accounts. Public values: they identify the project and give
 * no access. The data is protected by the database rules. request.firebase_project() in
 * supabase/migrations must name the same project.
 */
export interface FirebaseConfig {
  readonly apiKey: string;
  readonly authDomain: string;
  readonly projectId: string;
  readonly appId: string;
}

export const FIREBASE_CONFIG = new InjectionToken<FirebaseConfig>('FIREBASE_CONFIG', {
  providedIn: 'root',
  factory: () => ({
    apiKey: 'AIzaSyBhfkdBSserL4J6CLcIcfz4kxnQQBRVPGk',
    authDomain: 'seguimiento-monju.firebaseapp.com',
    projectId: 'seguimiento-monju',
    appId: '1:452276983560:web:a10eb148fad0ddb8e0febd',
  }),
});

/** Where the Firebase library keeps its session in this browser. */
export function firebaseSessionKey(config: FirebaseConfig): string {
  return `firebase:authUser:${config.apiKey}:[DEFAULT]`;
}
