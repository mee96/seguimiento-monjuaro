# MVP scope (two deliveries: 1 and 20 January 2027)

The MVP is a functional, stable and secure first version. Nothing here may be cut to meet the date: if the date is at risk, the risk and the alternatives are written down and decided by the owner.

Real personal data is entered only after the security gate ([#5](../../../issues/5)) passes.

## Deliveries

The dates are targets, not permission to skip tests or requirements.

### Delivery 1 (target 1 January 2027)

| Feature | Issue |
| :--- | :--- |
| Sign-in with Google, persistence and security | [#3](../../../issues/3), [#4](../../../issues/4), [#5](../../../issues/5) |
| Injection log: date, time, mg, site, side and notes | [#7](../../../issues/7) |
| Basic injection calendar, with planned and administered doses clearly separate | [#7](../../../issues/7) |
| Daily wellbeing diary (first version, see below) | [#8](../../../issues/8) |
| Weight and body measurements with history, one zone per record | [#9](../../../issues/9) |

### Delivery 2 (target 20 January 2027)

| Feature | Issue |
| :--- | :--- |
| Private progress photos by date and type (private bucket, short-lived signed URLs, never public) | [#10](../../../issues/10) |
| Weight and measurement charts | [#9](../../../issues/9) |
| Full visual dashboard and calendar | [#18](../../../issues/18) |

Product priority inside the MVP stays: weight, measurements, photos, injections, dashboard and calendar, diary.

Foundations that every item depends on: schema with RLS and a 30-day sign-in limit ([#3](../../../issues/3)), sign-in with Google (since 30 December 2026, instead of two TOTP factors) ([#4](../../../issues/4)), security gate ([#5](../../../issues/5)) and the PWA scaffold ([#6](../../../issues/6)).

### Wellbeing diary, first version

- Daily entry, one per date; only the date is required
- Symptoms with intensity
- Overall state of the day
- Free notes
- "Everything normal" option per section
- History by date and editing of previous entries
- Collapsible sections for quick daily use

Entries are personal observations, not diagnoses: the app never attributes a symptom to the treatment.

## Record states

Every record shows one of three states: **not recorded**, **recorded** or **pending** (saved on the device, not yet confirmed by the server). Pending is a client-side state only: it is never stored as a value on the server, and nothing leaves the device queue until the server confirms it.

Each diary section has four stored states, plus pending while it waits to sync:

| State | Meaning | Applies to |
| :--- | :--- | :--- |
| Not recorded | Nothing entered (no row is stored) | All sections |
| As usual | No change from what is normal for the user; no score is stored | General state and mood, appetite, energy |
| No symptoms | "Everything normal" | Pain, bowel, digestive |
| Recorded | A value or a symptom was entered | All sections |

"As usual" and "no symptoms" are their own states. They never become a score and never count in averages.

## Out of scope for the MVP

Later phases, only with the owner's approval:

- Nutrition, supplements and training (also inside the diary)
- Hevy import
- Apple Health / Apple Watch import
- Advanced reports and exports

## Rules that apply to every feature

- The app records what the doctor prescribed and what was actually administered. It never recommends doses or changes the schedule.
- No real personal data in tests, fixtures, logs or screenshots.
- Before any pull request: tests, build and lint pass, and RLS is verified.
