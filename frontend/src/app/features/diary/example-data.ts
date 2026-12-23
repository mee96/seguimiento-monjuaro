import { shift } from './dates';
import type { Diary } from './diary';

export function examples(today: string): Diary {
  return {
    [shift(today, -5)]: {
      energy: { sleepH: 8 },
      general: { quick: 'as_usual' },
      pain: { quick: 'no_symptoms' },
      bowel: { quick: 'no_symptoms' },
      digestive: { quick: 'no_symptoms' },
      appetite: { appetite: 3 },
      notes: { notes: 'Tarde de lectura.' },
    },
    [shift(today, -12)]: { energy: { sleepH: 7 }, general: { mood: 3 } },
    [shift(today, -20)]: { appetite: { quick: 'as_usual' } },
    [today]: {
      energy: { energy: 3, sleepH: 7.5, sleepQuality: 4 },
      general: { quick: 'as_usual' },
      pain: { quick: 'no_symptoms' },
      digestive: {
        pending: true,
        symptoms: { nausea: { intensity: 1 }, bloating: { intensity: 1 } },
      },
      appetite: { appetite: 4, appetiteChange: 'same' },
    },
    [shift(today, -1)]: { general: { mood: 4, overall: 4 } },
    [shift(today, -2)]: { pain: { quick: 'no_symptoms' }, energy: { quick: 'as_usual' } },
    [shift(today, -4)]: { notes: { notes: 'Paseo por el parque.' } },
    [shift(today, -6)]: { general: { quick: 'as_usual' } },
  };
}
