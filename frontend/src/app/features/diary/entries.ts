import { inject, InjectionToken, signal } from '@angular/core';
import { TODAY } from './dates';
import { examples } from './example-data';

// Keep edits across route changes for the lifetime of this app.
export const ENTRIES = new InjectionToken('Diary entries', {
  factory: () => signal(examples(inject(TODAY)())),
});
