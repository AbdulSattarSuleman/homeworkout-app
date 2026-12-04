# Home Workout app: project status

Last updated: 2026-12-04

**For Claude, Antigravity or any AI helper:** read this file first. It says what is
already done, how we work, and what comes next. Keep it up to date when a phase finishes.

## What this app is

A simple gym / home-workout web app. The user picks a goal and gets a plan, logs
workouts, sees progress, and can install it on the phone.

- Live site: https://abdulsattarsuleman.github.io/homeworkout-app/
- GitHub: https://github.com/AbdulSattarSuleman/homeworkout-app
- Deploy: every push to `master` publishes the `web/` folder to GitHub Pages
  (GitHub Actions workflow). Check the Actions tab after a push.

## How the code is organised

- `web/index.html`: the one page of the app.
- `web/js/homeworkout.js`: main app (`HomeWorkoutApp`): screens, logger, rest timer, progress, phone app.
- `web/js/store.js`: saving data (`HomeWorkoutStore`): phone storage + Supabase.
- `web/js/plan.js`: goal-based training plan (`TrainingPlan`).
- `web/js/exercises.js`: exercise list (`ExerciseDataset`), data in `web/data/exercises_database.json`.
- `web/js/telemetry.js`, `web/js/visuals.js`: small helpers.
- `web/css/homeworkout.css`: styles.
- `web/sw.js`: service worker (offline mode). `web/manifest.json`: install to Home Screen.
- `web/admin.html`: admin page.
- `supabase/*.sql`: database security rules and tables (already run on Supabase).
- `docs/plans/*.md`: plans written for Antigravity, one per phase.

Plain JavaScript, no build step. Data is saved in Supabase (tables `profiles`,
`workout_logs`, `body_weights`, all private per user). The training plan is saved in
the user's account data (`training_plan`). Offline workouts are saved on the phone
and uploaded when back online.

## Rules that are easy to break

1. **Version numbers.** Files in `web/index.html` end with `?v=3.xx`. When you change
   a JS or CSS file, raise its number in `index.html` **and** use the same number in
   `PRECACHE_URLS` in `web/sw.js`, and raise `CACHE_NAME` in `web/sw.js`.
   Otherwise phones keep the old version.
2. **No duplicate function names** inside `HomeWorkoutApp` or `HomeWorkoutStore`.
   A second function with the same name silently replaces the first one.
   (This caused real bugs before.)
3. Never cache Supabase requests in the service worker.
4. Never put real passwords or secret keys in the code. (The Supabase "publishable"
   key in `index.html` is meant to be public.)
5. Test with fake data, not real user accounts.

## How we work

1. Claude writes a plan in `docs/plans/<phase>.md` and pushes it.
2. Antigravity builds it on a **new branch**. It must **not** merge or push to `master`.
3. Claude reviews the work, fixes problems, tests it in the browser.
4. Only when the user says so: commit, merge into `master`, push, check the live site.

Always run `git pull` before starting. Work on one computer at a time, and push
before switching computers.

## Done (all live)

- Security fixes + Supabase privacy rules (RLS)
- Goal-based plan + "Today" card
- Easy sign-up
- Quick fixes
- 3A: workout logger (sets, weight, reps, rest timer with beep + vibration)
- 3B: progress screen (charts, personal records, body weight)
- Phase 2: phone app (install to Home Screen, works offline, syncs later). Version 3.19.
- **Phase 3: own images.** Replaced Cali Move assets with custom originals. App icon (logo-icon.png), 4 badge medals, hero banner, 5 workout photos. Saved to web/assets/img/. Version 3.20.
- **Phase 4: reminders.** Workout reminder schedule and browser notifications via Service Worker. Version 3.21.
- **Phase 5: UX & trainer features.** Dark mode toggle, screen keep-awake (Wake Lock API) during workouts, and exercise history verification. Version 3.24.

## Next phases

Review fixes (2026-12-04, v3.26, done with Claude; Antigravity is not used for now):
- The Phase 3 PNG pictures were cut wrong, so they were removed. Our own pictures are
  now simple drawings (SVG): app icon = white dumbbell on blue (`web/assets/icons/`),
  4 medals and a plan banner (`web/assets/img/`).
- Progress screen shows **Medals** for total workouts: bronze 5, silver 10, gold 25,
  diamond 50. Today screen shows the banner on the "Get your personal plan" card.
- The old copied Cali Move pictures (`web/assets/images/`, about 105 MB) were removed.
- Reminder text no longer shows broken "?" characters, the dark mode switch moves
  correctly, the round back button is visible in dark mode, and reminders have "Add to my phone calendar" (app alerts can be missed
  when the app is closed).

Workout length fixes (2026-12-04, v3.27):
- New **15 min** choice (15 / 30 / 45 / 60). Workouts are now filled to the chosen
  time (`TrainingPlan.buildSession` in `web/js/plan.js` adds exercises, then sets, or
  removes sets for heavy plans). The time shown counts the real cardio length
  (5 / 10 / 10 / 15 min on the gym treadmill). Checked: 3,000 plan combinations all
  within 4 minutes of the chosen time.
- Dark mode: workout tip box, instructions box, set ✓ buttons, Done / Swap buttons,
  history buttons and the streak number are now readable.
- Workout history says "(no sets ticked)" for exercises that were skipped.

Today screen (2026-12-04, v3.28): with a plan, Today shows only the plan workout + Weekly
Goal + a small "Want something extra? Browse exercises" link. Body Focus (muscle chips and
ready routines) shows only when there is no plan. Ideas for later: "Done for today" state on
the plan card, weekly goal always equal to plan days, Body Focus on the Exercises tab.

1. **Extras:** kg / lb setting, rest-week advice, simple food tips for
   lose-weight / gain-weight goals.
2. **Sure reminders (later, bigger):** real push alerts from a server (Supabase), so
   reminders arrive even when the app is closed.

## Parked (later)

- Google sign-in: steps in `docs/GOOGLE_SIGN_IN.md`; switched off with `GOOGLE_SIGN_IN: false`.
- Check that the admin login works (the admin account did not exist in Supabase).
- Admin "activity" view needs an `activity_logs` table that does not exist yet.
