import { FakeServer } from '../../core/sync/testing/fake-server';
import { SyncService } from '../../core/sync/sync.service';
import { sections } from './diary';
import { dayPatch } from './diary-mapping';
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

export async function seedDiary(server: FakeServer, sync: SyncService, today: string) {
  await Promise.resolve();
  await sync.pause('locked');
  for (const [date, day] of Object.entries(examples(today))) {
    const id = crypto.randomUUID();
    server.seed('diary_day', {
      id,
      local_date: date,
      ...Object.assign({}, ...sections.map((s) => dayPatch(s, {}, day[s.id] ?? {}))),
    });
    for (const section of sections) {
      const entry = day[section.id];
      if (!entry) continue;
      server.seed('diary_section', {
        id: crypto.randomUUID(),
        day_id: id,
        section: section.id,
        state: entry.quick ?? 'recorded',
      });
      for (const [kind, v] of Object.entries(entry.symptoms ?? {})) {
        const symptom = crypto.randomUUID();
        server.seed('diary_symptom', {
          id: symptom,
          day_id: id,
          category: section.id,
          kind,
          intensity: 2,
        });
        if (entry.pending)
          await sync.enqueueSave(
            'diary_symptom',
            symptom,
            1,
            { intensity: v.intensity! },
            { dayId: id },
          );
      }
    }
  }
}
