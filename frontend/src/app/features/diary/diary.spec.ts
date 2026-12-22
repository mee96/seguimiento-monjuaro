import { dateLabel, localDate, shift, week } from './dates';
import {
  dayInfo,
  edit,
  hasValues,
  resetEntry,
  sections,
  sleepStep,
  status,
  summary,
  type Entry,
} from './diary';
const [energy, general, pain, , digestive, appetite, notes] = sections;
describe('Local calendar', () => {
  it.each([
    ['2027-03-27', '2027-03-28', '2027-03-29'],
    ['2027-10-30', '2027-10-31', '2027-11-01'],
    ['2026-12-31', '2027-01-01', '2027-01-02'],
    ['2028-02-28', '2028-02-29', '2028-03-01'],
  ])('moves across %s in both directions', (before, on, after) => {
    expect(week(after).slice(-3)).toEqual([before, on, after]);
    expect(shift(after, -2)).toBe(before);
    expect(shift(shift(before, 7), -7)).toBe(before);
  });
  it('uses the calendar day even at midnight', () => {
    expect(localDate(new Date(2027, 1, 16, 0, 1))).toBe('2027-02-16');
    expect(dateLabel('2027-02-16')).toBe('martes 16 de febrero');
  });
});
describe('Diary rules', () => {
  it('starts at seven and clamps half hours, including zero as a record', () => {
    for (const delta of [-0.5, 0.5]) expect(sleepStep(undefined, delta)).toBe(7);
    expect(sleepStep(7, 0.5)).toBe(7.5);
    expect(sleepStep(7, -0.5)).toBe(6.5);
    expect(sleepStep(0, -0.5)).toBe(0);
    expect(sleepStep(14, 0.5)).toBe(14);
    expect(summary(energy, { sleepH: 0 })).toBe('0 h');
    expect(hasValues({ sleepH: 0 })).toBe(true);
  });
  it('only summarizes entered values and keeps notes private', () => {
    expect(summary(energy, { energy: 3, sleepH: 7.5, sleepQuality: 4 })).toBe(
      'Energía 3, 7 h 30, descanso 4',
    );
    expect(summary(general, { overall: 4, mood: 4 })).toBe('Ánimo 4, estado general 4');
    expect(summary(general, { overall: 3 })).toBe('Estado general 3');
    expect(summary(appetite, { appetiteChange: 'less' })).toBe('Menos');
    expect(summary(notes, { notes: 'Paseo' })).toBe('Con notas');
    expect(
      summary(digestive, {
        symptoms: {
          nausea: { intensity: 1 },
          bloating: { intensity: 1 },
          other: { intensity: 3, text: ' ' },
          reflux: {},
        },
      }),
    ).toBe('Náuseas leve, hinchazón leve');
  });
  it('keeps quick states scoreless until replaced and preserves pending independently', () => {
    for (const pending of [undefined, false, true]) {
      const quick = resetEntry({ pending, energy: 5 }, 'as_usual');
      expect(quick).toEqual({ pending, quick: 'as_usual' });
      expect(summary(energy, quick)).toBe('');
      expect(status(energy, quick)).toBe('usual');
      const filled = edit(energy, quick, { energy: 1 });
      expect(status(energy, filled)).toBe('recorded');
      expect(filled.pending).toBe(pending);
      const empty = edit(energy, filled, { energy: undefined });
      expect(status(energy, empty)).toBe('empty');
      expect(empty.pending).toBe(pending);
      expect(resetEntry(filled)).toEqual({ pending });
    }
  });
  it('counts completed sections and distinguishes quick-only days', () => {
    const draft: Entry = { symptoms: { other: { text: 'Ejemplo' } } };
    expect(dayInfo({ pain: draft })).toEqual({ count: 0, mark: 'empty' });
    expect(
      dayInfo({ pain: { ...draft, quick: 'no_symptoms' }, energy: { quick: 'as_usual' } }),
    ).toEqual({ count: 2, mark: 'usual' });
    expect(dayInfo({ pain: { quick: 'no_symptoms' }, notes: { notes: 'Texto' } })).toEqual({
      count: 2,
      mark: 'recorded',
    });
    expect(status(pain, draft)).toBe('empty');
  });
});
