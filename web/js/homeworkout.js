// Main Controller for Home Workout Pixel-Accurate Clone
const HomeWorkoutApp = {
  currentTab: 'training',
  currentScreen: 'dashboard', // 'dashboard' | 'directory'
  activeChallengeFilter: 'All',
  activeBodyFocus: 'chest',
  activeFocusLocation: 'Home', // 'Home' | 'Gym' | 'All'
  activeFocusLevel: 'Intermediate', // 'Intermediate' | 'Beginner' | 'Advanced' | 'All'
  currentDailyRoutine: null,
  
  // Exercise Explorer State
  directoryMode: 'challenges', // 'challenges' | 'library'
  explorerLocation: 'All', // 'All' | 'Home' | 'Gym' | 'Hotel'
  explorerPattern: 'All', // 'All' | 'horizontal_push' | 'vertical_push' | ...
  explorerMuscle: 'All', // 'All' | 'Chest' | 'Warmup' | 'Abs' | 'Arms' | 'Legs' | 'Shoulders' | 'Back'
  explorerLevel: 'All', // 'All' | 'Beginner' | 'Intermediate' | 'Advanced'
  explorerSearch: '',

  // Swap Modal State
  swapTargetIndex: null,
  swapModalSearch: '',

  // Active Workout Player State
  activeWorkout: null,
  activeExerciseIndex: 0,
  timerSeconds: 30,
  timerInterval: null,
  isPaused: false,
  restSecondsRemaining: 0,
  restInterval: null,
  audioCtx: null,
  wakeLock: null,
  _lastBeepAt: 0,

  // History Multi-Select & Selective Delete State
  historySelectionMode: false,
  selectedLogIds: new Set(),
  cachedTimelineLogs: [],
  _chartData: {},
  showAllRecords: false,

  async init() {
    this._applyTheme(); // Phase 5: apply saved dark/light mode on load
    this.activeFocusLevel = HomeWorkoutStore.getUserLevel();

    // 0. Coming back from a sign-in link (Google, email confirmation, password reset)?
    //    Let Supabase read the details in the address before the navigation code tidies it.
    const initialHash = (typeof window !== 'undefined' && window.__hwInitialHash) || '';
    if (/access_token=|refresh_token=|error_description=/.test(initialHash)) {
      const client = HomeWorkoutStore.initSupabase();
      if (client) {
        try { await client.auth.getSession(); } catch (e) {}
      }
    }
    window.addEventListener('hw:password-recovery', () => this.showPasswordRecovery());

    // 1. Initialize HTML5 History API & popstate listeners for seamless native back button navigation
    this.initNavigation();

    // 2. Resilient session synchronization & background profile sync
    try {
      await HomeWorkoutStore.syncSession();
      await HomeWorkoutStore.syncFromCloud();
    } catch (e) {}

    // Workouts done on this device before signing in (or while offline) go into the account
    this.syncPendingData();

    // Match the Body Focus filters to the training plan, if there is one
    const plan = HomeWorkoutStore.getPlan();
    if (plan) {
      this.activeFocusLevel = plan.level || this.activeFocusLevel;
      if (plan.location === 'home') this.activeFocusLocation = 'Home';
      if (plan.location === 'gym') this.activeFocusLocation = 'Gym';
    }

    this.renderHeader();
    this.renderTodayCard();
    this.renderWeeklyGoalCard();
    this.renderChallengeCarousel();
    this.renderBodyFocus();
    this.bindEvents();

    // 3. Detect if user opened the page from a password recovery link
    const isRecoveryLink = /type=recovery/.test(initialHash) || HomeWorkoutStore.pendingPasswordRecovery;
    if (isRecoveryLink) this.showPasswordRecovery();

    // A sign-in link that failed (e.g. Google cancelled, or the link expired)
    const errMatch = initialHash.match(/error_description=([^&]+)/);
    if (errMatch) {
      let message = errMatch[1];
      try { message = decodeURIComponent(message.replace(/\+/g, ' ')); } catch (e) {}
      this.openAuthModal('login');
      this.showAuthFeedback(`Sign-in didn't finish: ${message}`, 'error');
    }

    // 4. First visit: ask the 4 plan questions
    // 5. A workout was in progress when the app was closed? Offer to resume it first.
    if (!isRecoveryLink && !errMatch) {
      if (!this.maybeOfferResume()) this.maybeShowOnboarding();
    }

    // 6. Online / offline status & listeners
    // (init already started the upload above, so the first call only updates the pill)
    window.addEventListener('online', () => this.updateOnlineStatus());
    window.addEventListener('offline', () => this.updateOnlineStatus());
    this.updateOnlineStatus({ sync: false });

    // 7. PWA install prompt listeners
    window.addEventListener('beforeinstallprompt', e => {
      e.preventDefault();
      this._deferredInstallPrompt = e;
      if (this.currentTab === 'settings') this.renderSettingsScreen();
    });
    window.addEventListener('appinstalled', () => {
      this._deferredInstallPrompt = null;
      if (this.currentTab === 'settings') this.renderSettingsScreen();
    });

    // 8. Initialize Service Worker for offline app shell and update management
    this.initServiceWorker();
  },

  updateOnlineStatus({ sync = true } = {}) {
    const isOnline = navigator.onLine !== false;
    const pill = document.getElementById('hwOfflinePill');
    if (pill) {
      pill.style.display = isOnline ? 'none' : 'flex';
    }
    if (isOnline && sync) {
      // Back online: upload what was done offline, and save today's pictures for next time
      this.syncPendingData();
      this.renderTodayCard();
    }
  },

  // Download the pictures and animations of the next workout while online, so they
  // show in the gym without signal (the service worker keeps a copy). Once per session.
  prefetchWorkoutMedia(exercises) {
    if (!navigator.onLine || !('serviceWorker' in navigator) || !navigator.serviceWorker.controller) return;
    if (!this._prefetchedMedia) this._prefetchedMedia = new Set();
    (exercises || []).forEach(ex => {
      [ex && ex.thumbnailUrl, ex && ex.gifUrl].forEach(url => {
        if (!url || this._prefetchedMedia.has(url)) return;
        this._prefetchedMedia.add(url);
        fetch(url, { mode: 'cors', credentials: 'omit' }).catch(() => this._prefetchedMedia.delete(url));
      });
    });
  },

  syncPendingData() {
    const user = HomeWorkoutStore.getUser();
    if (user && user.plan && user.plan.goal) {
      HomeWorkoutStore.syncPlanToCloud(user.plan);
    }
    HomeWorkoutStore.moveLocalProgressToAccount().then(count => {
      if (count > 0) {
        this.renderTodayCard();
        if (this.currentTab === 'report') this.renderReportScreen();
      }
    }).catch(() => {});
  },

  initServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    const isLocal = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    if (location.protocol !== 'https:' && !isLocal) return;

    navigator.serviceWorker.register('sw.js').then(reg => {
      const notifyUpdate = worker => {
        if (!worker) return;
        this.showUpdateBanner(worker);
      };

      if (reg.waiting) {
        notifyUpdate(reg.waiting);
      }

      reg.addEventListener('updatefound', () => {
        const newWorker = reg.installing;
        if (!newWorker) return;
        newWorker.addEventListener('statechange', () => {
          if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
            notifyUpdate(newWorker);
          }
        });
      });
    }).catch(err => {
      console.warn('[SW] Registration notice:', err);
    });

    // Reload only when the user tapped "Refresh" on the update banner. A new worker also
    // takes control on a visitor's very first visit (clients.claim), and reloading then
    // would restart the page in the middle of the setup questions.
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!this._reloadOnUpdate || this._reloading) return;
      this._reloading = true;
      window.location.reload();
    });
  },

  showUpdateBanner(worker) {
    this._waitingWorker = worker;
    const banner = document.getElementById('hwUpdateBanner');
    if (banner) {
      banner.style.display = 'flex';
    }
  },

  refreshAppUpdate() {
    this._reloadOnUpdate = true;
    if (this._waitingWorker) {
      this._waitingWorker.postMessage({ type: 'SKIP_WAITING' });
    } else {
      window.location.reload();
    }
  },

  onDatabaseLoaded() {
    this.renderTodayCard();
    this.renderBodyFocus();
    this.renderExplorer();
  },

  bindEvents() {
    // Search input live query on dashboard
    const searchInput = document.getElementById('hwSearchInput');
    let searchDebounce = null;
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        const query = e.target.value;
        this.searchExercises(query);
        if (query.trim().length > 0) {
          clearTimeout(searchDebounce);
          searchDebounce = setTimeout(() => {
            if (typeof TelemetryTracker !== 'undefined' && query.trim().length >= 2) {
              TelemetryTracker.trackSearch(query.trim(), 'dashboard');
            }
          }, 600);
        }
      });
    }

    // Explorer search input
    const explorerSearch = document.getElementById('explorerSearchInput');
    let explorerDebounce = null;
    if (explorerSearch) {
      explorerSearch.addEventListener('input', (e) => {
        this.explorerSearch = e.target.value;
        this.renderExplorer();
        clearTimeout(explorerDebounce);
        explorerDebounce = setTimeout(() => {
          if (typeof TelemetryTracker !== 'undefined' && e.target.value.trim().length >= 2) {
            TelemetryTracker.trackSearch(e.target.value.trim(), 'explorer');
          }
        }, 600);
      });
    }

    // Swap modal search input
    const swapSearch = document.getElementById('swapModalSearchInput');
    let swapDebounce = null;
    if (swapSearch) {
      swapSearch.addEventListener('input', (e) => {
        this.swapModalSearch = e.target.value;
        this.renderSwapOptions();
        clearTimeout(swapDebounce);
        swapDebounce = setTimeout(() => {
          if (typeof TelemetryTracker !== 'undefined' && e.target.value.trim().length >= 2) {
            TelemetryTracker.trackSearch(e.target.value.trim(), 'swap_modal');
          }
        }, 600);
      });
    }

    // Weekly Goal Edit Pencil
    const pencilBtn = document.getElementById('editGoalPencilBtn');
    if (pencilBtn) {
      pencilBtn.addEventListener('click', () => this.openGoalModal());
    }

    // PRO Badge Button
    const proBtn = document.getElementById('headerProBtn');
    if (proBtn) {
      proBtn.addEventListener('click', () => this.openProModal());
    }

    // User Account / Sign In Badge Button
    const userBtn = document.getElementById('headerUserBtn');
    if (userBtn) {
      userBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.openAuthModal();
      });
    }

    // More > Button
    const moreBtn = document.getElementById('challengeMoreBtn');
    if (moreBtn) {
      moreBtn.addEventListener('click', () => this.openDirectory('All'));
    }

    // Directory Back Arrow
    const backBtn = document.getElementById('directoryBackBtn');
    if (backBtn) {
      backBtn.addEventListener('click', () => this.closeDirectory());
    }

    // Bottom Navigation
    const navButtons = document.querySelectorAll('.hw-nav-btn');
    navButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        const tab = btn.getAttribute('data-tab');
        if (tab) this.switchTab(tab);
      });
    });

    // Re-acquire Screen Wake Lock when returning to the tab mid-workout
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        const modal = document.getElementById('workoutRunnerModal');
        if (document.visibilityState === 'visible' && modal && modal.classList.contains('active') && this.activeWorkout && this.activeWorkout.isPlanWorkout) {
          this.requestWakeLock();
          // Rest finished while the phone was locked? Show/beep now instead of never
          if (this.restEndsAt) this.tickRestTimer();
        }
      });

      // Any tap on the workout screen keeps sound allowed (phones switch it off after locking)
      const runner = document.getElementById('workoutRunnerModal');
      if (runner) {
        runner.addEventListener('pointerdown', () => {
          if (this.activeWorkout && this.activeWorkout.isPlanWorkout) this.unlockAudioContext();
        }, { passive: true });
      }
    }
  },

  // The search bar at the top searches the exercise library
  searchExercises(query) {
    const q = (query || '').trim();
    this.explorerSearch = q;
    const expSearch = document.getElementById('explorerSearchInput');
    if (expSearch) expSearch.value = q;
    if (!q && this.currentScreen !== 'directory') return; // cleared on another screen: nothing to do
    if (this.currentScreen === 'directory') {
      this.renderExplorer();
    } else {
      this.openExerciseExplorer();
    }
  },

  renderHeader() {
    const user = HomeWorkoutStore.getUser();
    const token = HomeWorkoutStore.getToken();
    
    const streakEl = document.getElementById('streakFlameNum');
    if (streakEl) streakEl.textContent = user.streakCount || 0;

    const userNameEl = document.getElementById('headerUserName');
    if (userNameEl) {
      if (token && user.username && !user.isGuest) {
        userNameEl.textContent = user.username;
      } else if (user.isGuest && user.username) {
        userNameEl.textContent = `${user.username} (Guest)`;
      } else {
        userNameEl.textContent = 'Sign In';
      }
    }

    const proBtn = document.getElementById('headerProBtn');
    if (proBtn) {
      proBtn.style.display = 'none';
    }
  },

  renderWeeklyGoalCard() {
    const user = HomeWorkoutStore.getUser();

    // Counter: 0/5 (0 in blue)
    const countEl = document.getElementById('wgCountActive');
    const targetEl = document.getElementById('wgTargetTotal');
    if (countEl) countEl.textContent = (typeof user.weeklyCompletedCount === 'number' && !isNaN(user.weeklyCompletedCount)) ? user.weeklyCompletedCount : 0;
    if (targetEl) targetEl.textContent = `/${user.weeklyGoalTarget || 5}`;

    // This week's real dates (Monday to Sunday): filled = trained that day, ring = today
    const dateStrip = document.getElementById('wgDateStrip');
    const dayKey = d => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    const trainedDays = new Set(
      HomeWorkoutStore.getWorkoutLogs()
        .map(l => new Date(l && l.completedAt))
        .filter(d => !isNaN(d.getTime()))
        .map(dayKey)
    );
    const today = new Date();
    const weekStart = HomeWorkoutStore.getWeekStart(today);
    const letters = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
    if (dateStrip) {
      dateStrip.innerHTML = letters.map((letter, i) => {
        const d = new Date(weekStart);
        d.setDate(weekStart.getDate() + i);
        const isToday = dayKey(d) === dayKey(today);
        const trained = trainedDays.has(dayKey(d));
        const isFuture = !isToday && d > today;
        const label = `${d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}${trained ? ', trained' : ''}${isToday ? ' (today)' : ''}`;
        return `
          <div class="date-col ${isToday ? 'active today' : ''} ${trained ? 'completed' : ''} ${isFuture ? 'future' : ''}" title="${label}" aria-label="${label}">
            <span class="date-day">${letter}</span>
            <span class="date-num">${d.getDate()}</span>
          </div>
        `;
      }).join('');
    }

    // Coach message that follows the week's progress
    const quote = document.getElementById('coachQuoteText');
    if (quote) {
      const done = user.weeklyCompletedCount || 0;
      const target = user.weeklyGoalTarget || 5;
      const trainedToday = trainedDays.has(dayKey(today));
      const left = Math.max(0, target - done);
      if (done >= target) {
        quote.textContent = `Weekly goal reached! 🎉 ${done} training days this week. Amazing consistency.`;
      } else if (trainedToday) {
        quote.textContent = `Great work today! 💪 ${left} more day${left === 1 ? '' : 's'} to hit your goal this week.`;
      } else if (done > 0) {
        quote.textContent = `${done} of ${target} days done. Let's keep the streak going today!`;
      } else {
        quote.textContent = 'Your workout awaits you! Time to make the first step!';
      }
    }

    // Coach Avatar
    const avatarBox = document.getElementById('coachAvatarBox');
    if (avatarBox) {
      avatarBox.innerHTML = HomeWorkoutVisuals.getCoachAvatarSvg();
    }
  },

  selectDay(dayNum) {
    const user = HomeWorkoutStore.getUser();
    user.currentDaySelected = dayNum;
    HomeWorkoutStore.saveUser(user);
    this.renderWeeklyGoalCard();
  },

  // ========================================================
  // GOAL-BASED PLAN: 4-QUESTION SETUP
  // ========================================================
  ob: null,

  maybeShowOnboarding() {
    const user = HomeWorkoutStore.getUser();
    if (!HomeWorkoutStore.getPlan() && !user.planSkipped) {
      this.openOnboarding();
    }
  },

  openOnboarding({ editing = false } = {}) {
    const overlay = document.getElementById('onboardingOverlay');
    if (!overlay || typeof TrainingPlan === 'undefined') return;
    const plan = HomeWorkoutStore.getPlan();
    this.ob = {
      step: 1,
      editing,
      answers: {
        goal: plan ? plan.goal : null,
        location: plan ? plan.location : null,
        level: plan ? plan.level : null,
        daysPerWeek: plan ? plan.daysPerWeek : 3,
        minutes: plan ? plan.minutes : 45
      }
    };
    overlay.classList.add('active');
    if (editing) this.pushNavState({ modal: 'onboardingOverlay' }, 'Plan setup', '#plan-setup');
    this.renderOnboarding();
    if (typeof TelemetryTracker !== 'undefined') {
      TelemetryTracker.trackScreen('plan_setup', editing ? 'edit' : 'first_run');
    }
  },

  closeOnboarding(fromPop = false) {
    const overlay = document.getElementById('onboardingOverlay');
    if (overlay) overlay.classList.remove('active');
    if (!fromPop && typeof window !== 'undefined' && window.history && window.history.state && window.history.state.modal === 'onboardingOverlay') {
      window.history.back();
    }
    this.ob = null;
  },

  skipOnboarding() {
    HomeWorkoutStore.skipPlanSetup();
    this.closeOnboarding();
    this.renderTodayCard();
  },

  obChoose(key, value) {
    if (!this.ob) return;
    this.ob.answers[key] = value;
    this.renderOnboarding();
    // Single-choice questions move on by themselves
    if (['goal', 'location', 'level'].includes(key)) {
      const stepAtTap = this.ob.step;
      setTimeout(() => {
        if (this.ob && this.ob.step === stepAtTap && this.ob.step < 4) {
          this.ob.step++;
          this.renderOnboarding();
        }
      }, 200);
    }
  },

  obBack() {
    if (this.ob && this.ob.step > 1 && this.ob.step <= 4) {
      this.ob.step--;
      this.renderOnboarding();
    }
  },

  obFinish() {
    if (!this.ob) return;
    const a = this.ob.answers;
    if (!a.goal || !a.location || !a.level || !a.daysPerWeek || !a.minutes) return;
    HomeWorkoutStore.savePlan(a);

    // Keep the rest of the app in line with the answers
    this.activeFocusLevel = a.level;
    if (a.location !== 'both') this.activeFocusLocation = a.location === 'home' ? 'Home' : 'Gym';

    if (typeof TelemetryTracker !== 'undefined') {
      TelemetryTracker.logEvent('plan_created', 'onboarding', {
        goal: a.goal, location: a.location, level: a.level,
        daysPerWeek: Number(a.daysPerWeek), minutes: Number(a.minutes)
      });
    }
    this.ob.step = 5;
    this.renderOnboarding();
  },

  obDone() {
    this.closeOnboarding();
    this.renderHeader();
    this.renderWeeklyGoalCard();
    this.renderBodyFocus({ forceRefresh: true });
    if (this.currentTab !== 'training') {
      this.switchTab('training');
    } else {
      this.renderTodayCard();
      const scroller = document.querySelector('.hw-main-scroll');
      if (scroller) scroller.scrollTop = 0;
    }
  },

  renderOnboarding() {
    const overlay = document.getElementById('onboardingOverlay');
    if (!overlay || !this.ob) return;
    const P = TrainingPlan;
    const { step, answers, editing } = this.ob;

    const option = (key, opt) => `
      <button class="ob-option ${String(answers[key]) === String(opt.id) ? 'selected' : ''}" onclick="HomeWorkoutApp.obChoose('${key}', '${opt.id}')">
        <span class="ob-option-icon">${opt.icon}</span>
        <span class="ob-option-text"><strong>${opt.label}</strong><small>${opt.subtitle}</small></span>
        <span class="ob-option-check">✓</span>
      </button>`;

    const chip = (key, value, label) => `
      <button class="ob-chip ${Number(answers[key]) === value ? 'selected' : ''}" onclick="HomeWorkoutApp.obChoose('${key}', ${value})">${label}</button>`;

    let body = '';
    if (step === 1) {
      body = `
        <h2 class="ob-title">What's your main goal?</h2>
        <p class="ob-sub">Your workouts will be built around it.</p>
        <div class="ob-options">${Object.values(P.GOALS).map(g => option('goal', g)).join('')}</div>`;
    } else if (step === 2) {
      body = `
        <h2 class="ob-title">Where will you train?</h2>
        <p class="ob-sub">You'll only get exercises for the equipment you have.</p>
        <div class="ob-options">${Object.values(P.LOCATIONS).map(l => option('location', l)).join('')}</div>`;
    } else if (step === 3) {
      body = `
        <h2 class="ob-title">How experienced are you?</h2>
        <p class="ob-sub">This sets how hard your workouts are.</p>
        <div class="ob-options">${Object.values(P.LEVELS).map(l => option('level', l)).join('')}</div>`;
    } else if (step === 4) {
      body = `
        <h2 class="ob-title">How often can you train?</h2>
        <p class="ob-sub">Pick what you can really stick to. You can change it any time.</p>
        <div class="ob-field-label">Days per week</div>
        <div class="ob-chip-row">${P.DAY_OPTIONS.map(n => chip('daysPerWeek', n, n)).join('')}</div>
        <div class="ob-field-label">Time per workout</div>
        <div class="ob-chip-row">${P.MINUTE_OPTIONS.map(m => chip('minutes', m, `${m} min`)).join('')}</div>
        <div class="ob-split-hint">📅 ${P.getSplitName(answers.goal, answers.daysPerWeek)} plan${(() => { const n = P.estimateExerciseCount(answers); return n ? ` · about ${n} exercises per workout` : ''; })()}</div>
        <button class="ob-primary-btn" onclick="HomeWorkoutApp.obFinish()">Create my plan</button>`;
    } else {
      const plan = HomeWorkoutStore.getPlan();
      const goal = P.GOALS[plan.goal];
      const loc = P.LOCATIONS[plan.location];
      body = `
        <div class="ob-done-icon">🎉</div>
        <h2 class="ob-title" style="text-align: center;">Your plan is ready</h2>
        <div class="ob-summary-pills">
          <span>${goal.icon} ${goal.label}</span>
          <span>📅 ${plan.daysPerWeek} days a week</span>
          <span>${loc.icon} ${loc.label}</span>
          <span>⏱️ ${plan.minutes} min</span>
        </div>
        <div class="ob-week">
          <div class="ob-week-title">Your week · ${P.getSplitName(plan.goal, plan.daysPerWeek)}</div>
          ${P.getWeekOverview(plan).map(d => `
            <div class="ob-week-row">
              <span class="ob-day-num">Day ${d.dayNumber}</span>
              <div><strong>${d.name}</strong><small>${d.focus}</small></div>
            </div>`).join('')}
        </div>
        <p class="ob-tip">💡 ${goal.tip}</p>
        <button class="ob-primary-btn" onclick="HomeWorkoutApp.obDone()">Start training</button>`;
    }

    const showHeader = step <= 4;
    overlay.innerHTML = `
      <div class="ob-screen">
        ${showHeader ? `
          <div class="ob-header">
            <button class="ob-back-btn" onclick="HomeWorkoutApp.obBack()" style="visibility: ${step > 1 ? 'visible' : 'hidden'};" aria-label="Back">‹</button>
            <div class="ob-progress" aria-label="Step ${step} of 4"><div class="ob-progress-fill" style="width: ${step * 25}%;"></div></div>
            ${editing
              ? `<button class="ob-skip-btn" onclick="HomeWorkoutApp.closeOnboarding()">Cancel</button>`
              : `<button class="ob-skip-btn" onclick="HomeWorkoutApp.skipOnboarding()">Skip</button>`}
          </div>
          <div class="ob-step-count">Step ${step} of 4</div>` : ''}
        <div class="ob-body">${body}</div>
      </div>`;
  },

  // ========================================================
  // GOAL-BASED PLAN: TODAY'S WORKOUT CARD
  // ========================================================
  renderTodayCard() {
    const el = document.getElementById('todayPlanCard');
    if (!el || typeof TrainingPlan === 'undefined') return;
    const plan = HomeWorkoutStore.getPlan();

    // With a plan, Today shows only the plan + weekly goal (no second set of workouts)
    const bodyFocus = document.getElementById('todayBodyFocus');
    const extraLink = document.getElementById('todayExtraLink');
    if (bodyFocus) bodyFocus.hidden = Boolean(plan);
    if (extraLink) extraLink.hidden = !plan;
    this.renderTodayFoodTip(plan);

    if (!plan) {
      el.innerHTML = `
        <div class="today-card today-empty">
          <img class="today-empty-banner" src="assets/img/plan-banner.svg" alt="" loading="lazy">
          <div class="today-empty-row">
            <span class="today-empty-icon">🎯</span>
            <div>
              <h3 class="today-empty-title">Get your personal plan</h3>
              <p class="today-empty-text">Answer 4 quick questions and every workout is planned for you.</p>
            </div>
          </div>
          <button class="today-start-btn" onclick="HomeWorkoutApp.openOnboarding({ editing: true })">Set up my plan</button>
        </div>`;
      return;
    }

    const session = TrainingPlan.buildSession(plan);
    if (session && !session.loading) this.prefetchWorkoutMedia(session.exercises);
    const doneToday = plan.lastCompletedAt && new Date(plan.lastCompletedAt).toDateString() === new Date().toDateString();
    const thumbFallback = `this.onerror=null;this.src='data:image/svg+xml;utf8,<svg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'44\\' height=\\'44\\'><rect width=\\'44\\' height=\\'44\\' rx=\\'10\\' fill=\\'%23F3F4F6\\'/><text x=\\'50%\\' y=\\'58%\\' text-anchor=\\'middle\\' font-size=\\'18\\'>💪</text></svg>'`;

    const locToggle = plan.location === 'both' ? `
      <div class="today-loc-toggle" role="group" aria-label="Where are you training today?">
        ${['gym', 'home'].map(l => `
          <button class="${session.location === l ? 'active' : ''}" onclick="HomeWorkoutApp.setTodayLocation('${l}')">
            ${TrainingPlan.LOCATIONS[l].icon} ${TrainingPlan.LOCATIONS[l].label}
          </button>`).join('')}
      </div>` : '';

    const list = session.loading
      ? `<div class="today-loading">Loading your exercises…</div>`
      : `<ol class="today-list">
          ${session.exercises.map(ex => `
            <li class="today-ex">
              <img class="today-ex-thumb" src="${ex.thumbnailUrl}" alt="" loading="lazy" onerror="${thumbFallback}">
              <div class="today-ex-info">
                <strong>${ex.name}</strong>
                <span>${ex.planSets} × ${ex.planReps}${ex.planRest ? ` · rest ${ex.planRest}s` : ''}</span>
              </div>
            </li>`).join('')}
        </ol>`;

    el.innerHTML = `
      <div class="today-card">
        ${doneToday ? `<div class="today-done-banner">✓ Today's workout is done. Great work!</div>` : ''}
        ${(!doneToday && session.comeback) ? `
          <div class="today-comeback-banner">
            <strong>👋 Welcome back!</strong> It's been ${session.daysAway} days. Today is a little easier:
            1 set less and about 80% of your last weights. Next workout is back to normal.
          </div>` : ''}
        ${TrainingPlan.isCheckinDue(plan) ? `
          <button type="button" class="today-checkin-banner" onclick="HomeWorkoutApp.openCheckin()">
            <span>📊 <strong>Your month ${TrainingPlan.checkinNumber(plan)} check-in is ready</strong><br>See how you did and what to change.</span>
            <span class="today-checkin-arrow">›</span>
          </button>` : ''}
        <div class="today-top-row">
          <span class="today-kicker">${doneToday ? 'Next up' : 'Today'} · Week ${session.week} · Day ${session.dayNumber} of ${session.totalDays}</span>
          <button class="today-edit-btn" onclick="HomeWorkoutApp.openOnboarding({ editing: true })">Edit plan</button>
        </div>
        <h2 class="today-title">${session.name}</h2>
        <p class="today-sub">${session.focus} · ~${session.estMinutes} min · ${session.exercises.length} exercises</p>
        <span class="today-goal-pill">${session.goalIcon} ${session.goalLabel}</span>
        ${locToggle}
        ${list}
        <button class="today-start-btn ${doneToday ? 'secondary' : ''}" ${session.loading ? 'disabled' : ''} onclick="HomeWorkoutApp.startTodayWorkout()">
          ▶ ${doneToday ? 'Start next workout' : 'Start workout'}
        </button>
        ${(!HomeWorkoutStore.isSignedIn() && HomeWorkoutStore.getWorkoutLogs().length > 0) ? `
          <button class="today-save-row" onclick="HomeWorkoutApp.openSavePrompt()">
            <span>⚠️ Saved on this phone only</span>
            <strong>Save my progress ›</strong>
          </button>` : ''}
      </div>`;
  },

  setTodayLocation(location) {
    HomeWorkoutStore.setPlanTodayLocation(location);
    this.renderTodayCard();
  },

  // ─── FOOD TIPS (part of the "trainer in your pocket") ────────────────────────
  renderTodayFoodTip(plan) {
    const box = document.getElementById('todayFoodTip');
    if (!box) return;
    if (!plan || typeof TrainingPlan === 'undefined' || !TrainingPlan.FOOD) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    const goal = TrainingPlan.GOALS[plan.goal] || TrainingPlan.GOALS.stay_fit;
    box.hidden = false;
    box.innerHTML = `
      <div class="food-tip-card">
        <div class="food-tip-head">
          <span class="food-tip-kicker">🍽️ Food tip · ${this.escapeHtml(goal.label)}</span>
        </div>
        <p class="food-tip-text">${this.escapeHtml(TrainingPlan.getFoodTipOfDay(plan.goal))}</p>
        <button type="button" class="food-tip-link" onclick="HomeWorkoutApp.openFoodGuide()">See my food guide ›</button>
      </div>`;
  },

  openFoodGuide() {
    const plan = HomeWorkoutStore.getPlan();
    const goalId = plan ? plan.goal : 'stay_fit';
    const goal = TrainingPlan.GOALS[goalId] || TrainingPlan.GOALS.stay_fit;
    const guide = TrainingPlan.getFoodGuide(goalId);
    const weights = HomeWorkoutStore.getBodyWeights();
    const latest = weights.length ? Number(weights[weights.length - 1].kg) : null;
    const protein = TrainingPlan.getProteinTarget(goalId, latest);
    const proteinHtml = protein
      ? `<strong>About ${protein} g of protein a day</strong> (for ${latest} kg), spread over your meals.`
      : `About ${guide.proteinPerKg} g of protein per kg of body weight a day. <button type="button" class="food-inline-link" onclick="HomeWorkoutApp.closeFoodGuide(); HomeWorkoutApp.switchTab('report'); setTimeout(() => HomeWorkoutApp.openBodyWeightModal && HomeWorkoutApp.openBodyWeightModal(), 300);">Log your weight</button> to see your own number.`;

    document.getElementById('foodGuideSheet')?.remove();
    const sheet = document.createElement('div');
    sheet.id = 'foodGuideSheet';
    sheet.className = 'warmup-overlay';
    sheet.innerHTML = `
      <div class="warmup-box" role="dialog" aria-modal="true" aria-labelledby="foodGuideTitle">
        <div class="warmup-kicker">${goal.icon} ${this.escapeHtml(goal.label)}</div>
        <h3 class="warmup-title" id="foodGuideTitle">🍽️ My food guide</h3>

        <div class="food-section">
          <div class="trainer-tips-title">🥗 Your plate</div>
          <p>${this.escapeHtml(guide.plate)}</p>
        </div>
        <div class="food-section">
          <div class="trainer-tips-title">🥚 Protein</div>
          <p>${proteinHtml}</p>
          <p class="food-small">${this.escapeHtml(TrainingPlan.PROTEIN_EXAMPLES)}</p>
        </div>
        <div class="food-section">
          <div class="trainer-tips-title">💧 Water</div>
          <p>About 2–3 litres a day, more on training days.</p>
        </div>
        <div class="food-section">
          <div class="trainer-tips-title">🏋️ After your workout</div>
          <p>${this.escapeHtml(guide.afterWorkout)}</p>
        </div>
        <div class="food-section">
          <div class="trainer-tips-title">✅ Tips</div>
          ${guide.tips.map(t => `<div class="trainer-tip"><span>✓</span><span>${this.escapeHtml(t)}</span></div>`).join('')}
        </div>
        <p class="food-small">These are general tips, not medical advice. If you have a health condition, ask a doctor or dietitian.</p>
        <button type="button" class="warmup-start-btn" onclick="HomeWorkoutApp.closeFoodGuide()">Got it</button>
      </div>`;
    sheet.addEventListener('click', e => { if (e.target === sheet) sheet.remove(); });
    document.body.appendChild(sheet);
  },

  closeFoodGuide() {
    document.getElementById('foodGuideSheet')?.remove();
  },

  // ─── MONTHLY CHECK-IN (trainer review every 4 weeks) ─────────────────────────
  openCheckin(n = null) {
    const plan = HomeWorkoutStore.getPlan();
    if (!plan || typeof TrainingPlan === 'undefined') return;
    const number = n || TrainingPlan.checkinNumber(plan);
    if (!number) return;
    const c = TrainingPlan.buildCheckin(plan, number, HomeWorkoutStore.getWorkoutLogs(), HomeWorkoutStore.getBodyWeights());
    const fmt = d => d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    const esc = t => this.escapeHtml(String(t));

    const gainsHtml = c.gains.length
      ? c.gains.map(g => `<div class="checkin-gain"><span>${esc(g.name)}</span><strong>${esc(g.text)}</strong></div>`).join('')
      : `<p class="food-small">No weight or rep increases this month yet.</p>`;
    const bodyHtml = c.body
      ? `<p><strong>${c.body.from} → ${c.body.to} kg</strong> (${c.body.diff > 0 ? '+' : ''}${c.body.diff} kg)</p>`
      : `<p class="food-small">Not enough weigh-ins yet.</p>`;

    document.getElementById('checkinSheet')?.remove();
    const sheet = document.createElement('div');
    sheet.id = 'checkinSheet';
    sheet.className = 'warmup-overlay';
    sheet.innerHTML = `
      <div class="warmup-box" role="dialog" aria-modal="true" aria-labelledby="checkinTitle">
        <div class="warmup-kicker">${fmt(c.fromDate)} – ${fmt(c.toDate)}</div>
        <h3 class="warmup-title" id="checkinTitle">📊 Month ${c.number} check-in</h3>

        <div class="checkin-stats">
          <div class="checkin-stat"><strong>${c.done}/${c.planned}</strong><span>workouts</span></div>
          <div class="checkin-stat"><strong>${c.percent}%</strong><span>of plan</span></div>
          <div class="checkin-stat"><strong>${c.minutes}</strong><span>minutes</span></div>
        </div>
        <div class="checkin-bar"><div style="width:${c.percent}%"></div></div>

        <div class="food-section">
          <div class="trainer-tips-title">💪 Stronger</div>
          ${gainsHtml}
        </div>
        <div class="food-section">
          <div class="trainer-tips-title">⚖️ Body weight</div>
          ${bodyHtml}
        </div>
        <div class="food-section">
          <div class="trainer-tips-title">📣 Trainer says</div>
          ${c.advice.map(t => `<div class="trainer-tip"><span>✓</span><span>${esc(t)}</span></div>`).join('')}
        </div>
        <button type="button" class="warmup-start-btn" onclick="HomeWorkoutApp.closeCheckin()">Let's go</button>
        <button type="button" class="warmup-skip-btn" onclick="HomeWorkoutApp.closeCheckin(); HomeWorkoutApp.openOnboarding({ editing: true })">Edit plan</button>
      </div>`;
    sheet.addEventListener('click', e => { if (e.target === sheet) this.closeCheckin(); });
    document.body.appendChild(sheet);

    // Mark this check-in as seen, so the Today banner goes away
    const user = HomeWorkoutStore.getUser();
    if (user && user.plan && (Number(user.plan.checkinsSeen) || 0) < number) {
      user.plan.checkinsSeen = number;
      user.plan.updatedAt = new Date().toISOString();
      HomeWorkoutStore.saveUser(user);
      HomeWorkoutStore.syncPlanToCloud(user.plan);
    }
  },

  closeCheckin() {
    document.getElementById('checkinSheet')?.remove();
    this.renderTodayCard();
  },

  startTodayWorkout() {
    const plan = HomeWorkoutStore.getPlan();
    if (!plan) return;
    const session = TrainingPlan.buildSession(plan);
    if (!session || session.loading || session.exercises.length === 0) {
      alert('Your exercises are still loading. Please try again in a moment.');
      return;
    }
    // Like a trainer: warm up first (5 min), then the workout starts
    this.openWarmupSheet(session);
  },

  /** Warm-up screen shown before a plan workout. Tap moves to tick them; Start or Skip. */
  openWarmupSheet(session) {
    this._pendingSession = session;
    const first = session.exercises[0];
    const warmup = TrainingPlan.getWarmup(session.templateKey, session.location,
      first && first.planSlot !== 'cardio' ? first : null);
    this._warmupSteps = warmup.steps;

    document.getElementById('warmupSheet')?.remove();
    const sheet = document.createElement('div');
    sheet.id = 'warmupSheet';
    sheet.className = 'warmup-overlay';
    sheet.innerHTML = `
      <div class="warmup-box" role="dialog" aria-modal="true" aria-labelledby="warmupTitle">
        <div class="warmup-kicker">Before you start · about ${warmup.minutes} min</div>
        <h3 class="warmup-title" id="warmupTitle">🔥 Warm-up</h3>
        <p class="warmup-why">A good warm-up protects your joints and helps you lift more. Tap a picture to see how. Tap each move when done.</p>
        <div class="warmup-steps">
          ${warmup.steps.map((step, i) => `
            <div class="warmup-step-row">
              <button type="button" class="warmup-pic" aria-label="Show how: ${this.escapeHtml(step.text)}" onclick="HomeWorkoutApp.openWarmupMove(${i})">
                ${step.picture
                  ? `<img src="${this.escapeHtml(step.picture)}" alt="" loading="lazy" onerror="this.remove()">`
                  : ''}
                <span class="warmup-pic-icon">▶</span>
              </button>
              <button type="button" class="warmup-step" data-index="${i}" aria-pressed="false" onclick="HomeWorkoutApp.toggleWarmupStep(this)">
                <span class="warmup-check">${i + 1}</span>
                <span class="warmup-step-text">${this.escapeHtml(step.text)}</span>
              </button>
            </div>`).join('')}
        </div>
        <button type="button" class="warmup-start-btn" onclick="HomeWorkoutApp.finishWarmup()">I'm warmed up · Start workout</button>
        <button type="button" class="warmup-skip-btn" onclick="HomeWorkoutApp.finishWarmup()">Skip warm-up</button>
      </div>`;
    document.body.appendChild(sheet);
  },

  toggleWarmupStep(btn) {
    const done = btn.classList.toggle('done');
    btn.setAttribute('aria-pressed', String(done));
    const check = btn.querySelector('.warmup-check');
    if (check) check.textContent = done ? '✓' : String((Number(btn.dataset.index) || 0) + 1);
  },

  /** Big picture + how-to for one warm-up move. "Done" ticks the move. */
  openWarmupMove(index) {
    const step = (this._warmupSteps || [])[index];
    if (!step) return;
    document.getElementById('warmupMoveSheet')?.remove();
    const sheet = document.createElement('div');
    sheet.id = 'warmupMoveSheet';
    sheet.className = 'warmup-overlay warmup-move-overlay';
    sheet.innerHTML = `
      <div class="warmup-box" role="dialog" aria-modal="true" aria-labelledby="warmupMoveTitle">
        <div class="warmup-kicker">Warm-up · move ${index + 1}</div>
        <h3 class="warmup-title" id="warmupMoveTitle">${this.escapeHtml(step.text)}</h3>
        ${step.picture
          ? `<div class="warmup-move-pic"><img src="${this.escapeHtml(step.picture)}" alt="${this.escapeHtml(step.text)}" onerror="this.parentElement.remove()"></div>`
          : ''}
        <div class="food-section">
          <div class="trainer-tips-title">📣 How to do it</div>
          ${(step.how || []).map(t => `<div class="trainer-tip"><span>✓</span><span>${this.escapeHtml(t)}</span></div>`).join('')}
        </div>
        <button type="button" class="warmup-start-btn" onclick="HomeWorkoutApp.closeWarmupMove(${index}, true)">Done ✓</button>
        <button type="button" class="warmup-skip-btn" onclick="HomeWorkoutApp.closeWarmupMove(${index}, false)">Back</button>
      </div>`;
    sheet.addEventListener('click', e => { if (e.target === sheet) this.closeWarmupMove(index, false); });
    document.body.appendChild(sheet);
  },

  closeWarmupMove(index, markDone) {
    document.getElementById('warmupMoveSheet')?.remove();
    if (!markDone) return;
    const btn = document.querySelector(`#warmupSheet .warmup-step[data-index="${index}"]`);
    if (btn && !btn.classList.contains('done')) this.toggleWarmupStep(btn);
  },

  finishWarmup() {
    document.getElementById('warmupSheet')?.remove();
    const session = this._pendingSession;
    this._pendingSession = null;
    if (session) this.beginPlanWorkout(session);
  },

  beginPlanWorkout(session) {
    this.activeWorkout = {
      id: `plan-w${session.week}-d${session.dayNumber}`,
      title: `Week ${session.week} · Day ${session.dayNumber}: ${session.name}`,
      isPlanWorkout: true,
      planSessionIndex: session.sessionIndex,
      dayNumber: session.dayNumber,
      currentDay: session.dayNumber,
      focus: session.focus,
      tip: session.comeback
        ? `Welcome back! Easier day today: go light and focus on good form. ${session.tip}`
        : session.tip,
      location: session.location,
      exercises: session.exercises.map(ex => {
        const copy = { ...ex };
        this.initExerciseLoggedSets(copy, session.location);
        return copy;
      })
    };
    this.activeExerciseIndex = 0;
    this.isPaused = false;
    this.timerSeconds = 0;
    this.workoutStartedAt = Date.now();
    this.stopRestTimer();
    this.requestWakeLock();

    const modal = document.getElementById('workoutRunnerModal');
    if (!modal) return;
    modal.classList.add('active');
    this.pushNavState({ modal: 'workoutRunnerModal' }, 'Workout Runner', '#runner');
    this.loadCurrentExercise();

    if (typeof TelemetryTracker !== 'undefined') {
      TelemetryTracker.trackWorkoutStart(this.activeWorkout.id, this.activeWorkout.title, session.focus, session.exercises.length);
    }
  },

  renderChallengeCarousel() {
    const carousel = document.getElementById('challengeCarousel');
    if (!carousel) return;

    const challenges = HomeWorkoutStore.getChallenges('All');

    carousel.innerHTML = challenges.map(ch => {
      let athleteSvg = '';
      if (ch.athleteVisual === 'athlete_shred') athleteSvg = HomeWorkoutVisuals.getAthleteShredSvg();
      else if (ch.athleteVisual === 'athlete_kegel') athleteSvg = HomeWorkoutVisuals.getAthleteKegelSvg();
      else if (ch.athleteVisual === 'athlete_dumbbell') athleteSvg = HomeWorkoutVisuals.getAthleteDumbbellSvg();
      else if (ch.athleteVisual === 'athlete_fullbody') athleteSvg = HomeWorkoutVisuals.getAthleteFullBodySvg();

      // Card 1 has 2x2 metric matrix
      let contentBlock = '';
      if (ch.metrics) {
        contentBlock = `
          <div class="metric-matrix-grid">
            <div class="metric-cell">
              <div class="metric-icon-box">📅</div>
              <div class="metric-text-wrap">
                <span class="metric-main-val">${ch.metrics.dailyTime}</span>
                <span class="metric-sub-lbl">Daily Time</span>
              </div>
            </div>
            <div class="metric-cell">
              <div class="metric-icon-box">📊</div>
              <div class="metric-text-wrap">
                <span class="metric-main-val">${ch.metrics.level}</span>
                <span class="metric-sub-lbl">Level</span>
              </div>
            </div>
            <div class="metric-cell">
              <div class="metric-icon-box">🎯</div>
              <div class="metric-text-wrap">
                <span class="metric-main-val">${ch.metrics.targetArea}</span>
                <span class="metric-sub-lbl">Target area</span>
              </div>
            </div>
            <div class="metric-cell">
              <div class="metric-icon-box">☑️</div>
              <div class="metric-text-wrap">
                <span class="metric-main-val">${ch.metrics.equipment}</span>
                <span class="metric-sub-lbl">Equipment</span>
              </div>
            </div>
          </div>
        `;
      } else {
        contentBlock = `
          <p class="card-description-text">${ch.description}</p>
        `;
      }

      return `
        <div class="challenge-card" style="background: ${ch.bgGradient};">
          ${ch.badgeText ? `<span class="peach-customized-pill">${ch.badgeText}</span>` : ''}
          ${ch.subtitle ? `<span class="card-top-subtitle">${ch.subtitle}</span>` : ''}

          <div class="card-title-row">
            <h3 class="card-big-title">${ch.title}</h3>
            <span class="card-title-chevron">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="9 18 15 12 9 6"></polyline>
              </svg>
            </span>
          </div>

          ${contentBlock}

          <div class="card-athlete-visual">
            ${athleteSvg}
          </div>

          <button class="start-day-pill-btn" onclick="HomeWorkoutApp.startWorkoutSession('${ch.id}', ${HomeWorkoutStore.getChallengeDay(ch)})">
            START DAY ${HomeWorkoutStore.getChallengeDay(ch)}
            <span class="start-arrow-circle">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="9 18 15 12 9 6"></polyline>
              </svg>
            </span>
          </button>
        </div>
      `;
    }).join('');
  },

  renderBodyFocus(options = {}) {
    const { forceRefresh = false, shuffle = false } = options;
    const segRow = document.getElementById('bodyFocusLocationSegment');
    const lvlRow = document.getElementById('bodyFocusLevelRow');
    const chipsRow = document.getElementById('categoryChipsRow');
    const workoutsList = document.getElementById('focusWorkoutsList');
    if (!workoutsList) return;

    // Update location segment active state
    if (segRow) {
      segRow.querySelectorAll('.seg-btn').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-loc') === this.activeFocusLocation);
      });
    }

    // Update level pills active state
    if (lvlRow) {
      lvlRow.querySelectorAll('.exp-level-pill').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-lvl') === (this.activeFocusLevel || 'Intermediate'));
      });
    }

    // Update muscle category chips
    if (chipsRow) {
      chipsRow.innerHTML = HomeWorkoutStore.initialState.bodyFocusCategories.map(cat => `
        <button class="focus-chip-btn ${this.activeBodyFocus === cat.id ? 'active' : ''}" onclick="HomeWorkoutApp.switchBodyFocus('${cat.id}')">
          ${cat.name}
        </button>
      `).join('');
    }

    // Preserve existing routine unless filters changed, forceRefresh was requested, or shuffle was clicked
    const routineMatchesFilter = this.currentDailyRoutine &&
      this.currentDailyRoutine.muscle === this.activeBodyFocus &&
      this.currentDailyRoutine.location === this.activeFocusLocation &&
      this.currentDailyRoutine.level === this.activeFocusLevel &&
      Array.isArray(this.currentDailyRoutine.exercises) &&
      this.currentDailyRoutine.exercises.length > 0;

    if (!routineMatchesFilter || forceRefresh || shuffle) {
      this.currentDailyRoutine = HomeWorkoutStore.getRecommendedDailyRoutine({
        muscle: this.activeBodyFocus,
        location: this.activeFocusLocation,
        level: this.activeFocusLevel,
        forceShuffle: shuffle,
        count: 5
      });
    }

    const routineData = this.currentDailyRoutine || {};
    const exercises = routineData.exercises || [];
    
    if (!exercises || exercises.length === 0) {
      workoutsList.innerHTML = `
        <div style="text-align: center; padding: 28px 16px; color: var(--text-muted); background: var(--surface-card); border-radius: 16px;">
          <p style="font-weight: 700; margin-bottom: 6px;">No exercises found for this filter</p>
          <button class="fw-start-btn" style="background: var(--brand-blue); color: #FFF;" onclick="HomeWorkoutApp.switchFocusLocation('All'); HomeWorkoutApp.switchFocusLevel('All');">Show All Exercises</button>
        </div>
      `;
      return;
    }

    const muscleName = this.activeBodyFocus.toUpperCase();
    const isRotated = routineData.isRotated;

    // Sleek, minimal routine card
    const bannerHtml = `
      <div class="routine-card">
        <div class="routine-card-header">
          <div class="routine-card-info">
            <span class="routine-pill-badge ${isRotated ? 'fresh' : ''}">
              ${isRotated ? '✨ Fresh Routine (Unrepeated)' : '🎯 Today\'s Routine'}
            </span>
            <h3 class="routine-card-title">${muscleName} (${exercises.length} Exercises)</h3>
          </div>
          <button class="routine-shuffle-btn" onclick="HomeWorkoutApp.shuffleRoutine()" title="Shuffle 5 different exercises">
            🔀 Shuffle
          </button>
        </div>
        <button class="routine-card-start-btn" onclick="HomeWorkoutApp.startFullDailyRoutine()">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
            <path d="M8 5v14l11-7z"/>
          </svg>
          <span>START DAY 1 (${exercises.length} EXERCISES)</span>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="9 18 15 12 9 6"></polyline>
          </svg>
        </button>
      </div>
    `;

    // Roomy, beautiful exercise items with numbered badge, wide title, and clean actions
    const cardsHtml = exercises.map((ex, idx) => `
      <div class="focus-workout-card" onclick="HomeWorkoutApp.startSingleExerciseRunner('${ex.id}')">
        <div class="fw-left-wrap">
          <div class="fw-thumb-box">
            <img class="fw-thumb-img" src="${ex.thumbnailUrl}" alt="${ex.name}" loading="lazy" onerror="this.src='data:image/svg+xml;utf8,<svg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'56\\' height=\\'56\\' viewBox=\\'0 0 56 56\\'><rect width=\\'56\\' height=\\'56\\' rx=\\'12\\' fill=\\'%23F3F4F6\\'/><text x=\\'50%\\' y=\\'55%\\' dominant-baseline=\\'middle\\' text-anchor=\\'middle\\' font-size=\\'22\\'>💪</text></svg>'">
            <span class="fw-num-badge">${idx + 1}</span>
          </div>
          <div class="fw-info-wrap">
            <h4 class="fw-title">${ex.name}</h4>
            <div class="fw-details-row">
              <span class="fw-reps-tag">${ex.reps || '12-15 reps'}</span>
              <span class="fw-meta-dot">•</span>
              <span class="fw-detail-target">🎯 ${ex.target || ex.muscle}</span>
            </div>
          </div>
        </div>
        <div class="fw-card-actions">
          <button class="fw-swap-btn" onclick="event.stopPropagation(); HomeWorkoutApp.openSwapModal(${idx})" title="Swap this exercise">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/>
            </svg>
            <span>Swap</span>
          </button>
          <button class="fw-circle-play-btn" onclick="event.stopPropagation(); HomeWorkoutApp.startSingleExerciseRunner('${ex.id}')" title="Play exercise">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5v14l11-7z"/>
            </svg>
          </button>
        </div>
      </div>
    `).join('');

    workoutsList.innerHTML = bannerHtml + cardsHtml;
  },

  switchFocusLocation(loc) {
    this.activeFocusLocation = loc;
    this.renderBodyFocus({ forceRefresh: true });
  },

  switchFocusLevel(lvl) {
    this.activeFocusLevel = lvl;
    this.renderBodyFocus({ forceRefresh: true });
  },

  switchBodyFocus(catId) {
    this.activeBodyFocus = catId;
    this.renderBodyFocus({ forceRefresh: true });
  },

  shuffleRoutine() {
    this.renderBodyFocus({ shuffle: true });
  },

  // ========================================================
  // SINGLE EXERCISE SWAP & REPLACEMENT SYSTEM
  // ========================================================
  openSwapModal(index) {
    if (!this.currentDailyRoutine || !this.currentDailyRoutine.exercises || !this.currentDailyRoutine.exercises[index]) {
      return;
    }
    this.swapTargetIndex = index;
    this.swapModalSearch = '';

    const currentEx = this.currentDailyRoutine.exercises[index];
    const modal = document.getElementById('swapExerciseModalBackdrop');
    const titleEl = document.getElementById('swapModalTitle');
    const thumbEl = document.getElementById('swapCurrentThumb');
    const nameEl = document.getElementById('swapCurrentName');
    const searchInput = document.getElementById('swapModalSearchInput');

    if (titleEl) titleEl.textContent = `Replace Exercise #${index + 1}`;
    if (nameEl) nameEl.textContent = currentEx.name;
    if (thumbEl) {
      thumbEl.src = currentEx.thumbnailUrl || '';
      thumbEl.alt = currentEx.name;
      thumbEl.onerror = () => {
        thumbEl.src = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 44 44"><rect width="44" height="44" rx="10" fill="%23F3F4F6"/><text x="50%" y="55%" dominant-baseline="middle" text-anchor="middle" font-size="18">💪</text></svg>';
      };
    }
    if (searchInput) searchInput.value = '';

    this.openModal('swapExerciseModalBackdrop', 'swap');
    if (typeof TelemetryTracker !== 'undefined' && currentEx) {
      TelemetryTracker.trackScreen('swap_exercise_modal', currentEx.name);
    }
    this.renderSwapOptions();
  },

  closeSwapModal(fromPop = false) {
    this.swapTargetIndex = null;
    this.closeModal('swapExerciseModalBackdrop', fromPop);
  },

  getAvailableSwapCandidates() {
    if (typeof ExerciseDataset === 'undefined' || !ExerciseDataset.queryExercises) {
      return [];
    }

    const currentRoutineIds = (this.currentDailyRoutine && this.currentDailyRoutine.exercises)
      ? this.currentDailyRoutine.exercises.map(e => String(e.id))
      : [];

    // Query exercises matching current muscle and location
    let candidates = ExerciseDataset.queryExercises({
      muscle: this.activeBodyFocus,
      location: this.activeFocusLocation,
      level: this.activeFocusLevel !== 'All' ? this.activeFocusLevel : 'All',
      search: this.swapModalSearch,
      limit: 150
    });

    // If query has few results and level was specified, broaden level
    if (candidates.length < 8 && this.activeFocusLevel !== 'All' && !this.swapModalSearch) {
      candidates = ExerciseDataset.queryExercises({
        muscle: this.activeBodyFocus,
        location: this.activeFocusLocation,
        search: this.swapModalSearch,
        limit: 150
      });
    }

    // Exclude exercises already present in current routine
    return candidates.filter(ex => !currentRoutineIds.includes(String(ex.id)));
  },

  renderSwapOptions() {
    const listContainer = document.getElementById('swapOptionsList');
    if (!listContainer) return;

    const currentEx = (this.currentDailyRoutine && this.currentDailyRoutine.exercises)
      ? this.currentDailyRoutine.exercises[this.swapTargetIndex]
      : null;

    let swapResult = null;
    let patObj = null;
    if (currentEx && typeof ExerciseDataset !== 'undefined') {
      const patternId = currentEx.movement_pattern || ExerciseDataset.inferPattern(currentEx);
      patObj = ExerciseDataset.getPattern(patternId);
      if (ExerciseDataset.resolveSwap) {
        swapResult = ExerciseDataset.resolveSwap({
          currentExercise: currentEx,
          targetLocation: this.activeFocusLocation,
          preserveVolume: true
        });
      }
    }

    const candidates = this.getAvailableSwapCandidates();

    if (candidates.length === 0) {
      listContainer.innerHTML = `
        <div style="text-align: center; padding: 24px 10px; color: var(--text-muted); font-size: 0.82rem;">
          <p style="font-weight: 700; margin-bottom: 4px;">No alternative exercises found</p>
          <p style="font-size: 0.74rem;">Try searching for a different keyword or broaden filters.</p>
        </div>
      `;
      return;
    }

    const bannerHtml = swapResult ? `
      <div style="background: rgba(0, 82, 255, 0.08); border: 1px solid rgba(0, 82, 255, 0.2); border-radius: 8px; padding: 10px 12px; margin-bottom: 12px;">
        <div style="font-size: 0.72rem; font-weight: 800; color: var(--brand-blue); text-transform: uppercase;">
          ${patObj ? patObj.icon : '⚡'} Movement Pattern: ${patObj ? patObj.name : 'Target Pattern'}
        </div>
        <div style="font-size: 0.74rem; color: #4B5563; margin-top: 2px;">
          💡 ${swapResult.volumeRecommendation}
        </div>
      </div>
    ` : '';

    listContainer.innerHTML = bannerHtml + candidates.map(cand => {
      const patternId = cand.movement_pattern || (typeof ExerciseDataset !== 'undefined' ? ExerciseDataset.inferPattern(cand) : null);
      const candPat = (patternId && typeof ExerciseDataset !== 'undefined' && ExerciseDataset.getPattern) ? ExerciseDataset.getPattern(patternId) : null;
      const patBadge = candPat ? `<span style="background: rgba(0, 82, 255, 0.08); color: var(--brand-blue); font-size: 0.65rem; font-weight: 800; padding: 2px 6px; border-radius: 4px;">${candPat.icon} ${candPat.name}</span>` : '';
      const proBadge = ''; // Hidden while all exercises are free

      return `
        <div class="swap-option-card" onclick="HomeWorkoutApp.selectReplacementExercise('${cand.id}')">
          <div class="swap-option-left">
            <img class="swap-option-thumb" src="${cand.thumbnailUrl}" alt="${cand.name}" loading="lazy" onerror="this.src='data:image/svg+xml;utf8,<svg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'44\\' height=\\'44\\' viewBox=\\'0 0 44 44\\'><rect width=\\'44\\' height=\\'44\\' rx=\\'10\\' fill=\\'%23F3F4F6\\'/><text x=\\'50%\\' y=\\'55%\\' dominant-baseline=\\'middle\\' text-anchor=\\'middle\\' font-size=\\'18\\'>💪</text></svg>'">
            <div class="swap-option-info">
              <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                <div class="swap-option-title">${cand.name}</div>
                ${proBadge}
              </div>
              <div class="swap-option-meta" style="margin-top: 3px;">
                ${patBadge}
                <span>🎯 ${cand.target || cand.muscle}</span>
                ${cand.equipment ? ` • <span>${cand.equipment}</span>` : ''}
              </div>
            </div>
          </div>
          <button class="swap-select-btn" onclick="event.stopPropagation(); HomeWorkoutApp.selectReplacementExercise('${cand.id}')">
            <span>Choose</span>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="9 18 15 12 9 6"></polyline>
            </svg>
          </button>
        </div>
      `;
    }).join('');
  },

  findExerciseObject(id) {
    if (typeof ExerciseDataset !== 'undefined') {
      if (ExerciseDataset.allExercises && ExerciseDataset.allExercises.length > 0) {
        const found = ExerciseDataset.allExercises.find(x => String(x.id) === String(id));
        if (found) return found;
      }
      if (ExerciseDataset.bodyFocus) {
        for (const list of Object.values(ExerciseDataset.bodyFocus)) {
          const found = list.find(x => String(x.id) === String(id));
          if (found) return found;
        }
      }
      if (ExerciseDataset.challenges) {
        for (const list of Object.values(ExerciseDataset.challenges)) {
          const found = list.find(x => String(x.id) === String(id));
          if (found) return found;
        }
      }
    }
    return null;
  },

  selectReplacementExercise(exerciseId) {
    if (this.swapTargetIndex === null || !this.currentDailyRoutine || !this.currentDailyRoutine.exercises) {
      return;
    }

    const replacement = this.findExerciseObject(exerciseId);
    if (!replacement) {
      alert('Could not load exercise details.');
      return;
    }

    const oldEx = this.currentDailyRoutine.exercises[this.swapTargetIndex];

    // Replace in current daily routine
    this.currentDailyRoutine.exercises[this.swapTargetIndex] = replacement;
    this.closeSwapModal();
    this.renderBodyFocus();

    if (typeof TelemetryTracker !== 'undefined' && oldEx) {
      TelemetryTracker.trackExerciseSwap(
        oldEx.id,
        oldEx.name,
        replacement.id,
        replacement.name,
        this.activeBodyFocus
      );
    }
  },

  quickRandomSwapCurrent() {
    if (this.swapTargetIndex === null || !this.currentDailyRoutine || !this.currentDailyRoutine.exercises) {
      return;
    }

    const candidates = this.getAvailableSwapCandidates();
    if (candidates.length === 0) {
      alert('No alternate exercises available to swap.');
      return;
    }

    const randomIndex = Math.floor(Math.random() * candidates.length);
    const chosen = candidates[randomIndex];
    this.selectReplacementExercise(chosen.id);
  },

  startFullDailyRoutine() {
    if (!this.currentDailyRoutine || !this.currentDailyRoutine.exercises || this.currentDailyRoutine.exercises.length === 0) {
      alert('No exercises available in routine.');
      return;
    }

    const muscleName = this.activeBodyFocus.toUpperCase();
    this.activeWorkout = {
      id: `daily-${this.activeBodyFocus}`,
      muscle: this.activeBodyFocus,
      title: `${muscleName} DAILY ROUTINE (${this.activeFocusLevel.toUpperCase()})`,
      currentDay: 1,
      isDailyMuscleRoutine: true,
      exercises: this.currentDailyRoutine.exercises
    };
    this.activeExerciseIndex = 0;
    this.isPaused = false;

    const modal = document.getElementById('workoutRunnerModal');
    if (modal) modal.classList.add('active');
    this.loadCurrentExercise();

    if (typeof TelemetryTracker !== 'undefined' && this.activeWorkout) {
      TelemetryTracker.trackWorkoutStart(
        this.activeWorkout.id,
        this.activeWorkout.title,
        this.activeWorkout.muscle,
        this.activeWorkout.exercises ? this.activeWorkout.exercises.length : 5
      );
    }
  },

  // ========================================================
  // SCREEN NAVIGATION: CHALLENGE & EXERCISE LIBRARY DIRECTORY
  // ========================================================
  switchDirectoryMode(mode) {
    // The old multi-day "Challenges" list was replaced by the goal-based plan:
    // this screen is now always the exercise library.
    mode = 'library';
    this.directoryMode = mode;
    const tabCh = document.getElementById('tabChallengesBtn');
    const tabLib = document.getElementById('tabLibraryBtn');
    const chContainer = document.getElementById('challengesModeContainer');
    const libContainer = document.getElementById('libraryModeContainer');
    const titleEl = document.getElementById('directoryScreenTitle');

    if (tabCh) tabCh.classList.toggle('active', mode === 'challenges');
    if (tabLib) tabLib.classList.toggle('active', mode === 'library');

    if (mode === 'challenges') {
      if (chContainer) chContainer.style.display = 'block';
      if (libContainer) libContainer.style.display = 'none';
      if (titleEl) titleEl.textContent = 'Challenge Plans';
      this.renderDirectoryFilters();
      this.renderDirectoryCards();
    } else {
      if (chContainer) chContainer.style.display = 'none';
      if (libContainer) libContainer.style.display = 'block';
      if (titleEl) titleEl.textContent = 'Exercises';
      // Sync search query if user typed into top dashboard search bar
      const topSearch = document.getElementById('hwSearchInput');
      const expSearch = document.getElementById('explorerSearchInput');
      if (topSearch && topSearch.value.trim().length > 0 && expSearch && (!expSearch.value || expSearch.value !== topSearch.value)) {
        expSearch.value = topSearch.value.trim();
        this.explorerSearch = expSearch.value;
      }
      this.renderExplorer();
    }
  },

  openDirectory(category = 'All', searchQuery = '') {
    // Old entry point to the removed Challenges list: send people to the exercise library
    if (searchQuery) {
      this.searchExercises(searchQuery);
    } else {
      this.openExerciseExplorer();
    }
  },

  openExerciseExplorer(muscle = 'All', location = 'All') {
    this.currentScreen = 'directory';
    this.currentTab = 'discover';
    if (muscle) this.explorerMuscle = muscle;
    if (location) this.explorerLocation = location;

    if (typeof TelemetryTracker !== 'undefined') {
      TelemetryTracker.trackScreen('exercise_library', muscle || 'All');
    }

    // Update bottom nav active state
    document.querySelectorAll('.hw-nav-btn').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === 'discover');
    });

    ['dashboardScreen', 'directoryScreen', 'reportScreen', 'settingsScreen'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.classList.remove('active');
    });
    const dirView = document.getElementById('directoryScreen');
    if (dirView) dirView.classList.add('active');

    this.switchDirectoryMode('library');

    const scrollContainer = document.querySelector('.hw-main-scroll');
    if (scrollContainer) scrollContainer.scrollTop = 0;
  },

  filterExplorerLocation(loc) {
    this.explorerLocation = loc;
    this.renderExplorer();
  },

  filterExplorerLevel(lvl) {
    this.explorerLevel = (this.explorerLevel === lvl && lvl !== 'All') ? 'All' : lvl;
    this.renderExplorer();
  },

  filterExplorerPattern(pattern) {
    this.explorerPattern = (this.explorerPattern === pattern && pattern !== 'All') ? 'All' : pattern;
    this.renderExplorer();
  },

  filterExplorerMuscle(muscle) {
    this.explorerMuscle = (this.explorerMuscle === muscle && muscle !== 'All') ? 'All' : muscle;
    this.renderExplorer();
  },

  resetExplorerFilters() {
    this.explorerLocation = 'All';
    this.explorerLevel = 'All';
    this.explorerPattern = 'All';
    this.explorerMuscle = 'All';
    this.explorerSearch = '';
    const expSearch = document.getElementById('explorerSearchInput');
    if (expSearch) expSearch.value = '';
    const topSearch = document.getElementById('hwSearchInput');
    if (topSearch) topSearch.value = '';
    this.renderExplorer();
  },

  renderExplorer() {
    // 1. Update location buttons
    const locRow = document.getElementById('explorerLocationRow');
    if (locRow) {
      locRow.querySelectorAll('.exp-seg-btn').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-loc') === this.explorerLocation);
      });
    }

    // 2. Update level buttons
    const lvlRow = document.getElementById('explorerLevelRow');
    if (lvlRow) {
      lvlRow.querySelectorAll('.exp-level-pill').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-lvl') === this.explorerLevel);
      });
    }

    // 3. Render Movement Pattern Filter Pills (Milestone 1)
    const patternRow = document.getElementById('explorerPatternPills');
    if (patternRow) {
      const existingBtns = patternRow.querySelectorAll('.exp-filter-pill');
      if (existingBtns && existingBtns.length > 0) {
        existingBtns.forEach(btn => {
          btn.classList.toggle('active', btn.getAttribute('data-pat') === this.explorerPattern);
        });
      } else if (typeof ExerciseDataset !== 'undefined' && ExerciseDataset.getMovementPatterns) {
        const patterns = [
          { id: 'All', name: 'All Patterns', icon: '⚡' },
          ...ExerciseDataset.getMovementPatterns().map(p => ({ id: p.id, name: p.name, icon: p.icon }))
        ];
        patternRow.innerHTML = patterns.map(p => `
          <button class="exp-filter-pill ${this.explorerPattern === p.id ? 'active' : ''}" data-pat="${p.id}" onclick="HomeWorkoutApp.filterExplorerPattern('${p.id}')">
            ${p.icon} ${p.name}
          </button>
        `).join('');
      }
    }

    // 4. Render Muscle Pills
    const pillsRow = document.getElementById('explorerMusclePills');
    if (pillsRow) {
      const existingMuscles = pillsRow.querySelectorAll('.exp-filter-pill');
      if (existingMuscles && existingMuscles.length > 0) {
        existingMuscles.forEach(btn => {
          btn.classList.toggle('active', btn.getAttribute('data-muscle') === this.explorerMuscle);
        });
      } else {
        const muscles = [
          { id: 'All', name: 'All Muscles' },
          { id: 'Chest', name: '🏋️ Chest' },
          { id: 'Back', name: '🧗 Back' },
          { id: 'Warmup', name: '🔥 Warmup' },
          { id: 'Abs & Core', name: '🍫 Abs & Core' },
          { id: 'Arms', name: '🦾 Arms' },
          { id: 'Legs', name: '🦵 Legs' },
          { id: 'Shoulders', name: '🛡️ Shoulders' }
        ];

        pillsRow.innerHTML = muscles.map(m => `
          <button class="exp-filter-pill ${this.explorerMuscle === m.id ? 'active' : ''}" data-muscle="${m.id}" onclick="HomeWorkoutApp.filterExplorerMuscle('${m.id}')">
            ${m.name}
          </button>
        `).join('');
      }
    }

    // 5. Query exercises
    const stack = document.getElementById('explorerExercisesStack');
    const countEl = document.getElementById('explorerResultsCount');
    if (!stack) return;

    let exercises = [];
    if (typeof ExerciseDataset !== 'undefined' && ExerciseDataset.queryExercises) {
      exercises = ExerciseDataset.queryExercises({
        pattern: this.explorerPattern,
        muscle: this.explorerMuscle,
        location: this.explorerLocation,
        level: this.explorerLevel,
        search: this.explorerSearch,
        limit: 80
      });
    }

    if (countEl) {
      const locText = this.explorerLocation === 'All' ? 'All Environments' : (this.explorerLocation === 'Home' ? 'Home' : (this.explorerLocation === 'Hotel' ? 'Hotel' : 'Gym'));
      const lvlText = this.explorerLevel === 'All' ? 'All Levels' : `${this.explorerLevel}`;
      
      const filterChips = [];
      if (this.explorerPattern !== 'All') {
        const patObj = (typeof ExerciseDataset !== 'undefined' && ExerciseDataset.getPattern) ? ExerciseDataset.getPattern(this.explorerPattern) : null;
        filterChips.push(`<strong>${patObj ? `${patObj.icon} ${patObj.name}` : this.explorerPattern.replace(/_/g, ' ').toUpperCase()}</strong>`);
      }
      if (this.explorerMuscle !== 'All') {
        filterChips.push(`<strong>🎯 ${this.explorerMuscle}</strong>`);
      }
      filterChips.push(lvlText);
      filterChips.push(locText);

      countEl.innerHTML = `Showing <strong style="color: var(--brand-blue); font-weight: 800;">${exercises.length}</strong> exercises • ${filterChips.join(' • ')}`;
    }

    if (exercises.length === 0) {
      stack.innerHTML = `
        <div style="text-align: center; padding: 40px 20px; color: var(--text-muted);">
          <p style="font-size: 1rem; font-weight: 700; color: var(--text-main); margin-bottom: 6px;">No exercises match your filters</p>
          <p style="font-size: 0.82rem; margin-bottom: 14px;">Try clearing filters or switching level/environment.</p>
          <button class="exp-filter-pill active" style="margin: 0 auto; display: inline-flex;" onclick="HomeWorkoutApp.resetExplorerFilters()">
            🔄 Reset All Filters
          </button>
        </div>
      `;
      return;
    }

    stack.innerHTML = exercises.map(ex => {
      const lvl = ex.level || 'Intermediate';
      const lvlClass = lvl.toLowerCase();
      const lvlIcon = lvl === 'Beginner' ? '🟢' : (lvl === 'Advanced' ? '🔴' : '🟡');
      const patternId = ex.movement_pattern || (typeof ExerciseDataset !== 'undefined' ? ExerciseDataset.inferPattern(ex) : null);
      const patObj = (patternId && typeof ExerciseDataset !== 'undefined' && ExerciseDataset.getPattern) ? ExerciseDataset.getPattern(patternId) : null;
      const patternBadge = patObj ? `<span class="pattern-pill-tag">${patObj.icon} ${patObj.name}</span>` : '';

      return `
        <div class="focus-workout-card" onclick="HomeWorkoutApp.startSingleExerciseRunner('${ex.id}')">
          <div class="fw-left-wrap">
            <img class="fw-thumb-img" src="${ex.thumbnailUrl}" alt="${ex.name}" loading="lazy" onerror="this.src='data:image/svg+xml;utf8,<svg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'56\\' height=\\'56\\' viewBox=\\'0 0 56 56\\'><rect width=\\'56\\' height=\\'56\\' rx=\\'12\\' fill=\\'%23F3F4F6\\'/><text x=\\'50%\\' y=\\'55%\\' dominant-baseline=\\'middle\\' text-anchor=\\'middle\\' font-size=\\'22\\'>💪</text></svg>'">
            <div class="fw-info-wrap">
              <h4 class="fw-title">${ex.name}</h4>
              <div class="fw-badges-row">
                ${patternBadge}
                <span class="level-tag ${lvlClass}">${lvlIcon} ${lvl}</span>
              </div>
              <div class="fw-details-row">
                <span class="fw-detail-target">🎯 ${ex.target || ex.muscle}</span>
                <span class="fw-meta-dot">•</span>
                <span class="fw-detail-equip">☑️ ${ex.equipment}</span>
              </div>
            </div>
          </div>
          <button class="fw-start-btn" onclick="event.stopPropagation(); HomeWorkoutApp.startSingleExerciseRunner('${ex.id}')" title="Preview Exercise">
            <span>Preview</span>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="9 18 15 12 9 6"></polyline>
            </svg>
          </button>
        </div>
      `;
    }).join('');
  },

  closeDirectory() {
    this.goToHome();
  },

  renderDirectoryFilters() {
    const filtersRow = document.getElementById('directoryFilterPills');
    if (!filtersRow) return;

    const categories = ['All', 'Build Muscle', 'Lose Weight', 'Full Body'];
    filtersRow.innerHTML = categories.map(cat => `
      <button class="filter-pill-btn ${this.activeChallengeFilter === cat ? 'active' : ''}" onclick="HomeWorkoutApp.filterDirectoryCategory('${cat}')">
        ${cat}
      </button>
    `).join('');
  },

  filterDirectoryCategory(category) {
    this.activeChallengeFilter = category;
    this.renderDirectoryFilters();
    this.renderDirectoryCards();
  },

  renderDirectoryCards(searchQuery = '') {
    const stack = document.getElementById('directoryCardsStack');
    if (!stack) return;

    const challenges = HomeWorkoutStore.getChallenges(this.activeChallengeFilter, searchQuery);

    if (challenges.length === 0) {
      stack.innerHTML = `
        <div style="text-align: center; padding: 40px 20px; color: var(--text-muted);">
          <p style="font-size: 1.1rem; font-weight: 700;">No workouts found</p>
          <p style="font-size: 0.85rem;">Try a different keyword or category filter.</p>
        </div>
      `;
      return;
    }

    stack.innerHTML = challenges.map(ch => {
      let athleteSvg = '';
      if (ch.athleteVisual === 'athlete_shred') athleteSvg = HomeWorkoutVisuals.getAthleteShredSvg();
      else if (ch.athleteVisual === 'athlete_kegel') athleteSvg = HomeWorkoutVisuals.getAthleteKegelSvg();
      else if (ch.athleteVisual === 'athlete_dumbbell') athleteSvg = HomeWorkoutVisuals.getAthleteDumbbellSvg();
      else if (ch.athleteVisual === 'athlete_fullbody') athleteSvg = HomeWorkoutVisuals.getAthleteFullBodySvg();

      let contentBlock = '';
      if (ch.metrics) {
        contentBlock = `
          <div class="metric-matrix-grid">
            <div class="metric-cell">
              <div class="metric-icon-box">📅</div>
              <div class="metric-text-wrap">
                <span class="metric-main-val">${ch.metrics.dailyTime}</span>
                <span class="metric-sub-lbl">Daily Time</span>
              </div>
            </div>
            <div class="metric-cell">
              <div class="metric-icon-box">📊</div>
              <div class="metric-text-wrap">
                <span class="metric-main-val">${ch.metrics.level}</span>
                <span class="metric-sub-lbl">Level</span>
              </div>
            </div>
            <div class="metric-cell">
              <div class="metric-icon-box">🎯</div>
              <div class="metric-text-wrap">
                <span class="metric-main-val">${ch.metrics.targetArea}</span>
                <span class="metric-sub-lbl">Target area</span>
              </div>
            </div>
            <div class="metric-cell">
              <div class="metric-icon-box">☑️</div>
              <div class="metric-text-wrap">
                <span class="metric-main-val">${ch.metrics.equipment}</span>
                <span class="metric-sub-lbl">Equipment</span>
              </div>
            </div>
          </div>
        `;
      } else {
        contentBlock = `
          <p class="card-description-text">${ch.description}</p>
        `;
      }

      return `
        <div class="challenge-card" style="background: ${ch.bgGradient}; flex: 0 0 100%; max-width: 100%;">
          ${ch.badgeText ? `<span class="peach-customized-pill">${ch.badgeText}</span>` : ''}
          ${ch.subtitle ? `<span class="card-top-subtitle">${ch.subtitle}</span>` : ''}

          <div class="card-title-row">
            <h3 class="card-big-title">${ch.title}</h3>
            <span class="card-title-chevron">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="9 18 15 12 9 6"></polyline>
              </svg>
            </span>
          </div>

          ${contentBlock}

          <div class="card-athlete-visual">
            ${athleteSvg}
          </div>

          <button class="start-day-pill-btn" onclick="HomeWorkoutApp.startWorkoutSession('${ch.id}', ${HomeWorkoutStore.getChallengeDay(ch)})">
            START DAY ${HomeWorkoutStore.getChallengeDay(ch)}
            <span class="start-arrow-circle">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="9 18 15 12 9 6"></polyline>
              </svg>
            </span>
          </button>
        </div>
      `;
    }).join('');

    // Append individual matching exercises from dataset if query is active
    if (searchQuery && searchQuery.trim().length > 0 && typeof ExerciseDataset !== 'undefined') {
      const matchedEx = ExerciseDataset.queryExercises ? ExerciseDataset.queryExercises({ search: searchQuery, limit: 30 }) : [];

      if (matchedEx.length > 0) {
        stack.innerHTML += `
          <div style="margin-top: 24px; padding-bottom: 20px;">
            <h3 class="section-bold-title" style="font-size: 1rem; margin-bottom: 12px;">
              Individual Exercises (${matchedEx.length})
            </h3>
            <div style="display: flex; flex-direction: column; gap: 10px;">
              ${matchedEx.map(ex => `
                <div class="focus-workout-card" onclick="HomeWorkoutApp.startSingleExerciseRunner('${ex.id}')">
                  <div class="fw-left-wrap">
                    <img class="fw-thumb-img" src="${ex.thumbnailUrl}" alt="${ex.name}" loading="lazy" onerror="this.style.opacity='0.5'">
                    <div class="fw-info-wrap">
                      <h4 class="fw-title">${ex.name}</h4>
                      <div class="fw-meta">
                        <span>${ex.reps}</span>
                        <span>•</span>
                        <span>🎯 ${ex.target}</span>
                        <span>•</span>
                        <span>${ex.equipment}</span>
                      </div>
                    </div>
                  </div>
                  <button class="fw-start-btn" onclick="event.stopPropagation(); HomeWorkoutApp.startSingleExerciseRunner('${ex.id}')" title="Start Exercise">
                    <span>Start</span>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                      <polyline points="9 18 15 12 9 6"></polyline>
                    </svg>
                  </button>
                </div>
              `).join('')}
            </div>
          </div>
        `;
      }
    }
  },

  startSingleExerciseRunner(exerciseId) {
    if (typeof ExerciseDataset === 'undefined') return;
    let found = null;
    if (ExerciseDataset.allExercises && ExerciseDataset.allExercises.length > 0) {
      found = ExerciseDataset.allExercises.find(x => x.id === exerciseId);
    }
    if (!found) {
      const all = [];
      if (ExerciseDataset.bodyFocus) Object.values(ExerciseDataset.bodyFocus).forEach(list => all.push(...list));
      if (ExerciseDataset.challenges) Object.values(ExerciseDataset.challenges).forEach(list => all.push(...list));
      found = all.find(x => x.id === exerciseId);
    }
    if (!found) return;

    const muscleGroup = found.target || found.muscle || (this.activeBodyFocus ? this.activeBodyFocus.toUpperCase() : 'FITNESS');
    this.activeWorkout = {
      id: `ex-${found.id}`,
      title: `${found.name} (${muscleGroup})`,
      muscle: muscleGroup,
      currentDay: 1,
      isSingleExercise: true,
      exercises: [found]
    };
    this.activeExerciseIndex = 0;
    this.isPaused = false;

    const modal = document.getElementById('workoutRunnerModal');
    if (modal) {
      modal.classList.add('active');
      this.pushNavState({ modal: 'workoutRunnerModal' }, 'Workout Runner', '#runner');
    }
    this.loadCurrentExercise();
  },

  // ========================================================
  // INTERACTIVE WORKOUT SESSION RUNNER (START DAY 1 & FOCUS)
  // ========================================================
  startWorkoutSession(challengeId, dayNumber = 1) {
    this.requestWakeLock(); // Phase 5: keep screen on during workout
    const challenge = HomeWorkoutStore.getChallengeById(challengeId);
    this.activeWorkout = { ...challenge, currentDay: dayNumber, title: `${challenge.title} · DAY ${dayNumber}` };
    this.activeExerciseIndex = 0;
    this.isPaused = false;

    const modal = document.getElementById('workoutRunnerModal');
    if (!modal) return;

    modal.classList.add('active');
    this.pushNavState({ modal: 'workoutRunnerModal' }, 'Workout Runner', '#runner');
    this.loadCurrentExercise();
  },

  startFocusRoutine(catId, startIndex = 0) {
    let exercises = [];
    if (typeof ExerciseDataset !== 'undefined' && ExerciseDataset.queryExercises) {
      exercises = ExerciseDataset.queryExercises({
        muscle: catId,
        location: this.activeFocusLocation,
        limit: 12
      });
    }
    if (!exercises || exercises.length === 0) {
      exercises = HomeWorkoutStore.getBodyFocusExercises(catId);
    }
    if (!exercises || exercises.length === 0) return;

    const catName = catId.toUpperCase();
    this.activeWorkout = {
      id: `focus-${catId}`,
      title: `${catName} FOCUS WORKOUT`,
      currentDay: 1,
      exercises: exercises
    };
    this.activeExerciseIndex = Math.max(0, Math.min(startIndex, exercises.length - 1));
    this.isPaused = false;

    const modal = document.getElementById('workoutRunnerModal');
    if (modal) modal.classList.add('active');
    this.loadCurrentExercise();
  },

  escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  },

  parseRepRange(planReps) {
    const nums = String(planReps || '').match(/\d+/g);
    if (!nums || nums.length === 0) return { min: 10, max: 12 };
    const min = parseInt(nums[0], 10);
    const max = nums.length > 1 ? parseInt(nums[1], 10) : min;
    return { min, max };
  },

  getOverloadSuggestion(exercise, lastSets) {
    const { min, max } = this.parseRepRange(exercise && exercise.planReps);
    if (!exercise || exercise.planSlot === 'cardio' || !Array.isArray(lastSets) || lastSets.length === 0) {
      return { lastText: '', hintText: '', hitTopAll: false, suggestedWeight: null, suggestedReps: min };
    }

    const isBodyweight = exercise.equipment_tier === 'bodyweight';
    const repsSummary = lastSets.map(s => Number(s.reps) || 0).join(', ');
    // Only suggest more when ALL planned sets were done last time, each at the top of the range
    const plannedSets = Math.max(1, Number(exercise.planSets) || lastSets.length);
    const hitTopAll = lastSets.length >= plannedSets && lastSets.every(s => (Number(s.reps) || 0) >= max);

    if (isBodyweight) {
      const lastText = `Last time: ${repsSummary} reps`;
      if (hitTopAll) {
        const lastAvg = Math.max(max, Number(lastSets[0].reps) || max);
        const targetReps = lastAvg + 1;
        return {
          lastText,
          hintText: `💡 You hit ${repsSummary} last time: try ${targetReps} reps per set`,
          hitTopAll: true,
          suggestedWeight: null,
          suggestedReps: targetReps
        };
      }
      return {
        lastText,
        hintText: '💡 Same weight, aim for one more rep.',
        hitTopAll: false,
        suggestedWeight: null,
        suggestedReps: null
      };
    }

    const weights = lastSets.map(s => s.weight).filter(w => w !== null && w !== undefined && w !== '' && !isNaN(Number(w))).map(Number);
    if (weights.length === 0) {
      return {
        lastText: `Last time: ${repsSummary} reps`,
        hintText: '',
        hitTopAll: false,
        suggestedWeight: null,
        suggestedReps: min
      };
    }

    const allSameWeight = weights.length === lastSets.length && weights.every(w => w === weights[0]);
    const lastText = allSameWeight
      ? `Last time: ${weights[0]} kg × ${repsSummary}`
      : `Last time: ${lastSets.map(s => (s.weight != null && s.weight !== '' ? `${s.weight} kg × ${s.reps}` : `${s.reps} reps`)).join(', ')}`;

    const baseWeight = Math.max(...weights);
    if (hitTopAll) {
      const lowerCompounds = new Set(['squat', 'leg_press', 'deadlift', 'hinge', 'lunge']);
      const tier = exercise.equipment_tier || '';
      let inc = 2.5;
      if (lowerCompounds.has(exercise.planSlot) && (tier === 'barbell' || tier === 'machine')) {
        inc = 5;
      } else if (tier === 'dumbbell' || tier === 'kettlebell') {
        inc = 2;
      } else if (tier === 'barbell' || tier === 'machine' || tier === 'cable') {
        inc = 2.5;
      }
      const suggestedWeight = Math.round((baseWeight + inc) * 100) / 100;
      return {
        lastText,
        hintText: `💡 You hit ${repsSummary} last time: try ${suggestedWeight} kg`,
        hitTopAll: true,
        suggestedWeight,
        suggestedReps: min
      };
    }

    return {
      lastText,
      hintText: '💡 Same weight, aim for one more rep.',
      hitTopAll: false,
      suggestedWeight: baseWeight,
      suggestedReps: null
    };
  },

  initExerciseLoggedSets(exercise, location = 'gym') {
    if (!exercise || Array.isArray(exercise.loggedSets)) return;
    if (exercise.planSlot === 'cardio') {
      exercise.loggedSets = [location === 'gym' ? { minutes: exercise.planCardioMinutes || 10, done: false } : { rounds: 3, seconds: 40, done: false }];
      return;
    }
    const isBodyweight = exercise.equipment_tier === 'bodyweight';
    const { min } = this.parseRepRange(exercise.planReps);
    const count = Math.max(1, Number(exercise.planSets) || 3);
    const lastSets = HomeWorkoutStore.getLastPerformance(exercise.id);
    const suggestion = this.getOverloadSuggestion(exercise, lastSets);

    exercise.loggedSets = Array.from({ length: count }, (_, idx) => {
      if (isBodyweight) {
        let reps = min;
        if (suggestion.hitTopAll && suggestion.suggestedReps) {
          const prevR = lastSets && lastSets[idx] ? Number(lastSets[idx].reps) : null;
          reps = prevR ? prevR + 1 : suggestion.suggestedReps;
        } else if (lastSets && lastSets.length > 0) {
          const prev = lastSets[idx] || lastSets[lastSets.length - 1];
          reps = prev && prev.reps != null ? prev.reps : min;
        }
        return { weight: null, reps, done: false };
      }

      if (exercise.planComeback && lastSets && lastSets.length > 0) {
        // First workout after a break: about 80% of last time's weight (rounded to 0.5 kg)
        const prev = lastSets[idx] || lastSets[lastSets.length - 1];
        const w = parseFloat(prev && prev.weight);
        return { weight: isNaN(w) ? '' : Math.round(w * 0.8 * 2) / 2, reps: min, done: false };
      }
      if (suggestion.hitTopAll && suggestion.suggestedWeight != null) {
        return { weight: suggestion.suggestedWeight, reps: min, done: false };
      }
      if (lastSets && lastSets.length > 0) {
        const prev = lastSets[idx] || lastSets[lastSets.length - 1];
        const w = (prev && prev.weight !== null && prev.weight !== undefined && prev.weight !== '')
          ? prev.weight
          : (suggestion.suggestedWeight != null ? suggestion.suggestedWeight : '');
        const r = (prev && prev.reps !== null && prev.reps !== undefined && prev.reps !== '') ? prev.reps : min;
        return { weight: w, reps: r, done: false };
      }
      return { weight: '', reps: min, done: false };
    });
  },

  loadCurrentExercise() {
    const exercise = this.activeWorkout.exercises[this.activeExerciseIndex];
    if (!exercise) {
      this.completeWorkoutSession();
      return;
    }

    const isPlan = Boolean(this.activeWorkout.isPlanWorkout && exercise.planSets);
    // Plan workouts keep total workout time counting up across exercises
    if (!isPlan) {
      this.timerSeconds = exercise.durationSeconds || 30;
    }

    const modal = document.getElementById('workoutRunnerModal');
    if (modal) modal.classList.toggle('plan-mode', isPlan);

    const titleEl = document.getElementById('runnerExTitle');
    const subEl = document.getElementById('runnerExSub');
    const badgeEl = document.getElementById('runnerWorkoutBadge');
    const gifImg = document.getElementById('runnerGifImg');
    const emojiFallback = document.getElementById('runnerEmojiFallback');
    const targetBadge = document.getElementById('runnerTargetBadge');
    const equipBadge = document.getElementById('runnerEquipBadge');
    const instructionsBox = document.getElementById('runnerInstructionsBox');
    const lastTimeEl = document.getElementById('runnerLastTime');
    const hintEl = document.getElementById('runnerOverloadHint');
    const restEl = document.getElementById('runnerRestBanner');
    const setsArea = document.getElementById('runnerSetsArea');
    const swapBtn = document.getElementById('runnerSwapBtn');

    if (titleEl) titleEl.textContent = exercise.name;
    if (subEl) {
      if (isPlan && exercise.planSlot === 'cardio') {
        const isGym = this.activeWorkout.location === 'gym';
        subEl.textContent = isGym ? `${exercise.planCardioMinutes || 10} min cardio finisher` : '3 rounds × 40 sec, 20 sec rest';
      } else {
        subEl.textContent = isPlan
          ? `${exercise.planSets} sets × ${exercise.planReps}${exercise.planRest ? ` • rest ${exercise.planRest}s between sets` : ''}`
          : `${exercise.reps} • ${exercise.durationSeconds}s duration`;
      }
    }
    if (badgeEl) badgeEl.textContent = `${this.activeWorkout.title} (${this.activeExerciseIndex + 1}/${this.activeWorkout.exercises.length})`;

    if (targetBadge) targetBadge.textContent = `🎯 ${exercise.target || exercise.muscle || 'Full Body'}`;
    if (equipBadge) equipBadge.textContent = `☑️ ${exercise.equipment || 'No Equipment'}`;
    if (swapBtn) swapBtn.style.display = isPlan ? 'inline-flex' : 'none';
    const hurtBtn = document.getElementById('runnerHurtBtn');
    if (hurtBtn) hurtBtn.style.display = isPlan && exercise.planSlot !== 'cardio' ? 'inline-flex' : 'none';

    // Looping Animated GIF
    if (gifImg && exercise.gifUrl) {
      gifImg.onerror = () => {
        gifImg.style.display = 'none';
        if (emojiFallback) {
          emojiFallback.style.display = 'block';
          emojiFallback.textContent = '💪';
        }
      };
      gifImg.src = exercise.gifUrl;
      gifImg.style.display = 'block';
      if (emojiFallback) emojiFallback.style.display = 'none';
    } else {
      if (gifImg) gifImg.style.display = 'none';
      if (emojiFallback) {
        emojiFallback.style.display = 'block';
        emojiFallback.textContent = '💪';
      }
    }

    // Plan workout set logger rows + Last time & overload hint
    if (isPlan) {
      this.initExerciseLoggedSets(exercise, this.activeWorkout.location);
      const lastSets = exercise.planSlot === 'cardio' ? null : HomeWorkoutStore.getLastPerformance(exercise.id);
      const suggestion = this.getOverloadSuggestion(exercise, lastSets);
      if (lastTimeEl) {
        if (suggestion.lastText) {
          lastTimeEl.textContent = suggestion.lastText;
          lastTimeEl.style.display = 'block';
        } else {
          lastTimeEl.style.display = 'none';
          lastTimeEl.textContent = '';
        }
      }
      if (hintEl) {
        const hintText = (exercise.planComeback && lastSets && lastSets.length > 0)
          ? '👋 Welcome back: about 80% of last time\'s weight today.'
          : suggestion.hintText;
        if (hintText) {
          hintEl.textContent = hintText;
          hintEl.style.display = 'inline-block';
        } else {
          hintEl.style.display = 'none';
          hintEl.textContent = '';
        }
      }
      if (setsArea) setsArea.style.display = 'flex';
      this.renderRunnerSetsArea();
    } else {
      if (setsArea) {
        setsArea.style.display = 'none';
        setsArea.innerHTML = '';
      }
      if (lastTimeEl) lastTimeEl.style.display = 'none';
      if (hintEl) hintEl.style.display = 'none';
      if (restEl) restEl.style.display = 'none';
    }
    this.updateRunnerNextButton();

    // Instructions Steps Box (all dynamic text escaped)
    if (instructionsBox) {
      let instContent = '';
      if (typeof exercise.instructions === 'string' && exercise.instructions.trim().length > 0) {
        instContent = `<div class="runner-instruction-step">${this.escapeHtml(exercise.instructions)}</div>`;
      } else if (Array.isArray(exercise.instructions) && exercise.instructions.length > 0) {
        instContent = exercise.instructions.map((step, idx) => `
          <div class="runner-instruction-step">
            <strong>Step ${idx + 1}:</strong> ${this.escapeHtml(step)}
          </div>
        `).join('');
      } else {
        instContent = `<div class="runner-instruction-step">Perform ${this.escapeHtml(exercise.name)} in steady rhythm, engaging your target muscles throughout.</div>`;
      }

      const isLastEx = this.activeExerciseIndex >= (this.activeWorkout.exercises || []).length - 1;
      const nextWord = isLastEx ? 'FINISH' : 'NEXT';
      const tipTail = exercise.planSlot === 'cardio'
        ? `Tap <strong>${nextWord}</strong> when your cardio finisher is done.`
        : `Tap <strong>${nextWord}</strong> when all ${this.escapeHtml(exercise.planSets)} sets are done.`;
      const planTip = isPlan && this.activeWorkout.tip
        ? `<div class="runner-plan-tip">💡 ${this.escapeHtml(this.activeWorkout.tip)}<br>${tipTail}</div>`
        : '';
      // Trainer tips for this movement (kept when the exercise is swapped: same planSlot)
      const tips = isPlan && typeof TrainingPlan !== 'undefined'
        ? TrainingPlan.getTrainerTips(exercise.planSlot, this.activeWorkout.location)
        : [];
      const trainerTips = tips.length ? `
        <div class="trainer-tips">
          <div class="trainer-tips-title">📣 Trainer tips</div>
          ${tips.map(t => {
            const avoid = /^Avoid:/i.test(t);
            return `<div class="trainer-tip ${avoid ? 'avoid' : ''}"><span>${avoid ? '⚠️' : '✓'}</span><span>${this.escapeHtml(avoid ? t.replace(/^Avoid:\s*/i, 'Avoid: ') : t)}</span></div>`;
          }).join('')}
        </div>` : '';
      instructionsBox.innerHTML = `
        ${trainerTips}
        ${planTip}
        <div style="font-weight: 800; font-size: 0.74rem; color: var(--text-main); margin-bottom: 6px; text-transform: uppercase;">
          Movement Instructions:
        </div>
        ${instContent}
      `;
    }

    // Reset Pause button state
    this.isPaused = false;
    const pauseBtn = document.getElementById('runnerPauseBtn');
    if (pauseBtn) {
      pauseBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg><span>PAUSE</span>`;
    }

    this.startTimer();
    this.persistActiveWorkout();
  },

  renderRunnerSetsArea() {
    const setsArea = document.getElementById('runnerSetsArea');
    const exercise = this.activeWorkout && this.activeWorkout.exercises
      ? this.activeWorkout.exercises[this.activeExerciseIndex]
      : null;
    if (!setsArea || !exercise || !this.activeWorkout.isPlanWorkout) return;

    this.initExerciseLoggedSets(exercise, this.activeWorkout.location);

    if (exercise.planSlot === 'cardio') {
      const isGym = this.activeWorkout.location === 'gym';
      const entry = exercise.loggedSets[0] || { done: false };
      const prescription = isGym ? `${exercise.planCardioMinutes || 10} min` : '3 rounds × 40 sec, 20 sec rest';
      setsArea.innerHTML = `
        <div class="cardio-finisher-card">
          <div class="cardio-prescription-text">${this.escapeHtml(prescription)}</div>
          <button type="button" class="cardio-done-btn ${entry.done ? 'done' : ''}" onclick="HomeWorkoutApp.toggleCardioDone()">
            ${entry.done ? '✓ Cardio Done' : 'Done'}
          </button>
        </div>
      `;
      return;
    }

    const isBodyweight = exercise.equipment_tier === 'bodyweight';
    const baseSets = Math.max(1, Number(exercise.planSets) || 3);

    const rowsHtml = exercise.loggedSets.map((set, idx) => {
      const weightVal = (set.weight === null || set.weight === undefined) ? '' : String(set.weight);
      const repsVal = (set.reps === null || set.reps === undefined) ? '' : String(set.reps);
      const canRemove = idx >= baseSets && exercise.loggedSets.length > 1;
      return `
        <div class="set-row ${set.done ? 'done' : ''}" data-set-idx="${idx}">
          <span class="set-num-label">Set ${idx + 1}</span>
          ${isBodyweight ? '' : `
            <input type="text" inputmode="decimal" class="set-input set-weight-input"
              value="${this.escapeHtml(weightVal)}" placeholder="—"
              aria-label="Set ${idx + 1} weight in kg"
              oninput="HomeWorkoutApp.updateSetField(${idx}, 'weight', this.value)"
              onblur="HomeWorkoutApp.normalizeSetField(${idx}, 'weight', this)">
            <span class="set-unit">kg</span>
            <span class="set-times">×</span>
          `}
          <input type="text" inputmode="numeric" class="set-input set-reps-input"
            value="${this.escapeHtml(repsVal)}" placeholder="0"
            aria-label="Set ${idx + 1} reps"
            oninput="HomeWorkoutApp.updateSetField(${idx}, 'reps', this.value)"
            onblur="HomeWorkoutApp.normalizeSetField(${idx}, 'reps', this)">
          <span class="set-unit">reps</span>
          <button type="button" class="set-done-btn ${set.done ? 'done' : ''}"
            aria-label="Mark set ${idx + 1} done"
            onclick="HomeWorkoutApp.toggleSetDone(${idx})">✓</button>
          ${canRemove ? `
            <button type="button" class="set-remove-btn" aria-label="Remove set ${idx + 1}"
              onclick="HomeWorkoutApp.removeExtraSet(${idx})">✕</button>
          ` : ''}
        </div>
      `;
    }).join('');

    setsArea.innerHTML = `
      ${rowsHtml}
      <button type="button" class="add-set-btn" onclick="HomeWorkoutApp.addExtraSet()">+ Add set</button>
    `;
  },

  updateSetField(setIdx, field, rawValue) {
    const exercise = this.activeWorkout && this.activeWorkout.exercises
      ? this.activeWorkout.exercises[this.activeExerciseIndex]
      : null;
    if (!exercise || !exercise.loggedSets || !exercise.loggedSets[setIdx]) return;
    const set = exercise.loggedSets[setIdx];
    const clean = String(rawValue || '').replace(',', '.').trim();
    if (clean === '') {
      set[field] = '';
    } else if (field === 'weight') {
      if (/^\d*\.?\d*$/.test(clean)) {
        set.weight = clean;
      }
    } else if (field === 'reps') {
      if (/^\d*$/.test(clean)) {
        set.reps = clean;
      }
    }
    this.persistActiveWorkout();
  },

  normalizeSetField(setIdx, field, inputEl) {
    const exercise = this.activeWorkout && this.activeWorkout.exercises
      ? this.activeWorkout.exercises[this.activeExerciseIndex]
      : null;
    if (!exercise || !exercise.loggedSets || !exercise.loggedSets[setIdx]) return;
    const set = exercise.loggedSets[setIdx];
    const val = set[field];
    if (val === '' || val === null || val === undefined) {
      set[field] = (field === 'weight' && exercise.equipment_tier === 'bodyweight') ? null : '';
      if (inputEl) inputEl.value = '';
      return;
    }
    const num = field === 'reps' ? parseInt(val, 10) : parseFloat(val);
    if (isNaN(num) || num < 0) {
      set[field] = '';
      if (inputEl) inputEl.value = '';
    } else {
      set[field] = field === 'reps' ? num : Math.round(num * 100) / 100;
      if (inputEl) inputEl.value = String(set[field]);
    }
    this.persistActiveWorkout();
  },

  toggleSetDone(setIdx) {
    const exercise = this.activeWorkout && this.activeWorkout.exercises
      ? this.activeWorkout.exercises[this.activeExerciseIndex]
      : null;
    if (!exercise || !exercise.loggedSets || !exercise.loggedSets[setIdx]) return;
    const set = exercise.loggedSets[setIdx];
    set.done = !set.done;

    if (set.done) {
      this.unlockAudioContext();
      if (exercise.equipment_tier === 'bodyweight') {
        set.weight = null;
      } else if (set.weight === '' || set.weight === undefined) {
        set.weight = null;
      } else if (set.weight !== null) {
        const w = parseFloat(set.weight);
        set.weight = isNaN(w) ? null : Math.round(w * 100) / 100;
      }
      const r = parseInt(set.reps, 10);
      set.reps = isNaN(r) ? 0 : r;

      // Most people lift the same weight every set: fill the next empty sets with it
      if (set.weight !== null && set.weight > 0) {
        let filled = false;
        exercise.loggedSets.forEach((other, i) => {
          if (i > setIdx && !other.done && (other.weight === '' || other.weight === null || other.weight === undefined)) {
            other.weight = set.weight;
            filled = true;
          }
        });
        if (filled) {
          document.querySelectorAll('#runnerSetsArea .set-row').forEach(rowEl => {
            const i = Number(rowEl.getAttribute('data-set-idx'));
            const input = rowEl.querySelector('.set-weight-input');
            const s = exercise.loggedSets[i];
            if (input && i > setIdx && s && !s.done && s.weight !== null && s.weight !== '' && input.value === '') {
              input.value = String(s.weight);
            }
          });
        }
      }

      if (exercise.planRest > 0 && exercise.planSlot !== 'cardio') {
        this.startRestTimer(exercise.planRest);
      }
    }
    this.persistActiveWorkout();

    const rowEl = document.querySelector(`#runnerSetsArea .set-row[data-set-idx="${setIdx}"]`);
    if (rowEl) {
      rowEl.classList.toggle('done', set.done);
      const btn = rowEl.querySelector('.set-done-btn');
      if (btn) btn.classList.toggle('done', set.done);
    }
    this.updateRunnerNextButton();
  },

  // Rest timer: counts down to a fixed end time (restEndsAt), so it stays correct when
  // the phone locks or the browser pauses the page, and it keeps running when you move
  // to the next exercise. Only Skip, finishing or quitting the workout stops it.
  startRestTimer(seconds) {
    this.stopRestTimer();
    this.restEndsAt = Date.now() + Math.max(1, Number(seconds) || 60) * 1000;
    this.restPausedAt = this.isPaused ? Date.now() : null;
    this.restSecondsRemaining = this.getRestRemaining();
    this._restCountdownCued = {};
    this.renderRestBanner();
    this.restInterval = setInterval(() => this.tickRestTimer(), 250);
  },

  getRestRemaining() {
    if (!this.restEndsAt) return 0;
    const now = this.restPausedAt || Date.now();
    return Math.max(0, Math.ceil((this.restEndsAt - now) / 1000));
  },

  tickRestTimer() {
    if (!this.restEndsAt || this.restPausedAt) return;
    const left = this.getRestRemaining();
    if (left !== this.restSecondsRemaining) {
      this.restSecondsRemaining = left;
      this.updateRestDisplay();
      // Short "get ready" pips at 3, 2 and 1 seconds left
      if (left > 0 && left <= 3 && !this._restCountdownCued[left] && !document.hidden) {
        this._restCountdownCued[left] = true;
        this.playTone([{ freq: 660, start: 0, dur: 0.1 }], 0.6);
      }
    }
    if (left <= 0) this.finishRestTimer();
  },

  finishRestTimer() {
    this.clearRestInterval();
    this.restEndsAt = 0;
    this.restPausedAt = null;
    this.restSecondsRemaining = 0;
    this.playRestDoneCue();
    this.showRestOverBanner();
  },

  clearRestInterval() {
    if (this.restInterval) {
      clearInterval(this.restInterval);
      this.restInterval = null;
    }
  },

  // Visible alert as well as the sound: works even when the phone is on silent
  showRestOverBanner() {
    const banner = document.getElementById('runnerRestBanner');
    if (!banner) return;
    banner.classList.add('rest-over');
    banner.style.display = 'flex';
    banner.innerHTML = `
      <div class="runner-rest-left">
        <span class="runner-rest-label">Rest over</span>
        <span class="runner-rest-num">Go! 💪</span>
      </div>
      <div class="runner-rest-actions">
        <button type="button" class="runner-rest-btn skip" onclick="HomeWorkoutApp.stopRestTimer()">OK</button>
      </div>
    `;
    clearTimeout(this._restOverTimeout);
    this._restOverTimeout = setTimeout(() => {
      if (banner.classList.contains('rest-over')) this.stopRestTimer();
    }, 8000);
  },

  renderRestBanner() {
    const banner = document.getElementById('runnerRestBanner');
    if (!banner) return;
    banner.classList.remove('rest-over');
    if (this.restSecondsRemaining <= 0) {
      banner.style.display = 'none';
      banner.innerHTML = '';
      return;
    }
    banner.style.display = 'flex';
    banner.innerHTML = `
      <div class="runner-rest-left">
        <span class="runner-rest-label">Rest Timer</span>
        <span class="runner-rest-num" id="runnerRestNum">${this.formatSeconds(this.restSecondsRemaining)}</span>
      </div>
      <div class="runner-rest-actions">
        <button type="button" class="runner-rest-btn" onclick="HomeWorkoutApp.adjustRestTimer(-15)">−15s</button>
        <button type="button" class="runner-rest-btn" onclick="HomeWorkoutApp.adjustRestTimer(15)">+15s</button>
        <button type="button" class="runner-rest-btn skip" onclick="HomeWorkoutApp.skipRestTimer()">Skip</button>
      </div>
    `;
  },

  updateRestDisplay() {
    const el = document.getElementById('runnerRestNum');
    if (el) el.textContent = this.formatSeconds(this.restSecondsRemaining);
  },

  formatSeconds(total) {
    const t = Math.max(0, Math.floor(Number(total) || 0));
    const mins = Math.floor(t / 60);
    const secs = t % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  },

  adjustRestTimer(delta) {
    if (!this.restEndsAt) return;
    this.restEndsAt += delta * 1000;
    if (delta > 0) this._restCountdownCued = {};
    const left = this.getRestRemaining();
    if (left <= 0) {
      this.stopRestTimer();
    } else {
      this.restSecondsRemaining = left;
      this.updateRestDisplay();
    }
  },

  skipRestTimer() {
    this.stopRestTimer();
  },

  stopRestTimer() {
    this.clearRestInterval();
    clearTimeout(this._restOverTimeout);
    this.restEndsAt = 0;
    this.restPausedAt = null;
    this.restSecondsRemaining = 0;
    const banner = document.getElementById('runnerRestBanner');
    if (banner) {
      banner.classList.remove('rest-over');
      banner.style.display = 'none';
      banner.innerHTML = '';
    }
  },

  // Browsers only allow sound after a tap. This is called on every tap inside the
  // workout screen, which also wakes the sound up again after the phone was locked.
  unlockAudioContext() {
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    try {
      if (!this.audioCtx) {
        this.audioCtx = new AudioCtx();
      }
      if (this.audioCtx.state === 'suspended' || this.audioCtx.state === 'interrupted') {
        this.audioCtx.resume().catch(() => {});
      }
      return this.audioCtx;
    } catch (e) {
      return null;
    }
  },

  // Plays short beeps: notes = [{ freq, start (s), dur (s) }]
  playTone(notes, volume = 0.9) {
    const ctx = this.unlockAudioContext();
    if (!ctx) return false;
    try {
      const t0 = ctx.currentTime + 0.02;
      notes.forEach(n => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const start = t0 + n.start;
        const end = start + n.dur;
        osc.type = 'sine';
        osc.frequency.setValueAtTime(n.freq, start);
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(volume, start + 0.015);
        gain.gain.setValueAtTime(volume, Math.max(start + 0.02, end - 0.03));
        gain.gain.exponentialRampToValueAtTime(0.0001, end);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(end + 0.02);
      });
      return true;
    } catch (e) {
      return false;
    }
  },

  playRestDoneCue() {
    this._lastBeepAt = Date.now();
    // Vibration works on Android; iPhones don't allow websites to vibrate
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try { navigator.vibrate([300, 120, 300, 120, 500]); } catch (e) {}
    }
    // Beep-beep-BEEEP, loud enough to hear in a gym
    this.playTone([
      { freq: 880, start: 0, dur: 0.18 },
      { freq: 880, start: 0.28, dur: 0.18 },
      { freq: 1320, start: 0.56, dur: 0.5 }
    ], 0.9);
  },

  requestWakeLock() {
    if (typeof navigator === 'undefined' || !navigator.wakeLock || typeof navigator.wakeLock.request !== 'function') {
      return;
    }
    if (this.wakeLock) return;
    navigator.wakeLock.request('screen').then(sentinel => {
      this.wakeLock = sentinel;
      if (sentinel && typeof sentinel.addEventListener === 'function') {
        sentinel.addEventListener('release', () => {
          if (this.wakeLock === sentinel) this.wakeLock = null;
        });
      }
    }).catch(() => {});
  },

  releaseWakeLock() {
    if (!this.wakeLock) return;
    const lock = this.wakeLock;
    this.wakeLock = null;
    try {
      lock.release().catch(() => {});
    } catch (e) {}
  },

  // ========================================================
  // RESUME A WORKOUT AFTER A RELOAD (phone locked, app closed...)
  // ========================================================
  persistActiveWorkout() {
    if (!this.activeWorkout || !this.activeWorkout.isPlanWorkout) return;
    const modal = document.getElementById('workoutRunnerModal');
    if (!modal || !modal.classList.contains('active')) return;
    HomeWorkoutStore.saveActiveWorkout({
      activeWorkout: this.activeWorkout,
      activeExerciseIndex: this.activeExerciseIndex,
      timerSeconds: this.timerSeconds,
      workoutStartedAt: this.workoutStartedAt
    });
  },

  // Returns true when the "Resume your workout?" sheet was shown
  maybeOfferResume() {
    const saved = HomeWorkoutStore.getActiveWorkout();
    const backdrop = document.getElementById('resumeWorkoutBackdrop');
    if (!saved || !backdrop) return false;
    const w = saved.activeWorkout;
    const setsLogged = (w.exercises || []).reduce((n, ex) =>
      n + (Array.isArray(ex.loggedSets) ? ex.loggedSets.filter(s => s && s.done).length : 0), 0);
    const mins = Math.max(1, Math.round((Date.now() - Number(saved.savedAt || Date.now())) / 60000));
    const text = document.getElementById('resumeWorkoutText');
    if (text) {
      text.textContent = `${w.title}: ${setsLogged} set${setsLogged === 1 ? '' : 's'} logged, last used ${mins} min ago.`;
    }
    this.openModal('resumeWorkoutBackdrop', 'resume');
    return true;
  },

  resumeSavedWorkout() {
    const saved = HomeWorkoutStore.getActiveWorkout();
    this.closeModal('resumeWorkoutBackdrop', true);
    if (!saved || !saved.activeWorkout || !Array.isArray(saved.activeWorkout.exercises)) return;
    this.activeWorkout = saved.activeWorkout;
    const last = this.activeWorkout.exercises.length - 1;
    this.activeExerciseIndex = Math.min(Math.max(0, Number(saved.activeExerciseIndex) || 0), last);
    this.timerSeconds = Number(saved.timerSeconds) || 0;
    this.workoutStartedAt = Number(saved.workoutStartedAt) || Date.now();
    this.isPaused = false;
    this.stopRestTimer();
    const modal = document.getElementById('workoutRunnerModal');
    if (!modal) return;
    modal.classList.add('active');
    this.pushNavState({ modal: 'workoutRunnerModal' }, 'Workout Runner', '#runner');
    this.loadCurrentExercise();
    this.requestWakeLock();
  },

  discardSavedWorkout() {
    HomeWorkoutStore.clearActiveWorkout();
    this.closeModal('resumeWorkoutBackdrop');
  },

  toggleCardioDone() {
    const exercise = this.activeWorkout && this.activeWorkout.exercises
      ? this.activeWorkout.exercises[this.activeExerciseIndex]
      : null;
    if (!exercise || !exercise.loggedSets || !exercise.loggedSets[0]) return;
    exercise.loggedSets[0].done = !exercise.loggedSets[0].done;
    this.renderRunnerSetsArea();
    this.updateRunnerNextButton();
    this.persistActiveWorkout();
  },

  addExtraSet() {
    const exercise = this.activeWorkout && this.activeWorkout.exercises
      ? this.activeWorkout.exercises[this.activeExerciseIndex]
      : null;
    if (!exercise) return;
    this.initExerciseLoggedSets(exercise, this.activeWorkout.location);
    const last = exercise.loggedSets[exercise.loggedSets.length - 1];
    const isBodyweight = exercise.equipment_tier === 'bodyweight';
    const { min } = this.parseRepRange(exercise.planReps);
    exercise.loggedSets.push({
      weight: isBodyweight ? null : (last && last.weight !== undefined && last.weight !== null ? last.weight : ''),
      reps: last && last.reps !== undefined && last.reps !== '' ? last.reps : min,
      done: false
    });
    this.renderRunnerSetsArea();
    this.updateRunnerNextButton();
    this.persistActiveWorkout();
  },

  removeExtraSet(setIdx) {
    const exercise = this.activeWorkout && this.activeWorkout.exercises
      ? this.activeWorkout.exercises[this.activeExerciseIndex]
      : null;
    if (!exercise || !exercise.loggedSets) return;
    const baseSets = Math.max(1, Number(exercise.planSets) || 3);
    if (setIdx < baseSets || exercise.loggedSets.length <= 1) return;
    exercise.loggedSets.splice(setIdx, 1);
    this.renderRunnerSetsArea();
    this.updateRunnerNextButton();
    this.persistActiveWorkout();
  },

  updateRunnerNextButton() {
    const nextBtn = document.getElementById('runnerNextBtn');
    const nextLabel = document.getElementById('runnerNextBtnLabel');
    if (!nextBtn) return;

    const isPlan = Boolean(this.activeWorkout && this.activeWorkout.isPlanWorkout);
    if (!isPlan) {
      nextBtn.classList.remove('runner-next-ready');
      if (nextLabel) nextLabel.textContent = 'NEXT';
      return;
    }

    const exercises = this.activeWorkout.exercises || [];
    const isLast = this.activeExerciseIndex >= exercises.length - 1;
    const current = exercises[this.activeExerciseIndex];
    const allDone = Boolean(
      current && Array.isArray(current.loggedSets) && current.loggedSets.length > 0 && current.loggedSets.every(s => s.done)
    );
    nextBtn.classList.toggle('runner-next-ready', allDone);
    if (nextLabel) nextLabel.textContent = isLast ? 'FINISH' : 'NEXT';
  },

  getPlanSwapCandidates() {
    const exercise = this.activeWorkout && this.activeWorkout.exercises
      ? this.activeWorkout.exercises[this.activeExerciseIndex]
      : null;
    if (!exercise || typeof TrainingPlan === 'undefined') return [];

    const loc = (this.activeWorkout.location || 'gym').toLowerCase();
    const usedIds = new Set((this.activeWorkout.exercises || []).map(e => String(e.id)));
    const seen = new Set(usedIds);
    const results = [];

    // 1. Other exercises in the same TrainingPlan.SLOTS[planSlot] list for current location
    const slot = exercise.planSlot ? TrainingPlan.SLOTS[exercise.planSlot] : null;
    if (slot) {
      const slotIds = [...(slot[loc] || slot.gym || [])];
      for (const id of slotIds) {
        if (seen.has(String(id))) continue;
        const cand = TrainingPlan.lookup(id);
        if (!cand) continue;
        seen.add(String(cand.id));
        results.push({ ...cand, _swapSource: 'Plan option' });
      }
    }

    // 2. Up to 3 dataset exercises with the same movement_pattern and allowed equipment
    if (typeof ExerciseDataset !== 'undefined' && Array.isArray(ExerciseDataset.allExercises)) {
      const targetPattern = exercise.movement_pattern || ExerciseDataset.inferPattern(exercise);
      const preset = ExerciseDataset.LOCATION_PRESETS && ExerciseDataset.LOCATION_PRESETS[loc];
      const allowedEquip = preset ? preset.equipment : ['bodyweight', 'dumbbell', 'bands'];
      const targetTier = Number(exercise.progression_tier) || 2;
      const isCardio = exercise.planSlot === 'cardio';

      // Skip stretches, balance drills and odd variants that only share a movement tag
      const notAnExercise = /stretch|balance|pose|massage|roll(er)?\b|\(male\)|\(female\)/i;
      const datasetMatches = ExerciseDataset.allExercises
        .filter(cand => {
          if (!cand || seen.has(String(cand.id))) return false;
          if (notAnExercise.test(cand.name || '')) return false;
          if (isCardio) {
            if (cand.target !== 'Cardiovascular System') return false;
          } else {
            const p = cand.movement_pattern || ExerciseDataset.inferPattern(cand);
            if (p !== targetPattern) return false;
            // Must work the same main muscle
            if (cand.target !== exercise.target) return false;
          }
          const equipTier = cand.equipment_tier || 'bodyweight';
          return allowedEquip.includes(equipTier);
        })
        .slice()
        .sort((a, b) => Math.abs((Number(a.progression_tier) || 2) - targetTier) - Math.abs((Number(b.progression_tier) || 2) - targetTier))
        .slice(0, 3);

      for (const cand of datasetMatches) {
        seen.add(String(cand.id));
        results.push({ ...cand, _swapSource: 'Similar exercise' });
      }
    }

    return results;
  },

  openPlanSwapSheet() {
    if (!this.activeWorkout || !this.activeWorkout.isPlanWorkout) return;
    const exercise = this.activeWorkout.exercises[this.activeExerciseIndex];
    const backdrop = document.getElementById('planSwapSheetBackdrop');
    const listEl = document.getElementById('planSwapOptionsList');
    const subEl = document.getElementById('planSwapSheetSub');
    if (!backdrop || !listEl || !exercise) return;

    if (subEl) {
      subEl.textContent = `Swapping "${exercise.name}" for today's workout only (${exercise.planSets} × ${exercise.planReps}).`;
    }

    const candidates = this.getPlanSwapCandidates();
    if (candidates.length === 0) {
      listEl.innerHTML = `<div style="text-align:center; padding: 20px; color: var(--text-muted); font-size: 0.85rem;">No alternative exercises available for this slot.</div>`;
    } else {
      const thumbFallback = `this.onerror=null;this.src='data:image/svg+xml;utf8,<svg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'44\\' height=\\'44\\'><rect width=\\'44\\' height=\\'44\\' rx=\\'10\\' fill=\\'%23F3F4F6\\'/><text x=\\'50%\\' y=\\'58%\\' text-anchor=\\'middle\\' font-size=\\'18\\'>💪</text></svg>'`;
      listEl.innerHTML = candidates.map(cand => {
        const cleanName = typeof TrainingPlan !== 'undefined' ? TrainingPlan.cleanName(cand.name) : cand.name;
        return `
          <div class="swap-option-card" onclick="HomeWorkoutApp.selectPlanSwapExercise('${this.escapeHtml(cand.id)}')">
            <div class="swap-option-left">
              <img class="swap-option-thumb" src="${this.escapeHtml(cand.thumbnailUrl || '')}" alt="${this.escapeHtml(cleanName)}" loading="lazy" onerror="${thumbFallback}">
              <div class="swap-option-info">
                <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                  <div class="swap-option-title">${this.escapeHtml(cleanName)}</div>
                  <span class="plan-swap-badge">${this.escapeHtml(cand._swapSource)}</span>
                </div>
                <div class="swap-option-meta">
                  <span>🎯 ${this.escapeHtml(cand.target || cand.muscle || 'Full Body')}</span>
                  ${cand.equipment ? ` • <span>${this.escapeHtml(cand.equipment)}</span>` : ''}
                </div>
              </div>
            </div>
            <span class="swap-select-cta" style="font-size:0.78rem; font-weight:800; color:var(--brand-blue);">Use</span>
          </div>
        `;
      }).join('');
    }

    backdrop.classList.add('active');
  },

  closePlanSwapSheet() {
    const backdrop = document.getElementById('planSwapSheetBackdrop');
    if (backdrop) backdrop.classList.remove('active');
  },

  selectPlanSwapExercise(newExId) {
    if (!this.activeWorkout || !this.activeWorkout.isPlanWorkout) return;
    const current = this.activeWorkout.exercises[this.activeExerciseIndex];
    if (!current) return;

    let cand = (typeof TrainingPlan !== 'undefined') ? TrainingPlan.lookup(newExId) : null;
    if (!cand && typeof ExerciseDataset !== 'undefined' && Array.isArray(ExerciseDataset.allExercises)) {
      cand = ExerciseDataset.allExercises.find(e => String(e.id) === String(newExId));
    }
    if (!cand) return;

    const cleanName = typeof TrainingPlan !== 'undefined' ? TrainingPlan.cleanName(cand.name) : cand.name;
    const replacement = {
      ...cand,
      name: cleanName,
      planSlot: current.planSlot,
      planLabel: current.planLabel,
      planSets: current.planSets,
      planReps: current.planReps,
      planRest: current.planRest,
      planCardioMinutes: current.planCardioMinutes || null,
      reps: current.planReps
    };
    delete replacement.loggedSets;

    this.activeWorkout.exercises[this.activeExerciseIndex] = replacement;
    this.closePlanSwapSheet();
    this.loadCurrentExercise();
  },

  startTimer() {
    if (this.timerInterval) clearInterval(this.timerInterval);

    this.updateTimerDisplay();

    this.timerInterval = setInterval(() => {
      if (this.isPaused) return;

      if (this.activeWorkout && this.activeWorkout.isPlanWorkout) {
        this.timerSeconds++;
        this.updateTimerDisplay();
        // Keep the saved copy's clock roughly up to date in case the page is closed
        if (this.timerSeconds % 15 === 0) this.persistActiveWorkout();
        return;
      }

      this.timerSeconds--;
      this.updateTimerDisplay();

      if (this.timerSeconds <= 0) {
        clearInterval(this.timerInterval);
        this.nextExercise();
      }
    }, 1000);
  },

  updateTimerDisplay() {
    const timerEl = document.getElementById('runnerTimerNum');
    if (!timerEl) return;
    const mins = Math.floor(this.timerSeconds / 60);
    const secs = this.timerSeconds % 60;
    timerEl.textContent = `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  },

  toggleTimerPause() {
    this.isPaused = !this.isPaused;
    // Pause/resume the rest timer too (it counts to a fixed end time)
    if (this.restEndsAt) {
      if (this.isPaused) {
        this.restPausedAt = Date.now();
      } else if (this.restPausedAt) {
        this.restEndsAt += Date.now() - this.restPausedAt;
        this.restPausedAt = null;
      }
    }
    const pauseBtn = document.getElementById('runnerPauseBtn');
    if (pauseBtn) {
      pauseBtn.innerHTML = this.isPaused
        ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg><span>RESUME</span>`
        : `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg><span>PAUSE</span>`;
    }
  },

  prevExercise() {
    if (this.activeExerciseIndex > 0) {
      // The rest timer keeps running: you still rest after your last set
      this.activeExerciseIndex--;
      this.loadCurrentExercise();
    }
  },

  // ─── "SOMETHING HURTS?" (like asking a trainer) ─────────────────────────────
  PAIN_AREAS: {
    knee:     { label: 'Knee',           icon: '🦵', advice: 'Use less weight and go less deep. Keep your knees pointing the same way as your toes.' },
    back:     { label: 'Lower back',     icon: '🔙', advice: 'Use less weight and keep your back flat. Skip heavy bending exercises today.' },
    shoulder: { label: 'Shoulder',       icon: '💪', advice: 'Use less weight and a shorter movement (don\'t go as deep). Keep your elbows a little lower.' },
    elbow:    { label: 'Elbow or wrist', icon: '✋', advice: 'Use less weight and keep your wrists straight. A machine or a different grip often feels better.' },
    other:    { label: 'Somewhere else', icon: '❓', advice: 'Use less weight and move slowly. If it still hurts, skip this exercise today.' }
  },

  openPainSheet() {
    const exercise = this.activeWorkout && this.activeWorkout.exercises[this.activeExerciseIndex];
    if (!exercise) return;
    document.getElementById('painSheet')?.remove();
    const sheet = document.createElement('div');
    sheet.id = 'painSheet';
    sheet.className = 'warmup-overlay';
    sheet.innerHTML = `
      <div class="warmup-box" role="dialog" aria-modal="true" aria-labelledby="painTitle">
        <div class="warmup-kicker">${this.escapeHtml(exercise.name)}</div>
        <h3 class="warmup-title" id="painTitle">🩹 Where does it hurt?</h3>
        <div class="pain-stop-note">⚠️ <strong>Sharp or sudden pain? Stop now.</strong> If it doesn't go away, see a doctor or physio.</div>
        <div class="warmup-steps" id="painAreaList">
          ${Object.entries(this.PAIN_AREAS).map(([key, a]) => `
            <button type="button" class="warmup-step" onclick="HomeWorkoutApp.choosePainArea('${key}')">
              <span class="warmup-check">${a.icon}</span>
              <span class="warmup-step-text">${a.label}</span>
            </button>`).join('')}
        </div>
        <div id="painAdvice"></div>
        <button type="button" class="warmup-skip-btn" onclick="document.getElementById('painSheet').remove()">Close</button>
      </div>`;
    sheet.addEventListener('click', e => { if (e.target === sheet) sheet.remove(); });
    document.body.appendChild(sheet);
  },

  choosePainArea(key) {
    const area = this.PAIN_AREAS[key];
    const exercise = this.activeWorkout && this.activeWorkout.exercises[this.activeExerciseIndex];
    const box = document.getElementById('painAdvice');
    if (!area || !exercise || !box) return;
    exercise.painArea = key; // saved with the workout, shown in history
    this.persistActiveWorkout();
    document.getElementById('painAreaList')?.remove();
    box.innerHTML = `
      <div class="pain-advice-card">
        <div class="trainer-tips-title">${area.icon} ${this.escapeHtml(area.label)}: trainer advice</div>
        <p>${this.escapeHtml(area.advice)}</p>
      </div>
      <button type="button" class="warmup-start-btn" onclick="HomeWorkoutApp.painAction('lighter')">Continue with less weight</button>
      <button type="button" class="pain-option-btn" onclick="HomeWorkoutApp.painAction('swap')">🔁 Try a different exercise</button>
      <button type="button" class="pain-option-btn" onclick="HomeWorkoutApp.painAction('skip')">⏭ Skip this exercise today</button>`;
  },

  painAction(action) {
    document.getElementById('painSheet')?.remove();
    const exercise = this.activeWorkout && this.activeWorkout.exercises[this.activeExerciseIndex];
    if (!exercise) return;
    if (action === 'swap') {
      this.openPlanSwapSheet();
    } else if (action === 'skip') {
      exercise.painSkipped = true;
      this.persistActiveWorkout();
      this.nextExercise();
    } else if (action === 'lighter' && Array.isArray(exercise.loggedSets)) {
      // About 20% less weight on the sets not done yet (rounded to 0.5 kg)
      exercise.loggedSets.forEach(s => {
        const w = parseFloat(s.weight);
        if (!s.done && !isNaN(w) && w > 0) s.weight = Math.max(0, Math.round(w * 0.8 * 2) / 2);
      });
      this.persistActiveWorkout();
      this.loadCurrentExercise();
    }
  },

  nextExercise() {
    // The rest timer keeps running across exercises (it is stopped when the workout ends)
    this.activeExerciseIndex++;
    if (this.activeExerciseIndex < this.activeWorkout.exercises.length) {
      this.loadCurrentExercise();
    } else {
      this.completeWorkoutSession();
    }
  },

  completeWorkoutSession() {
    const isPlan = Boolean(this.activeWorkout && this.activeWorkout.isPlanWorkout);
    if (isPlan) {
      const anyDone = (this.activeWorkout.exercises || []).some(ex =>
        Array.isArray(ex.loggedSets) && ex.loggedSets.some(s => s && s.done)
      );
      if (!anyDone && !confirm('No sets were ticked. Finish anyway?')) {
        this.activeExerciseIndex = Math.max(0, (this.activeWorkout.exercises || []).length - 1);
        this.loadCurrentExercise();
        return;
      }
      // Normalize any numeric strings on loggedSets before saving
      (this.activeWorkout.exercises || []).forEach(ex => {
        if (!Array.isArray(ex.loggedSets) || ex.planSlot === 'cardio') return;
        ex.loggedSets = ex.loggedSets.map(s => {
          const w = (ex.equipment_tier === 'bodyweight' || s.weight === '' || s.weight == null)
            ? null
            : (isNaN(parseFloat(s.weight)) ? null : Math.round(parseFloat(s.weight) * 100) / 100);
          const r = (s.reps === '' || s.reps == null) ? 0 : (parseInt(s.reps, 10) || 0);
          return { weight: w, reps: r, done: Boolean(s.done) };
        });
      });
    }

    if (this.timerInterval) clearInterval(this.timerInterval);
    this.stopRestTimer();
    this.releaseWakeLock();

    let result;
    const isDaily = this.activeWorkout && this.activeWorkout.isDailyMuscleRoutine;
    const isSingle = this.activeWorkout && this.activeWorkout.isSingleExercise;

    if (isPlan) {
      const elapsedSeconds = this.timerSeconds > 0
        ? this.timerSeconds
        : Math.max(0, Math.round((Date.now() - (this.workoutStartedAt || Date.now())) / 1000));
      result = HomeWorkoutStore.completePlanSession(this.activeWorkout, elapsedSeconds);
      HomeWorkoutStore.clearActiveWorkout();
      const summary = this.computePlanResults(this.activeWorkout, elapsedSeconds, result && result.log ? result.log.id : null);

      const modal = document.getElementById('workoutRunnerModal');
      if (modal) {
        modal.classList.remove('active');
        modal.classList.remove('plan-mode');
      }
      this.closePlanSwapSheet();

      this.renderHeader();
      this.renderTodayCard();
      this.renderWeeklyGoalCard();
      this.renderChallengeCarousel();
      this.renderBodyFocus({ forceRefresh: true });

      const workoutTitle = result && result.log ? result.log.challengeTitle : (this.activeWorkout.title || 'WORKOUT');
      if (typeof TelemetryTracker !== 'undefined' && this.activeWorkout) {
        TelemetryTracker.trackWorkoutComplete(
          this.activeWorkout.id,
          workoutTitle,
          result && result.log ? result.log.durationMinutes : 18,
          result && result.log ? result.log.caloriesBurned : 145,
          this.activeWorkout.exercises ? this.activeWorkout.exercises.length : 1
        );
      }

      const next = result.plan ? TrainingPlan.buildSession(result.plan) : null;
      this.showWorkoutResults(summary, next);
      return;
    }

    if (isDaily) {
      const exerciseIds = this.activeWorkout.exercises.map(e => e.id);
      result = HomeWorkoutStore.logMuscleSessionCompleted(this.activeWorkout.muscle, exerciseIds, this.activeWorkout.exercises);
    } else if (isSingle && this.activeWorkout.exercises && this.activeWorkout.exercises.length > 0) {
      const ex = this.activeWorkout.exercises[0];
      result = HomeWorkoutStore.logSingleExerciseCompleted(ex, this.activeWorkout.muscle);
    } else {
      result = HomeWorkoutStore.logWorkoutCompletion(
        this.activeWorkout.id,
        this.activeWorkout.currentDay || 1,
        this.activeWorkout.title
      );
    }

    const modal = document.getElementById('workoutRunnerModal');
    if (modal) {
      modal.classList.remove('active');
      modal.classList.remove('plan-mode');
    }
    this.closePlanSwapSheet();

    // Refresh all UI states
    this.renderHeader();
    this.renderTodayCard();
    this.renderWeeklyGoalCard();
    this.renderChallengeCarousel();
    this.renderBodyFocus({ forceRefresh: true });

    const workoutTitle = result && result.log ? result.log.challengeTitle : (this.activeWorkout.title || 'WORKOUT');
    if (typeof TelemetryTracker !== 'undefined' && this.activeWorkout) {
      TelemetryTracker.trackWorkoutComplete(
        this.activeWorkout.id,
        workoutTitle,
        result && result.log ? result.log.durationMinutes : 18,
        result && result.log ? result.log.caloriesBurned : 145,
        this.activeWorkout.exercises ? this.activeWorkout.exercises.length : 1
      );
    }

    if (isDaily) {
      const mName = this.activeWorkout.muscle.toUpperCase();
      alert(`🎉 ${mName} ROUTINE COMPLETED!\n\nAwesome work! All 5 exercises finished.\n• Logged: ${workoutTitle}\n• Weekly Goal Progress: ${result.user.weeklyCompletedCount}/${result.user.weeklyGoalTarget}\n• Streak updated: ${result.user.streakCount} 🔥\n\n✨ Rotation Saved: Next time you do ${mName}, 5 fresh, unrepeated exercises will be recommended!`);
    } else {
      alert(`🎉 WORKOUT COMPLETED!\n\nAwesome work!\n• Logged: "${workoutTitle}"\n• Weekly Goal Progress: ${result.user.weeklyCompletedCount}/${result.user.weeklyGoalTarget}\n• Streak updated: ${result.user.streakCount} 🔥`);
    }

    // No account yet? Offer to save their progress now that there is something worth keeping
    this.maybeShowSavePrompt();
  },

  computePlanResults(workout, elapsedSeconds, excludeLogId) {
    const exercises = (workout && workout.exercises) || [];
    let exercisesDone = 0;
    let setsDone = 0;
    let totalSets = 0;
    let totalVolume = 0;
    const prs = [];

    for (const ex of exercises) {
      const logged = Array.isArray(ex.loggedSets) ? ex.loggedSets : [];
      const doneSets = logged.filter(s => s && s.done);
      if (doneSets.length > 0) exercisesDone++;

      if (ex.planSlot === 'cardio') continue;

      totalSets += logged.length;
      setsDone += doneSets.length;

      let best1RM = 0;
      let bestSet = null;
      for (const s of doneSets) {
        const w = Number(s.weight);
        const r = Number(s.reps);
        if (w > 0 && r > 0) {
          totalVolume += w * r;
          const est = w * (1 + r / 30);
          if (est > best1RM) {
            best1RM = est;
            bestSet = { weight: w, reps: r };
          }
        }
      }

      if (bestSet && best1RM > 0) {
        const priorBest = HomeWorkoutStore.getExerciseBest1RM(ex.id, excludeLogId);
        // A record means beating an earlier best; the first time an exercise is logged isn't one
        if (priorBest > 0 && best1RM > priorBest) {
          prs.push({
            name: ex.name,
            weight: bestSet.weight,
            reps: bestSet.reps,
            est1RM: Math.round(best1RM * 10) / 10
          });
        }
      }
    }

    return {
      title: (workout && workout.title) || 'Workout Complete',
      timeFormatted: this.formatSeconds(elapsedSeconds),
      exercisesDone,
      totalExercises: exercises.length,
      setsDone,
      totalSets,
      totalVolume: Math.round(totalVolume),
      prs
    };
  },

  showWorkoutResults(summary, nextSession) {
    const backdrop = document.getElementById('workoutResultsBackdrop');
    const content = document.getElementById('workoutResultsContent');
    if (!backdrop || !content) {
      this.maybeShowSavePrompt();
      return;
    }

    const prsHtml = summary.prs.length > 0
      ? `
        <div class="results-pr-section">
          <div class="results-pr-header">🏆 New Personal Records</div>
          <div class="results-pr-list">
            ${summary.prs.map(pr => `
              <div class="results-pr-item">
                <span>${this.escapeHtml(pr.name)}</span>
                <span class="results-pr-detail">${pr.weight} kg × ${pr.reps} (1RM ~${pr.est1RM} kg)</span>
              </div>
            `).join('')}
          </div>
        </div>
      `
      : '';

    const nextHtml = nextSession
      ? `<div class="results-next-box">Next up: Week ${nextSession.week} · Day ${nextSession.dayNumber}: ${this.escapeHtml(nextSession.name)}</div>`
      : '';

    content.innerHTML = `
      <div class="results-hero">
        <div class="results-trophy">🎉</div>
        <div class="results-kicker">Workout Complete</div>
        <h3 class="results-title" id="resultsTitle">${this.escapeHtml(summary.title)}</h3>
      </div>

      <div class="results-stats-grid">
        <div class="results-stat-card">
          <div class="results-stat-val" id="resStatTime">${this.escapeHtml(summary.timeFormatted)}</div>
          <div class="results-stat-label">Total Time</div>
        </div>
        <div class="results-stat-card">
          <div class="results-stat-val" id="resStatVolume">${summary.totalVolume.toLocaleString()} kg</div>
          <div class="results-stat-label">Total Volume</div>
        </div>
        <div class="results-stat-card">
          <div class="results-stat-val" id="resStatExercises">${summary.exercisesDone} of ${summary.totalExercises}</div>
          <div class="results-stat-label">Exercises Done</div>
        </div>
        <div class="results-stat-card">
          <div class="results-stat-val" id="resStatSets">${summary.setsDone} of ${summary.totalSets}</div>
          <div class="results-stat-label">Sets Done</div>
        </div>
      </div>

      ${prsHtml}
      ${nextHtml}
      ${(() => {
        const p = HomeWorkoutStore.getPlan();
        if (!p || typeof TrainingPlan === 'undefined' || !TrainingPlan.FOOD) return '';
        return `<div class="results-food-box">🍽️ <strong>Eat well now:</strong> ${this.escapeHtml(TrainingPlan.getFoodGuide(p.goal).afterWorkout)}</div>`;
      })()}

      <button type="button" class="start-day-pill-btn" id="resultsDoneBtn" style="background: var(--brand-blue); color: #FFFFFF;" onclick="HomeWorkoutApp.closeWorkoutResults()">
        Done
      </button>
    `;

    backdrop.classList.add('active');
  },

  closeWorkoutResults() {
    const backdrop = document.getElementById('workoutResultsBackdrop');
    if (backdrop) backdrop.classList.remove('active');
    this.maybeShowSavePrompt();
  },

  closeWorkoutRunner(fromPop = false) {
    if (fromPop || confirm('Quit current workout session?')) {
      if (this.timerInterval) clearInterval(this.timerInterval);
      this.stopRestTimer();
      this.releaseWakeLock();
      this.closePlanSwapSheet();
      // Quitting means "don't save this workout": nothing to resume later
      HomeWorkoutStore.clearActiveWorkout();
      const modal = document.getElementById('workoutRunnerModal');
      if (modal) {
        modal.classList.remove('active');
        modal.classList.remove('plan-mode');
      }
      if (!fromPop && typeof window !== 'undefined' && window.history) {
        if (window.history.state && window.history.state.modal === 'workoutRunnerModal') {
          window.history.back();
        }
      }
    }
  },

  // ========================================================
  // CENTRAL MODAL & HISTORY MANAGEMENT SYSTEM
  // ========================================================
  openModal(modalId, hash) {
    const el = document.getElementById(modalId);
    if (!el) return;
    el.classList.add('active');
    this.pushNavState({ modal: modalId }, '', '#' + (hash || modalId));
  },

  closeModal(modalId, fromPop = false) {
    const el = document.getElementById(modalId);
    if (el) el.classList.remove('active');
    if (!fromPop && typeof window !== 'undefined' && window.history) {
      if (window.history.state && window.history.state.modal === modalId) {
        window.history.back();
      }
    }
  },

  // ========================================================
  // FITNESS LEVEL SELECTION MODAL
  // ========================================================
  openLevelModal() {
    const currentLevel = HomeWorkoutStore.getUserLevel();
    const modal = document.getElementById('levelModalBackdrop');
    if (!modal) return;

    const list = document.getElementById('levelModalOptionsList');
    if (list) {
      list.querySelectorAll('.level-select-card').forEach(card => {
        card.classList.toggle('active', card.getAttribute('data-lvl') === currentLevel);
      });
    }

    this.openModal('levelModalBackdrop', 'level');
    if (typeof TelemetryTracker !== 'undefined') {
      TelemetryTracker.trackScreen('fitness_level_modal', currentLevel);
    }
  },

  closeLevelModal(fromPop = false) {
    this.closeModal('levelModalBackdrop', fromPop);
  },

  setUserLevel(lvl) {
    HomeWorkoutStore.setUserLevel(lvl);
    this.activeFocusLevel = lvl;
    this.renderHeader();
    this.renderBodyFocus({ forceRefresh: true });
    this.closeLevelModal();
  },

  // ========================================================
  // EDIT WEEKLY GOAL MODAL
  // ========================================================
  openGoalModal() {
    const user = HomeWorkoutStore.getUser();
    const modal = document.getElementById('goalModalBackdrop');
    if (!modal) return;

    const grid = document.getElementById('goalOptionsGrid');
    if (grid) {
      grid.innerHTML = [3, 4, 5, 6, 7].map(num => `
        <button class="goal-day-btn ${user.weeklyGoalTarget === num ? 'active' : ''}" onclick="HomeWorkoutApp.selectGoalTarget(${num})">
          ${num}
        </button>
      `).join('');
    }

    this.openModal('goalModalBackdrop', 'goal');
    if (typeof TelemetryTracker !== 'undefined') {
      TelemetryTracker.trackScreen('weekly_goal_modal', `${user.weeklyGoalTarget || 5}_days`);
    }
  },

  selectGoalTarget(target) {
    HomeWorkoutStore.updateWeeklyGoal(target);
    this.renderWeeklyGoalCard();
    this.closeGoalModal();
  },

  closeGoalModal(fromPop = false) {
    this.closeModal('goalModalBackdrop', fromPop);
  },

  // ========================================================
  // PRO MEMBERSHIP MODAL
  // ========================================================
  openProModal() {
    this.openModal('proModalBackdrop', 'pro');
    if (typeof TelemetryTracker !== 'undefined') {
      TelemetryTracker.trackScreen('pro_membership_modal');
    }
  },

  closeProModal(fromPop = false) {
    this.closeModal('proModalBackdrop', fromPop);
  },

  activatePro() {
    const user = HomeWorkoutStore.togglePro();
    this.renderHeader();
    this.closeProModal();
    alert(user.isPro ? '👑 PRO ACCESS ACTIVATED! All premium workouts and features are now unlocked.' : 'PRO deactivated.');
  },

  // ========================================================
  // SET NEW PASSWORD MODAL (FROM RESET EMAIL LINK)
  // ========================================================
  openNewPasswordModal() {
    this.openModal('newPasswordModalBackdrop', 'recovery');
  },

  closeNewPasswordModal(fromPop = false) {
    this.closeModal('newPasswordModalBackdrop', fromPop);
  },

  async submitNewPassword() {
    const p1 = document.getElementById('newPasswordInput')?.value?.trim();
    const p2 = document.getElementById('newPasswordConfirmInput')?.value?.trim();
    const feedback = document.getElementById('newPassFeedback');

    const showMsg = (msg, isErr = true) => {
      if (!feedback) return;
      feedback.style.display = 'block';
      feedback.style.background = isErr ? '#FEE2E2' : '#ECFDF5';
      feedback.style.color = isErr ? '#B91C1C' : '#047857';
      feedback.textContent = (isErr ? '⚠️ ' : '✅ ') + msg;
    };

    if (!navigator.onLine) {
      showMsg('Connect to the internet to reset your password.');
      return;
    }

    if (!p1 || p1.length < 8) {
      showMsg('Password must be at least 8 characters long.');
      return;
    }
    if (p1 !== p2) {
      showMsg('Passwords do not match. Please re-enter.');
      return;
    }

    const btn = document.getElementById('newPassSubmitBtn');
    if (btn) { btn.disabled = true; btn.textContent = 'Updating Password...'; }

    try {
      await HomeWorkoutStore.updateNewPassword(p1);
      showMsg('Password updated successfully! Welcome to your account.', false);
      setTimeout(() => {
        this.closeNewPasswordModal();
        this.renderHeader();
        this.renderWeeklyGoalCard();
        this.renderBodyFocus();
        this.renderSettingsScreen();
        if (btn) { btn.disabled = false; btn.textContent = 'Update Password & Sign In'; }
      }, 1200);
    } catch (err) {
      showMsg(err.message || 'Failed to update password.');
      if (btn) { btn.disabled = false; btn.textContent = 'Update Password & Sign In'; }
    }
  },

  // Opens "Set new password" once, when the user arrives from a password reset email.
  // (Only for type=recovery links: Google sign-in and email confirmation links also carry
  // tokens in the address and must NOT open this.)
  showPasswordRecovery() {
    if (this._recoveryShown) return;
    this._recoveryShown = true;
    setTimeout(() => this.openNewPasswordModal(), 350);
  },

  // ========================================================
  // HTML5 HISTORY & POPSTATE NAVIGATION (MOBILE BACK BUTTON)
  // ========================================================
  initNavigation() {
    if (typeof window === 'undefined' || !window.history) return;

    // Set initial baseline state on launch
    const initialHash = (window.location.hash || '').replace(/^#/, '');
    const validTabs = ['training', 'discover', 'report', 'settings'];
    const activeTab = validTabs.includes(initialHash) ? initialHash : 'training';

    try {
      window.history.replaceState({ tab: activeTab, screen: activeTab }, '', '#' + activeTab);
    } catch (e) {}

    window.addEventListener('popstate', (e) => {
      this.handlePopState(e);
    });
  },

  pushNavState(state, title, hash) {
    if (typeof window === 'undefined' || !window.history) return;
    try {
      window.history.pushState(state, title || '', hash || ('#' + (state.tab || state.modal || 'training')));
    } catch (e) {}
  },

  handlePopState(event) {
    // 0. Sheets shown over the workout screen: Back just closes the sheet
    const swapSheet = document.getElementById('planSwapSheetBackdrop');
    if (swapSheet && swapSheet.classList.contains('active')) {
      this.closePlanSwapSheet();
      // Put the workout's history entry back so the next Back still asks before quitting
      this.pushNavState({ modal: 'workoutRunnerModal' }, 'Workout Runner', '#runner');
      return;
    }
    const resultsSheet = document.getElementById('workoutResultsBackdrop');
    if (resultsSheet && resultsSheet.classList.contains('active')) {
      this.closeWorkoutResults();
      return;
    }

    // 1. Check if workout runner modal is active
    const runnerModal = document.getElementById('workoutRunnerModal');
    if (runnerModal && runnerModal.classList.contains('active')) {
      if (confirm('Quit current workout session?')) {
        this.closeWorkoutRunner(true);
      } else {
        // Re-push state so user remains inside runner
        this.pushNavState({ modal: 'workoutRunnerModal' }, 'Workout Runner', '#runner');
      }
      return;
    }

    // 1b. Plan setup opened from the app (first-visit setup has no history entry to go back to)
    const onboarding = document.getElementById('onboardingOverlay');
    if (onboarding && onboarding.classList.contains('active')) {
      if (this.ob && this.ob.editing) this.closeOnboarding(true);
      return;
    }

    // 2. Check if any overlay modal is open (close modal, stay on screen)
    const modalBackdrops = [
      'accountSecurityModalBackdrop',
      'authModalBackdrop',
      'newPasswordModalBackdrop',
      'levelModalBackdrop',
      'goalModalBackdrop',
      'proModalBackdrop',
      'swapExerciseModalBackdrop',
      'saveProgressBackdrop',
      'resumeWorkoutBackdrop',
      'exerciseProgressBackdrop',
      'bodyWeightModalBackdrop'
    ];
    for (const id of modalBackdrops) {
      const modal = document.getElementById(id);
      if (modal && modal.classList.contains('active')) {
        this.closeModal(id, true);
        return;
      }
    }

    // 3. Tab switching from browser history
    if (event.state && event.state.tab) {
      this.switchTab(event.state.tab, false);
    } else {
      if (this.currentTab !== 'training') {
        this.switchTab('training', false);
      }
    }
  },

  navigateBack() {
    if (typeof window !== 'undefined' && window.history && window.history.length > 1) {
      window.history.back();
    } else {
      this.goToHome();
    }
  },

  goToHome() {
    this.switchTab('training', true);
  },

  switchTab(tabId, pushHistory = true) {
    this.currentTab = tabId;

    if (pushHistory) {
      this.pushNavState({ tab: tabId, screen: tabId }, tabId, '#' + tabId);
    }

    // Update bottom navigation active button
    document.querySelectorAll('.hw-nav-btn').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === tabId);
    });

    // Hide all 4 top-level screen sections
    const screens = ['dashboardScreen', 'directoryScreen', 'reportScreen', 'settingsScreen'];
    screens.forEach(id => {
      const el = document.getElementById(id);
      if (el) el.classList.remove('active');
    });

    // Activate the selected screen
    if (tabId === 'training') {
      const dash = document.getElementById('dashboardScreen');
      if (dash) dash.classList.add('active');
      this.currentScreen = 'dashboard';
      this.renderHeader();
      this.renderTodayCard();
      this.renderWeeklyGoalCard();
      this.renderChallengeCarousel();
      this.renderBodyFocus();
    } else if (tabId === 'discover') {
      const dir = document.getElementById('directoryScreen');
      if (dir) dir.classList.add('active');
      this.currentScreen = 'directory';
      this.openExerciseExplorer();
    } else if (tabId === 'report') {
      const rep = document.getElementById('reportScreen');
      if (rep) rep.classList.add('active');
      this.currentScreen = 'report';
      this.renderReportScreen();
    } else if (tabId === 'settings') {
      const set = document.getElementById('settingsScreen');
      if (set) set.classList.add('active');
      this.currentScreen = 'settings';
      this.renderSettingsScreen();
    }

    if (typeof TelemetryTracker !== 'undefined') {
      TelemetryTracker.trackScreen(this.currentScreen, tabId);
    }

    const scrollContainer = document.querySelector('.hw-main-scroll');
    if (scrollContainer) scrollContainer.scrollTop = 0;
  },

  _parseDate(isoOrDate) {
    if (!isoOrDate) return null;
    const s = String(isoOrDate).trim();
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) {
      return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    }
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  },

  formatShortDate(isoOrDate) {
    const d = this._parseDate(isoOrDate);
    if (!d) return '';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${d.getDate()} ${months[d.getMonth()]}`;
  },

  formatMonthDay(isoOrDate) {
    const d = this._parseDate(isoOrDate);
    if (!d) return '';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${months[d.getMonth()]} ${d.getDate()}`;
  },

  // strokeColor must be a plain colour (e.g. '#0052FF'), not var(--…): CSS variables
  // inside SVG attributes are not drawn by every browser (Safari on iPhone).
  renderSvgLineChart(points, { unit = 'kg', strokeColor = '#0052FF', ariaLabel = 'Progress chart', chartId = 'chart', singlePointMessage = 'Do this exercise again to see a trend' } = {}) {
    if (!Array.isArray(points) || points.length === 0) return '';

    const W = 320;
    const H = 160;
    const padL = 40;
    const padR = 14;
    const padT = 16;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const vals = points.map(p => Number(p.value) || 0);
    const minRaw = Math.min(...vals);
    const maxRaw = Math.max(...vals);
    let yMin, yMax;
    if (minRaw === maxRaw) {
      const pad = unit === 'reps' ? 2 : 5;
      yMin = Math.max(0, minRaw - pad);
      yMax = maxRaw + pad;
    } else {
      const span = maxRaw - minRaw;
      yMin = Math.max(0, minRaw - span * 0.15);
      yMax = maxRaw + span * 0.15;
    }
    const ySpan = (yMax - yMin) || 1;
    const formatAxisNum = n => {
      const rounded = Math.round(n * 10) / 10;
      return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
    };

    const coords = points.map((p, i) => {
      const x = points.length === 1
        ? padL + plotW / 2
        : padL + (i / (points.length - 1)) * plotW;
      const y = points.length === 1 && minRaw === maxRaw
        ? padT + plotH / 2
        : padT + plotH - ((Number(p.value) - yMin) / ySpan) * plotH;
      return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, point: p, idx: i };
    });

    this._chartData[chartId] = { points, unit, strokeColor };

    const gridTicks = [yMin, yMin + ySpan / 2, yMax];
    const gridHtml = gridTicks.map(v => {
      const y = Math.round((padT + plotH - ((v - yMin) / ySpan) * plotH) * 10) / 10;
      return `
        <line class="chart-grid-line" x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}"></line>
        <text class="chart-axis-label" x="${padL - 6}" y="${y + 3}" text-anchor="end">${this.escapeHtml(formatAxisNum(v))}</text>
      `;
    }).join('');

    const labelIndices = [];
    if (points.length === 1) {
      labelIndices.push({ i: 0, anchor: 'middle' });
    } else if (points.length === 2) {
      labelIndices.push({ i: 0, anchor: 'start' }, { i: 1, anchor: 'end' });
    } else {
      const mid = Math.floor((points.length - 1) / 2);
      labelIndices.push({ i: 0, anchor: 'start' }, { i: mid, anchor: 'middle' }, { i: points.length - 1, anchor: 'end' });
    }
    const xLabelsHtml = labelIndices.map(({ i, anchor }) => {
      const c = coords[i];
      const lbl = this.formatShortDate(c.point.date) || c.point.label || '';
      return `<text class="chart-axis-label" x="${c.x}" y="${H - 6}" text-anchor="${anchor}">${this.escapeHtml(lbl)}</text>`;
    }).join('');

    const polyPoints = coords.map(c => `${c.x},${c.y}`).join(' ');
    const baseRadius = points.length > 20 ? 3 : 4.5;
    const dotsHtml = coords.map(c => `
      <g onclick="HomeWorkoutApp.selectChartPoint('${this.escapeHtml(chartId)}', ${c.idx})">
        <circle class="chart-dot-hit" cx="${c.x}" cy="${c.y}" r="11"></circle>
        <circle class="chart-dot" id="chartDot-${this.escapeHtml(chartId)}-${c.idx}"
          cx="${c.x}" cy="${c.y}" r="${baseRadius}"
          fill="#FFFFFF" stroke="${this.escapeHtml(strokeColor)}" stroke-width="2.5"></circle>
      </g>
    `).join('');

    const lastPt = points[points.length - 1];
    const lastLbl = this.formatShortDate(lastPt.date) || lastPt.label || '';
    const defaultReadout = `${lastLbl ? lastLbl + ' · ' : ''}${lastPt.value} ${unit}`;

    return `
      <div class="progress-chart-box">
        <svg class="progress-chart-svg" id="chartSvg-${this.escapeHtml(chartId)}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${this.escapeHtml(ariaLabel)}">
          ${gridHtml}
          ${points.length >= 2 ? `<polyline fill="none" stroke="${this.escapeHtml(strokeColor)}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" points="${polyPoints}"></polyline>` : ''}
          ${dotsHtml}
          ${xLabelsHtml}
        </svg>
        <div class="chart-readout" id="chartReadout-${this.escapeHtml(chartId)}">${this.escapeHtml(defaultReadout)}</div>
        ${points.length === 1 && singlePointMessage ? `<div class="chart-single-hint">${this.escapeHtml(singlePointMessage)}</div>` : ''}
      </div>
    `;
  },

  selectChartPoint(chartId, idx) {
    const data = this._chartData && this._chartData[chartId];
    if (!data || !data.points || !data.points[idx]) return;
    const pt = data.points[idx];
    const baseRadius = data.points.length > 20 ? 3 : 4.5;

    data.points.forEach((_, i) => {
      const dot = document.getElementById(`chartDot-${chartId}-${i}`);
      if (!dot) return;
      const selected = i === idx;
      dot.setAttribute('r', String(selected ? baseRadius + 2 : baseRadius));
      dot.setAttribute('fill', selected ? data.strokeColor : '#FFFFFF');
    });

    const readout = document.getElementById(`chartReadout-${chartId}`);
    if (readout) {
      const dateStr = this.formatShortDate(pt.date) || pt.label || '';
      readout.textContent = `${dateStr ? dateStr + ' · ' : ''}${pt.value} ${data.unit}`;
    }
  },

  openExerciseProgress(exerciseId) {
    const history = HomeWorkoutStore.getExerciseHistory(exerciseId);
    const meta = HomeWorkoutStore.getLoggedExercises().find(e => String(e.id) === String(exerciseId));
    const content = document.getElementById('exerciseProgressContent');
    if (!content) return;

    const exName = (meta && meta.name) || 'Exercise Progress';
    const isBw = meta ? meta.isBodyweight : (history.length > 0 && history[0].topWeight === null);
    const unit = isBw ? 'reps' : 'kg';

    if (history.length === 0) {
      content.innerHTML = `
        <div class="progress-detail-header">
          <h3 class="sheet-title" id="exerciseProgressTitle" style="margin: 0;">${this.escapeHtml(exName)}</h3>
          <button type="button" class="runner-close-btn" onclick="HomeWorkoutApp.closeExerciseProgress()" style="font-size: 1.1rem; padding: 4px 8px;">✕</button>
        </div>
        <p class="progress-empty-hint">No completed sets logged for this exercise yet.</p>
      `;
      this.openModal('exerciseProgressBackdrop', 'exercise-progress');
      return;
    }

    const points = history.map(h => ({
      date: h.date,
      value: isBw ? h.bestReps : h.best1RM
    }));

    const first = points[0];
    const last = points[points.length - 1];
    const diff = Math.round((last.value - first.value) * 10) / 10;
    const sinceStr = this.formatMonthDay(first.date);

    let headline = '';
    let ariaLabel = '';
    if (points.length === 1) {
      headline = isBw ? `Best: ${last.value} reps` : `Estimated 1RM: ${last.value} kg`;
      ariaLabel = isBw
        ? `Best reps ${last.value} over 1 workout`
        : `Estimated max ${last.value} kg over 1 workout`;
    } else {
      if (diff > 0) {
        headline = isBw ? `+${diff} reps since ${sinceStr}` : `Up ${diff} kg since ${sinceStr}`;
      } else if (diff < 0) {
        headline = isBw ? `${diff} reps since ${sinceStr}` : `Down ${Math.abs(diff)} kg since ${sinceStr}`;
      } else {
        headline = `No change since ${sinceStr}`;
      }
      const verb = diff > 0 ? 'rose' : (diff < 0 ? 'fell' : 'stayed at');
      ariaLabel = isBw
        ? `Best reps ${verb} from ${first.value} to ${last.value} over ${points.length} workouts`
        : `Estimated max ${verb} from ${first.value} to ${last.value} kg over ${points.length} workouts`;
    }

    const chartHtml = this.renderSvgLineChart(points, {
      unit,
      strokeColor: '#0052FF',
      ariaLabel,
      chartId: 'ex-detail',
      singlePointMessage: 'Do this exercise again to see a trend'
    });

    const sessionsHtml = history.slice().reverse().map(h => {
      const dateStr = this.formatShortDate(h.date);
      const setsText = this.formatExerciseSetsSummary({
        loggedSets: h.sets.map(s => ({ ...s, done: true }))
      });
      return `
        <div class="progress-session-row">
          <span class="progress-session-date">${this.escapeHtml(dateStr)}</span>
          <span class="progress-session-sets">${this.escapeHtml(setsText)}</span>
        </div>
      `;
    }).join('');

    content.innerHTML = `
      <div class="progress-detail-header">
        <div>
          <h3 class="sheet-title" id="exerciseProgressTitle" style="margin: 0;">${this.escapeHtml(exName)}</h3>
          <div style="font-size: 0.76rem; color: var(--text-muted); font-weight: 700; margin-top: 2px;">
            ${isBw ? 'Best reps per workout' : 'Estimated 1-rep max over time'}
          </div>
        </div>
        <button type="button" class="runner-close-btn" onclick="HomeWorkoutApp.closeExerciseProgress()" style="font-size: 1.1rem; padding: 4px 8px;">✕</button>
      </div>

      <div class="progress-headline-pill ${diff > 0 ? 'positive' : ''}" id="exerciseProgressHeadline">${this.escapeHtml(headline)}</div>

      ${chartHtml}

      <div style="font-size: 0.78rem; font-weight: 800; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.03em; margin-top: 4px;">
        Past Sessions (${history.length})
      </div>
      <div class="progress-session-list">
        ${sessionsHtml}
      </div>
    `;

    this.openModal('exerciseProgressBackdrop', 'exercise-progress');
  },

  closeExerciseProgress(fromPop = false) {
    this.closeModal('exerciseProgressBackdrop', fromPop);
  },

  formatExerciseSetsSummary(ex) {
    if (!ex || !Array.isArray(ex.loggedSets)) return '';
    const doneSets = ex.loggedSets.filter(s => s && s.done);
    if (doneSets.length === 0) return '';
    if (ex.planSlot === 'cardio' || doneSets.every(s => s.minutes != null || s.rounds != null)) {
      const s = doneSets[0];
      if (s.minutes != null) return `${s.minutes} min`;
      if (s.rounds != null) return `${s.rounds} × ${s.seconds || 40}s`;
      return 'Done';
    }
    const weighted = doneSets.some(s => Number(s.weight) > 0);
    if (!weighted) {
      return `${doneSets.map(s => Number(s.reps) || 0).join(', ')} reps`;
    }
    const firstW = doneSets[0].weight;
    const allSame = firstW != null && doneSets.every(s => Number(s.weight) === Number(firstW) && Number(s.weight) > 0);
    if (allSame) {
      return `${Number(firstW)} kg × ${doneSets.map(s => Number(s.reps) || 0).join(', ')}`;
    }
    return doneSets
      .map(s => (Number(s.weight) > 0 ? `${Number(s.weight)} kg × ${Number(s.reps) || 0}` : `${Number(s.reps) || 0} reps`))
      .join(', ');
  },

  renderExerciseProgressSection(loggedExercises) {
    if (!loggedExercises || loggedExercises.length === 0) {
      return `
        <div class="progress-section-card" id="progressExercisesCard">
          <div class="progress-section-head">
            <h3 class="progress-section-title">Exercise Progress</h3>
          </div>
          <p class="progress-empty-hint">Log sets in a plan workout to unlock charts per exercise.</p>
        </div>
      `;
    }

    return `
      <div class="progress-section-card" id="progressExercisesCard">
        <div class="progress-section-head">
          <h3 class="progress-section-title">Exercise Progress</h3>
        </div>
        <div class="progress-list">
          ${loggedExercises.map(ex => {
            const lastStr = this.formatShortDate(ex.lastDate);
            const countLabel = `${ex.sessions} workout${ex.sessions === 1 ? '' : 's'}${lastStr ? ` · Last ${lastStr}` : ''}`;
            return `
              <button type="button" class="progress-ex-row" data-ex-id="${this.escapeHtml(ex.id)}" onclick="HomeWorkoutApp.openExerciseProgress('${this.escapeHtml(ex.id)}')">
                <div class="progress-ex-info">
                  <div class="progress-ex-name">${this.escapeHtml(ex.name)}</div>
                  <div class="progress-ex-meta">${this.escapeHtml(countLabel)}</div>
                </div>
                <span class="progress-ex-chevron">›</span>
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `;
  },

  toggleShowAllRecords() {
    this.showAllRecords = !this.showAllRecords;
    this.renderReportScreen();
  },

  renderPersonalRecordsSection(records) {
    if (!records || records.length === 0) {
      return `
        <div class="progress-section-card" id="progressRecordsCard">
          <div class="progress-section-head">
            <h3 class="progress-section-title">Personal Records</h3>
          </div>
          <p class="progress-empty-hint">Beat an earlier best on any exercise to earn your first trophy.</p>
        </div>
      `;
    }

    const visible = this.showAllRecords ? records : records.slice(0, 5);
    const hasMore = records.length > 5;

    return `
      <div class="progress-section-card" id="progressRecordsCard">
        <div class="progress-section-head">
          <h3 class="progress-section-title">Personal Records</h3>
          ${hasMore ? `
            <button type="button" class="progress-link-btn" id="prSeeAllBtn" onclick="HomeWorkoutApp.toggleShowAllRecords()">
              ${this.showAllRecords ? 'Show top 5' : `See all (${records.length})`}
            </button>
          ` : ''}
        </div>
        <div class="progress-list">
          ${visible.map(rec => {
            const dateStr = this.formatShortDate(rec.date);
            const scoreStr = rec.isBodyweight
              ? `${rec.reps} reps`
              : `${rec.weight} kg × ${rec.reps}`;
            const oneRmStr = rec.isBodyweight
              ? ''
              : `1RM ${rec.est1RM} kg`;
            return `
              <button type="button" class="progress-pr-row" onclick="HomeWorkoutApp.openExerciseProgress('${this.escapeHtml(rec.exerciseId)}')">
                <div class="progress-pr-left">
                  <span class="progress-pr-trophy">🏆</span>
                  <div style="min-width: 0;">
                    <div class="progress-pr-name">${this.escapeHtml(rec.name)}</div>
                    ${dateStr ? `<div class="progress-pr-date">${this.escapeHtml(dateStr)}</div>` : ''}
                  </div>
                </div>
                <div class="progress-pr-right">
                  <div class="progress-pr-score">${this.escapeHtml(scoreStr)}</div>
                  ${oneRmStr ? `<div class="progress-pr-1rm">${this.escapeHtml(oneRmStr)}</div>` : ''}
                </div>
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `;
  },

  _getTodayDateInputValue() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  },

  renderBodyWeightSection() {
    const entries = HomeWorkoutStore.getBodyWeights();
    const plan = HomeWorkoutStore.getPlan();
    const goal = plan && plan.goal;

    if (entries.length === 0) {
      return `
        <div class="progress-section-card" id="progressBodyWeightCard">
          <div class="progress-section-head">
            <h3 class="progress-section-title">Body Weight</h3>
            <button type="button" class="progress-link-btn" id="logBodyWeightBtn" onclick="HomeWorkoutApp.openBodyWeightModal()">+ Log weight</button>
          </div>
          <p class="progress-empty-hint" style="margin-bottom: 4px;">No weigh-ins logged yet.</p>
          <p class="bw-hint" style="margin-bottom: 0;">Weigh yourself once a week, same day, first thing in the morning.</p>
        </div>
      `;
    }

    const latest = entries[entries.length - 1];
    const first = entries[0];
    let changeText = `Logged ${this.formatMonthDay(latest.date)}`;
    let isGoodTrend = false;

    if (entries.length >= 2) {
      const diff = Math.round((latest.kg - first.kg) * 10) / 10;
      const sinceStr = this.formatMonthDay(first.date);
      if (diff > 0) changeText = `+${diff} kg since ${sinceStr}`;
      else if (diff < 0) changeText = `−${Math.abs(diff)} kg since ${sinceStr}`;
      else changeText = `No change since ${sinceStr}`;
      isGoodTrend = (goal === 'lose_weight' && diff < 0) || (goal === 'gain_weight' && diff > 0);
    }

    const strokeColor = isGoodTrend ? '#10B981' : '#0052FF';
    const points = entries.map(e => ({ date: e.date, value: e.kg }));
    const ariaLabel = entries.length === 1
      ? `Body weight ${latest.kg} kg on ${this.formatShortDate(latest.date)}`
      : `Body weight ${latest.kg >= first.kg ? 'changed' : 'fell'} from ${first.kg} to ${latest.kg} kg over ${entries.length} entries`;

    const chartHtml = this.renderSvgLineChart(points, {
      unit: 'kg',
      strokeColor,
      ariaLabel,
      chartId: 'body-weight',
      singlePointMessage: 'Log another weigh-in to see a trend'
    });

    const entriesHtml = entries.slice().reverse().map(e => `
      <div class="bw-entry-row" data-bw-date="${this.escapeHtml(e.date)}">
        <span class="bw-entry-date">${this.escapeHtml(this.formatShortDate(e.date))}</span>
        <span class="bw-entry-val">${this.escapeHtml(String(e.kg))} kg</span>
        <button type="button" class="bw-delete-btn" aria-label="Delete weigh-in for ${this.escapeHtml(e.date)}"
          onclick="HomeWorkoutApp.deleteBodyWeightEntry('${this.escapeHtml(e.date)}')">✕</button>
      </div>
    `).join('');

    return `
      <div class="progress-section-card" id="progressBodyWeightCard">
        <div class="progress-section-head">
          <h3 class="progress-section-title">Body Weight</h3>
          <button type="button" class="progress-link-btn" id="logBodyWeightBtn" onclick="HomeWorkoutApp.openBodyWeightModal()">+ Log weight</button>
        </div>
        <div class="bw-summary-row">
          <span class="bw-latest" id="bwLatestVal">${this.escapeHtml(String(latest.kg))} kg</span>
          <span class="bw-change ${isGoodTrend ? 'good' : ''}" id="bwChangePill">${this.escapeHtml(changeText)}</span>
        </div>
        ${chartHtml}
        <p class="bw-hint">Weigh yourself once a week, same day, first thing in the morning.</p>
        <div class="bw-entries-list" id="bwEntriesList">
          ${entriesHtml}
        </div>
      </div>
    `;
  },

  openBodyWeightModal() {
    const kgInput = document.getElementById('bodyWeightKgInput');
    const dateInput = document.getElementById('bodyWeightDateInput');
    const feedback = document.getElementById('bodyWeightFeedback');
    if (feedback) {
      feedback.style.display = 'none';
      feedback.textContent = '';
    }
    const entries = HomeWorkoutStore.getBodyWeights();
    const latest = entries.length > 0 ? entries[entries.length - 1] : null;
    if (kgInput) kgInput.value = latest ? String(latest.kg) : '';
    if (dateInput) {
      dateInput.value = this._getTodayDateInputValue();
      dateInput.max = this._getTodayDateInputValue(); // date picker won't offer future days
    }

    this.openModal('bodyWeightModalBackdrop', 'log-weight');
  },

  closeBodyWeightModal(fromPop = false) {
    this.closeModal('bodyWeightModalBackdrop', fromPop);
  },

  submitBodyWeight() {
    const kgInput = document.getElementById('bodyWeightKgInput');
    const dateInput = document.getElementById('bodyWeightDateInput');
    const feedback = document.getElementById('bodyWeightFeedback');

    try {
      HomeWorkoutStore.saveBodyWeight(kgInput ? kgInput.value : '', dateInput ? dateInput.value : '');
      this.closeBodyWeightModal();
      this.renderReportScreen();
    } catch (err) {
      if (feedback) {
        feedback.textContent = err.message || 'Please enter a valid weight between 30 and 300 kg.';
        feedback.style.display = 'block';
      }
    }
  },

  deleteBodyWeightEntry(dateStr) {
    HomeWorkoutStore.deleteBodyWeight(dateStr);
    this.renderReportScreen();
  },

  /** Medals for total workouts done: bronze 5, silver 10, gold 25, blue 50 */
  renderMedalsSection(workoutCount) {
    const medals = [
      { key: 'bronze', name: 'Bronze', need: 5 },
      { key: 'silver', name: 'Silver', need: 10 },
      { key: 'gold',   name: 'Gold',   need: 25 },
      { key: 'blue',   name: 'Diamond', need: 50 }
    ];
    const next = medals.find(m => workoutCount < m.need);
    const hint = next
      ? `${next.need - workoutCount} more ${next.need - workoutCount === 1 ? 'workout' : 'workouts'} to ${next.name}`
      : 'All medals won. Amazing!';
    return `
      <div class="progress-section-card medals-card">
        <div class="medals-header">
          <h3 class="progress-section-title">Medals</h3>
          <span class="medals-hint">${hint}</span>
        </div>
        <div class="medals-row">
          ${medals.map(m => {
            const won = workoutCount >= m.need;
            return `
              <div class="medal-item ${won ? 'won' : 'locked'}" title="${m.name}: ${m.need} workouts">
                <img src="assets/img/medal-${m.key}.svg" alt="${m.name} medal${won ? '' : ' (not won yet)'}" width="56" height="56">
                <span class="medal-label"><strong>${m.need}</strong>workouts</span>
              </div>`;
          }).join('')}
        </div>
      </div>`;
  },

  async renderReportScreen() {
    const user = HomeWorkoutStore.getUser();
    const container = document.getElementById('reportScreenContent');
    if (!container) return;

    const timeline = await HomeWorkoutStore.getTimelineHistory();
    const allLogs = timeline.all_logs || [];
    this.cachedTimelineLogs = allLogs;

    // Prune selectedLogIds that no longer exist
    const validIds = new Set(allLogs.map(l => String(l.id)));
    for (const sid of Array.from(this.selectedLogIds)) {
      if (!validIds.has(sid)) this.selectedLogIds.delete(sid);
    }

    const plan = HomeWorkoutStore.getPlan();
    const isWeightGoal = Boolean(plan && (plan.goal === 'lose_weight' || plan.goal === 'gain_weight'));
    const bodyWeightHtml = this.renderBodyWeightSection();
    const hasAny = allLogs.length > 0;

    if (!hasAny) {
      container.innerHTML = `
        ${this.renderMedalsSection(0)}
        ${isWeightGoal ? bodyWeightHtml : ''}
        <div class="progress-section-card" style="text-align: center; padding: 32px 18px;">
          <p style="font-weight: 800; font-size: 0.95rem; color: var(--text-main); margin-bottom: 6px;">
            Finish your first workout to see your progress here.
          </p>
          <p style="font-size: 0.78rem; color: var(--text-muted); margin-bottom: 16px;">
            Your lifted weights, exercise charts and personal records will appear automatically.
          </p>
          <button class="start-day-pill-btn" style="background: var(--brand-blue); color: #FFF; max-width: 210px; margin: 0 auto; display: inline-flex; align-items: center; justify-content: center; gap: 6px;" onclick="HomeWorkoutApp.goToHome()">
            <span>Go to Workouts</span>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="9 18 15 12 9 6"></polyline>
            </svg>
          </button>
        </div>
        ${!isWeightGoal ? bodyWeightHtml : ''}
      `;
      return;
    }

    const self = this;
    const isSelectionMode = this.historySelectionMode;
    const weeklyVol = HomeWorkoutStore.getWeeklyVolumeKg();
    const loggedExercises = HomeWorkoutStore.getLoggedExercises();
    const records = HomeWorkoutStore.getPersonalRecords();

    function renderLogCards(logsList) {
      if (!logsList || logsList.length === 0) return '';
      return logsList.map(l => {
        const timeStr = l.completedAt ? new Date(l.completedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
        const dateStr = l.completedAt ? new Date(l.completedAt).toLocaleDateString() : '';
        const exList = HomeWorkoutStore._getLogExercises(l);
        const exCount = exList.length;
        const isSelected = self.selectedLogIds.has(String(l.id));

        return `
          <div class="timeline-card ${isSelected ? 'selected' : ''}" style="${isSelectionMode ? 'cursor: pointer;' : ''}" onclick="${isSelectionMode ? `HomeWorkoutApp.toggleLogSelect('${self.escapeHtml(l.id)}')` : ''}">
            <div style="display: flex; align-items: flex-start; gap: 12px;">
              ${isSelectionMode ? `
                <div style="padding-top: 2px;">
                  <input type="checkbox" class="log-select-checkbox" ${isSelected ? 'checked' : ''} onclick="event.stopPropagation(); HomeWorkoutApp.toggleLogSelect('${self.escapeHtml(l.id)}')" style="width: 19px; height: 19px; accent-color: var(--brand-blue); cursor: pointer;">
                </div>
              ` : ''}
              <div style="flex: 1; min-width: 0;">
                <div class="timeline-card-header">
                  <div>
                    <h4 style="font-weight: 800; font-size: 0.95rem; margin: 0; color: var(--text-main);">${self.escapeHtml(l.challengeTitle || l.workout_title || 'Workout')}</h4>
                    <div class="timeline-card-meta">
                      ${self.escapeHtml(dateStr)} ${timeStr ? '• ' + self.escapeHtml(timeStr) : ''} • ${l.durationMinutes || 18} Min • ${l.caloriesBurned || 140} kcal
                    </div>
                  </div>
                  <span style="font-size: 0.85rem; font-weight: 800; color: #10B981;">✓ Done</span>
                </div>
                ${exCount > 0 ? `
                  <button class="timeline-accordion-btn" onclick="event.stopPropagation(); HomeWorkoutApp.toggleTimelineAccordion('${self.escapeHtml(l.id)}')">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                      <polyline points="9 18 15 12 9 6"></polyline>
                    </svg>
                    <span>View ${exCount} Exercises</span>
                  </button>
                  <div class="timeline-exercises-list" id="tl-ex-${self.escapeHtml(l.id)}">
                    ${exList.map(ex => {
                      const setsSummary = self.formatExerciseSetsSummary(ex);
                      return `
                        <div class="timeline-ex-item">
                          <span class="timeline-ex-item-dot"></span>
                          <span>${self.escapeHtml(ex.name)}${setsSummary ? `: <span class="timeline-ex-sets">${self.escapeHtml(setsSummary)}</span>` : ''}</span>
                          ${ex.painArea ? `<span class="history-pain-note">🩹 ${self.escapeHtml((self.PAIN_AREAS[ex.painArea] || self.PAIN_AREAS.other).label.toLowerCase())} pain${ex.painSkipped ? ', skipped' : ''}</span>` : ''}
                          ${(!setsSummary && ex.painSkipped) ? ''
                            : (!setsSummary && Array.isArray(ex.loggedSets)) ? `<span style="font-size: 0.7rem; color: var(--text-muted); font-weight: normal;">(no sets ticked)</span>`
                            : (!setsSummary && ex.target) ? `<span style="font-size: 0.7rem; color: var(--text-muted); font-weight: normal;">(🎯 ${self.escapeHtml(ex.target)})</span>` : ''}
                        </div>
                      `;
                    }).join('')}
                  </div>
                ` : ''}
              </div>
            </div>
          </div>
        `;
      }).join('');
    }

    const allSelected = this.selectedLogIds.size === allLogs.length;
    const selectedCount = this.selectedLogIds.size;

    let historySectionsHtml = '';
    if (timeline.today && timeline.today.length > 0) {
      historySectionsHtml += `
        <div class="timeline-group-header">⚡ Today's Sessions (${timeline.today.length})</div>
        <div style="display: flex; flex-direction: column; gap: 8px;">
          ${renderLogCards(timeline.today)}
        </div>
      `;
    }
    if (timeline.yesterday && timeline.yesterday.length > 0) {
      historySectionsHtml += `
        <div class="timeline-group-header">📅 Yesterday / Last Day (${timeline.yesterday.length})</div>
        <div style="display: flex; flex-direction: column; gap: 8px;">
          ${renderLogCards(timeline.yesterday)}
        </div>
      `;
    }
    if (timeline.this_week && timeline.this_week.length > 0) {
      historySectionsHtml += `
        <div class="timeline-group-header">🗓️ Earlier This Week (${timeline.this_week.length})</div>
        <div style="display: flex; flex-direction: column; gap: 8px;">
          ${renderLogCards(timeline.this_week)}
        </div>
      `;
    }
    if (timeline.last_week && timeline.last_week.length > 0) {
      historySectionsHtml += `
        <div class="timeline-group-header">📆 Last Week (${timeline.last_week.length})</div>
        <div style="display: flex; flex-direction: column; gap: 8px;">
          ${renderLogCards(timeline.last_week)}
        </div>
      `;
    }
    if (timeline.older && timeline.older.length > 0) {
      historySectionsHtml += `
        <div class="timeline-group-header">📦 Older Workouts (${timeline.older.length})</div>
        <div style="display: flex; flex-direction: column; gap: 8px;">
          ${renderLogCards(timeline.older)}
        </div>
      `;
    }

    container.innerHTML = `
      <div class="progress-summary-card">
        <div class="progress-summary-grid">
          <div class="progress-stat-cell">
            <span class="progress-stat-label">Workouts</span>
            <div class="progress-stat-val" id="progressStatWorkouts">${allLogs.length}</div>
          </div>
          <div class="progress-stat-cell">
            <span class="progress-stat-label">Streak</span>
            <div class="progress-stat-val flame" id="progressStatStreak">${user.streakCount} ${user.streakCount === 1 ? 'Day' : 'Days'}</div>
          </div>
          <div class="progress-stat-cell">
            <span class="progress-stat-label">Weekly Goal</span>
            <div class="progress-stat-val" id="progressStatGoal">${user.weeklyCompletedCount}/${user.weeklyGoalTarget}</div>
          </div>
          <div class="progress-stat-cell">
            <span class="progress-stat-label">Lifted This Week</span>
            <div class="progress-stat-val dark" id="progressStatWeeklyKg">${weeklyVol.toLocaleString()} kg</div>
          </div>
        </div>
      </div>

      ${this.renderMedalsSection(allLogs.length)}
      ${isWeightGoal ? bodyWeightHtml : ''}
      ${this.renderExerciseProgressSection(loggedExercises)}
      ${this.renderPersonalRecordsSection(records)}
      ${!isWeightGoal ? bodyWeightHtml : ''}

      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; margin-top: 6px;">
        <h3 class="section-bold-title" style="font-size: 1.05rem; margin: 0;">Workout History</h3>
        <button class="history-select-btn ${isSelectionMode ? 'active' : ''}" onclick="HomeWorkoutApp.toggleHistorySelectMode()" style="background: ${isSelectionMode ? 'var(--brand-blue)' : '#EFF6FF'}; color: ${isSelectionMode ? '#FFF' : 'var(--brand-blue)'}; border: 1px solid rgba(0, 82, 255, 0.25); font-size: 0.72rem; font-weight: 800; padding: 5px 12px; border-radius: 9999px; cursor: pointer;">
          ${isSelectionMode ? '✕ Cancel' : '☑ Manage / Select'}
        </button>
      </div>

      ${isSelectionMode ? `
        <div class="timeline-manage-toolbar">
          <div style="display: flex; align-items: center; gap: 8px;">
            <input type="checkbox" id="masterSelectAllCheck" ${allSelected ? 'checked' : ''} onchange="HomeWorkoutApp.toggleSelectAllHistory(this.checked)" style="width: 18px; height: 18px; accent-color: var(--brand-blue); cursor: pointer;">
            <label for="masterSelectAllCheck" style="font-size: 0.82rem; font-weight: 800; color: var(--text-main); cursor: pointer;">
              Select All (${selectedCount}/${allLogs.length} selected)
            </label>
          </div>
          <div style="display: flex; align-items: center; gap: 8px;">
            <button class="bulk-delete-btn" onclick="HomeWorkoutApp.deleteSelectedHistory()" ${selectedCount === 0 ? 'disabled' : ''}>
              🗑️ Delete Selected (${selectedCount})
            </button>
          </div>
        </div>
      ` : ''}

      ${historySectionsHtml}
    `;
  },

  toggleHistorySelectMode() {
    this.historySelectionMode = !this.historySelectionMode;
    if (!this.historySelectionMode) {
      this.selectedLogIds.clear();
    }
    this.renderReportScreen();
  },

  toggleSelectAllHistory(checked) {
    if (checked) {
      this.cachedTimelineLogs.forEach(l => this.selectedLogIds.add(String(l.id)));
    } else {
      this.selectedLogIds.clear();
    }
    this.renderReportScreen();
  },

  toggleLogSelect(logId) {
    const sid = String(logId);
    if (this.selectedLogIds.has(sid)) {
      this.selectedLogIds.delete(sid);
    } else {
      this.selectedLogIds.add(sid);
    }
    this.renderReportScreen();
  },

  async deleteSelectedHistory() {
    const count = this.selectedLogIds.size;
    if (count === 0) return;

    if (confirm(`Are you sure you want to delete ${count} selected workout session(s)?`)) {
      try {
        const ids = Array.from(this.selectedLogIds);
        await HomeWorkoutStore.deleteSelectedWorkoutLogs(ids);
        this.selectedLogIds.clear();
        this.historySelectionMode = false;
        await this.renderReportScreen();
        this.renderWeeklyGoalCard();
        this.renderHeader();
        alert(`🗑️ ${count} workout session(s) successfully deleted.`);
      } catch (err) {
        console.error('Delete error:', err);
        alert('Could not delete workouts: ' + (err.message || 'Unknown error'));
      }
    }
  },

  toggleTimelineAccordion(logId) {
    const list = document.getElementById(`tl-ex-${logId}`);
    if (list) {
      list.classList.toggle('open');
    }
  },

  clearReportHistory() {
    if (confirm('Clear your completed workout history?')) {
      HomeWorkoutStore.clearWorkoutLogs();
      this.renderReportScreen();
    }
  },

  // ========================================================
  // USER ACCOUNT & CLOUD SESSION SYNC MODAL
  // ========================================================
  authMode: 'login',

  openAuthModal(mode = 'login') {
    const user = HomeWorkoutStore.getUser();
    const loggedInView = document.getElementById('authLoggedInView');
    const formView = document.getElementById('authFormView');
    const usernameEl = document.getElementById('authLoggedInUsername');
    const avatarEl = document.getElementById('authAvatarLetter');
    const intro = document.getElementById('authModalIntro');

    if (HomeWorkoutStore.isSignedIn()) {
      if (loggedInView) loggedInView.style.display = 'block';
      if (formView) formView.style.display = 'none';
      if (usernameEl) usernameEl.textContent = user.username;
      if (avatarEl) avatarEl.textContent = (user.username[0] || 'A').toUpperCase();
      if (intro) intro.textContent = 'Your plan, workouts and streak are saved to your account.';
    } else {
      if (loggedInView) loggedInView.style.display = 'none';
      if (formView) formView.style.display = 'block';
      if (intro) intro.textContent = 'Save your plan, workouts and streak to a free account, so you never lose them and can use them on any device.';
      this.switchAuthMode(mode === 'register' ? 'register' : 'login');
    }

    this.openModal('authModalBackdrop', 'auth');
    if (typeof TelemetryTracker !== 'undefined') {
      TelemetryTracker.trackScreen('auth_modal', this.authMode || 'login');
    }
  },

  closeAuthModal(fromPop = false) {
    this.closeModal('authModalBackdrop', fromPop);
  },

  showAuthFeedback(message, type = 'error') {
    const box = document.getElementById('authInlineFeedback');
    if (!box) return;
    box.style.display = 'block';
    // textContent (not innerHTML): messages can contain typed names or text from the address bar
    if (type === 'error') {
      box.style.background = '#FEE2E2';
      box.style.border = '1px solid #FCA5A5';
      box.style.color = '#B91C1C';
      box.textContent = `⚠️ ${message}`;
    } else if (type === 'success') {
      box.style.background = '#ECFDF5';
      box.style.border = '1px solid #6EE7B7';
      box.style.color = '#047857';
      box.textContent = `✅ ${message}`;
    } else {
      box.style.background = '#EFF6FF';
      box.style.border = '1px solid #BFDBFE';
      box.style.color = '#1D4ED8';
      box.textContent = `ℹ️ ${message}`;
    }
  },

  clearAuthFeedback() {
    const box = document.getElementById('authInlineFeedback');
    if (box) {
      box.style.display = 'none';
      box.innerHTML = '';
    }
  },

  switchAuthMode(mode) {
    this.authMode = mode;
    this.clearAuthFeedback();
    const loginBtn = document.getElementById('authTabLoginBtn');
    const regBtn = document.getElementById('authTabRegisterBtn');
    const tabSwitcher = document.getElementById('authTabSwitcher');
    const forgotNavRow = document.getElementById('authForgotNavRow');
    const forgotNotice = document.getElementById('authForgotNotice');
    const forgotBackWrap = document.getElementById('authForgotBackWrap');
    const submitBtn = document.getElementById('authSubmitBtn');
    const emailGroup = document.getElementById('authEmailGroup');
    const usernameLabel = document.getElementById('authUsernameLabel');
    const usernameInput = document.getElementById('authUsernameInput');
    const forgotLinkWrap = document.getElementById('authForgotLinkWrap');
    const passwordGroup = document.getElementById('authPasswordGroup');
    const orGuestWrap = document.getElementById('authOrGuestWrap');
    const authModalTitle = document.getElementById('authModalTitle');
    const googleWrap = document.getElementById('authGoogleWrap');
    if (googleWrap) {
      googleWrap.style.display = (mode !== 'forgot' && HomeWorkoutStore.isGoogleSignInEnabled()) ? 'block' : 'none';
    }

    if (mode === 'forgot') {
      if (authModalTitle) authModalTitle.textContent = 'Account Recovery';
      if (tabSwitcher) tabSwitcher.style.display = 'none';
      if (forgotNavRow) forgotNavRow.style.display = 'flex';
      if (forgotNotice) forgotNotice.style.display = 'block';
      if (forgotBackWrap) forgotBackWrap.style.display = 'block';
      if (loginBtn) loginBtn.classList.remove('active');
      if (regBtn) regBtn.classList.remove('active');
      if (emailGroup) emailGroup.style.display = 'none';
      if (passwordGroup) passwordGroup.style.display = 'none';
      if (forgotLinkWrap) forgotLinkWrap.style.display = 'none';
      if (orGuestWrap) orGuestWrap.style.display = 'none';
      if (usernameLabel) usernameLabel.textContent = 'Registered Email or Username';
      if (usernameInput) {
        usernameInput.placeholder = 'you@example.com or athlete_name';
        usernameInput.focus();
      }
      if (submitBtn) submitBtn.textContent = 'Send Password Reset Link';
    } else if (mode === 'register') {
      if (authModalTitle) authModalTitle.textContent = 'Create your free account';
      if (tabSwitcher) tabSwitcher.style.display = 'flex';
      if (forgotNavRow) forgotNavRow.style.display = 'none';
      if (forgotNotice) forgotNotice.style.display = 'none';
      if (forgotBackWrap) forgotBackWrap.style.display = 'none';
      if (loginBtn) loginBtn.classList.remove('active');
      if (regBtn) regBtn.classList.add('active');
      if (emailGroup) emailGroup.style.display = 'block';
      if (passwordGroup) passwordGroup.style.display = 'block';
      if (forgotLinkWrap) forgotLinkWrap.style.display = 'none';
      if (orGuestWrap) orGuestWrap.style.display = 'block';
      if (usernameLabel) usernameLabel.textContent = 'Your name (optional)';
      if (usernameInput) usernameInput.placeholder = 'e.g. Sara';
      if (submitBtn) submitBtn.textContent = 'Create free account';
    } else {
      // login mode
      if (authModalTitle) authModalTitle.textContent = 'Sign In to Your Account';
      if (tabSwitcher) tabSwitcher.style.display = 'flex';
      if (forgotNavRow) forgotNavRow.style.display = 'none';
      if (forgotNotice) forgotNotice.style.display = 'none';
      if (forgotBackWrap) forgotBackWrap.style.display = 'none';
      if (loginBtn) loginBtn.classList.add('active');
      if (regBtn) regBtn.classList.remove('active');
      if (emailGroup) emailGroup.style.display = 'none';
      if (passwordGroup) passwordGroup.style.display = 'block';
      if (forgotLinkWrap) forgotLinkWrap.style.display = 'block';
      if (orGuestWrap) orGuestWrap.style.display = 'block';
      if (usernameLabel) usernameLabel.textContent = 'Email';
      if (usernameInput) usernameInput.placeholder = 'you@example.com';
      if (submitBtn) submitBtn.textContent = 'Sign In';
    }
  },

  async startGoogleSignIn() {
    if (!navigator.onLine) {
      this.showAuthFeedback('Connect to the internet to sign in.', 'error');
      return;
    }
    if (typeof TelemetryTracker !== 'undefined') TelemetryTracker.trackAuth('google_start', null);
    try {
      await HomeWorkoutStore.signInWithGoogle(); // leaves the page for Google
    } catch (err) {
      const authOpen = document.getElementById('authModalBackdrop')?.classList.contains('active');
      if (!authOpen) {
        this.closeSavePrompt();
        this.openAuthModal('login');
      }
      this.showAuthFeedback(err.message || 'Google sign-in failed. Please try email instead.', 'error');
    }
  },

  // ========================================================
  // "SAVE YOUR PROGRESS" PROMPT (people without an account)
  // ========================================================
  maybeShowSavePrompt() {
    if (HomeWorkoutStore.shouldShowSavePrompt()) {
      setTimeout(() => this.openSavePrompt(), 400);
    }
  },

  openSavePrompt() {
    const count = HomeWorkoutStore.getWorkoutLogs().length;
    const text = document.getElementById('saveProgressText');
    if (text) {
      text.textContent = count > 0
        ? `Nice work! You've done ${count} workout${count === 1 ? '' : 's'}. Right now your plan and workouts are only saved on this phone.`
        : 'Right now your plan and workouts are only saved on this phone.';
    }
    const googleWrap = document.getElementById('saveProgressGoogleWrap');
    if (googleWrap) googleWrap.style.display = HomeWorkoutStore.isGoogleSignInEnabled() ? 'block' : 'none';
    this.openModal('saveProgressBackdrop', 'save-progress');
    if (typeof TelemetryTracker !== 'undefined') TelemetryTracker.trackScreen('save_progress_prompt', String(count));
  },

  closeSavePrompt(fromPop = false) {
    this.closeModal('saveProgressBackdrop', fromPop);
  },

  // Swap the prompt for the sign-up/sign-in sheet without a "back" step in between
  savePromptCreateAccount() {
    this.closeModal('saveProgressBackdrop', true);
    this.openAuthModal('register');
  },

  savePromptSignIn() {
    this.closeModal('saveProgressBackdrop', true);
    this.openAuthModal('login');
  },

  savePromptNotNow() {
    HomeWorkoutStore.dismissSavePrompt();
    this.closeSavePrompt();
  },

  // Re-draw everything that depends on who is signed in
  refreshAfterAuthChange() {
    this.renderHeader();
    this.renderTodayCard();
    this.renderWeeklyGoalCard();
    this.renderChallengeCarousel();
    this.renderBodyFocus();
    this.renderSettingsScreen();
    if (this.currentTab === 'report') this.renderReportScreen();
  },

  async submitAuthForm() {
    this.clearAuthFeedback();
    const usernameInput = document.getElementById('authUsernameInput');
    const emailInput = document.getElementById('authEmailInput');
    const passwordInput = document.getElementById('authPasswordInput');
    const u = usernameInput ? usernameInput.value.trim() : '';
    const email = emailInput ? emailInput.value.trim() : '';
    const p = passwordInput ? passwordInput.value.trim() : '';

    const submitBtn = document.getElementById('authSubmitBtn');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.style.opacity = '0.7';
    }

    if (!navigator.onLine) {
      const action = this.authMode === 'forgot' ? 'reset your password' : (this.authMode === 'register' ? 'create an account' : 'sign in');
      this.showAuthFeedback(`Connect to the internet to ${action}.`, 'error');
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.style.opacity = '1';
      }
      return;
    }

    try {
      if (this.authMode === 'forgot') {
        const target = u;
        if (!target) {
          throw new Error('Please enter your email address or athlete username.');
        }
        const res = await HomeWorkoutStore.sendPasswordResetEmail(target);
        const masked = res.email ? res.email.replace(/(.{2})(.*)(@.*)/, '$1***$3') : target;
        this.showAuthFeedback(`📩 Password reset link sent to ${masked}! Check your email inbox (and spam folder) to reset your password.`, 'success');
      } else if (this.authMode === 'login') {
        const res = await HomeWorkoutStore.login(u, p);
        const moved = res && res.uploaded ? ` ${res.uploaded} workout${res.uploaded === 1 ? '' : 's'} from this phone ${res.uploaded === 1 ? 'was' : 'were'} saved to your account.` : '';
        this.showAuthFeedback(`Welcome back, ${res.user.username}!${moved}`, 'success');
        setTimeout(() => {
          this.closeAuthModal();
          this.refreshAfterAuthChange();
        }, moved ? 1600 : 700);
      } else {
        // register mode: name is optional, email + password are required
        if (u && u.length < 3) {
          throw new Error('Name must be at least 3 characters (or leave it empty).');
        }
        if (!email || !email.includes('@') || !email.includes('.')) {
          throw new Error('Please enter a valid email address (e.g. you@example.com).');
        }
        if (!p || p.length < 8) {
          throw new Error('Please enter a password with at least 8 characters.');
        }
        const res = await HomeWorkoutStore.register(u, email, p, this.activeFocusLevel || 'Intermediate');
        if (res.status === 'confirm_email') {
          this.switchAuthMode('login');
          const idField = document.getElementById('authUsernameInput');
          if (idField) idField.value = res.email;
          this.showAuthFeedback(`Almost done! We sent a link to ${res.email}. Open it to confirm your email, then sign in here. Your workouts on this phone will be saved to your account when you sign in.`, 'info');
        } else {
          const moved = res.uploaded ? ` ${res.uploaded} workout${res.uploaded === 1 ? '' : 's'} from this phone ${res.uploaded === 1 ? 'was' : 'were'} saved to it.` : '';
          this.showAuthFeedback(`Your account is ready, ${res.user.username}!${moved}`, 'success');
          setTimeout(() => {
            this.closeAuthModal();
            this.refreshAfterAuthChange();
          }, moved ? 1600 : 900);
        }
      }

      if (typeof TelemetryTracker !== 'undefined' && this.authMode !== 'forgot') {
        TelemetryTracker.trackAuth(this.authMode, u);
      }
    } catch (err) {
      this.showAuthFeedback(err.message || 'Authentication error. Please check your details.', 'error');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.style.opacity = '1';
      }
    }
  },

  async handle1TapGuestLogin() {
    this.clearAuthFeedback();
    try {
      const data = await HomeWorkoutStore.guestLogin();
      if (typeof TelemetryTracker !== 'undefined') {
        TelemetryTracker.trackAuth('guest_login', data.user.username);
      }
      this.showAuthFeedback(`⚡ Guest session ready as "${data.user.username}". Starting session...`, 'success');
      setTimeout(() => {
        this.closeAuthModal();
        this.refreshAfterAuthChange();
      }, 500);
    } catch (err) {
      this.showAuthFeedback('Could not start guest session: ' + err.message, 'error');
    }
  },

  showLogoutPrompt() {
    const wrap = document.getElementById('authLogoutConfirmWrap');
    const initBtn = document.getElementById('authLogoutInitialBtn');
    if (wrap) wrap.style.display = 'block';
    if (initBtn) initBtn.style.display = 'none';
  },

  cancelLogoutPrompt() {
    const wrap = document.getElementById('authLogoutConfirmWrap');
    const initBtn = document.getElementById('authLogoutInitialBtn');
    if (wrap) wrap.style.display = 'none';
    if (initBtn) initBtn.style.display = 'block';
  },

  confirmLogout() {
    const user = HomeWorkoutStore.getUser();
    if (typeof TelemetryTracker !== 'undefined' && user) {
      TelemetryTracker.trackAuth('logout', user.username);
    }
    HomeWorkoutStore.logout();
    this.cancelLogoutPrompt();
    this.closeAuthModal();
    this.refreshAfterAuthChange();
  },

  handleLogout() {
    this.showLogoutPrompt();
  },

  // ========================================================
  // ACCOUNT SECURITY & RECOVERY EMAIL MODAL
  // ========================================================
  openAccountSecurityModal() {
    const user = HomeWorkoutStore.getUser();
    const usernameEl = document.getElementById('secActiveUsername');
    const avatarEl = document.getElementById('secAvatarLetter');
    if (usernameEl) {
      usernameEl.textContent = user.username ? '@' + user.username : 'Athlete';
    }
    if (avatarEl) {
      avatarEl.textContent = (user.username ? user.username[0] : 'A').toUpperCase();
    }

    const emailInput = document.getElementById('secRecoveryEmailInput');
    if (emailInput) {
      const currentEmail = (user.email && !user.email.endsWith('@homeworkout.app')) ? user.email : '';
      emailInput.value = currentEmail;
    }

    const passInput = document.getElementById('secNewPasswordInput');
    if (passInput) passInput.value = '';
    const confirmInput = document.getElementById('secConfirmPasswordInput');
    if (confirmInput) confirmInput.value = '';

    const feedback = document.getElementById('accountSecurityFeedback');
    if (feedback) {
      feedback.style.display = 'none';
      feedback.innerHTML = '';
    }

    this.openModal('accountSecurityModalBackdrop', 'security');
    if (typeof TelemetryTracker !== 'undefined') {
      TelemetryTracker.trackScreen('account_security_modal');
    }
  },

  closeAccountSecurityModal(fromPop = false) {
    this.closeModal('accountSecurityModalBackdrop', fromPop);
  },

  async submitAccountSecurityUpdate() {
    const emailInput = document.getElementById('secRecoveryEmailInput');
    const passInput = document.getElementById('secNewPasswordInput');
    const confirmInput = document.getElementById('secConfirmPasswordInput');
    const feedback = document.getElementById('accountSecurityFeedback');
    const btn = document.getElementById('secSubmitBtn');

    const showMsg = (msg, isErr = true) => {
      if (!feedback) return;
      feedback.style.display = 'block';
      feedback.style.background = isErr ? '#FEE2E2' : '#ECFDF5';
      feedback.style.border = isErr ? '1px solid #FCA5A5' : '1px solid #6EE7B7';
      feedback.style.color = isErr ? '#B91C1C' : '#047857';
      feedback.innerHTML = (isErr ? '⚠️ ' : '✅ ') + msg;
    };

    const newEmail = emailInput ? emailInput.value.trim() : '';
    const newPass = passInput ? passInput.value.trim() : '';
    const confirmPass = confirmInput ? confirmInput.value.trim() : '';

    if (!newEmail || !newEmail.includes('@') || !newEmail.includes('.')) {
      showMsg('Please enter a valid personal email address (e.g. you@example.com).');
      return;
    }

    if (newPass) {
      if (newPass.length < 8) {
        showMsg('Password must be at least 8 characters long.');
        return;
      }
      if (newPass !== confirmPass) {
        showMsg('New passwords do not match. Please re-enter.');
        return;
      }
    }

    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Saving Changes...';
    }

    try {
      await HomeWorkoutStore.updateUserAccount(newEmail, newPass || null);
      showMsg('Account security updated successfully! Recovery email linked.', false);
      this.renderSettingsScreen();
      setTimeout(() => {
        this.closeAccountSecurityModal();
        if (btn) {
          btn.disabled = false;
          btn.textContent = 'Save Security Settings';
        }
      }, 1200);
    } catch (err) {
      showMsg(err.message || 'Could not update account security.');
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Save Security Settings';
      }
    }
  },

  renderSettingsScreen() {
    const user = HomeWorkoutStore.getUser();
    const token = HomeWorkoutStore.getToken();
    const container = document.getElementById('settingsScreenContent');
    if (!container) return;

    const hasRealEmail = user.email && !user.email.endsWith('@homeworkout.app');
    const plan = HomeWorkoutStore.getPlan();
    const planSummary = (plan && typeof TrainingPlan !== 'undefined')
      ? `${TrainingPlan.GOALS[plan.goal].icon} ${TrainingPlan.GOALS[plan.goal].label} · ${plan.daysPerWeek} days/week · ${TrainingPlan.LOCATIONS[plan.location].label} · ${plan.minutes} min`
      : 'Not set up yet';

    const isStandalone = (typeof window !== 'undefined') && (
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      Boolean(window.navigator.standalone)
    );
    const isIOS = (typeof navigator !== 'undefined') && (
      /iPad|iPhone|iPod/.test(navigator.userAgent || '') ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
    );
    const isIOSSafari = isIOS && !/CriOS|FxiOS|OPiOS|mercury/i.test(navigator.userAgent || '');

    let installHintHtml = '';
    if (!isStandalone) {
      if (this._deferredInstallPrompt) {
        installHintHtml = `
          <!-- Install App Card (Android / Chrome) -->
          <div class="hw-install-hint-card">
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px;">
              <div>
                <h4 style="font-weight: 800; font-size: 0.95rem; color: var(--text-main); margin: 0 0 2px 0;">📲 Install app</h4>
                <span style="font-size: 0.78rem; color: var(--text-muted);">Install on your device for quick full-screen offline access</span>
              </div>
              <button class="hw-install-btn" type="button" onclick="HomeWorkoutApp.promptInstallApp()">
                Install
              </button>
            </div>
          </div>
        `;
      } else if (isIOSSafari) {
        installHintHtml = `
          <!-- Install App Card (iOS Safari) -->
          <div class="hw-install-hint-card">
            <div style="display: flex; align-items: center; gap: 12px;">
              <span style="font-size: 1.5rem; flex-shrink: 0;">📲</span>
              <div>
                <h4 style="font-weight: 800; font-size: 0.95rem; color: var(--text-main); margin: 0 0 2px 0;">Install app</h4>
                <span style="font-size: 0.78rem; color: var(--text-muted); line-height: 1.4; display: block;">Tap Share ⬆️ then 'Add to Home Screen'</span>
              </div>
            </div>
          </div>
        `;
      }
    }

    container.innerHTML = `
      <!-- User Profile Card -->
      <div style="background: var(--surface-card); border-radius: 18px; padding: 18px; box-shadow: var(--shadow-card); margin-bottom: 16px;">
        <div style="display: flex; align-items: center; justify-content: space-between;">
          <div style="display: flex; align-items: center; gap: 12px;">
            <div style="width: 44px; height: 44px; border-radius: 50%; background: linear-gradient(135deg, #0052FF, #3B82F6); color: #FFF; display: flex; align-items: center; justify-content: center; font-weight: 800; font-size: 1.15rem; box-shadow: 0 4px 10px rgba(0, 82, 255, 0.25);">
              ${(user.username ? user.username[0] : 'U').toUpperCase()}
            </div>
            <div>
              <h4 style="font-weight: 800; font-size: 1rem; color: var(--text-main); margin: 0 0 2px 0;">${user.username ? user.username : 'Guest Athlete'}</h4>
              <span style="font-size: 0.78rem; color: var(--text-muted);">${HomeWorkoutStore.isSignedIn() ? '🟢 Saved to your account' : '⚪ Saved on this phone only'}</span>
            </div>
          </div>
          <button class="level-select-pill" onclick="HomeWorkoutApp.openAuthModal('${HomeWorkoutStore.isSignedIn() ? 'login' : 'register'}')" style="font-size: 0.78rem; font-weight: 800; cursor: pointer; display: inline-flex; align-items: center; gap: 4px;">
            <span>${HomeWorkoutStore.isSignedIn() ? 'Account' : 'Save progress'}</span>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="9 18 15 12 9 6"></polyline>
            </svg>
          </button>
        </div>
      </div>

      ${installHintHtml}

      <!-- Settings & Controls Card -->
      <div style="background: var(--surface-card); border-radius: 18px; padding: 18px; box-shadow: var(--shadow-card); margin-bottom: 20px;">
        <!-- Training Plan Row -->
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 16px; border-bottom: 1px solid var(--border-divider); padding-bottom: 14px;">
          <div>
            <h4 style="font-weight: 800; font-size: 0.95rem; color: var(--text-main); margin: 0 0 2px 0;">Training Plan</h4>
            <span style="font-size: 0.8rem; color: var(--text-muted);">${planSummary}</span>
          </div>
          <button class="level-select-pill" onclick="HomeWorkoutApp.openOnboarding({ editing: true })" style="cursor: pointer; display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0;">
            <span>${plan ? 'Change' : 'Set up'}</span>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="9 18 15 12 9 6"></polyline>
            </svg>
          </button>
        </div>

        <!-- Account Security / Recovery Row (If Signed In) -->
        ${token && user.username && !user.isGuest ? `
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 16px; border-bottom: 1px solid var(--border-divider); padding-bottom: 14px;">
            <div>
              <h4 style="font-weight: 800; font-size: 0.95rem; color: var(--text-main); margin: 0 0 2px 0;">Account & Recovery Email</h4>
              <span style="font-size: 0.8rem; color: var(--text-muted);">${hasRealEmail ? '📧 ' + user.email : '⚠️ No recovery email linked'}</span>
            </div>
            <button class="level-select-pill" onclick="HomeWorkoutApp.openAccountSecurityModal()" style="cursor: pointer; display: inline-flex; align-items: center; gap: 4px;">
              <span>${hasRealEmail ? 'Edit' : 'Link Email'}</span>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="9 18 15 12 9 6"></polyline>
              </svg>
            </button>
          </div>
        ` : ''}

        <!-- Fitness Level Row -->
        <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 16px; border-bottom: 1px solid var(--border-divider); padding-bottom: 14px;">
          <div>
            <h4 style="font-weight: 800; font-size: 0.95rem; color: var(--text-main); margin: 0 0 2px 0;">Fitness Level</h4>
            <span style="font-size: 0.8rem; color: var(--text-muted);">Current: ${user.fitnessLevel || 'Intermediate'}</span>
          </div>
          <button class="level-select-pill" onclick="HomeWorkoutApp.openLevelModal()" style="cursor: pointer; display: inline-flex; align-items: center; gap: 4px;">
            <span>Change</span>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </button>
        </div>

        <!-- Reminders Row (Phase 4) -->
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 16px; border-bottom: 1px solid var(--border-divider); padding-bottom: 14px;">
          <div>
            <h4 style="font-weight: 800; font-size: 0.95rem; color: var(--text-main); margin: 0 0 2px 0;">⏰ Reminders</h4>
            <span style="font-size: 0.8rem; color: var(--text-muted);" id="reminderStatusText">${this._getReminderStatusText()}</span>
          </div>
          <button class="level-select-pill" onclick="HomeWorkoutApp.openReminderModal()" style="cursor: pointer; display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0;">
            <span>Set up</span>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"></polyline></svg>
          </button>
        </div>

        <!-- Dark Mode Row (Phase 5) -->
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 16px; border-bottom: 1px solid var(--border-divider); padding-bottom: 14px;">
          <div>
            <h4 style="font-weight: 800; font-size: 0.95rem; color: var(--text-main); margin: 0 0 2px 0;">🌙 Dark Mode</h4>
            <span style="font-size: 0.8rem; color: var(--text-muted);">Easy on the eyes at night</span>
          </div>
          <label style="position:relative;display:inline-block;width:48px;height:28px;flex-shrink:0;">
            <input type="checkbox" id="darkModeToggle" ${HomeWorkoutApp._isDarkMode() ? 'checked' : ''} onchange="HomeWorkoutApp.toggleDarkMode(this.checked)" style="opacity:0;width:0;height:0;">
            <span style="position:absolute;cursor:pointer;inset:0;background:${HomeWorkoutApp._isDarkMode() ? '#0052FF' : '#ccc'};border-radius:28px;transition:.2s;">
              <span style="position:absolute;height:22px;width:22px;left:${HomeWorkoutApp._isDarkMode() ? '23' : '3'}px;top:3px;background:#fff;border-radius:50%;transition:.2s;display:block;"></span>
            </span>
          </label>
        </div>

        <!-- Reset All Progress Row -->
        <div style="display: flex; align-items: center; justify-content: space-between; padding-top: 4px;">
          <div>
            <h4 style="font-weight: 800; font-size: 0.95rem; color: var(--text-main); margin: 0 0 2px 0;">Reset All Progress</h4>
            <span style="font-size: 0.8rem; color: var(--text-muted);">Clear workout history and start your plan again</span>
          </div>
          <button class="fw-start-btn" style="background: #FEE2E2; color: #DC2626; border: none; font-weight: 800; font-size: 0.8rem; padding: 6px 14px; border-radius: 9999px; cursor: pointer;" onclick="HomeWorkoutApp.resetData()">
            RESET
          </button>
        </div>
      </div>

      <!-- Privacy notice -->
      <div style="background: var(--surface-subtle); border: 1px solid var(--border-divider); border-radius: 16px; padding: 14px 16px; margin-bottom: 24px;">
        <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 4px;">
          <span style="font-size: 0.95rem;">🔒</span>
          <h5 style="font-weight: 800; font-size: 0.85rem; color: var(--text-main); margin: 0;">Your privacy</h5>
        </div>
        <p style="font-size: 0.74rem; color: var(--text-muted); margin: 0; line-height: 1.45;">
          The app counts simple things, like your screen size and time in the app, to make it better. Your password is never saved as plain text, and your workouts are private.
        </p>
      </div>
    `;
  },

  async promptInstallApp() {
    if (!this._deferredInstallPrompt) return;
    this._deferredInstallPrompt.prompt();
    const choice = await this._deferredInstallPrompt.userChoice.catch(() => null);
    if (choice && choice.outcome === 'accepted') {
      this._deferredInstallPrompt = null;
      this.renderSettingsScreen();
    }
  },


  
  // ─── PHASE 5: DARK MODE & SCREEN WAKE LOCK ───────────────────────────────

  /** Returns true if dark mode is currently active */
  _isDarkMode() {
    return localStorage.getItem('hw_dark_mode') === 'true';
  },

  /** Apply theme on page load (call early in init) */
  _applyTheme() {
    if (this._isDarkMode()) {
      document.documentElement.setAttribute('data-theme', 'dark');
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
  },

  /** Toggle dark/light mode */
  toggleDarkMode(enabled) {
    localStorage.setItem('hw_dark_mode', enabled ? 'true' : 'false');
    this._applyTheme();
    // Move the switch so it matches the new setting
    const toggle = document.getElementById('darkModeToggle');
    const track = toggle && toggle.nextElementSibling;
    const knob = track && track.firstElementChild;
    if (track) track.style.background = enabled ? '#0052FF' : '#ccc';
    if (knob) knob.style.left = enabled ? '23px' : '3px';
  },



  // --- PHASE 4: REMINDERS --------------------------------------------------

  /** Returns a human-readable summary of the current reminder schedule */
  _getReminderStatusText() {
    try {
      const r = JSON.parse(localStorage.getItem('hw_reminders') || 'null');
      if (!r || !r.enabled || !r.days || r.days.length === 0) return 'Off';
      const dayNames = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
      const days = r.days.map(d => dayNames[d]).join(', ');
      const h = String(r.hour).padStart(2,'0');
      const m = String(r.minute).padStart(2,'0');
      return `On · ${days} at ${h}:${m}`;
    } catch { return 'Off'; }
  },

  /** Save reminders to localStorage and tell the Service Worker */
  _saveReminders(reminderObj) {
    localStorage.setItem('hw_reminders', JSON.stringify(reminderObj));
    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
      const reminders = reminderObj.enabled ? [{
        hour:    reminderObj.hour,
        minute:  reminderObj.minute,
        days:    reminderObj.days,
        enabled: true,
        label:   reminderObj.label || "Your workout is waiting. Let's go! 💪"
      }] : [];
      navigator.serviceWorker.controller.postMessage({
        type: 'SCHEDULE_REMINDER',
        reminders
      });
    }
  },

  /** Open the reminder setup modal */
  async openReminderModal() {
    // Check / request notification permission
    // (iPhone Safari has no Notification at all unless the app is installed.)
    let permission = ('Notification' in window) ? Notification.permission : 'unsupported';
    if (permission === 'default') {
      try { permission = await Notification.requestPermission(); } catch { permission = 'denied'; }
    }
    const notifyNote = permission === 'granted'
      ? 'App alerts can be missed when the app is closed for a long time. For a sure reminder, also add it to your phone calendar.'
      : (permission === 'denied'
          ? 'App alerts are blocked for this site, so use your phone calendar instead (or allow notifications in your browser settings).'
          : 'This browser can\'t show app alerts, so use your phone calendar instead.');

    // Load saved prefs
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem('hw_reminders') || '{}'); } catch {}
    const isOn    = !!saved.enabled;
    const hour    = saved.hour   ?? 18;
    const minute  = saved.minute ?? 0;
    const selDays = saved.days   ?? [1,3,5]; // Mon, Wed, Fri default

    const dayLabels = ['S','M','T','W','T','F','S'];
    const dayBtns = dayLabels.map((lbl, i) => {
      const on = selDays.includes(i);
      return `<button
        type="button"
        class="ob-chip${on ? ' selected' : ''}"
        style="width:36px;height:36px;border-radius:50%;padding:0;font-weight:800;"
        onclick="HomeWorkoutApp._toggleReminderDay(${i})"
        id="remDay_${i}"
        aria-pressed="${on}"
      >${lbl}</button>`;
    }).join('');

    const hVal = String(hour).padStart(2,'0');
    const mVal = String(minute).padStart(2,'0');

    // Build modal
    const existing = document.getElementById('reminderModal');
    if (existing) existing.remove();

    const modal = document.createElement('div');
    modal.id = 'reminderModal';
    modal.style.cssText = 'position:fixed;inset:0;z-index:9000;display:flex;align-items:flex-end;justify-content:center;background:rgba(0,0,0,0.45);';
    modal.innerHTML = `
      <div style="background:var(--surface-card);color:var(--text-main);border:1px solid var(--border-subtle);border-radius:24px 24px 0 0;width:100%;max-width:430px;padding:24px 20px 36px;box-shadow:0 -4px 32px rgba(0,0,0,0.15);">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:18px;">
          <h3 style="font-weight:900;font-size:1.1rem;margin:0;">⏰ Workout Reminders</h3>
          <button onclick="document.getElementById('reminderModal').remove()" aria-label="Close" style="background:none;border:none;font-size:1.4rem;cursor:pointer;color:#888;">✕</button>
        </div>

        <!-- Enable toggle -->
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;">
          <span style="font-weight:700;font-size:0.95rem;">Enable reminders</span>
          <label style="position:relative;display:inline-block;width:48px;height:28px;">
            <input type="checkbox" id="reminderToggle" ${isOn ? 'checked' : ''} onchange="HomeWorkoutApp._onReminderToggle()" style="opacity:0;width:0;height:0;">
            <span style="position:absolute;cursor:pointer;inset:0;background:${isOn?'#0052FF':'#ccc'};border-radius:28px;transition:.2s;" id="reminderToggleTrack">
              <span style="position:absolute;content:'';height:22px;width:22px;left:${isOn?'23':'3'}px;top:3px;background:#fff;border-radius:50%;transition:.2s;display:block;" id="reminderToggleThumb"></span>
            </span>
          </label>
        </div>

        <!-- Time picker -->
        <div style="margin-bottom:20px;">
          <div style="font-weight:700;font-size:0.88rem;color:#888;margin-bottom:8px;">TIME</div>
          <div style="display:flex;align-items:center;gap:8px;">
            <input type="number" id="reminderHour" min="0" max="23" value="${hVal}"
              style="width:64px;text-align:center;font-size:1.4rem;font-weight:800;border:2px solid var(--border-subtle);background:var(--surface-input);color:var(--text-main);border-radius:12px;padding:8px 4px;outline:none;"
              oninput="this.value=Math.min(23,Math.max(0,parseInt(this.value)||0))">
            <span style="font-size:1.6rem;font-weight:800;color:#0052FF;">:</span>
            <input type="number" id="reminderMinute" min="0" max="59" value="${mVal}"
              style="width:64px;text-align:center;font-size:1.4rem;font-weight:800;border:2px solid var(--border-subtle);background:var(--surface-input);color:var(--text-main);border-radius:12px;padding:8px 4px;outline:none;"
              oninput="this.value=String(Math.min(59,Math.max(0,parseInt(this.value)||0))).padStart(2,'0')">
          </div>
        </div>

        <!-- Day picker -->
        <div style="margin-bottom:24px;">
          <div style="font-weight:700;font-size:0.88rem;color:#888;margin-bottom:8px;">DAYS</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">${dayBtns}</div>
        </div>

        <!-- Save button -->
        <button onclick="HomeWorkoutApp._saveReminderModal()" style="width:100%;background:#0052FF;color:#fff;border:none;border-radius:14px;padding:14px;font-size:1rem;font-weight:800;cursor:pointer;">
          Save Reminder
        </button>

        <!-- Calendar reminder: works even when the app is closed -->
        <p style="font-size:0.8rem;color:var(--text-muted);margin:14px 0 8px;line-height:1.4;">${notifyNote}</p>
        <button onclick="HomeWorkoutApp._addReminderToCalendar()" style="width:100%;background:transparent;color:var(--text-main);border:2px solid var(--border-subtle);border-radius:14px;padding:12px;font-size:0.95rem;font-weight:800;cursor:pointer;">
          📅 Add to my phone calendar
        </button>
      </div>`;

    document.body.appendChild(modal);
    // Close on backdrop tap
    modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
  },

  /** Toggle a day button inside the reminder modal */
  _toggleReminderDay(dayIndex) {
    const btn = document.getElementById(`remDay_${dayIndex}`);
    if (!btn) return;
    btn.classList.toggle('selected');
    btn.setAttribute('aria-pressed', btn.classList.contains('selected'));
    // Picking a day turns reminders on
    const toggle = document.getElementById('reminderToggle');
    if (toggle) toggle.checked = true;
    this._onReminderToggle();
  },

  /** Make a weekly calendar event (.ics) for the chosen days and time.
   *  The phone calendar then reminds the user even when the app is closed. */
  _addReminderToCalendar() {
    const hour   = parseInt(document.getElementById('reminderHour')?.value ?? '18', 10) || 0;
    const minute = parseInt(document.getElementById('reminderMinute')?.value ?? '0', 10) || 0;
    const days = [];
    for (let i = 0; i < 7; i++) {
      if (document.getElementById(`remDay_${i}`)?.classList.contains('selected')) days.push(i);
    }
    if (days.length === 0) {
      alert('Please pick at least one day for your reminder.');
      return;
    }

    // First event: the next chosen day (today counts if the time is still ahead)
    const start = new Date();
    start.setSeconds(0, 0);
    start.setHours(hour, minute);
    for (let i = 0; i < 8; i++) {
      if (days.includes(start.getDay()) && start > new Date()) break;
      start.setDate(start.getDate() + 1);
    }
    const pad = n => String(n).padStart(2, '0');
    const stamp = d => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
    const end = new Date(start.getTime() + 45 * 60 * 1000);
    const now = new Date();
    const utcStamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}00Z`;
    const icsDays = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
    const appUrl = window.location.origin + window.location.pathname;

    // Times have no time zone on purpose: the phone uses its own local time.
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Home Workout//Reminder//EN',
      'BEGIN:VEVENT',
      `UID:hw-reminder-${Date.now()}@homeworkout`,
      `DTSTAMP:${utcStamp}`,
      `DTSTART:${stamp(start)}`,
      `DTEND:${stamp(end)}`,
      `RRULE:FREQ=WEEKLY;BYDAY=${days.map(d => icsDays[d]).join(',')}`,
      'SUMMARY:Workout time 💪',
      `DESCRIPTION:Open Home Workout and start today's workout: ${appUrl}`,
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'DESCRIPTION:Workout time',
      'TRIGGER:PT0M',
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n');

    const link = document.createElement('a');
    link.href = 'data:text/calendar;charset=utf-8,' + encodeURIComponent(ics);
    link.download = 'workout-reminder.ics';
    document.body.appendChild(link);
    link.click();
    link.remove();
  },

  /** Update the visual toggle track when checkbox changes */
  _onReminderToggle() {
    const cb    = document.getElementById('reminderToggle');
    const track = document.getElementById('reminderToggleTrack');
    const thumb = document.getElementById('reminderToggleThumb');
    if (!cb || !track || !thumb) return;
    track.style.background = cb.checked ? '#0052FF' : '#ccc';
    thumb.style.left = cb.checked ? '23px' : '3px';
  },

  /** Read modal values and save */
  _saveReminderModal() {
    const enabled = document.getElementById('reminderToggle')?.checked ?? false;
    const hour    = parseInt(document.getElementById('reminderHour')?.value  ?? '18', 10);
    const minute  = parseInt(document.getElementById('reminderMinute')?.value ?? '0',  10);

    // Collect selected days
    const days = [];
    for (let i = 0; i < 7; i++) {
      if (document.getElementById(`remDay_${i}`)?.classList.contains('selected')) days.push(i);
    }

    if (enabled && days.length === 0) {
      alert('Please pick at least one day for your reminder.');
      return;
    }

    const obj = { enabled, hour, minute, days };
    this._saveReminders(obj);
    document.getElementById('reminderModal')?.remove();

    // Refresh status text in settings
    const statusEl = document.getElementById('reminderStatusText');
    if (statusEl) statusEl.textContent = this._getReminderStatusText();

    if (enabled) {
      const dayNames = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
      const dayStr = days.map(d => dayNames[d]).join(', ');
      const h = String(hour).padStart(2,'0');
      const m = String(minute).padStart(2,'0');
      alert(`✅ Reminder set!\n\nYou'll be reminded on ${dayStr} at ${h}:${m}.\n\nApp alerts can be missed if the app is closed for a long time. For a sure reminder, tap "Add to my phone calendar" too.`);
    } else {
      alert('🔕 Reminders turned off.');
    }
  },
  async resetData() {
    if (confirm('Are you sure you want to reset all your workout progress, streak, and history back to 0/5?')) {
      await HomeWorkoutStore.resetAllProgress();
      this.renderHeader();
      this.renderTodayCard();
      this.renderWeeklyGoalCard();
      this.renderChallengeCarousel();
      this.renderBodyFocus({ forceRefresh: true });
      this.renderSettingsScreen();
      alert(HomeWorkoutStore.getPlan()
        ? '✅ All progress, streaks and history have been reset. Your training plan starts again from Week 1, Day 1.'
        : '✅ All progress, streaks (0), and weekly workouts (0/5) have been reset.');
    }
  }
};

// Initialize when ready
document.addEventListener('DOMContentLoaded', () => {
  HomeWorkoutApp.init();

  // Phase 4: re-send saved reminders to SW on every page load
  try {
    const saved = JSON.parse(localStorage.getItem('hw_reminders') || 'null');
    if (saved && saved.enabled) HomeWorkoutApp._saveReminders(saved);
  } catch {}  

  // Phase 4: listen for SW message to open training tab
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data && event.data.type === 'OPEN_TAB') {
        HomeWorkoutApp.switchTab(event.data.tab || 'training');
      }
    });
  }
});
