// Goal-based training plan generator.
// Turns 4 onboarding answers (goal, location, level, days per week + session length)
// into a repeating weekly schedule of workouts built from well-known exercises.
const TrainingPlan = {
  GOALS: {
    lose_weight: {
      id: 'lose_weight', icon: '🔥', label: 'Lose weight', subtitle: 'Burn fat and get leaner',
      sets: 3, reps: '12–15', rest: 45, finisher: true, kcalPerMin: 8,
      tip: 'Keep rests short and move quickly between exercises. Finish with the cardio.'
    },
    build_muscle: {
      id: 'build_muscle', icon: '💪', label: 'Build muscle', subtitle: 'Look bigger and more defined',
      sets: 3, reps: '8–12', rest: 75, compoundSets: 4, kcalPerMin: 6,
      tip: 'Pick a weight where the last 2 reps of each set feel hard.'
    },
    gain_weight: {
      id: 'gain_weight', icon: '🍽️', label: 'Gain weight', subtitle: 'Add size and healthy weight',
      sets: 4, reps: '6–10', rest: 105, kcalPerMin: 6,
      tip: 'Lift heavy and eat more than you burn: 3 meals and 2 snacks with protein every day.'
    },
    get_stronger: {
      id: 'get_stronger', icon: '🏋️', label: 'Get stronger', subtitle: 'Lift heavier on the big lifts',
      sets: 3, reps: '8–10', rest: 90, mainSets: 5, mainReps: '3–5', mainRest: 150, mainCount: 2, kcalPerMin: 5,
      tip: 'The first 2 lifts are your main lifts: go heavy, rest fully, and keep perfect form.'
    },
    stay_fit: {
      id: 'stay_fit', icon: '⚡', label: 'Stay fit', subtitle: 'Daily workouts to stay active and healthy',
      sets: 3, reps: '10–12', rest: 60, kcalPerMin: 6,
      tip: 'Work at a steady pace. You should finish feeling energised, not exhausted.'
    }
  },

  LOCATIONS: {
    gym: { id: 'gym', icon: '🏋️', label: 'Gym', subtitle: 'Machines, barbells and dumbbells' },
    home: { id: 'home', icon: '🏠', label: 'Home', subtitle: 'Dumbbells, bands and bodyweight' },
    both: { id: 'both', icon: '🔁', label: 'Both', subtitle: 'Choose gym or home each day' }
  },

  LEVELS: {
    Beginner: { id: 'Beginner', icon: '🟢', label: 'Beginner', subtitle: 'New, or training for less than 6 months' },
    Intermediate: { id: 'Intermediate', icon: '🟡', label: 'Intermediate', subtitle: 'Training regularly for 6+ months' },
    Advanced: { id: 'Advanced', icon: '🔴', label: 'Advanced', subtitle: '2+ years of consistent training' }
  },

  DAY_OPTIONS: [2, 3, 4, 5, 6],
  MINUTE_OPTIONS: [15, 30, 45, 60],
  // Gym cardio finisher length for each workout length (home cardio is 3 rounds × 40 sec)
  CARDIO_MINUTES: { 15: 5, 30: 10, 45: 10, 60: 15 },
  MIN_STRENGTH_EXERCISES: 2,
  MAX_SETS: 5,

  // Exercise choices for each part of a workout, by exercise id in data/exercises_database.json.
  // Lists are in order of preference; later entries are used for variety (every 4 weeks)
  // and when the same movement appears twice in a week.
  SLOTS: {
    chest_press: { label: 'Chest press', compound: true,
      gym: ['0025', '0289', '0047', '0314'], gymBeginner: ['0289', '2144', '0577'],
      home: ['0662', '0289', '0279'], homeBeginner: ['0493', '0659'] },
    incline_press: { label: 'Upper chest press', compound: true,
      gym: ['0314', '0047', '1299'], home: ['0279', '0314', '0662'], homeBeginner: ['0662', '0493'] },
    chest_fly: { label: 'Chest fly',
      gym: ['0596', '0155', '0308'], home: ['0308', '0319', '1254'] },
    shoulder_press: { label: 'Shoulder press', compound: true,
      gym: ['0405', '0091', '0603'], home: ['0426', '0405', '0997'], homeBeginner: ['0997', '0405'] },
    lateral_raise: { label: 'Side shoulders',
      gym: ['0334', '0178'], home: ['0334', '0977'] },
    rear_delt: { label: 'Rear shoulders',
      gym: ['0378', '0203'], home: ['0378', '1022'] },
    vertical_pull: { label: 'Back: pulldown', compound: true,
      gym: ['0150', '0652', '2616', '1326'], gymBeginner: ['0150', '0017', '2616'],
      home: ['0652', '1326', '1013'], homeBeginner: ['0974', '0970', '1013'] },
    row: { label: 'Back: row', compound: true,
      gym: ['0027', '0861', '0293', '1350'], gymBeginner: ['0861', '0180', '0293'],
      home: ['0293', '0499', '3144'], homeBeginner: ['3144', '3165', '0293'] },
    squat: { label: 'Squat', compound: true,
      gym: ['0043', '1463', '0042', '1760'], gymBeginner: ['1760', '1463'],
      home: ['1760', '0413', '1004'], homeBeginner: ['1004', '1760'] },
    leg_press: { label: 'Leg press', compound: true,
      gym: ['1463', '0743', '1760'], home: ['0431', '3769', '1760'] },
    deadlift: { label: 'Deadlift', compound: true,
      gym: ['0032', '0117', '0085'], gymBeginner: ['1459', '1409'],
      home: ['1459', '1009'], homeBeginner: ['3013', '1009'] },
    hinge: { label: 'Hamstrings & glutes', compound: true,
      gym: ['0085', '1459', '0032'], gymBeginner: ['1459', '1409'],
      home: ['1459', '1009', '3561'], homeBeginner: ['3013', '3561', '1009'] },
    lunge: { label: 'Lunge', compound: true,
      gym: ['0336', '0431', '0410', '0114'], gymBeginner: ['1460', '0431'],
      home: ['0336', '1460', '2368', '3470'], homeBeginner: ['1460', '3470'] },
    glutes: { label: 'Glutes',
      gym: ['1409', '3562'], home: ['3561', '3013'] },
    leg_ext: { label: 'Front thighs',
      gym: ['0585'], home: ['3007', '3769'] },
    leg_curl: { label: 'Back thighs',
      gym: ['0586', '0599'], home: ['0496', '1459'] },
    calves: { label: 'Calves',
      gym: ['0605', '0417', '1372'], home: ['0417', '1373'] },
    biceps: { label: 'Biceps',
      gym: ['0031', '0294', '0313', '0868'], home: ['0294', '0313', '0968'] },
    triceps: { label: 'Triceps',
      gym: ['0241', '0200', '0060', '2188'], home: ['2188', '0333', '0129', '1399'] },
    core: { label: 'Core',
      gym: ['0175', '0472', '0276', '0687'], gymBeginner: ['0276', '0274', '0175'],
      home: ['0276', '0274', '0687'], homeBeginner: ['0274', '0276'] },
    cardio: { label: 'Cardio finisher', cardio: true,
      gym: ['3666', '2138', '2141', '2311'],
      home: ['0630', '0685', '3361'], homeBeginner: ['3636', '3672', '0685'] }
  },

  // "slot:2" means "use the 3rd choice for this slot" so repeated movements get a different exercise.
  DAY_TEMPLATES: {
    full_a: { name: 'Full Body A', focus: 'Legs, chest & back',
      slots: ['squat', 'chest_press', 'row', 'shoulder_press', 'leg_curl', 'triceps', 'core'] },
    full_b: { name: 'Full Body B', focus: 'Hips, back & shoulders',
      slots: ['deadlift', 'vertical_pull', 'incline_press', 'lunge', 'lateral_raise', 'biceps', 'core:1'] },
    full_c: { name: 'Full Body C', focus: 'Legs, chest & arms',
      slots: ['leg_press', 'chest_press:1', 'row:1', 'rear_delt', 'calves', 'biceps:1', 'core:2'] },
    upper_a: { name: 'Upper Body A', focus: 'Chest, back & shoulders',
      slots: ['chest_press', 'row', 'shoulder_press', 'vertical_pull', 'biceps', 'triceps', 'lateral_raise'] },
    lower_a: { name: 'Lower Body A', focus: 'Quads, glutes & hamstrings',
      slots: ['squat', 'hinge', 'lunge', 'leg_curl', 'calves', 'core', 'leg_ext'] },
    upper_b: { name: 'Upper Body B', focus: 'Back, chest & arms',
      slots: ['vertical_pull', 'incline_press', 'row:1', 'lateral_raise', 'chest_fly', 'triceps:1', 'biceps:1'] },
    lower_b: { name: 'Lower Body B', focus: 'Hips, glutes & quads',
      slots: ['deadlift', 'leg_press', 'lunge:1', 'leg_ext', 'calves:1', 'core:1', 'glutes'] },
    push: { name: 'Push Day', focus: 'Chest, shoulders & triceps',
      slots: ['chest_press', 'shoulder_press', 'incline_press', 'lateral_raise', 'triceps', 'chest_fly', 'triceps:1'] },
    pull: { name: 'Pull Day', focus: 'Back, rear shoulders & biceps',
      slots: ['vertical_pull', 'row', 'row:1', 'rear_delt', 'biceps', 'biceps:2', 'core'] },
    legs: { name: 'Leg Day', focus: 'Quads, glutes, hamstrings & calves',
      slots: ['squat', 'hinge', 'leg_press', 'leg_curl', 'calves', 'lunge', 'core'] }
  },

  ISOLATION_REPS: { core: '10–15', calves: '12–15', cardio: null },

  // ---------------------------------------------------------------------------
  // Trainer voice: warm-up before the workout and form tips for each exercise
  // ---------------------------------------------------------------------------
  TEMPLATE_AREA: {
    full_a: 'full', full_b: 'full', full_c: 'full',
    upper_a: 'upper', upper_b: 'upper', push: 'upper', pull: 'upper',
    lower_a: 'lower', lower_b: 'lower', legs: 'lower'
  },

  // Warm-up moves. gifId = exercise in the library whose moving picture shows the move.
  WARMUP_MOVES: {
    treadmill: { gifId: '3666', text: '3 minutes easy walk on the treadmill (or bike)',
      how: ['Easy speed: you can still talk.', 'Stand tall, do not hold on tight to the rails.'] },
    high_knees: { gifId: '3636', text: '2 minutes easy high knees (march in place)',
      how: ['Lift one knee, then the other, at an easy speed.', 'Hands on a wall or chair if you need balance.'] },
    squat: { gifId: '1685', text: '10 squats, reach your arms up at the top',
      how: ['Feet shoulder-width apart. Sit back like onto a chair.', 'Stand up and reach your arms high.', 'Keep your heels on the floor.'] },
    squat_twist: { gifId: '1686', text: '10 squats with a twist (5 each side)',
      how: ['Squat down, then stand up and reach up to one side.', 'Change side each time. Move slowly.'] },
    arm_swings: { gifId: '1167', text: '10 arm swings: open wide, then hug',
      how: ['Stand tall, arms at shoulder height.', 'Open your arms wide, then cross them in front like a hug.'] },
    jumping_jacks: { gifId: '3223', text: '20 easy jumping jacks',
      how: ['Jump feet apart and lift your arms, then back together.', 'No jumping? Step one foot out at a time.'] },
    lunge: { gifId: '3470', text: '10 lunges (5 each leg)',
      how: ['Take a long step forward and bend both knees.', 'Back knee goes near the floor, chest stays up.', 'Push back to standing.'] },
    glute_bridge: { gifId: '3013', text: '10 glute bridges (lie down, lift hips, squeeze)',
      how: ['Lie on your back, knees bent, feet flat.', 'Push through your heels and lift your hips.', 'Squeeze your bottom for 1 second, then lower.'] },
    knee_circles: { gifId: '0257', text: '10 knee circles each way',
      how: ['Feet together, hands on your knees.', 'Draw small circles with your knees, then the other way.'] },
    pushup: { gifId: '3211', text: '5–10 push-ups (on your knees is fine)',
      how: ['Hands a bit wider than your shoulders.', 'Body straight from head to knees (or feet).', 'Lower your chest, then push up.'] }
  },

  WARMUPS: {
    full: ['squat', 'arm_swings', 'lunge', 'pushup'],
    upper: ['arm_swings', 'jumping_jacks', 'squat_twist', 'pushup'],
    lower: ['squat', 'lunge', 'glute_bridge', 'knee_circles']
  },

  // 2 "do this" tips and 1 "avoid" tip per movement. "<slot>_home" overrides at home.
  SLOT_TIPS: {
    squat: ['Feet shoulder-width apart, toes slightly out.', 'Push your hips back and down; knees follow your toes.', 'Avoid: heels lifting or knees falling inward.'],
    leg_press: ['Feet flat on the platform, shoulder-width apart.', 'Lower until your knees are about 90°, then push through your heels.', 'Avoid: locking your knees hard at the top or lifting your lower back off the pad.'],
    leg_press_home: ['Feet shoulder-width apart, toes slightly out.', 'Push your hips back and down; knees follow your toes.', 'Avoid: heels lifting or knees falling inward.'],
    deadlift: ['Keep your back flat and your chest proud.', 'Push your hips back; keep the weight close to your legs.', 'Avoid: rounding your back. If it rounds, use less weight.'],
    hinge: ['Keep your back flat and your chest proud.', 'Push your hips back until you feel a stretch behind your legs.', 'Avoid: rounding your back. If it rounds, use less weight.'],
    lunge: ['Take a long step and keep your chest up.', 'Lower until your back knee is just above the floor.', 'Avoid: your front knee falling inward.'],
    glutes: ['Push through your heels.', 'Squeeze your glutes hard at the top for 1 second.', 'Avoid: arching your lower back at the top.'],
    leg_ext: ['Move slowly and control the weight.', 'Squeeze the front of your thighs for 1 second at the top.', 'Avoid: swinging or kicking the weight up.'],
    leg_curl: ['Curl your heels toward your glutes and squeeze for 1 second.', 'Lower slowly (2–3 seconds).', 'Avoid: lifting your hips to move the weight.'],
    calves: ['Rise all the way up onto your toes and pause for 1 second.', 'Lower until you feel a stretch in your calves.', 'Avoid: bouncing quickly.'],
    chest_press: ['Squeeze your shoulder blades together and keep them down.', 'Lower with control to mid-chest, elbows about 45° from your body.', 'Avoid: bouncing or flaring your elbows out wide.'],
    incline_press: ['Squeeze your shoulder blades together and keep them down.', 'Lower with control to your upper chest, elbows about 45° from your body.', 'Avoid: bouncing or arching your lower back.'],
    chest_fly: ['Keep a small bend in your elbows the whole time.', 'Open wide until you feel a chest stretch, then hug back together.', 'Avoid: going too heavy. This is a "feel the muscle" exercise.'],
    shoulder_press: ['Tighten your stomach and squeeze your glutes.', 'Press straight up until your arms are beside your ears.', 'Avoid: leaning far back.'],
    lateral_raise: ['Lift your arms out to the sides, up to shoulder height.', 'Lead with your elbows and keep a small bend in them.', 'Avoid: swinging your body. Use a lighter weight.'],
    rear_delt: ['Pull your arms out and back: think "elbows wide".', 'Pause and squeeze between your shoulder blades.', 'Avoid: shrugging your shoulders up.'],
    vertical_pull: ['Pull your elbows down toward your back pockets.', 'Chest up, shoulders down away from your ears.', 'Avoid: swinging your body or pulling behind your neck.'],
    row: ['Keep your back flat and your chest up.', 'Pull your elbows back close to your body and squeeze your shoulder blades.', 'Avoid: jerking the weight with your lower back.'],
    biceps: ['Keep your elbows close to your sides.', 'Lift, squeeze, then lower slowly (2–3 seconds).', 'Avoid: swinging your body to lift the weight.'],
    triceps: ['Keep your upper arms still; only your forearms move.', 'Straighten your arms fully and squeeze.', 'Avoid: your elbows flaring out.'],
    core: ['Breathe out as you tighten your stomach.', 'Move slowly: quality over speed.', 'Avoid: pulling on your neck or arching your lower back.'],
    cardio: ['Start easy for 1 minute, then speed up.', 'Good pace: you can talk, but not sing.', 'Avoid: stopping completely. Slow down instead.']
  },

  /**
   * Warm-up for a day: steps = [{ text, how: [], picture }]. picture is the moving picture
   * (GIF) of the move, or null while the exercise list is still loading.
   * firstExercise = the day's first (non-cardio) exercise, or null.
   */
  getWarmup(templateKey, location, firstExercise) {
    const area = this.TEMPLATE_AREA[templateKey] || 'full';
    const pictureOf = id => {
      const ex = id ? this.lookup(id) : null;
      return ex ? (ex.gifUrl || ex.thumbnailUrl || null) : null;
    };
    const keys = [location === 'home' ? 'high_knees' : 'treadmill', ...this.WARMUPS[area]];
    const steps = keys.map(key => {
      const move = this.WARMUP_MOVES[key];
      return { text: move.text, how: move.how, picture: pictureOf(move.gifId) };
    });
    if (firstExercise && firstExercise.name) {
      steps.push({
        text: `1 light set of ${firstExercise.name} (about half your normal weight)`,
        how: ['Same movement as your first exercise, with a light weight.', 'Move slowly and feel the muscle work.'],
        picture: firstExercise.gifUrl || firstExercise.thumbnailUrl || pictureOf(firstExercise.id)
      });
    }
    return { area, minutes: 5, steps };
  },

  // ---------------------------------------------------------------------------
  // Food tips per goal (general guidance, not medical advice)
  // ---------------------------------------------------------------------------
  FOOD: {
    lose_weight: {
      plate: '½ vegetables or salad · ¼ protein · ¼ carbs (rice, roti, potatoes)',
      proteinPerKg: 1.8,
      afterWorkout: 'Eat a normal meal with protein and vegetables within 1–2 hours. No need for a big "reward" meal.',
      tips: [
        'Fill half your plate with vegetables or salad first.',
        'Eat protein at every meal. It keeps you full for longer.',
        'Swap sugary drinks and juice for water, or tea and coffee without sugar.',
        'Eat slowly and stop when you feel about 80% full.',
        'Keep snacks simple: fruit, yogurt, a handful of nuts or a boiled egg.',
        'Keep fried food and sweets for once or twice a week.',
        'Don\'t skip meals and then overeat at night. Eat regular meals.',
        'Small changes you can keep beat a strict diet you can\'t.'
      ]
    },
    build_muscle: {
      plate: '⅓ protein · ⅓ carbs (rice, oats, bread, potatoes) · ⅓ vegetables',
      proteinPerKg: 1.8,
      afterWorkout: 'Within 1–2 hours eat protein + carbs: chicken and rice, eggs and bread, or yogurt with fruit.',
      tips: [
        'Eat protein at every meal: about one or two palm-sized portions.',
        'Eat 3 meals and 1–2 snacks. Don\'t train on an empty stomach.',
        'Carbs (rice, oats, bread, potatoes) give you energy for hard sets.',
        'A glass of milk or a bowl of yogurt is an easy protein snack.',
        'Eggs, chicken, fish, lentils, beans and cheese are good, cheap protein.',
        'Muscles grow while you rest: sleep 7–9 hours.',
        'Weigh yourself once a week. A slow gain (about 0.25 kg a week) is ideal.'
      ]
    },
    gain_weight: {
      plate: '½ carbs (rice, roti, potatoes, pasta) · ¼ protein · ¼ vegetables, plus some healthy fat',
      proteinPerKg: 1.6,
      afterWorkout: 'Eat a big meal with protein and carbs within 1–2 hours, for example rice, chicken and a glass of milk.',
      tips: [
        'Eat 3 meals and 2–3 snacks every day. Set reminders if you forget.',
        'Add healthy calories: nuts, peanut butter, olive oil, dried fruit, whole milk.',
        'If eating more is hard, drink it: a milk shake with banana, oats and peanut butter.',
        'Eat a little more at each meal: one extra spoon of rice, one extra egg.',
        'Don\'t drink a lot of water just before meals. It fills you up.',
        'Aim to gain about 0.25–0.5 kg a week. Check your weight once a week.',
        'Eat protein at every meal so more of the weight you gain is muscle.'
      ]
    },
    get_stronger: {
      plate: '⅓ protein · ⅓ carbs · ⅓ vegetables',
      proteinPerKg: 1.8,
      afterWorkout: 'Within 1–2 hours eat protein + carbs, for example eggs with bread, or chicken with rice.',
      tips: [
        'Strength needs fuel. Don\'t lift heavy on an empty stomach.',
        'Have some carbs 1–3 hours before training: oats, bread, rice or a banana.',
        'Eat protein at every meal: eggs, chicken, fish, lentils, yogurt.',
        'Drink water through the day. Even a little thirst makes you weaker.',
        'Heavy lifting needs recovery: sleep 7–9 hours.',
        'Don\'t cut calories hard while chasing strength. Eat enough to recover.'
      ]
    },
    stay_fit: {
      plate: '½ vegetables · ¼ protein · ¼ carbs',
      proteinPerKg: 1.4,
      afterWorkout: 'Have a normal balanced meal: some protein, some carbs and vegetables.',
      tips: [
        'Eat mostly simple foods: vegetables, fruit, whole grains and protein.',
        'Drink a glass of water first when you feel hungry between meals.',
        'Enjoy treats sometimes, just not every day.',
        'Feeling weak in training? Eat a light snack about 1 hour before.',
        'Cook at home more often. You control the oil and sugar.',
        'Sleep 7–9 hours. Good sleep makes healthy eating easier.'
      ]
    }
  },

  PROTEIN_EXAMPLES: '1 egg ≈ 6 g · 100 g chicken ≈ 30 g · 1 cup cooked lentils ≈ 18 g · 1 cup milk ≈ 8 g · 1 cup yogurt ≈ 10 g',

  getFoodGuide(goalId) {
    return this.FOOD[goalId] || this.FOOD.stay_fit;
  },

  /** Same tip all day, a new one each day */
  getFoodTipOfDay(goalId, date = new Date()) {
    const tips = this.getFoodGuide(goalId).tips;
    const day = Math.floor(new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() / 86400000);
    return tips[day % tips.length];
  },

  /** Daily protein in grams (rounded to 10) from body weight, or null without a weight */
  getProteinTarget(goalId, kg) {
    const w = Number(kg);
    if (!w || w < 30 || w > 300) return null;
    return Math.round((w * this.getFoodGuide(goalId).proteinPerKg) / 10) * 10;
  },

  COMEBACK_DAYS: 7,

  /** Whole days since the last plan workout (null if none yet) */
  daysSinceLastWorkout(plan) {
    if (!plan || !plan.lastCompletedAt || !(Number(plan.completedSessions) > 0)) return null;
    const last = new Date(plan.lastCompletedAt);
    if (isNaN(last)) return null;
    const startOf = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    return Math.round((startOf(new Date()) - startOf(last)) / 86400000);
  },

  // ---------------------------------------------------------------------------
  // Monthly check-in (every 28 days since the plan started), like a trainer review
  // ---------------------------------------------------------------------------
  CHECKIN_DAYS: 28,

  /** Number of the latest finished month (0 = first month not finished yet) */
  checkinNumber(plan, now = new Date()) {
    if (!plan || !plan.createdAt) return 0;
    const start = new Date(plan.createdAt).getTime();
    if (isNaN(start)) return 0;
    return Math.max(0, Math.floor((now.getTime() - start) / (this.CHECKIN_DAYS * 86400000)));
  },

  /** True when a month is finished and its check-in was not opened yet */
  isCheckinDue(plan, now = new Date()) {
    const n = this.checkinNumber(plan, now);
    return n > 0 && n > (Number(plan.checkinsSeen) || 0);
  },

  /**
   * Month summary for check-in number n: workouts done vs planned, strength gains,
   * body weight change and trainer advice. logs = workout logs, weights = [{date, kg}].
   */
  buildCheckin(plan, n, logs = [], weights = []) {
    const dayMs = 86400000;
    const created = new Date(plan.createdAt).getTime();
    const from = created + (n - 1) * this.CHECKIN_DAYS * dayMs;
    const to = created + n * this.CHECKIN_DAYS * dayMs;
    const inMonth = t => t >= from && t < to;

    const monthLogs = (logs || [])
      .filter(l => l && l.completedAt && String(l.challengeId || '').startsWith('plan-'))
      .filter(l => inMonth(new Date(l.completedAt).getTime()))
      .sort((a, b) => new Date(a.completedAt) - new Date(b.completedAt));

    const planned = (Number(plan.daysPerWeek) || 3) * 4;
    const done = monthLogs.length;
    const percent = Math.min(100, Math.round((done / planned) * 100));

    // Strength: first vs last best set of each exercise this month
    const byExercise = {};
    monthLogs.forEach(log => {
      (log.exercises || []).forEach(ex => {
        if (!ex || !ex.id || ex.planSlot === 'cardio') return;
        const sets = (ex.loggedSets || []).filter(s => s && s.done);
        if (!sets.length) return;
        const bestWeight = Math.max(...sets.map(s => Number(s.weight) || 0));
        const bestReps = Math.max(...sets.map(s => Number(s.reps) || 0));
        const rec = byExercise[ex.id] || (byExercise[ex.id] = { name: ex.name, first: null, last: null });
        const point = { weight: bestWeight, reps: bestReps };
        if (!rec.first) rec.first = point;
        rec.last = point;
      });
    });
    const gains = Object.values(byExercise)
      .map(r => {
        if (!r.first || !r.last) return null;
        if (r.first.weight > 0 || r.last.weight > 0) {
          const diff = Math.round((r.last.weight - r.first.weight) * 10) / 10;
          return diff > 0 ? { name: r.name, text: `${r.first.weight} → ${r.last.weight} kg`, score: diff / Math.max(1, r.first.weight) } : null;
        }
        const diff = r.last.reps - r.first.reps;
        return diff > 0 ? { name: r.name, text: `${r.first.reps} → ${r.last.reps} reps`, score: diff / Math.max(1, r.first.reps) } : null;
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);

    // Body weight: last weigh-in before/at the month start vs last one in the month
    const ws = (weights || [])
      .map(w => ({ t: new Date(w.date).getTime(), kg: Number(w.kg) }))
      .filter(w => !isNaN(w.t) && w.kg > 0 && w.t < to)
      .sort((a, b) => a.t - b.t);
    let body = null;
    if (ws.length >= 2) {
      const before = ws.filter(w => w.t <= from);
      const startW = before.length ? before[before.length - 1] : ws[0];
      const endW = ws[ws.length - 1];
      if (endW.t > startW.t) {
        body = { from: startW.kg, to: endW.kg, diff: Math.round((endW.kg - startW.kg) * 10) / 10 };
      }
    }

    // Trainer advice
    const advice = [];
    if (done === 0) {
      advice.push('No plan workouts this month. That is okay, start again today. If time is the problem, choose fewer days or a shorter workout in "Edit plan".');
    } else if (percent >= 90) {
      advice.push('Great consistency! This is how bodies change. Keep the same days.');
    } else if (percent >= 60) {
      advice.push('Good work. Try to do every planned day next month: put your workouts in your calendar like a meeting.');
    } else {
      advice.push(`You did ${done} of ${planned} workouts. A plan you can follow beats a perfect plan: think about fewer days a week in "Edit plan".`);
    }

    if (body) {
      const goal = plan.goal;
      const down = body.diff < 0, up = body.diff > 0;
      if (goal === 'lose_weight') {
        if (down) advice.push(`You lost ${Math.abs(body.diff)} kg. Well done, about 2–4 kg a month is a healthy speed.`);
        else advice.push('Your weight did not go down yet. Look at portions and sugary drinks first; small changes add up.');
      } else if (goal === 'gain_weight' || goal === 'build_muscle') {
        if (up) advice.push(`You gained ${body.diff} kg. Good: slow gains are mostly muscle when you train hard.`);
        else advice.push('Your weight did not go up yet. Add one more meal or snack a day with protein.');
      }
    } else {
      advice.push('Log your body weight once a week so next month I can show your change.');
    }

    if (done > 0 && !gains.length) {
      advice.push('No weight increases yet. When all sets feel easy, add a little weight (1–2.5 kg) next time.');
    }

    let levelUp = false;
    if (plan.level === 'Beginner' && n >= 2 && percent >= 75) {
      levelUp = true;
      advice.push('You trained well for 2 months. You may be ready for Intermediate: change your level in "Edit plan".');
    }

    advice.push('Next month: some exercises change, so your muscles keep learning. Keep adding a little weight or 1 more rep.');

    return {
      number: n,
      fromDate: new Date(from),
      toDate: new Date(to - dayMs),
      done, planned, percent,
      minutes: monthLogs.reduce((sum, l) => sum + (Number(l.durationMinutes) || 0), 0),
      gains, body, advice, levelUp
    };
  },

  getTrainerTips(slotKey, location) {
    if (!slotKey) return [];
    return (location === 'home' && this.SLOT_TIPS[slotKey + '_home']) || this.SLOT_TIPS[slotKey] || [];
  },

  // ---------------------------------------------------------------------------
  // Schedule
  // ---------------------------------------------------------------------------
  getSchedule(goal, daysPerWeek) {
    const days = Math.max(2, Math.min(6, Number(daysPerWeek) || 3));
    const full = ['full_a', 'full_b', 'full_c'];
    if (goal === 'stay_fit' || days <= 3) {
      return Array.from({ length: days }, (_, i) => full[i % full.length]);
    }
    if (days === 4) return ['upper_a', 'lower_a', 'upper_b', 'lower_b'];
    if (days === 5) return ['push', 'pull', 'legs', 'upper_a', 'lower_b'];
    return ['push', 'pull', 'legs', 'push', 'pull', 'legs'];
  },

  getSplitName(goal, daysPerWeek) {
    const schedule = this.getSchedule(goal, daysPerWeek);
    if (schedule[0].startsWith('full')) return 'Full body';
    if (schedule[0] === 'upper_a') return 'Upper / lower';
    return 'Push / pull / legs';
  },

  getWeekOverview(plan) {
    return this.getSchedule(plan.goal, plan.daysPerWeek).map((key, i) => ({
      dayNumber: i + 1,
      key,
      name: this.DAY_TEMPLATES[key].name,
      focus: this.DAY_TEMPLATES[key].focus
    }));
  },

  getPosition(plan, sessionIndex = null) {
    const days = this.getSchedule(plan.goal, plan.daysPerWeek).length;
    const index = sessionIndex === null ? (Number(plan.completedSessions) || 0) : sessionIndex;
    return {
      sessionIndex: index,
      week: Math.floor(index / days) + 1,
      dayIndex: index % days,
      dayNumber: (index % days) + 1,
      totalDays: days
    };
  },

  // ---------------------------------------------------------------------------
  // Exercise lookup
  // ---------------------------------------------------------------------------
  _index: null,
  _indexSize: 0,

  lookup(id) {
    const all = (typeof ExerciseDataset !== 'undefined' && ExerciseDataset.allExercises) || [];
    if (!this._index || this._indexSize !== all.length) {
      this._index = new Map(all.map(ex => [String(ex.id), ex]));
      this._indexSize = all.length;
    }
    return this._index.get(String(id)) || null;
  },

  isReady() {
    return typeof ExerciseDataset !== 'undefined' && Array.isArray(ExerciseDataset.allExercises) && ExerciseDataset.allExercises.length > 0;
  },

  cleanName(name) {
    return String(name || '')
      .replace(/\s*\((Male|Female|Side Pov|Back Pov)\)/gi, '')
      .replace(/\s+V\.\s*\d+$/i, '')
      .trim();
  },

  pickExercise(slotKey, location, level, variant, usedIds) {
    const slot = this.SLOTS[slotKey];
    if (!slot) return null;
    const base = slot[location] || slot.gym;
    const list = (level === 'Beginner' && slot[location + 'Beginner']) || base;
    for (let i = 0; i < list.length; i++) {
      const id = list[(variant + i) % list.length];
      if (usedIds.has(id)) continue;
      const ex = this.lookup(id);
      if (ex) return ex;
    }
    return null;
  },

  prescribe(goalId, level, slotKey, position, location, minutes = 30) {
    const goal = this.GOALS[goalId] || this.GOALS.stay_fit;
    const slot = this.SLOTS[slotKey] || {};

    if (slot.cardio) {
      const cardioMin = this.CARDIO_MINUTES[minutes] || 10;
      return location === 'gym'
        ? { sets: 1, reps: `${cardioMin} min`, rest: 0, cardioMinutes: cardioMin }
        : { sets: 3, reps: '40 sec', rest: 20 };
    }

    let sets = goal.sets;
    let reps = this.ISOLATION_REPS[slotKey] || goal.reps;
    let rest = goal.rest;

    if (goal.mainCount && position < goal.mainCount && slot.compound) {
      sets = goal.mainSets;
      reps = goal.mainReps;
      rest = goal.mainRest;
    } else if (goal.compoundSets && position < 2 && slot.compound) {
      sets = goal.compoundSets;
    }

    if (slotKey === 'core' || slotKey === 'calves') rest = Math.min(rest, 60);
    if (level === 'Beginner') sets = Math.max(2, sets - 1);
    if (level === 'Advanced' && position < 2) sets = Math.min(5, sets + 1);

    return { sets, reps, rest };
  },

  /** Rough time for one exercise: ~45s per set plus rest, plus 1 min to set up.
   *  Cardio counts its real length (e.g. 10 min on the treadmill). */
  exerciseSeconds(ex) {
    if (ex.planSlot === 'cardio') {
      if (ex.planCardioMinutes) return ex.planCardioMinutes * 60 + 60;
      return ex.planSets * (40 + ex.planRest) + 60;
    }
    return ex.planSets * (45 + ex.planRest) + 60;
  },

  /** How many exercises a workout will have with these answers (for the setup screen) */
  estimateExerciseCount(answers) {
    if (!this.isReady() || !answers || !answers.goal || !answers.minutes) return null;
    const session = this.buildSession({
      goal: answers.goal,
      level: answers.level || 'Intermediate',
      location: answers.location === 'home' ? 'home' : 'gym',
      daysPerWeek: answers.daysPerWeek || 3,
      minutes: answers.minutes,
      completedSessions: 0
    });
    return session && !session.loading ? session.exercises.length : null;
  },

  // ---------------------------------------------------------------------------
  // Build one workout session
  // ---------------------------------------------------------------------------
  buildSession(plan, { sessionIndex = null, location = null } = {}) {
    if (!plan) return null;
    const pos = this.getPosition(plan, sessionIndex);
    const schedule = this.getSchedule(plan.goal, plan.daysPerWeek);
    const templateKey = schedule[pos.dayIndex];
    const template = this.DAY_TEMPLATES[templateKey];
    const goal = this.GOALS[plan.goal] || this.GOALS.stay_fit;
    const loc = location || (plan.location === 'both' ? (plan.todayLocation || 'gym') : plan.location) || 'gym';

    // Same template twice in a week (e.g. 6-day push/pull/legs) -> use different exercises
    const repeatOffset = schedule.slice(0, pos.dayIndex).filter(k => k === templateKey).length;
    // New exercise choices every 4 weeks for variety; same exercises within a block so you can add weight
    const blockOffset = Math.floor((pos.week - 1) / 4);

    const minutes = Number(plan.minutes) || 30;
    const usedIds = new Set();
    let loading = false;

    const makeExercise = (spec, position) => {
      const [slotKey, variantStr] = spec.split(':');
      const variant = (Number(variantStr) || 0) + repeatOffset + blockOffset;
      const ex = this.pickExercise(slotKey, loc, plan.level, variant, usedIds);
      if (!ex) {
        loading = true;
        return null;
      }
      usedIds.add(String(ex.id));
      const rx = this.prescribe(plan.goal, plan.level, slotKey, position, loc, minutes);
      return {
        ...ex,
        name: this.cleanName(ex.name),
        planSlot: slotKey,
        planLabel: this.SLOTS[slotKey].label,
        planSets: rx.sets,
        planReps: rx.reps,
        planRest: rx.rest,
        planCardioMinutes: rx.cardioMinutes || null,
        reps: rx.reps
      };
    };

    // Fill the workout to the time the user picked (15 / 30 / 45 / 60 min):
    // add exercises in order while they fit, then add sets if there is still time left.
    const target = minutes * 60;
    const tolerance = 2 * 60;
    const cardio = goal.finisher ? makeExercise('cardio', 99) : null;
    const strength = [];
    let total = cardio ? this.exerciseSeconds(cardio) : 0;

    for (let i = 0; i < template.slots.length; i++) {
      const ex = makeExercise(template.slots[i], strength.length);
      if (!ex) continue;
      let secs = this.exerciseSeconds(ex);
      if (strength.length >= this.MIN_STRENGTH_EXERCISES && total + secs > target + tolerance) {
        // Doesn't fit as planned: try it with fewer sets (at least 2) before stopping
        while (ex.planSets > 2 && total + secs > target + tolerance) {
          ex.planSets -= 1;
          secs = this.exerciseSeconds(ex);
        }
        if (total + secs > target + tolerance) {
          usedIds.delete(String(ex.id));
          break;
        }
      }
      strength.push(ex);
      total += secs;
    }

    // Still well under the time? One more set per exercise, main lifts first.
    let added = true;
    while (total < target - tolerance && added) {
      added = false;
      for (const ex of strength) {
        if (total >= target - tolerance) break;
        const oneSet = 45 + ex.planRest;
        if (ex.planSets < this.MAX_SETS && total + oneSet <= target + tolerance) {
          ex.planSets += 1;
          total += oneSet;
          added = true;
        }
      }
    }

    // Too long (heavy plans have long rests)? Take sets away, biggest first, down to 2.
    while (total > target + tolerance) {
      const ex = strength.reduce((best, e) => (e.planSets > 2 && (!best || e.planSets > best.planSets) ? e : best), null);
      if (!ex) break;
      ex.planSets -= 1;
      total -= 45 + ex.planRest;
    }
    // Still too long with 2 sets each: shorten the long rests (keeps short workouts short).
    if (total > target + tolerance) {
      for (const ex of strength) {
        if (ex.planRest > 90) {
          total -= ex.planSets * (ex.planRest - 90);
          ex.planRest = 90;
        }
      }
    }

    // Back after a break (7+ days)? Like a trainer: an easier first workout back.
    const daysAway = this.daysSinceLastWorkout(plan);
    const comeback = daysAway !== null && daysAway >= this.COMEBACK_DAYS;
    if (comeback) {
      strength.forEach(ex => {
        if (ex.planSets > 2) {
          ex.planSets -= 1;
          total -= 45 + ex.planRest;
        }
        ex.planComeback = true;
      });
    }

    const exercises = cardio ? strength.concat([cardio]) : strength;
    const estMinutes = Math.max(5, Math.round(total / 60 / 5) * 5);

    return {
      ...pos,
      templateKey,
      name: template.name,
      focus: template.focus,
      goal: goal.id,
      goalLabel: goal.label,
      goalIcon: goal.icon,
      tip: goal.tip,
      location: loc,
      exercises,
      estMinutes,
      daysAway,
      comeback,
      loading: loading || !this.isReady()
    };
  }
};

if (typeof window !== 'undefined') {
  window.TrainingPlan = TrainingPlan;
}
