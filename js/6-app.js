/* ============================================================================
   Cylo Application Bootstrap, Router, Vibrant Phase-Colored Today View,
   Swipeable Week Strip, Flo-Style Period Editor, Tactile Sheets,
   Analytics Double-Band & Accuracy Cards, and Profile (v3.0)
   ============================================================================ */

import {
  STORAGE_KEYS,
  FLOW_OPTIONS,
  INTIMACY_LABELS,
  INTIMACY_TAG_LABELS,
  DESIRE_TAG_IDS,
  SYMPTOM_OPTIONS,
  MOOD_OPTIONS,
  HEALTH_TAG_OPTIONS,
  CONTRACEPTIVE_OPTIONS,
  SPANISH_WEEKDAYS_SHORT,
  SPANISH_MONTHS_SHORT,
  getEffectiveSupabaseConfig,
  isSupabaseConfigured,
  isVapidConfigured,
  getTodayISO,
  addDaysISO,
  diffDaysISO,
  getWeekdayUTC,
  formatSpanishLongDate,
  formatSpanishShortDate,
  formatSpanishRange,
  formatSpanishDayHeader,
  clamp,
  escapeHTML,
  iconSvg,
} from './1-config.js';
import { store, getPushEnvironment } from './2-store-sync.js';
import { computeContraceptiveMeta, getDayInsight } from './3-prediction.js';
import {
  CalendarController,
  renderIntimacyMarkerHtml,
  scrollPanelInstant,
} from './4-calendar.js';
import { SheetController } from './5-ui-sheets.js';

/* ----------------------------------------------------------------------------
   Cold-launch splash: runs once per page load (module evaluation), never on
   tab switches or visibility changes. A hard timeout guarantees dismissal.
   ---------------------------------------------------------------------------- */

const SPLASH_HOLD_MS = 1500;
const SPLASH_HOLD_REDUCED_MS = 650;
const SPLASH_EXIT_MS = 420;
const SPLASH_SAFETY_MS = 2800;

function runLaunchSplash() {
  const splashEl = document.getElementById('splashScreen');
  const body = document.body;
  if (!splashEl || splashEl.hidden) {
    body.classList.remove('is-launching');
    return;
  }

  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const holdMs = reduceMotion ? SPLASH_HOLD_REDUCED_MS : SPLASH_HOLD_MS;
  const exitMs = reduceMotion ? 350 : SPLASH_EXIT_MS;
  let dismissed = false;
  let removed = false;

  const remove = () => {
    if (removed) return;
    removed = true;
    splashEl.hidden = true;
    splashEl.classList.remove('is-leaving');
    body.classList.remove('is-settling');
  };

  const dismiss = () => {
    if (dismissed) return;
    dismissed = true;
    body.classList.remove('is-launching');
    body.classList.add('is-settling');
    splashEl.classList.add('is-leaving');
    // Timer-based removal (not transitionend) so a missed event can never strand it
    setTimeout(remove, exitMs + 60);
  };

  setTimeout(dismiss, holdMs);
  // Hard safety net: force the splash out regardless of timers/animation state
  setTimeout(() => {
    dismiss();
    remove();
  }, SPLASH_SAFETY_MS);
}

runLaunchSplash();

/* ----------------------------------------------------------------------------
   Web Push settings UI metadata (backed by authoritative store.push controller).
   Stable hooks: #pushSettingsCard, #pushStatusPill, #pushToggleBtn,
   #pushHelperText, #pushTestBtn, [data-push-pref], and the
   'cylo:push-toggle' / 'cylo:push-test' / 'cylo:push-pref' window events.
   ---------------------------------------------------------------------------- */

const PUSH_PREF_DEFS = [
  {
    id: 'partner_updates',
    label: 'Actividad de mi pareja',
    desc: 'Cuando el otro registra un periodo o cambio',
    defaultOn: true,
  },
  {
    id: 'period_soon',
    label: 'Próximo periodo',
    desc: 'Aviso 2 días antes de la fecha estimada',
    defaultOn: true,
  },
  {
    id: 'fertile_ovulation',
    label: 'Ventana fértil y ovulación',
    desc: 'Inicio de días fértiles y día estimado',
    defaultOn: false,
  },
  {
    id: 'discreet_mode',
    label: 'Modo discreto',
    desc: 'Oculta detalles íntimos en la pantalla bloqueada',
    defaultOn: true,
  },
];

const FLOW_LABEL_MAP = Object.fromEntries(FLOW_OPTIONS.map((o) => [o.id, o.label]));
const SYMPTOM_LABEL_MAP = Object.fromEntries(SYMPTOM_OPTIONS.map((o) => [o.id, o.label]));
const MOOD_LABEL_MAP = Object.fromEntries(MOOD_OPTIONS.map((o) => [o.id, o.label]));
const HEALTH_LABEL_MAP = Object.fromEntries(HEALTH_TAG_OPTIONS.map((o) => [o.id, o.label]));
const DESIRE_SET = new Set(DESIRE_TAG_IDS);

function getMilestoneChartLabel(method) {
  switch (method) {
    case 'copper_iud':
    case 'iud':
      return 'Inicio DIU';
    case 'daily_pill':
      return 'Inicio pastillas';
    case 'implant':
      return 'Inicio implante';
    case 'injection':
      return 'Inicio inyección';
    default:
      return 'Inicio método';
  }
}

function formatTopHeaderDate(iso, todayIso) {
  const short = formatSpanishShortDate(iso);
  const long = formatSpanishLongDate(iso);
  const sameYear = iso.slice(0, 4) === todayIso.slice(0, 4);
  if (sameYear) {
    return { long, short };
  }
  const yr = iso.slice(0, 4);
  return { long: `${short}. ${yr}`, short: `${short}. ${yr}` };
}

const TAB_ORDER = ['today', 'calendar', 'insights', 'profile'];

class CyloApp {
  constructor() {
    this.activeTab = 'today'; // 'today' | 'calendar' | 'insights' | 'profile'
    this.activeTabIndex = 0;
    this.hasInitialLayout = false;
    this.dirtyPanels = { today: true, calendar: true, insights: true, profile: true };
    this.renderedPanels = { today: false, calendar: false, insights: false, profile: false };
    this.selectedDate = getTodayISO();
    this.weekOffset = 0; // 0 = week containing today; -1 = prev week; +1 = next week
    this.weekSwipeSuppressClick = false;
    this.pagerSwipeSuppressClick = false;
    this.dockScrubSuppressClick = false;
    this.selectedChartIndex = null;
    this.toastTimer = null;

    this.authOverlayEl = document.getElementById('authOverlay');
    this.appShellEl = document.getElementById('appShell');
    this.toastRegionEl = document.getElementById('toastRegion');
    this.toastPillEl = document.getElementById('toastPill');
    this.tabDockEl = document.getElementById('tabDock');

    this.panels = {
      today: document.getElementById('viewToday'),
      calendar: document.getElementById('viewCalendar'),
      insights: document.getElementById('viewInsights'),
      profile: document.getElementById('viewProfile'),
    };

    this.setupPagerAndDock();

    this.sheet = new SheetController(document.getElementById('sheetRoot'));
    this.calendar = new CalendarController(this.panels.calendar, {
      onSelectDay: (dateIso) => this.sheet.openDaySheet(dateIso),
      onOpenPeriodEditor: (dateIso) => this.sheet.openPeriodCalendarEditor(dateIso),
    });

    this.bindGlobalControls();
    this.bindDockScrubbing();
    this.bindPagerSwipe();
    this.bindAuthEvents();
    this.bindTodayEvents();
    this.bindInsightsEvents();
    this.bindProfileEvents();
  }

  setupPagerAndDock() {
    const mainEl = this.panels.today?.parentElement || null;
    this.appMainEl = mainEl;

    if (mainEl) {
      let pagerEl = mainEl.querySelector('.views-pager');
      if (!pagerEl) {
        pagerEl = document.createElement('div');
        pagerEl.className = 'views-pager is-instant';
        mainEl.appendChild(pagerEl);
      }
      TAB_ORDER.forEach((key) => {
        const panel = this.panels[key];
        if (!panel) return;
        panel.hidden = false;
        pagerEl.appendChild(panel);
      });
      this.pagerEl = pagerEl;
      this.pagerEl.style.transform = 'translate3d(0%, 0, 0)';
      requestAnimationFrame(() => this.pagerEl?.classList.remove('is-instant'));
    }

    this.tabButtons = TAB_ORDER.map(
      (name) => this.tabDockEl?.querySelector(`[data-tab="${name}"]`) || null
    );

    if (this.tabDockEl) {
      let indicatorEl = this.tabDockEl.querySelector('.tab-dock-indicator');
      if (!indicatorEl) {
        indicatorEl = document.createElement('div');
        indicatorEl.className = 'tab-dock-indicator is-instant';
        indicatorEl.setAttribute('aria-hidden', 'true');
        this.tabDockEl.prepend(indicatorEl);
      }
      this.tabDockEl.classList.add('has-indicator');
      this.dockIndicatorEl = indicatorEl;
      this.setDockIndicatorPosition(0, { immediate: false });
      requestAnimationFrame(() => this.dockIndicatorEl?.classList.remove('is-instant'));
    }

    this.syncTabAccessibility(this.activeTab);
  }

  isOverlayOrSheetOpen() {
    const sheetRoot = document.getElementById('sheetRoot');
    if (sheetRoot && sheetRoot.classList.contains('is-open')) return true;
    if (this.authOverlayEl && !this.authOverlayEl.hidden) return true;
    const splashEl = document.getElementById('splashScreen');
    if (splashEl && !splashEl.hidden) return true;
    return false;
  }

  getDockMetrics() {
    const btn0 = this.tabButtons?.[0];
    const btnLast = this.tabButtons?.[TAB_ORDER.length - 1];
    const dockRect = this.tabDockEl?.getBoundingClientRect() || { left: 0, width: 347 };
    const startOffset = btn0 ? btn0.offsetLeft : 6;
    const btnWidth = btn0 && btn0.offsetWidth > 0 ? btn0.offsetWidth : (dockRect.width - 24) / 4;
    const maxTravel =
      btn0 && btnLast && btnLast.offsetLeft > btn0.offsetLeft
        ? btnLast.offsetLeft - btn0.offsetLeft
        : Math.max(0, (btnWidth + 4) * (TAB_ORDER.length - 1));
    const step = maxTravel / (TAB_ORDER.length - 1);
    return { dockRect, startOffset, btnWidth, maxTravel, step };
  }

  setDockIndicatorPosition(indexOrFloat, { immediate = false, clampToDock = false } = {}) {
    if (!this.dockIndicatorEl) return;
    if (immediate) {
      const { maxTravel, step } = this.getDockMetrics();
      const rawX = indexOrFloat * step;
      const clampedX = clampToDock ? clamp(rawX, 0, maxTravel) : clamp(rawX, -6, maxTravel + 6);
      this.dockIndicatorEl.style.transform = `translate3d(${clampedX.toFixed(2)}px, 0, 0)`;
      return;
    }
    const idx = clamp(Math.round(indexOrFloat), 0, TAB_ORDER.length - 1);
    this.dockIndicatorEl.style.transform = `translate3d(calc(${idx * 100}% + ${idx * 4}px), 0, 0)`;
  }

  syncTabAccessibility(tabName) {
    if (this.tabDockEl) {
      this.tabDockEl.querySelectorAll('[data-tab]').forEach((btn) => {
        btn.setAttribute('aria-selected', String(btn.dataset.tab === tabName));
      });
    }

    TAB_ORDER.forEach((key) => {
      const panel = this.panels[key];
      if (!panel) return;
      const active = key === tabName;
      panel.hidden = false;
      panel.classList.toggle('is-active', active);
      panel.setAttribute('aria-hidden', String(!active));
      if ('inert' in panel) panel.inert = !active;
    });
  }

  preparePanelForEntry(tabName, options = {}) {
    if (!this.panels[tabName]) return;

    if (tabName === 'calendar') {
      if (options.jumpToday) {
        this.calendar.subView = 'month';
      }
      if (!this.renderedPanels.calendar || this.dirtyPanels.calendar || options.jumpToday) {
        this.calendar.render({ preserveScroll: false });
        this.renderedPanels.calendar = true;
        this.dirtyPanels.calendar = false;
      }
      // Pre-position synchronously at current month before sliding into Calendar
      this.calendar.positionOnEnter();
      return;
    }

    if (!this.renderedPanels[tabName] || this.dirtyPanels[tabName]) {
      if (tabName === 'today') this.renderToday();
      else if (tabName === 'insights') this.renderInsights();
      else if (tabName === 'profile') this.renderProfile();
      this.renderedPanels[tabName] = true;
      this.dirtyPanels[tabName] = false;
    }
  }

  async start() {
    store.onToast(({ message, tone }) => this.showToast(message, tone));
    store.subscribe(() => this.onStateChange());

    await store.init();
    this.registerServiceWorker();
  }

  registerServiceWorker() {
    if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).catch((err) => {
        console.warn('[Cylo] Service worker registration skipped:', err);
      });
    }
  }

  showToast(message, tone = 'neutral') {
    clearTimeout(this.toastTimer);
    this.toastPillEl.textContent = message;
    this.toastPillEl.dataset.tone = tone;
    this.toastRegionEl.classList.add('is-visible');
    this.toastTimer = setTimeout(() => {
      this.toastRegionEl.classList.remove('is-visible');
    }, 3100);
  }

  /* --------------------------------------------------------------------------
     Global Navigation & State Sync
     -------------------------------------------------------------------------- */

  bindGlobalControls() {
    this.tabDockEl.addEventListener('click', (e) => {
      if (this.dockScrubSuppressClick) {
        this.dockScrubSuppressClick = false;
        e.preventDefault();
        return;
      }
      const btn = e.target.closest('[data-tab]');
      if (!btn) return;
      this.switchTab(btn.dataset.tab);
    });

    this.appShellEl.addEventListener('click', (e) => {
      const syncBtn = e.target.closest('[data-action="manual-sync"]');
      if (syncBtn) {
        if (navigator.vibrate) navigator.vibrate(8);
        store.syncNow({ reason: 'manual-tap', manual: true });
      }
    });
  }

  bindDockScrubbing() {
    if (!this.tabDockEl) return;

    const SCRUB_THRESHOLD_PX = 8;
    const scrub = {
      active: false,
      scrubbing: false,
      pointerId: null,
      startX: 0,
      metrics: null,
    };

    this.tabDockEl.addEventListener('pointerdown', (e) => {
      if (e.button > 0 || scrub.active || this.isOverlayOrSheetOpen()) return;
      scrub.active = true;
      scrub.scrubbing = false;
      scrub.pointerId = e.pointerId;
      scrub.startX = e.clientX;
      scrub.metrics = this.getDockMetrics();
    });

    this.tabDockEl.addEventListener('pointermove', (e) => {
      if (!scrub.active || e.pointerId !== scrub.pointerId) return;
      const dx = e.clientX - scrub.startX;

      if (!scrub.scrubbing) {
        if (Math.abs(dx) < SCRUB_THRESHOLD_PX) return;
        scrub.scrubbing = true;
        scrub.metrics = this.getDockMetrics();
        this.dockIndicatorEl?.classList.add('is-scrubbing');
        try {
          this.tabDockEl.setPointerCapture(e.pointerId);
        } catch {
          // Pointer capture may not be supported on synthetic events
        }
      }

      const { dockRect, startOffset, btnWidth, maxTravel, step } = scrub.metrics;
      const relX = clamp(e.clientX - dockRect.left - startOffset - btnWidth / 2, 0, maxTravel);
      if (this.dockIndicatorEl) {
        this.dockIndicatorEl.style.transform = `translate3d(${relX.toFixed(2)}px, 0, 0)`;
      }

      const targetIdx = step > 0 ? clamp(Math.round(relX / step), 0, TAB_ORDER.length - 1) : 0;
      if (targetIdx !== this.activeTabIndex) {
        if (navigator.vibrate) navigator.vibrate(6);
        this.switchTab(TAB_ORDER[targetIdx], { skipIndicatorMove: true });
      }
    });

    const endScrub = (e) => {
      if (!scrub.active || e.pointerId !== scrub.pointerId) return;
      const wasScrubbing = scrub.scrubbing;
      scrub.active = false;
      scrub.scrubbing = false;
      scrub.pointerId = null;

      if (!wasScrubbing) return;

      this.dockScrubSuppressClick = true;
      setTimeout(() => {
        this.dockScrubSuppressClick = false;
      }, 120);

      if (this.dockIndicatorEl) {
        this.dockIndicatorEl.classList.remove('is-scrubbing');
        void this.dockIndicatorEl.offsetWidth;
        this.setDockIndicatorPosition(this.activeTabIndex, { immediate: false });
      }
    };

    this.tabDockEl.addEventListener('pointerup', endScrub);
    this.tabDockEl.addEventListener('pointercancel', endScrub);
  }

  shouldIgnorePagerGesture(target) {
    if (!target || !(target instanceof Element)) return true;
    if (this.isOverlayOrSheetOpen()) return true;

    if (
      target.closest(
        '#sheetRoot, .sheet-root, .sheet-panel, #authOverlay, #splashScreen, #tabDock, .tab-dock-wrap'
      )
    ) {
      return true;
    }

    // Protect Hoy week strip swiping
    if (
      target.closest(
        '.week-strip-shell, .week-strip-viewport, .week-strip, #weekStripViewport, #weekStripTrack'
      )
    ) {
      return true;
    }

    // Protect native form controls and switches
    if (
      target.closest(
        'input, select, textarea, option, label.ios-switch, .ios-switch, [contenteditable="true"]'
      )
    ) {
      return true;
    }

    // Protect horizontal scroll regions (e.g. Insights bar chart)
    if (target.closest('.chart-scroll, #insightsChartScroll')) {
      return true;
    }

    let el = target;
    while (el && el !== this.appMainEl && el !== document.body) {
      if (el.scrollWidth > el.clientWidth + 2) {
        const ox = window.getComputedStyle(el).overflowX;
        if (ox === 'auto' || ox === 'scroll' || ox === 'overlay') {
          return true;
        }
      }
      el = el.parentElement;
    }

    return false;
  }

  bindPagerSwipe() {
    if (!this.appMainEl || !this.pagerEl) return;

    const maxIdx = TAB_ORDER.length - 1;
    const drag = {
      active: false,
      axis: null, // null | 'x' | 'y'
      pointerId: null,
      startX: 0,
      startY: 0,
      lockStartX: 0,
      basePx: 0,
      appliedDx: 0,
      lastX: 0,
      lastTime: 0,
      velocityX: 0,
      pageWidth: 375,
      startIndex: 0,
      preparedNeighbor: null,
    };

    // Suppress accidental click on a card/button right after completing a horizontal swipe
    this.appMainEl.addEventListener(
      'click',
      (e) => {
        if (!this.pagerSwipeSuppressClick) return;
        this.pagerSwipeSuppressClick = false;
        e.preventDefault();
        e.stopPropagation();
      },
      true
    );

    const cancelMultiTouch = (e) => {
      if (!drag.active || e.touches.length <= 1) return;
      const wasX = drag.axis === 'x';
      drag.active = false;
      drag.axis = null;
      drag.pointerId = null;
      if (wasX) {
        this.pagerEl.classList.remove('is-dragging');
        this.dockIndicatorEl?.classList.remove('is-scrubbing');
        void this.pagerEl.offsetWidth;
        this.switchTab(TAB_ORDER[this.activeTabIndex], { fromGesture: true, skipPrepare: true });
      }
    };

    this.appMainEl.addEventListener('touchstart', cancelMultiTouch, { passive: true });
    this.appMainEl.addEventListener(
      'touchmove',
      (e) => {
        if (drag.active && drag.axis === 'x' && e.cancelable) {
          e.preventDefault();
        }
      },
      { passive: false }
    );

    this.appMainEl.addEventListener('pointerdown', (e) => {
      if (e.button > 0 || drag.active || this.shouldIgnorePagerGesture(e.target)) return;
      drag.active = true;
      drag.axis = null;
      drag.pointerId = e.pointerId;
      drag.startX = e.clientX;
      drag.startY = e.clientY;
      drag.lockStartX = e.clientX;
      drag.appliedDx = 0;
      drag.lastX = e.clientX;
      drag.lastTime = performance.now();
      drag.velocityX = 0;
      drag.pageWidth = this.appMainEl.clientWidth || window.innerWidth || 375;
      drag.startIndex = this.activeTabIndex;
      drag.basePx = -drag.startIndex * drag.pageWidth;
      drag.preparedNeighbor = null;
    });

    this.appMainEl.addEventListener('pointermove', (e) => {
      if (!drag.active || e.pointerId !== drag.pointerId) return;

      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;

      if (drag.axis === null) {
        // Vertical scroll wins immediately with zero horizontal interference
        if (Math.abs(dy) >= 8 && Math.abs(dy) >= Math.abs(dx)) {
          drag.axis = 'y';
          drag.active = false;
          drag.pointerId = null;
          return;
        }

        if (Math.abs(dx) >= 10 && Math.abs(dx) > Math.abs(dy) * 1.25) {
          drag.axis = 'x';
          drag.lockStartX = e.clientX;
          drag.lastX = e.clientX;
          drag.lastTime = performance.now();
          drag.velocityX = 0;

          // Catch mid-transition position seamlessly if interrupting a running glide
          try {
            const matrix = new DOMMatrixReadOnly(window.getComputedStyle(this.pagerEl).transform);
            if (Number.isFinite(matrix.m41)) {
              drag.basePx = matrix.m41;
            }
          } catch {
            drag.basePx = -drag.startIndex * drag.pageWidth;
          }

          this.pagerEl.classList.add('is-dragging');
          this.dockIndicatorEl?.classList.add('is-scrubbing');
          try {
            this.appMainEl.setPointerCapture(e.pointerId);
          } catch {
            // Pointer capture may not be supported on synthetic events
          }
        } else {
          return;
        }
      }

      const rawDx = e.clientX - drag.lockStartX;
      const dirDx = rawDx !== 0 ? rawDx : dx;
      const neighborIdx = dirDx < 0 ? drag.startIndex + 1 : dirDx > 0 ? drag.startIndex - 1 : -1;
      if (neighborIdx >= 0 && neighborIdx <= maxIdx && drag.preparedNeighbor !== neighborIdx) {
        drag.preparedNeighbor = neighborIdx;
        this.preparePanelForEntry(TAB_ORDER[neighborIdx]);
      }

      // Limit single swipe travel to 1 adjacent page, with rubber-band at outer edges
      const pageMinPx = Math.max(-maxIdx * drag.pageWidth, -(drag.startIndex + 1) * drag.pageWidth);
      const pageMaxPx = Math.min(0, -(drag.startIndex - 1) * drag.pageWidth);
      const unclampedPx = drag.basePx + rawDx;

      let targetPx;
      if (unclampedPx > 0) {
        const over = unclampedPx;
        targetPx = (over * 0.24) / (1 + over / (drag.pageWidth * 0.9));
      } else if (unclampedPx < -maxIdx * drag.pageWidth) {
        const over = -maxIdx * drag.pageWidth - unclampedPx;
        targetPx = -maxIdx * drag.pageWidth - (over * 0.24) / (1 + over / (drag.pageWidth * 0.9));
      } else {
        targetPx = clamp(unclampedPx, pageMinPx, pageMaxPx);
      }

      drag.appliedDx = targetPx + drag.startIndex * drag.pageWidth;
      drag.rawDisplacement = targetPx - drag.basePx;
      drag.currentPx = targetPx;

      const now = performance.now();
      const dt = now - drag.lastTime;
      if (dt > 0) {
        const instVel = (e.clientX - drag.lastX) / dt;
        drag.velocityX = drag.velocityX * 0.4 + instVel * 0.6;
      }
      drag.lastX = e.clientX;
      drag.lastTime = now;

      this.pagerEl.style.transform = `translate3d(${targetPx.toFixed(2)}px, 0, 0)`;
      const progressIdx = -targetPx / drag.pageWidth;
      this.setDockIndicatorPosition(progressIdx, { immediate: true });
    });

    const endDrag = (e) => {
      if (!drag.active || e.pointerId !== drag.pointerId) return;
      const wasX = drag.axis === 'x';
      drag.active = false;
      drag.axis = null;
      drag.pointerId = null;

      if (!wasX) return;

      this.pagerEl.classList.remove('is-dragging');
      this.dockIndicatorEl?.classList.remove('is-scrubbing');
      void this.pagerEl.offsetWidth;

      this.pagerSwipeSuppressClick = true;
      setTimeout(() => {
        this.pagerSwipeSuppressClick = false;
      }, 120);

      let targetIdx = drag.startIndex;
      if (e.type !== 'pointercancel') {
        const staleMs = performance.now() - drag.lastTime;
        const vel = staleMs > 120 ? 0 : drag.velocityX;
        const wasMidFlight = Math.abs(drag.basePx + drag.startIndex * drag.pageWidth) > 4;
        const rawDisp = drag.rawDisplacement || 0;
        if (Math.abs(vel) > 0.35 && Math.abs(rawDisp) > 16) {
          targetIdx = clamp(drag.startIndex + (vel < 0 ? 1 : -1), 0, maxIdx);
        } else if (wasMidFlight) {
          targetIdx = clamp(Math.round(-(drag.currentPx ?? drag.basePx) / drag.pageWidth), 0, maxIdx);
        } else if (Math.abs(drag.appliedDx) > drag.pageWidth * 0.25) {
          targetIdx = clamp(drag.startIndex + (drag.appliedDx < 0 ? 1 : -1), 0, maxIdx);
        }
      }

      if (targetIdx !== drag.startIndex && navigator.vibrate) {
        navigator.vibrate(6);
      }

      this.switchTab(TAB_ORDER[targetIdx], {
        fromGesture: true,
        skipPrepare: targetIdx === drag.preparedNeighbor || targetIdx === drag.startIndex,
      });
    };

    this.appMainEl.addEventListener('pointerup', endDrag);
    this.appMainEl.addEventListener('pointercancel', endDrag);
  }

  switchTab(tabName, options = {}) {
    const nextIndex = TAB_ORDER.indexOf(tabName);
    if (nextIndex === -1 || !this.panels[tabName]) return;

    const isSameTab = tabName === this.activeTab;

    // Re-tapping the already-active tab gently returns to top (or current month in Calendar)
    if (isSameTab && !options.fromGesture && !options.instant && !options.jumpToday) {
      if (tabName === 'calendar') {
        if (this.calendar.subView !== 'month') {
          this.calendar.subView = 'month';
          this.calendar.render({ preserveScroll: false });
          this.calendar.positionOnEnter();
        } else {
          this.calendar.scrollToToday(true);
        }
      } else {
        const panel = this.panels[tabName];
        const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        panel.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
      }
      return;
    }

    if (!options.skipPrepare) {
      this.preparePanelForEntry(tabName, options);
    }

    this.activeTab = tabName;
    this.activeTabIndex = nextIndex;
    this.syncTabAccessibility(tabName);

    if (this.pagerEl) {
      if (options.instant) {
        this.pagerEl.classList.add('is-instant');
        this.pagerEl.style.transform = `translate3d(${-nextIndex * 100}%, 0, 0)`;
        void this.pagerEl.offsetWidth;
        this.pagerEl.classList.remove('is-instant');
      } else {
        this.pagerEl.classList.remove('is-dragging', 'is-instant');
        this.pagerEl.style.transform = `translate3d(${-nextIndex * 100}%, 0, 0)`;
      }
    }

    if (!options.skipIndicatorMove && this.dockIndicatorEl) {
      if (options.instant) {
        this.dockIndicatorEl.classList.add('is-instant');
        this.setDockIndicatorPosition(nextIndex, { immediate: false });
        void this.dockIndicatorEl.offsetWidth;
        this.dockIndicatorEl.classList.remove('is-instant');
      } else {
        this.dockIndicatorEl.classList.remove('is-scrubbing', 'is-instant');
        this.setDockIndicatorPosition(nextIndex, { immediate: false });
      }
    }
  }

  onStateChange() {
    const isAuthenticated = store.mode === 'demo' || store.mode === 'supabase';
    this.authOverlayEl.hidden = isAuthenticated;
    this.appShellEl.hidden = !isAuthenticated;

    if (!isAuthenticated) {
      this.hasInitialLayout = false;
      this.syncAuthFormDefaults();
      return;
    }

    const insight = getDayInsight(
      store.predictions,
      this.selectedDate,
      store.dailyLogsMap,
      store.profile
    );
    document.body.dataset.phase = insight.ambientPhase || 'follicular';

    if (!this.hasInitialLayout) {
      this.hasInitialLayout = true;
      this.renderToday();
      this.calendar.render({ preserveScroll: false });
      this.calendar.positionOnEnter();
      this.renderInsights();
      this.renderProfile();
      TAB_ORDER.forEach((key) => {
        this.renderedPanels[key] = true;
        this.dirtyPanels[key] = false;
      });
      this.switchTab(this.activeTab, { instant: true, skipPrepare: true });
      return;
    }

    // Re-render active panel immediately; mark off-screen panels dirty to refresh right before entry
    TAB_ORDER.forEach((key) => {
      if (key !== this.activeTab) this.dirtyPanels[key] = true;
    });

    if (this.activeTab === 'today') this.renderToday();
    else if (this.activeTab === 'calendar') this.calendar.render();
    else if (this.activeTab === 'insights') this.renderInsights();
    else if (this.activeTab === 'profile') this.renderProfile();

    this.renderedPanels[this.activeTab] = true;
    this.dirtyPanels[this.activeTab] = false;
  }

  /* --------------------------------------------------------------------------
     Authentication Screen (Private Couple Login + Local Preview Mode)
     -------------------------------------------------------------------------- */

  syncAuthFormDefaults() {
    const cfg = getEffectiveSupabaseConfig();
    const urlInput = document.getElementById('cfgSupabaseUrl');
    const keyInput = document.getElementById('cfgSupabaseKey');
    if (urlInput && !urlInput.value) urlInput.value = cfg.url;
    if (keyInput && !keyInput.value) keyInput.value = cfg.publishableKey;

    const statusHint = document.getElementById('authConfigHint');
    if (statusHint) {
      statusHint.textContent = isSupabaseConfigured()
        ? 'Conexión a Supabase configurada. Inicia sesión con tu cuenta privada.'
        : 'Explora Cylo en modo local directamente en este dispositivo o configura Supabase arriba.';
    }
  }

  bindAuthEvents() {
    const form = document.getElementById('loginForm');
    const errBox = document.getElementById('loginError');
    const submitBtn = document.getElementById('loginSubmitBtn');

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errBox.hidden = true;

      const email = document.getElementById('loginEmail').value.trim();
      const password = document.getElementById('loginPassword').value;
      if (!email || !password) {
        errBox.textContent = 'Ingresa tu correo y contraseña.';
        errBox.hidden = false;
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = 'Conectando…';
      try {
        await store.signInWithPassword(email, password);
        document.getElementById('loginPassword').value = '';
        this.selectedDate = getTodayISO();
        this.weekOffset = 0;
        this.switchTab('today', { instant: true });
        scrollPanelInstant(this.panels.today, 0);
        this.showToast('Sesión iniciada en tu espacio compartido', 'sync');
      } catch (err) {
        errBox.textContent = err.message || 'No se pudo iniciar sesión.';
        errBox.hidden = false;
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Iniciar sesión';
      }
    });

    document.getElementById('enterDemoBtn').addEventListener('click', async () => {
      const { seedLoaded } = await store.enterDemoMode();
      this.selectedDate = getTodayISO();
      this.weekOffset = 0;
      this.switchTab('today', { instant: true });
      scrollPanelInstant(this.panels.today, 0);
      this.showToast(
        seedLoaded
          ? 'Modo local activo • Historial cargado'
          : 'Modo local activo • Empieza registrando tu ciclo',
        'sync'
      );
    });

    document.getElementById('saveSupabaseCfgBtn').addEventListener('click', () => {
      const url = document.getElementById('cfgSupabaseUrl').value.trim().replace(/\/+$/, '');
      const publishableKey = document.getElementById('cfgSupabaseKey').value.trim();
      if (!url.startsWith('https://') || !publishableKey) {
        errBox.textContent = 'Ingresa una URL https:// válida y tu clave pública (publishable/anon) de Supabase.';
        errBox.hidden = false;
        return;
      }
      localStorage.setItem(
        STORAGE_KEYS.CUSTOM_CONFIG,
        JSON.stringify({ url, publishableKey })
      );
      errBox.hidden = true;
      this.syncAuthFormDefaults();
      this.showToast('Credenciales públicas de Supabase guardadas localmente', 'sync');
    });
  }

  /* --------------------------------------------------------------------------
     TAB 1: HOY (ALIVE PHASE HERO + SWIPEABLE WEEK STRIP + 4 TACTILE ACTIONS)
     -------------------------------------------------------------------------- */

  stepWeek(deltaWeeks) {
    const todayIso = getTodayISO();
    this.weekOffset = clamp(this.weekOffset + deltaWeeks, -104, 52);

    // Keep same weekday selected in target week (or snap cleanly to today when landing on week 0)
    const todayWeekday = getWeekdayUTC(todayIso);
    const currentWeekStart = addDaysISO(todayIso, -todayWeekday + this.weekOffset * 7);
    if (this.weekOffset === 0) {
      this.selectedDate = todayIso;
    } else {
      const prevWeekday = getWeekdayUTC(this.selectedDate);
      this.selectedDate = addDaysISO(currentWeekStart, prevWeekday);
    }

    this.renderToday({ slideDirection: deltaWeeks });
  }

  returnToToday() {
    const todayIso = getTodayISO();
    const prevOffset = this.weekOffset;
    this.selectedDate = todayIso;
    this.weekOffset = 0;
    this.renderToday({ slideDirection: prevOffset === 0 ? 0 : prevOffset > 0 ? -1 : 1 });
  }

  bindTodayEvents() {
    this.panels.today.addEventListener('click', (e) => {
      if (this.weekSwipeSuppressClick) {
        this.weekSwipeSuppressClick = false;
        return;
      }

      if (e.target.closest('[data-action="return-today"]')) {
        if (navigator.vibrate) navigator.vibrate(8);
        this.returnToToday();
        return;
      }

      const weekStepBtn = e.target.closest('[data-week-step]');
      if (weekStepBtn) {
        this.stepWeek(Number(weekStepBtn.dataset.weekStep));
        return;
      }

      if (e.target.closest('[data-action="open-calendar-today"]')) {
        this.switchTab('calendar', { jumpToday: true });
        return;
      }

      if (e.target.closest('[data-action="open-chance-info"]')) {
        const insight = getDayInsight(
          store.predictions,
          this.selectedDate,
          store.dailyLogsMap,
          store.profile
        );
        this.sheet.openChanceInfoSheet(insight, store.predictions.contraceptiveMeta);
        return;
      }

      if (e.target.closest('[data-action="open-period-editor"]')) {
        this.sheet.openPeriodCalendarEditor(this.selectedDate);
        return;
      }

      if (e.target.closest('[data-action="open-symptoms-sheet"]')) {
        this.sheet.openSymptomsSheet(this.selectedDate);
        return;
      }

      if (e.target.closest('[data-action="open-sex-sheet"]')) {
        this.sheet.openSexSheet(this.selectedDate);
        return;
      }

      const reviewTrigger = e.target.closest('[data-action="open-review-sheet"]');
      if (reviewTrigger) {
        this.sheet.openDaySheet(this.selectedDate, reviewTrigger.dataset.focusSection || null);
        return;
      }

      const stripDay = e.target.closest('[data-strip-date]');
      if (stripDay) {
        const dateIso = stripDay.dataset.stripDate;
        if (dateIso && dateIso !== this.selectedDate) {
          if (navigator.vibrate) navigator.vibrate(6);
          this.selectedDate = dateIso;
          // Keep weekOffset synchronized with selectedDate
          const todayIso = getTodayISO();
          const todayWeekStart = addDaysISO(todayIso, -getWeekdayUTC(todayIso));
          const selWeekStart = addDaysISO(dateIso, -getWeekdayUTC(dateIso));
          this.weekOffset = Math.round(diffDaysISO(todayWeekStart, selWeekStart) / 7);
          this.renderToday();
        } else if (dateIso === this.selectedDate) {
          // Tapping the already-selected day opens its full Review sheet
          this.sheet.openDaySheet(dateIso);
        }
      }
    });

    // Natural 1:1 horizontal pointer swipe on the top week strip
    let swiping = false;
    let swipeLocked = false;
    let swipePointerId = null;
    let startX = 0;
    let startY = 0;
    let lastDx = 0;
    let startTime = 0;

    this.panels.today.addEventListener('pointerdown', (e) => {
      const viewport = e.target.closest('#weekStripViewport');
      if (!viewport || e.button > 0) return;
      swiping = true;
      swipeLocked = false;
      swipePointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      lastDx = 0;
      startTime = performance.now();
    });

    this.panels.today.addEventListener('pointermove', (e) => {
      if (!swiping || e.pointerId !== swipePointerId) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;

      if (!swipeLocked) {
        if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) {
          swiping = false;
          return;
        }
        if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.15) {
          swipeLocked = true;
          const track = this.panels.today.querySelector('#weekStripTrack');
          if (track) track.classList.add('is-swiping');
        }
      }

      if (swipeLocked) {
        lastDx = clamp(dx, -140, 140);
        const track = this.panels.today.querySelector('#weekStripTrack');
        if (track) track.style.transform = `translateX(${lastDx}px)`;
      }
    });

    const endSwipe = (e) => {
      if (!swiping || e.pointerId !== swipePointerId) return;
      swiping = false;

      const track = this.panels.today.querySelector('#weekStripTrack');
      if (track) {
        track.classList.remove('is-swiping');
        track.style.transform = '';
      }

      if (!swipeLocked) return;
      swipeLocked = false;

      const elapsed = Math.max(1, performance.now() - startTime);
      const velocity = Math.abs(lastDx) / elapsed;
      if (Math.abs(lastDx) >= 44 || velocity >= 0.36) {
        this.weekSwipeSuppressClick = true;
        setTimeout(() => {
          this.weekSwipeSuppressClick = false;
        }, 120);
        // Swipe left (dx < 0) = next week (+1); swipe right (dx > 0) = prev week (-1)
        this.stepWeek(lastDx < 0 ? 1 : -1);
      }
    };

    this.panels.today.addEventListener('pointerup', endSwipe);
    this.panels.today.addEventListener('pointercancel', endSwipe);
  }

  getSyncBadgeMeta() {
    const pendingCount = store.offlineQueue.length;

    if (store.mode === 'demo') {
      return {
        status: 'demo',
        label: 'Modo local',
        isSpinning: false,
        ariaLabel: 'Modo local en este dispositivo. Toca para ver estado',
      };
    }

    if (store.syncStatus === 'syncing') {
      return {
        status: 'syncing',
        label: 'Sincronizando…',
        isSpinning: true,
        ariaLabel: 'Sincronizando datos con tu pareja',
      };
    }

    if (store.syncStatus === 'offline' || !store.isOnline()) {
      if (pendingCount > 0) {
        const suffix = pendingCount === 1 ? '1 pendiente' : `${pendingCount} pendientes`;
        return {
          status: 'offline-pending',
          label: `Sin conexión • ${suffix}`,
          isSpinning: false,
          ariaLabel: `Sin conexión con ${suffix}. Toca para reintentar sincronización`,
        };
      }
      return {
        status: 'offline',
        label: 'Sin conexión',
        isSpinning: false,
        ariaLabel: 'Sin conexión, datos disponibles localmente. Toca para sincronizar',
      };
    }

    if (store.syncStatus === 'error') {
      return {
        status: 'error',
        label: pendingCount > 0 ? `Reintentar (${pendingCount})` : 'Reintentar',
        isSpinning: false,
        ariaLabel: 'Sincronización pendiente. Toca para reintentar ahora',
      };
    }

    if (pendingCount > 0) {
      return {
        status: 'offline-pending',
        label: pendingCount === 1 ? '1 pendiente' : `${pendingCount} pendientes`,
        isSpinning: false,
        ariaLabel: `${pendingCount} cambios pendientes por enviar. Toca para sincronizar ahora`,
      };
    }

    return {
      status: 'synced',
      label: 'Sincronizado',
      isSpinning: false,
      ariaLabel: 'En línea y sincronizado. Toca para sincronizar ahora',
    };
  }

  renderSyncBadgeHtml(syncMeta) {
    const indicator = syncMeta.isSpinning
      ? '<span class="sync-spinner" aria-hidden="true"></span>'
      : '<span class="sync-dot" aria-hidden="true"></span>';
    return `
      <button type="button" class="sync-badge" data-action="manual-sync"
        data-status="${syncMeta.status}" aria-label="${escapeHTML(syncMeta.ariaLabel)}">
        ${indicator}
        <span>${escapeHTML(syncMeta.label)}</span>
      </button>
    `;
  }

  renderToday({ slideDirection = 0 } = {}) {
    const todayIso = getTodayISO();
    const selectedIso = this.selectedDate || todayIso;
    const isViewingToday = selectedIso === todayIso && this.weekOffset === 0;

    const pred = store.predictions;
    const { current, dateMeta, contraceptiveMeta } = pred;
    const insight = getDayInsight(pred, selectedIso, store.dailyLogsMap, store.profile);
    const selectedLog = store.dailyLogsMap[selectedIso] || null;
    const syncMeta = this.getSyncBadgeMeta();

    // Update alive ambient aurora phase smoothly for the selected date
    document.body.dataset.phase = insight.ambientPhase || 'follicular';

    // Build visible 7-day calendar week Sun (D) .. Sat (S) for current weekOffset
    const todayWeekday = getWeekdayUTC(todayIso);
    const weekStartIso = addDaysISO(todayIso, -todayWeekday + this.weekOffset * 7);

    const weekDaysHtml = Array.from({ length: 7 }, (_, idx) => {
      const iso = addDaysISO(weekStartIso, idx);
      const dayNum = Number(iso.slice(8, 10));
      const meta = dateMeta[iso];
      const log = store.dailyLogsMap[iso];
      const isToday = iso === todayIso;
      const isSelected = iso === selectedIso;

      const isSpotting = Boolean(
        meta?.isSpotting ||
          log?.bleeding_type === 'spotting' ||
          (!log?.bleeding_type && log?.flow_level === 'spotting')
      );
      const isTruePeriod = Boolean(!isSpotting && (meta?.isPeriod || log?.is_period));
      const isWithdrawal = Boolean(
        isTruePeriod && (meta?.isWithdrawal || log?.bleeding_type === 'withdrawal')
      );

      const circleCls = ['day-circle', 'tabular'];
      if (isTruePeriod) {
        circleCls.push('is-period');
        if (isWithdrawal) circleCls.push('is-period-withdrawal');
        else if (meta?.isAlteredEpisode) circleCls.push('is-period-altered');
      } else if (meta?.isPredictedPeriod) {
        circleCls.push('is-predicted-period');
      } else if (isSpotting) {
        circleCls.push('is-spotting');
      } else if (meta?.isOvulation) {
        circleCls.push('is-ovulation');
      } else if (meta?.isFertile) {
        circleCls.push('is-fertile');
      }
      if (isToday) circleCls.push('is-today');

      const markers = [];
      if (isSpotting) {
        markers.push('<span class="marker-dot is-spotting"></span>');
      }
      const intimacyHtml = renderIntimacyMarkerHtml(log);
      if (intimacyHtml) {
        markers.push(intimacyHtml);
      }
      if (log?.emergency_pill) {
        markers.push('<span class="marker-dot is-pill"></span>');
      }
      if (
        (log?.health_tags && log.health_tags.length) ||
        (log?.medication_notes && log.medication_notes.trim())
      ) {
        markers.push('<span class="marker-dot is-health"></span>');
      }
      if (
        (log?.symptoms && log.symptoms.length) ||
        (log?.moods && log.moods.length) ||
        (log?.notes && log.notes.trim()) ||
        log?.weight_kg
      ) {
        markers.push('<span class="marker-dot is-note"></span>');
      }

      return `
        <button type="button" class="week-day-btn${isToday ? ' is-today' : ''}${
          isSelected ? ' is-selected' : ''
        }" data-strip-date="${iso}" aria-pressed="${isSelected}"
          aria-label="${formatSpanishLongDate(iso)}${isToday ? ' (hoy)' : ''}">
          <span class="week-day-letter">${SPANISH_WEEKDAYS_SHORT[idx]}</span>
          <span class="${circleCls.join(' ')}">${dayNum}</span>
          <span class="day-markers" aria-hidden="true">${markers.join('')}</span>
        </button>
      `;
    }).join('');

    // Restrained single-rim hero orb geometry (ring sits on the orb perimeter)
    const radius = 131;
    const circumference = 2 * Math.PI * radius;
    const progress = clamp(insight.ringProgress || 0.14, 0.08, 1);
    const dashOffset = circumference * (1 - progress);
    const angleRad = progress * Math.PI * 2;
    const beadX = 134 + radius * Math.cos(angleRad);
    const beadY = 134 + radius * Math.sin(angleRad);

    const ringTone = insight.tone || 'period';
    const strokeGradMap = {
      period: 'ringGradPeriod',
      fertile: 'ringGradFertile',
      follicular: 'ringGradFollicular',
      luteal: 'ringGradLuteal',
      amber: 'ringGradAmber',
    };
    const sphereFillMap = {
      period: 'sphereFillPeriod',
      fertile: 'sphereFillFertile',
      follicular: 'sphereFillFollicular',
      luteal: 'sphereFillLuteal',
      amber: 'sphereFillAmber',
    };
    const beadFillMap = {
      period: '#FF7AA8',
      fertile: '#38F6EC',
      follicular: '#F472B6',
      luteal: '#FB7185',
      amber: '#FCD34D',
    };

    const strokeGradId = strokeGradMap[ringTone] || 'ringGradPeriod';
    const sphereFillId = sphereFillMap[ringTone] || 'sphereFillPeriod';
    const beadFill = beadFillMap[ringTone] || '#FF8AA8';

    // Breathing typography: split "X en N días" into a lead line + focal number,
    // otherwise scale by focal string length.
    const heroRawValue = String(insight.value ?? '');
    const heroSplit =
      heroRawValue.length > 9 ? heroRawValue.match(/^(.*\S\s+en)\s+(\d+\s+d[ií]as?)$/i) : null;
    const heroLead = heroSplit ? heroSplit[1] : '';
    const heroFocal = heroSplit ? heroSplit[2] : heroRawValue;
    const heroSizeClass =
      heroFocal.length <= 7 ? '' : heroFocal.length <= 9 ? ' is-mid' : ' is-long';
    const isStrongChance = Boolean(
      insight.contextPill && (insight.contextPill.tone === 'fertile' || ringTone === 'fertile')
    );

    // Context pill directly below the ring (1 single clean pill — zero clutter)
    const cp = insight.contextPill;
    const contextPillHtml = cp
      ? `<div class="chance-pill${isStrongChance ? ' is-strong' : ''}" data-tone="${cp.tone || 'neutral'}">
           <span>${escapeHTML(cp.label)}</span>
           ${
             cp.showInfo
               ? `<button type="button" class="chance-pill-info" data-action="open-chance-info"
                    aria-label="Información sobre estimación de probabilidad">
                    ${iconSvg('info', 15)}
                  </button>`
               : ''
           }
         </div>`
      : '';

    // Selected Day Activity Summary Pills
    const dayTags = [];
    const selIsSpotting = Boolean(
      selectedLog?.bleeding_type === 'spotting' ||
        (!selectedLog?.bleeding_type && selectedLog?.flow_level === 'spotting')
    );
    const selIsWithdrawal = Boolean(selectedLog?.bleeding_type === 'withdrawal');
    const selIsTruePeriod = Boolean(selectedLog?.is_period && !selIsSpotting);

    if (selIsWithdrawal) {
      const flowTxt = FLOW_LABEL_MAP[selectedLog.flow_level] || 'Medio';
      dayTags.push(
        `<span class="status-tag tone-amber">${iconSvg('droplet-filled', 13)}Sangrado retirada (${escapeHTML(flowTxt)})</span>`
      );
    } else if (selIsTruePeriod) {
      const flowTxt = FLOW_LABEL_MAP[selectedLog.flow_level] || 'Medio';
      dayTags.push(
        `<span class="status-tag tone-period">${iconSvg('droplet-filled', 13)}Periodo: ${escapeHTML(flowTxt)}</span>`
      );
    } else if (selIsSpotting) {
      dayTags.push(
        `<span class="status-tag tone-period">${iconSvg('droplet', 13)}Manchado</span>`
      );
    }

    const selIntTags = Array.isArray(selectedLog?.intimacy_tags) ? selectedLog.intimacy_tags : [];
    const selIntCount = Number(selectedLog?.intimacy_count) || 0;
    const activityTags = selIntTags.filter((t) => !DESIRE_SET.has(t));
    const desireTags = selIntTags.filter((t) => DESIRE_SET.has(t));

    if (activityTags.length > 0) {
      const countSuffix = selIntCount > 1 ? ` ×${selIntCount}` : '';
      for (let i = 0; i < activityTags.length; i++) {
        const tagId = activityTags[i];
        const tagLabel = INTIMACY_TAG_LABELS[tagId] || tagId;
        const iconName =
          tagId === 'unprotected'
            ? 'heart-unlock'
            : tagId === 'protected'
              ? 'heart-lock'
              : tagId === 'iud_only'
                ? 'iud'
                : tagId === 'no_sex'
                  ? 'heart-off'
                  : 'heart-filled';
        dayTags.push(
          `<span class="status-tag ${tagId === 'no_sex' ? '' : 'tone-period'}">${iconSvg(iconName, 13)}${escapeHTML(
            tagLabel
          )}${i === 0 && tagId !== 'no_sex' ? countSuffix : ''}</span>`
        );
      }
    } else if (selectedLog?.intimacy_type && selectedLog.intimacy_type !== 'none') {
      const intTxt = INTIMACY_LABELS[selectedLog.intimacy_type] || 'Registrado';
      const countSuffix = selIntCount > 1 ? ` ×${selIntCount}` : '';
      dayTags.push(
        `<span class="status-tag tone-period">${iconSvg('heart-filled', 13)}Sexo: ${escapeHTML(intTxt)}${countSuffix}</span>`
      );
    }

    for (const dt of desireTags) {
      dayTags.push(
        `<span class="status-tag tone-orchid">${iconSvg('flame', 12)}${escapeHTML(
          INTIMACY_TAG_LABELS[dt] || dt
        )}</span>`
      );
    }

    if (selectedLog?.emergency_pill) {
      dayTags.push(
        `<span class="status-tag tone-amber">${iconSvg('pill', 13)}Pastilla de emergencia</span>`
      );
    }
    for (const h of selectedLog?.health_tags || []) {
      dayTags.push(
        `<span class="status-tag tone-health">${iconSvg('medical', 12)}${escapeHTML(HEALTH_LABEL_MAP[h] || h)}</span>`
      );
    }
    if (selectedLog?.medication_notes && selectedLog.medication_notes.trim()) {
      dayTags.push(
        `<span class="status-tag tone-health">${iconSvg('pill', 12)}${escapeHTML(selectedLog.medication_notes.trim())}</span>`
      );
    }
    for (const s of selectedLog?.symptoms || []) {
      dayTags.push(`<span class="status-tag">${escapeHTML(SYMPTOM_LABEL_MAP[s] || s)}</span>`);
    }
    for (const m of selectedLog?.moods || []) {
      dayTags.push(
        `<span class="status-tag tone-orchid">${escapeHTML(MOOD_LABEL_MAP[m] || m)}</span>`
      );
    }
    if (selectedLog?.weight_kg) {
      dayTags.push(`<span class="status-tag tabular">${escapeHTML(selectedLog.weight_kg)} kg</span>`);
    }

    const spaceLabel = (store.space?.name || 'Espacio compartido').trim();
    const lastAttr = store.lastActivityMeta
      ? `Última actualización por ${escapeHTML(store.lastActivityMeta.updatedByName)}`
      : /^espacio\b/i.test(spaceLabel)
        ? escapeHTML(spaceLabel)
        : `Espacio de ${escapeHTML(spaceLabel)}`;

    const hasSelSymptoms = Boolean(
      (selectedLog?.symptoms && selectedLog.symptoms.length) ||
        (selectedLog?.moods && selectedLog.moods.length)
    );
    const hasSelSex = Boolean(
      (selectedLog?.intimacy_type && selectedLog.intimacy_type !== 'none') ||
        selIntCount > 0 ||
        selIntTags.length > 0
    );
    const hasSelHealth = Boolean(
      (selectedLog?.health_tags && selectedLog.health_tags.length) ||
        (selectedLog?.medication_notes && selectedLog.medication_notes.trim())
    );
    const hasSelPillOrNote = Boolean(
      selectedLog?.emergency_pill || (selectedLog?.notes && selectedLog.notes.trim())
    );

    const headerDate = formatTopHeaderDate(selectedIso, todayIso);
    const periodActionLabel = insight.isPeriodDay ? 'Editar periodo' : 'Registrar periodo';
    const activityHeading =
      selectedIso === todayIso
        ? 'Actividad de hoy'
        : `Actividad · ${formatSpanishShortDate(selectedIso)}`;

    this.panels.today.innerHTML = `
      <header class="top-bar">
        <div class="brand-lockup">
          <img src="./assets/logo.svg" alt="Cylo" width="68" height="28" />
        </div>
        <div class="top-bar-right">
          ${
            !isViewingToday
              ? `<button type="button" class="return-today-btn" data-action="return-today" aria-label="Volver a hoy">
                   ${iconSvg('return', 13)}
                   <span>Hoy</span>
                 </button>`
              : this.renderSyncBadgeHtml(syncMeta)
          }
          <button type="button" class="date-pill-btn tabular" data-action="open-calendar-today"
            aria-label="Abrir calendario en ${escapeHTML(headerDate.long)}">
            <span class="date-pill-long">${escapeHTML(headerDate.long)}</span>
            <span class="date-pill-short">${escapeHTML(headerDate.short)}</span>
          </button>
        </div>
      </header>

      <div class="today-container">
        <section class="week-strip-shell" aria-label="Semana interactiva deslizable">
          <button type="button" class="week-nav-btn" data-week-step="-1" aria-label="Semana anterior">
            ${iconSvg('chevron-left', 16)}
          </button>
          <div class="week-strip-viewport" id="weekStripViewport">
            <div class="week-strip" id="weekStripTrack">
              ${weekDaysHtml}
            </div>
          </div>
          <button type="button" class="week-nav-btn" data-week-step="1" aria-label="Semana siguiente">
            ${iconSvg('chevron-right', 16)}
          </button>
        </section>

        <section class="hero-stage" data-tone="${ringTone}" aria-label="Estado del ciclo">
          <div class="hero-ring-wrap" data-tone="${ringTone}">
            <div class="hero-ring-aura" aria-hidden="true"></div>
            <svg class="hero-ring-svg" viewBox="0 0 268 268" aria-hidden="true">
              <defs>
                <!-- Deep obsidian glass cores (#08080D) with a whisper-soft phase edge tint (opaque pre-blended stops so the halo never bleeds through) -->
                <radialGradient id="sphereFillPeriod" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stop-color="#08080D"/>
                  <stop offset="76%" stop-color="#08080D"/>
                  <stop offset="92%" stop-color="#170912"/>
                  <stop offset="100%" stop-color="#2D1220"/>
                </radialGradient>
                <radialGradient id="sphereFillFollicular" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stop-color="#08080D"/>
                  <stop offset="76%" stop-color="#08080D"/>
                  <stop offset="92%" stop-color="#160C15"/>
                  <stop offset="100%" stop-color="#281121"/>
                </radialGradient>
                <radialGradient id="sphereFillFertile" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stop-color="#08080D"/>
                  <stop offset="76%" stop-color="#08080D"/>
                  <stop offset="92%" stop-color="#081418"/>
                  <stop offset="100%" stop-color="#072527"/>
                </radialGradient>
                <radialGradient id="sphereFillLuteal" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stop-color="#08080D"/>
                  <stop offset="76%" stop-color="#08080D"/>
                  <stop offset="92%" stop-color="#160B12"/>
                  <stop offset="100%" stop-color="#291018"/>
                </radialGradient>
                <radialGradient id="sphereFillAmber" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stop-color="#08080D"/>
                  <stop offset="76%" stop-color="#08080D"/>
                  <stop offset="92%" stop-color="#140F0D"/>
                  <stop offset="100%" stop-color="#271C0D"/>
                </radialGradient>

                <!-- Harmonious 100%-phase-matched 360° border & progress arc gradients -->
                <linearGradient id="ringGradPeriod" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stop-color="#FF4D8D"/>
                  <stop offset="55%" stop-color="#FF1F5A"/>
                  <stop offset="100%" stop-color="#D9044F"/>
                </linearGradient>
                <linearGradient id="ringGradFollicular" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stop-color="#F472B6"/>
                  <stop offset="52%" stop-color="#EC4899"/>
                  <stop offset="100%" stop-color="#C026D3"/>
                </linearGradient>
                <linearGradient id="ringGradFertile" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stop-color="#38F6EC"/>
                  <stop offset="52%" stop-color="#00D4C8"/>
                  <stop offset="100%" stop-color="#0EA5E9"/>
                </linearGradient>
                <linearGradient id="ringGradLuteal" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stop-color="#FB7185"/>
                  <stop offset="52%" stop-color="#F43F5E"/>
                  <stop offset="100%" stop-color="#E11D74"/>
                </linearGradient>
                <linearGradient id="ringGradAmber" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stop-color="#FCD34D"/>
                  <stop offset="52%" stop-color="#F59E0B"/>
                  <stop offset="100%" stop-color="#FF4D79"/>
                </linearGradient>

                <filter id="arcGlow" x="-30%" y="-30%" width="160%" height="160%">
                  <feGaussianBlur stdDeviation="1.4" result="blur"/>
                  <feMerge>
                    <feMergeNode in="blur"/>
                    <feMergeNode in="SourceGraphic"/>
                  </feMerge>
                </filter>

                <filter id="beadGlow" x="-80%" y="-80%" width="260%" height="260%">
                  <feGaussianBlur stdDeviation="2.4" result="blur"/>
                  <feMerge>
                    <feMergeNode in="blur"/>
                    <feMergeNode in="SourceGraphic"/>
                  </feMerge>
                </filter>
              </defs>

              <!-- Single 360-degree phase hairline perimeter + obsidian glass core -->
              <circle
                class="hero-ring-track"
                cx="134"
                cy="134"
                r="${radius}"
                fill="url(#${sphereFillId})"
                stroke="url(#${strokeGradId})"
              />
              <!-- Slender progress arc riding the same perimeter -->
              <circle
                class="hero-ring-progress"
                cx="134"
                cy="134"
                r="${radius}"
                stroke="url(#${strokeGradId})"
                stroke-dasharray="${circumference.toFixed(2)}"
                stroke-dashoffset="${dashOffset.toFixed(2)}"
                style="--arc-c: ${circumference.toFixed(2)}"
                filter="url(#arcGlow)"
              />
              <!-- Delicate glowing endpoint dot -->
              <g class="hero-ring-bead">
                <circle cx="${beadX.toFixed(1)}" cy="${beadY.toFixed(1)}" r="6.4" fill="${beadFill}" filter="url(#beadGlow)" />
                <circle cx="${beadX.toFixed(1)}" cy="${beadY.toFixed(1)}" r="2.6" fill="#FFFFFF" />
              </g>
            </svg>

            <div class="hero-ring-center">
              <p class="hero-eyebrow">${escapeHTML(insight.eyebrow)}</p>
              ${heroLead ? `<p class="hero-lead">${escapeHTML(heroLead)}</p>` : ''}
              <h1 class="hero-value tabular${heroSizeClass}" data-tone="${ringTone}"${
                heroLead ? ` aria-label="${escapeHTML(heroRawValue)}"` : ''
              }>${escapeHTML(heroFocal)}</h1>
              ${insight.subline ? `<p class="hero-date-line tabular">${escapeHTML(insight.subline)}</p>` : ''}
            </div>
          </div>

          <div class="hero-context">
            ${contextPillHtml}
          </div>
        </section>

        <section class="quick-actions" aria-label="Acciones rápidas">
          <button type="button" class="quick-action-btn is-primary" data-action="open-period-editor">
            <span class="quick-action-circle">${iconSvg('droplet-filled', 22)}</span>
            <span class="quick-action-label">${escapeHTML(periodActionLabel)}</span>
          </button>

          <button type="button" class="quick-action-btn${hasSelSymptoms ? ' is-active-marker' : ''}" data-action="open-symptoms-sheet">
            <span class="quick-action-circle">${iconSvg('plus', 23)}</span>
            <span class="quick-action-label">Síntomas</span>
          </button>

          <button type="button" class="quick-action-btn${hasSelSex ? ' is-active-marker' : ''}" data-action="open-sex-sheet">
            <span class="quick-action-circle">${iconSvg(hasSelSex ? 'heart-filled' : 'heart', 21)}</span>
            <span class="quick-action-label">Sexo</span>
          </button>

          <button type="button" class="quick-action-btn${
            hasSelHealth ? ' is-health-marker' : hasSelPillOrNote ? ' is-amber-marker' : ''
          }" data-action="open-review-sheet" data-focus-section="health">
            <span class="quick-action-circle">${iconSvg('clipboard-check', 21)}</span>
            <span class="quick-action-label">Revisión</span>
          </button>
        </section>

        ${
          current.currentCycleHasEmergencyPill || current.currentCycleHasWithdrawal
            ? `<div class="notice-banner" role="status">
                 ${iconSvg('alert', 18)}
                 <span>${
                   current.currentCycleHasEmergencyPill
                     ? 'Pastilla de emergencia registrada en este ciclo: la ovulación y el próximo periodo pueden variar respecto a lo estimado.'
                     : 'Sangrado por pastilla o retirada registrado: tu ancla de ciclo normal y tus promedios se mantienen protegidos.'
                 }</span>
               </div>`
            : ''
        }

        <section class="today-card" aria-label="Resumen del día seleccionado">
          <div class="today-card-head">
            <h2 class="today-card-title">${escapeHTML(activityHeading)}</h2>
            <button type="button" class="today-card-link" data-action="open-review-sheet">Editar</button>
          </div>

          ${
            dayTags.length
              ? `<div class="today-pills">${dayTags.join('')}</div>`
              : `<p class="today-empty">Sin síntomas ni registros para esta fecha. Toca cualquier acción rápida arriba para añadir.</p>`
          }

          ${
            selectedLog?.notes && selectedLog.notes.trim()
              ? `<p class="today-note-preview">${escapeHTML(selectedLog.notes)}</p>`
              : ''
          }

          <div class="attribution-row">
            <span>${lastAttr}</span>
            ${
              insight.cycleDay
                ? `<span class="tabular">Día ${insight.cycleDay} del ciclo</span>`
                : ''
            }
          </div>
        </section>

        ${
          contraceptiveMeta.isInAdaptation
            ? `<div style="display:flex;justify-content:center;">
                 <span class="iud-adapt-pill tabular">${escapeHTML(contraceptiveMeta.pillLabel)}</span>
               </div>`
            : ''
        }

        <p class="medical-footnote">
          El seguimiento del ciclo en Cylo es únicamente informativo y no constituye un método anticonceptivo ni asesoría médica.
        </p>
      </div>
    `;

    // Subtle slide-in entrance when swiping between weeks
    if (slideDirection !== 0) {
      const track = this.panels.today.querySelector('#weekStripTrack');
      if (track) {
        track.classList.add('is-swiping');
        track.style.transform = `translateX(${slideDirection > 0 ? 34 : -34}px)`;
        requestAnimationFrame(() => {
          track.classList.remove('is-swiping');
          track.style.transform = 'translateX(0)';
        });
      }
    }
  }

  /* --------------------------------------------------------------------------
     TAB 3: ANÁLISIS (INSIGHTS CHART, DOUBLE-BAND RANGES, ACCURACY & PATTERNS)
     -------------------------------------------------------------------------- */

  bindInsightsEvents() {
    this.panels.insights.addEventListener('click', async (e) => {
      const barBtn = e.target.closest('[data-chart-idx]');
      if (barBtn) {
        this.selectedChartIndex = Number(barBtn.dataset.chartIdx);
        this.renderInsights({ preserveChartScroll: true });
        return;
      }

      const alterToggle = e.target.closest('[data-toggle-altered]');
      if (alterToggle) {
        const startDate = alterToggle.dataset.toggleAltered;
        await store.toggleCycleAltered(startDate);
        store.notifyToast('Predicciones recalculadas al instante', 'neutral');
      }
    });

    this.panels.insights.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('[data-chart-idx]')) {
        e.preventDefault();
        const barBtn = e.target.closest('[data-chart-idx]');
        this.selectedChartIndex = Number(barBtn.dataset.chartIdx);
        this.renderInsights({ preserveChartScroll: true });
      }
    });
  }

  updateChartReadout() {
    const cycles = store.predictions.completedCycles;
    const readout = this.panels.insights.querySelector('#chartSelectedReadout');
    if (!readout || !cycles.length) return;
    const idx =
      this.selectedChartIndex !== null && cycles[this.selectedChartIndex]
        ? this.selectedChartIndex
        : cycles.length - 1;
    const c = cycles[idx];
    const periodNote = c.isSingleDayStart ? 'Día 1 marcado' : `${c.periodDuration}d periodo`;

    readout.innerHTML = `
      <span class="tabular"><strong>${formatSpanishRange(c.startDate, c.endDate)}</strong> · ${c.cycleLength} días (${periodNote})</span>
      <span style="color:${c.isAltered ? 'var(--raw-amber-300)' : 'var(--raw-coral-300)'};font-weight:600;">
        ${c.isAltered ? 'Alterado' : 'Válido'}
      </span>
    `;
  }

  renderInsights({ preserveChartScroll = false } = {}) {
    const prevScroller = this.panels.insights.querySelector('#insightsChartScroll');
    const prevScrollLeft = preserveChartScroll && prevScroller ? prevScroller.scrollLeft : null;

    const pred = store.predictions;
    const { stats, completedCycles, lastEpisode, current, backtest, symptomPatterns, contraceptiveMeta } = pred;

    const chartHtml = this.buildCycleChartSvg(completedCycles, stats.avgCycleLength, contraceptiveMeta);

    const historyItems = [];
    if (lastEpisode) {
      const ongoingOverride = store.cycleOverridesMap[lastEpisode.startDate];
      const ongoingAltered = Boolean(current.currentCycleIsAltered);
      const ongoingPeriodText =
        lastEpisode.durationDays === 1
          ? 'Día 1 registrado · En curso'
          : `${lastEpisode.durationDays}d de periodo registrado · En curso`;
      historyItems.push(`
        <article class="cycle-row-card${ongoingAltered ? ' is-altered' : ''}">
          <div class="cycle-row-top">
            <div>
              <div class="cycle-row-dates tabular">${formatSpanishShortDate(lastEpisode.startDate)} – Actual</div>
              <div class="cycle-row-meta tabular">${ongoingPeriodText}</div>
            </div>
            <div class="cycle-row-length tabular">Día ${current.currentCycleDay}</div>
          </div>
          <div class="cycle-bar-track" aria-hidden="true">
            <div class="cycle-bar-bleed" style="width:${clamp((Math.max(lastEpisode.durationDays, stats.avgPeriodDuration) / stats.avgCycleLength) * 100, 8, 100)}%;"></div>
          </div>
          <div class="cycle-row-bottom">
            ${
              ongoingAltered
                ? `<span class="cycle-reason-badge">${iconSvg('alert', 13)}<span>${escapeHTML(
                    ongoingOverride?.alteration_reason ||
                      (current.currentCycleHasWithdrawal
                        ? 'Sangrado por pastilla / retirada en ciclo actual'
                        : 'Pastilla de emergencia en ciclo actual')
                  )}</span></span>`
                : `<span class="cycle-row-meta tabular">Ciclo activo · Pronóstico EWMA ${stats.avgCycleLength} días</span>`
            }
            <button type="button" class="cycle-alter-toggle" data-toggle-altered="${lastEpisode.startDate}"
              aria-pressed="${Boolean(ongoingOverride?.is_altered)}">
              ${ongoingOverride?.is_altered ? 'Alterado ✓' : 'Marcar alterado'}
            </button>
          </div>
        </article>
      `);
    }

    const reversedCompleted = [...completedCycles].reverse();
    for (const c of reversedCompleted) {
      const bleedPct = clamp((c.periodDuration / Math.max(c.cycleLength, 1)) * 100, 8, 100);
      const periodMeta = c.isSingleDayStart
        ? 'Solo Día 1 marcado'
        : `${c.periodDuration} días de periodo`;
      historyItems.push(`
        <article class="cycle-row-card${c.isAltered ? ' is-altered' : ''}">
          <div class="cycle-row-top">
            <div>
              <div class="cycle-row-dates tabular">${formatSpanishRange(c.startDate, c.endDate)}</div>
              <div class="cycle-row-meta tabular">${periodMeta} · Inicio ${formatSpanishDayHeader(c.startDate)}</div>
            </div>
            <div class="cycle-row-length tabular">${c.cycleLength} días</div>
          </div>
          <div class="cycle-bar-track" aria-hidden="true">
            <div class="cycle-bar-bleed" style="width:${bleedPct.toFixed(1)}%;"></div>
          </div>
          <div class="cycle-row-bottom">
            ${
              c.isAltered
                ? `<span class="cycle-reason-badge">${iconSvg('alert', 13)}<span>${escapeHTML(c.alterationReason)}</span></span>`
                : `<span class="cycle-row-meta">Incluido en predicciones</span>`
            }
            <button type="button" class="cycle-alter-toggle" data-toggle-altered="${c.startDate}"
              aria-pressed="${c.isManualAltered}">
              ${c.isManualAltered ? 'Alterado ✓' : 'Marcar alterado'}
            </button>
          </div>
        </article>
      `);
    }

    const pillKpiValue = stats.totalPillEventsCount;
    const pillKpiSub =
      stats.loggedEmergencyPillCount > 0 || stats.withdrawalEpisodesCount > 0
        ? `${stats.alteredCyclesCount} ciclos excluidos`
        : `${stats.pillOverridesCount} sangrados · ${stats.alteredCyclesCount} excluidos`;

    // Technical forecast bands moved cleanly here from Hoy so Hoy stays minimal
    const forecastBandsCardHtml = current.predictedStart
      ? `<section class="insight-feature-card" aria-label="Ventanas de pronóstico del próximo periodo">
           <div class="insight-feature-head">
             <h2 class="insight-feature-title">${iconSvg('calendar', 17)}<span>Pronóstico próximo periodo</span></h2>
             <span class="insight-feature-pill tabular">Central: ${formatSpanishShortDate(current.predictedStart)}</span>
           </div>
           <div class="forecast-bands-grid">
             <div class="forecast-band-box">
               <span class="forecast-band-label">Tendencia reciente</span>
               <span class="forecast-band-dates is-coral tabular">${formatSpanishRange(current.recentWindowStart, current.recentWindowEnd)}</span>
               <span class="forecast-band-sub tabular">Margen ±${stats.recentMarginDays} días</span>
             </div>
             <div class="forecast-band-box">
               <span class="forecast-band-label">Rango P10–P90</span>
               <span class="forecast-band-dates tabular">${formatSpanishRange(current.extendedRangeStart, current.extendedRangeEnd)}</span>
               <span class="forecast-band-sub tabular">${stats.p10CycleDays}–${stats.p90CycleDays} días (asimétrico)</span>
             </div>
           </div>
         </section>`
      : '';

    const accuracyCardHtml = `
      <section class="insight-feature-card" aria-label="Precisión real del motor">
        <div class="insight-feature-head">
          <h2 class="insight-feature-title">${iconSvg('target', 17)}<span>Precisión real del motor</span></h2>
          <span class="insight-feature-pill tabular">${
            backtest.hasEnoughData ? `EWMA · ${backtest.evaluatedCount} pruebas` : 'EWMA α=0.38'
          }</span>
        </div>
        ${
          backtest.hasEnoughData
            ? `<div class="accuracy-metrics-grid">
                 <div class="accuracy-metric-box">
                   <span class="accuracy-metric-val tabular">±${backtest.maeLast6} d</span>
                   <span class="accuracy-metric-label">Error medio (últimos 6)</span>
                   <span class="accuracy-metric-sub tabular">Global: ±${backtest.maeOverall} d</span>
                 </div>
                 <div class="accuracy-metric-box">
                   <span class="accuracy-metric-val is-accent tabular">${backtest.within3DaysPct}%</span>
                   <span class="accuracy-metric-label">Aciertos ±3 días</span>
                   <span class="accuracy-metric-sub tabular">Últ. 6: ${backtest.within3DaysLast6Pct}%</span>
                 </div>
                 <div class="accuracy-metric-box">
                   <span class="accuracy-metric-val is-accent tabular">${backtest.rangeCoveragePct}%</span>
                   <span class="accuracy-metric-label">Cobertura del rango</span>
                   <span class="accuracy-metric-sub tabular">Banda P10–P90</span>
                 </div>
               </div>`
            : `<p class="today-empty">Se activará automáticamente al completar 4 ciclos válidos para evaluar el margen real paso a paso sin sesgo.</p>`
        }
      </section>
    `;

    const patternsCardHtml = `
      <section class="insight-feature-card" aria-label="Patrones personales de síntomas">
        <div class="insight-feature-head">
          <h2 class="insight-feature-title">${iconSvg('sparkles', 17)}<span>Patrones personales</span></h2>
          <span class="insight-feature-pill">Previo al Día 1</span>
        </div>
        ${
          symptomPatterns.length > 0
            ? `<div class="patterns-list">
                 ${symptomPatterns
                   .map(
                     (p) => `
                   <div class="pattern-row">
                     <span class="pattern-row-text">${escapeHTML(p.summary)}</span>
                     <span class="pattern-row-badge tabular">${p.cyclesCount} ciclos</span>
                   </div>`
                   )
                   .join('')}
               </div>`
            : `<p class="today-empty">Registra síntomas o estado de ánimo en los días previos a tu periodo. Al repetirse en 2 o más ciclos, Cylo mostrará aquí tus señales frecuentes antes del Día 1.</p>`
        }
      </section>
    `;

    this.panels.insights.innerHTML = `
      <header class="page-section-head">
        <h1 class="screen-title">Análisis</h1>
        <span class="section-subhead-hint tabular">${stats.validCyclesCount} ciclos válidos</span>
      </header>

      <div class="insights-container">
        <section class="chart-card" aria-label="Gráfica de duración de ciclos">
          <div class="chart-header">
            <h2 class="chart-title">Duración de ciclos</h2>
            <div class="chart-legend-mini">
              <span class="legend-item"><span class="legend-swatch is-period"></span>Normal</span>
              <span class="legend-item"><span class="legend-swatch is-pill"></span>Alterado</span>
            </div>
          </div>
          <div class="chart-selected-readout" id="chartSelectedReadout" aria-live="polite"></div>
          <div class="chart-scroll" id="insightsChartScroll">
            ${chartHtml}
          </div>
        </section>

        ${forecastBandsCardHtml}

        <section class="kpi-grid" aria-label="Indicadores clave del ciclo">
          <div class="kpi-card">
            <span class="kpi-label">Pronóstico central</span>
            <span class="kpi-value tone-period tabular">${stats.avgCycleLength} días</span>
            <span class="kpi-sub tabular">${store.profile.auto_calculate ? `EWMA (${stats.ewmaRaw}d)` : 'Valor manual'}</span>
          </div>

          <div class="kpi-card">
            <span class="kpi-label">Duración periodo</span>
            <span class="kpi-value tabular">${stats.avgPeriodDuration} días</span>
            <span class="kpi-sub">Protegido (excluye 1d)</span>
          </div>

          <div class="kpi-card">
            <span class="kpi-label">Doble banda</span>
            <span class="kpi-value tabular">±${stats.recentMarginDays} días</span>
            <span class="kpi-sub tabular">P10–P90: ${stats.p10CycleDays}–${stats.p90CycleDays}d</span>
          </div>

          <div class="kpi-card">
            <span class="kpi-label">Eventos alterados</span>
            <span class="kpi-value tone-amber tabular">${pillKpiValue}</span>
            <span class="kpi-sub">${pillKpiSub}</span>
          </div>
        </section>

        ${accuracyCardHtml}

        ${patternsCardHtml}

        <h2 class="section-subhead">
          <span>Historial de ciclos</span>
          <span class="section-subhead-hint">Toca para excluir o incluir</span>
        </h2>

        <section class="cycle-history-list" aria-label="Historial de ciclos">
          ${historyItems.join('') || '<p class="today-empty">Aún no hay ciclos suficientes para mostrar historial.</p>'}
        </section>

        <p class="medical-footnote">
          Los ciclos alterados por pastilla, sangrado de retirada o fuera de 21–60 días se excluyen automáticamente del cálculo basal. El seguimiento del calendario es informativo y no es un método anticonceptivo.
        </p>
      </div>
    `;

    this.updateChartReadout();

    requestAnimationFrame(() => {
      const scroller = this.panels.insights.querySelector('#insightsChartScroll');
      if (!scroller) return;
      scroller.scrollLeft = prevScrollLeft !== null ? prevScrollLeft : scroller.scrollWidth;
    });
  }

  buildCycleChartSvg(cycles, avgCycleLength, contraceptiveMeta = null) {
    if (!cycles.length) {
      return '<p class="today-empty">Registra al menos 2 periodos para ver la gráfica de duración.</p>';
    }

    const activeIdx =
      this.selectedChartIndex !== null && cycles[this.selectedChartIndex]
        ? this.selectedChartIndex
        : cycles.length - 1;

    const milestoneDate = contraceptiveMeta?.startDate || null;
    const hasMilestone = Boolean(milestoneDate);
    let milestoneSplitIdx = -1;
    if (hasMilestone) {
      const foundIdx = cycles.findIndex((c) => c.startDate >= milestoneDate);
      milestoneSplitIdx = foundIdx === -1 ? cycles.length : foundIdx;
    }

    const barPitch = 36;
    const barWidth = 20;
    const milestoneExtraGap = hasMilestone ? 16 : 0;
    const padLeft = hasMilestone && milestoneSplitIdx === 0 ? 32 : 18;
    const padRight = hasMilestone && milestoneSplitIdx === cycles.length ? 72 : 58;
    const padTop = hasMilestone ? 42 : 26;
    const padBottom = 32;
    const plotHeight = 132;
    const svgHeight = padTop + plotHeight + padBottom;
    const svgWidth = Math.max(
      330,
      padLeft + cycles.length * barPitch + milestoneExtraGap + padRight
    );

    const maxLen = Math.max(avgCycleLength + 8, ...cycles.map((c) => c.cycleLength), 45);
    const yFor = (val) => padTop + plotHeight - (val / maxLen) * plotHeight;
    const avgY = Math.round(yFor(avgCycleLength)) + 0.5;
    const baselineY = padTop + plotHeight + 0.5;

    const xForBar = (idx) =>
      padLeft + idx * barPitch + (hasMilestone && idx >= milestoneSplitIdx ? milestoneExtraGap : 0);

    const bars = cycles
      .map((c, idx) => {
        const x = xForBar(idx);
        const barH = Math.max(10, (c.cycleLength / maxLen) * plotHeight);
        const y = padTop + plotHeight - barH;
        const monthShort = SPANISH_MONTHS_SHORT[Number(c.startDate.slice(5, 7)) - 1];
        const yearShort = c.startDate.slice(2, 4);
        const isSelected = idx === activeIdx;

        const rectAttr = c.isAltered
          ? `fill="rgba(245, 158, 11, ${isSelected ? '0.34' : '0.20'})" stroke="#F59E0B" stroke-width="${isSelected ? '2' : '1.5'}" stroke-dasharray="4 3"`
          : `fill="url(#barCoralGrad)" opacity="${isSelected ? '1' : '0.82'}"${isSelected ? ' stroke="#FFFFFF" stroke-width="1.5"' : ''}`;

        const textColor = c.isAltered ? '#FCD34D' : '#FAFAFA';
        const monthColor = isSelected ? '#FAFAFA' : '#B4B4BC';

        return `
          <g class="chart-bar-btn" role="button" tabindex="0" data-chart-idx="${idx}"
             aria-pressed="${isSelected}"
             aria-label="Ciclo ${formatSpanishRange(c.startDate, c.endDate)}: ${c.cycleLength} días${c.isAltered ? ', alterado' : ''}">
            <rect x="${x - 8}" y="${padTop - 16}" width="${barWidth + 16}" height="${plotHeight + padBottom + 12}" fill="transparent" />
            <rect x="${x}" y="${y.toFixed(1)}" width="${barWidth}" height="${barH.toFixed(1)}" rx="6" ${rectAttr} />
            <text x="${x + barWidth / 2}" y="${(y - 6).toFixed(1)}" text-anchor="middle"
              fill="${textColor}" font-size="10.5" font-weight="700" font-variant-numeric="tabular-nums">${c.cycleLength}</text>
            <text x="${x + barWidth / 2}" y="${svgHeight - 15}" text-anchor="middle"
              fill="${monthColor}" font-size="10" font-weight="${isSelected ? '700' : '500'}">${monthShort}</text>
            ${
              idx === 0 || c.startDate.slice(0, 4) !== cycles[idx - 1].startDate.slice(0, 4)
                ? `<text x="${x + barWidth / 2}" y="${svgHeight - 3}" text-anchor="middle"
                     fill="#A1A1AA" font-size="9.5" font-weight="600">'${yearShort}</text>`
                : ''
            }
          </g>
        `;
      })
      .join('');

    let milestoneSvg = '';
    if (hasMilestone) {
      let rawLineX;
      if (milestoneSplitIdx === 0) {
        rawLineX = xForBar(0) - 10;
      } else if (milestoneSplitIdx >= cycles.length) {
        rawLineX = xForBar(cycles.length - 1) + barWidth + 12;
      } else {
        const leftBarRight = xForBar(milestoneSplitIdx - 1) + barWidth;
        const rightBarLeft = xForBar(milestoneSplitIdx);
        rawLineX = (leftBarRight + rightBarLeft) / 2;
      }
      const lineX = Math.round(rawLineX) + 0.5;
      const milestoneLabel = `${getMilestoneChartLabel(contraceptiveMeta.method)} (${formatSpanishShortDate(milestoneDate)})`;
      const pillWidth = Math.max(82, Math.round(milestoneLabel.length * 5.7) + 14);
      const pillCenterX = clamp(lineX, pillWidth / 2 + 4, svgWidth - pillWidth / 2 - 4);

      milestoneSvg = `
        <g class="chart-milestone-marker" aria-label="Hito de método anticonceptivo: ${escapeHTML(milestoneLabel)}">
          <line x1="${lineX}" y1="22" x2="${lineX}" y2="${baselineY}"
            stroke="#5EEAD4" stroke-width="1.35" stroke-dasharray="4 3" opacity="0.88" />
          <rect x="${(pillCenterX - pillWidth / 2).toFixed(1)}" y="4" width="${pillWidth}" height="17" rx="8.5"
            fill="rgba(13, 148, 136, 0.24)" stroke="rgba(94, 234, 212, 0.55)" stroke-width="1" />
          <text x="${pillCenterX.toFixed(1)}" y="15.5" text-anchor="middle"
            fill="#5EEAD4" font-size="9.5" font-weight="700" font-variant-numeric="tabular-nums">${escapeHTML(milestoneLabel)}</text>
        </g>
      `;
    }

    return `
      <svg width="${svgWidth}" height="${svgHeight}" viewBox="0 0 ${svgWidth} ${svgHeight}"
           shape-rendering="geometricPrecision" text-rendering="geometricPrecision"
           role="img" aria-label="Gráfica de barras con duración de cada ciclo">
        <defs>
          <linearGradient id="barCoralGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#FF7A9E"/>
            <stop offset="100%" stop-color="#FF2D6B"/>
          </linearGradient>
        </defs>

        <line x1="${padLeft - 6}" y1="${baselineY}" x2="${svgWidth - 8}" y2="${baselineY}"
          stroke="rgba(255,255,255,0.12)" stroke-width="1" />

        <line x1="${padLeft - 6}" y1="${avgY}" x2="${svgWidth - 8}" y2="${avgY}"
          stroke="rgba(255, 138, 168, 0.62)" stroke-width="1.2" stroke-dasharray="4 4" />
        <text x="${svgWidth - 8}" y="${(avgY - 5).toFixed(1)}" text-anchor="end"
          fill="#FF8AA8" font-size="10.5" font-weight="600">EWMA ${avgCycleLength}d</text>

        ${milestoneSvg}
        ${bars}
      </svg>
    `;
  }

  /* --------------------------------------------------------------------------
     TAB 4: PERFIL (PROFILE, COPPER IUD TIMELINE, CYCLE SETTINGS & BACKUPS)
     -------------------------------------------------------------------------- */

  bindProfileEvents() {
    this.panels.profile.addEventListener('submit', async (e) => {
      if (e.target.id === 'profileDetailsForm') {
        e.preventDefault();
        const subjectName = this.panels.profile.querySelector('#profName').value.trim() || 'Perfil principal';
        const ageRaw = this.panels.profile.querySelector('#profAge').value.trim();
        const weightRaw = this.panels.profile.querySelector('#profWeight').value.trim();
        const method = this.panels.profile.querySelector('#profMethod').value;
        const startDateRaw = this.panels.profile.querySelector('#profMethodStartDate').value.trim();
        const notes = this.panels.profile.querySelector('#profNotes').value.trim();

        await store.saveProfile({
          subject_name: subjectName,
          age: ageRaw !== '' ? Number(ageRaw) : null,
          weight_kg: weightRaw !== '' ? Number(weightRaw) : null,
          contraceptive_method: method,
          contraceptive_start_date: startDateRaw || null,
          contraceptive_notes: notes,
        });
        this.showToast('Perfil actualizado correctamente', 'sync');
      }
    });

    this.panels.profile.addEventListener('change', async (e) => {
      const target = e.target;
      if (target.id === 'profMethod' || target.id === 'profMethodStartDate') {
        const methodEl = this.panels.profile.querySelector('#profMethod');
        const dateEl = this.panels.profile.querySelector('#profMethodStartDate');
        const previewHost = this.panels.profile.querySelector('#iudAdaptationPreviewHost');
        if (methodEl && dateEl && previewHost) {
          const meta = computeContraceptiveMeta({
            contraceptive_method: methodEl.value,
            contraceptive_start_date: dateEl.value.trim() || null,
          });
          previewHost.innerHTML = meta.isInAdaptation
            ? `<div class="iud-info-card" role="status">
                 <div class="iud-info-head tabular">${iconSvg('shield', 16)}<span>${escapeHTML(meta.pillLabel)}</span></div>
                 <p class="iud-info-note">${escapeHTML(meta.noteText)}</p>
               </div>`
            : '';
        }
        return;
      }

      if (target.id === 'toggleAutoCalc') {
        await store.saveProfile({
          auto_calculate: target.checked,
          cycle_length_override: store.profile.cycle_length_override || store.predictions.stats.avgCycleLength,
          period_length_override: store.profile.period_length_override || store.predictions.stats.avgPeriodDuration,
        });
      } else if (target.id === 'toggleFertileWindow') {
        await store.saveProfile({ show_fertile_window: target.checked });
      } else if (target.id === 'toggleShowCycleDays') {
        await store.saveProfile({ show_cycle_days: target.checked });
      } else if (target.dataset.pushPref) {
        this.setPushPref(target.dataset.pushPref, target.checked);
      }
    });

    this.panels.profile.addEventListener('click', async (e) => {
      if (e.target.closest('#pushToggleBtn')) {
        await this.handlePushToggle();
        return;
      }

      if (e.target.closest('#pushTestBtn')) {
        await this.handlePushTest();
        return;
      }
      const stepBtn = e.target.closest('[data-step-field]');
      if (stepBtn) {
        const field = stepBtn.dataset.stepField;
        const delta = Number(stepBtn.dataset.stepDelta);
        if (field === 'luteal_phase_length') {
          const next = clamp((store.profile.luteal_phase_length || 14) + delta, 10, 16);
          await store.saveProfile({ luteal_phase_length: next });
        } else if (field === 'cycle_length_override') {
          const base = store.profile.cycle_length_override || store.predictions.stats.avgCycleLength;
          await store.saveProfile({ cycle_length_override: clamp(base + delta, 18, 60) });
        } else if (field === 'period_length_override') {
          const base = store.profile.period_length_override || store.predictions.stats.avgPeriodDuration;
          await store.saveProfile({ period_length_override: clamp(base + delta, 1, 15) });
        }
        return;
      }

      const demoPartnerBtn = e.target.closest('[data-switch-demo-partner]');
      if (demoPartnerBtn) {
        store.switchDemoPartner(demoPartnerBtn.dataset.switchDemoPartner);
        return;
      }

      if (e.target.closest('[data-action="open-quick-history"]')) {
        this.sheet.openQuickHistorySheet();
        return;
      }

      if (e.target.closest('[data-action="open-import-json"]')) {
        this.sheet.openImportJsonSheet();
        return;
      }

      if (e.target.closest('[data-action="export-json"]')) {
        this.downloadJsonBackup();
        return;
      }

      if (e.target.closest('[data-action="sign-out"]')) {
        await store.signOut();
        this.showToast('Sesión cerrada', 'neutral');
      }
    });
  }

  downloadJsonBackup() {
    const data = store.exportJsonBackup();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cylo-respaldo-${getTodayISO()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.showToast('Respaldo JSON descargado', 'sync');
  }

  /* --------------------------------------------------------------------------
     Web Push Settings Card (Single Authoritative Controller via store.push)
     -------------------------------------------------------------------------- */

  getPushStatusMeta() {
    const env = getPushEnvironment();
    const push = store.push;
    const deviceLabel = env.isIOS ? 'este iPhone' : 'este dispositivo';

    if (env.isIOS && !env.isStandalone) {
      return {
        status: 'home-screen',
        pill: 'Solo desde Pantalla de Inicio',
        button: 'Activar avisos en este iPhone',
        buttonDisabled: true,
        active: false,
        helper:
          'En iPhone, toca Compartir › Agregar a inicio y abre Cylo desde ese icono para activar avisos.',
      };
    }

    if (!env.supported) {
      return {
        status: 'unsupported',
        pill: 'No disponible',
        button: `Activar avisos en ${deviceLabel}`,
        buttonDisabled: true,
        active: false,
        helper:
          'Este navegador no admite avisos Web Push. En iPhone requiere iOS 16.4+ desde la Pantalla de Inicio.',
      };
    }

    if (!isVapidConfigured()) {
      return {
        status: 'unconfigured',
        pill: 'Falta configurar clave VAPID',
        button: `Activar avisos en ${deviceLabel}`,
        buttonDisabled: true,
        active: false,
        helper:
          'Pega tu clave pública VAPID en js/1-config.js y despliega la función cylo-push en Supabase para habilitar avisos reales.',
      };
    }

    if (store.mode !== 'supabase' || !store.session) {
      return {
        status: 'demo',
        pill: 'Requiere sesión en Supabase',
        button: `Activar avisos en ${deviceLabel}`,
        buttonDisabled: true,
        active: false,
        helper:
          'Inicia sesión con tu cuenta privada de pareja para vincular los avisos de este dispositivo.',
      };
    }

    if (env.permission === 'denied') {
      return {
        status: 'blocked',
        pill: 'Bloqueados',
        button: `Activar avisos en ${deviceLabel}`,
        buttonDisabled: true,
        active: false,
        helper: 'Los avisos están bloqueados. Permítelos en Ajustes › Notificaciones › Cylo.',
      };
    }

    if (push.busy) {
      return {
        status: 'pending',
        pill: 'Vinculando suscripción…',
        button: 'Procesando…',
        buttonDisabled: true,
        active: false,
        helper: 'Registrando de forma segura este dispositivo en tu espacio compartido…',
      };
    }

    if (env.permission === 'granted' && push.enabled && push.hasSubscription && push.synced) {
      return {
        status: 'active',
        pill: `Activos en ${deviceLabel}`,
        button: 'Desactivar en este dispositivo',
        buttonDisabled: false,
        active: true,
        helper: 'Elige qué avisos quieres recibir. Puedes cambiarlo cuando quieras.',
      };
    }

    if (push.enabled || push.lastError) {
      return {
        status: 'pending',
        pill: 'Pendiente de suscripción',
        button: `Vincular avisos en ${deviceLabel}`,
        buttonDisabled: false,
        active: false,
        helper:
          push.lastError ||
          'Toca arriba para completar la suscripción Web Push de este dispositivo con Supabase.',
      };
    }

    return {
      status: 'off',
      pill: 'Desactivados',
      button: `Activar avisos en ${deviceLabel}`,
      buttonDisabled: false,
      active: false,
      helper: env.isIOS
        ? 'Funciona al abrir Cylo desde el icono de la Pantalla de Inicio.'
        : 'Recibe avisos discretos del ciclo y de la actividad de tu pareja.',
    };
  }

  renderPushCardHtml() {
    const meta = this.getPushStatusMeta();
    const push = store.push;
    const prefsDisabled = !meta.active;
    const prefRows = PUSH_PREF_DEFS.map((def) => {
      const checked = Boolean(push.prefs[def.id]);
      return `
        <div class="settings-row push-pref-row${prefsDisabled ? ' is-disabled' : ''}">
          <div class="settings-row-info">
            <div class="settings-row-label">${escapeHTML(def.label)}</div>
            <div class="settings-row-desc">${escapeHTML(def.desc)}</div>
          </div>
          <label class="ios-switch">
            <input type="checkbox" data-push-pref="${def.id}" ${checked ? 'checked' : ''}
              ${prefsDisabled ? 'disabled' : ''} aria-label="${escapeHTML(def.label)}" />
            <span class="ios-switch-track"><span class="ios-switch-thumb"></span></span>
          </label>
        </div>
      `;
    }).join('');

    const testDisabled = !meta.active || push.testing;
    const testLabel = push.testing ? 'Enviando aviso…' : 'Enviar aviso de prueba';

    return `
      <section id="pushSettingsCard" class="surface-group push-card" data-push-status="${meta.status}"
        aria-label="Avisos y notificaciones">
        <div class="push-card-head">
          <div class="push-card-status">
            <span class="push-bell" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M6 16.5V11a6 6 0 1 1 12 0v5.5l1.5 2H4.5l1.5-2Z" />
                <path d="M10 20.5a2.2 2.2 0 0 0 4 0" />
              </svg>
            </span>
            <div class="push-card-copy">
              <div class="settings-row-label">Avisos en este dispositivo</div>
              <span id="pushStatusPill" class="push-status-pill" data-status="${meta.status}">
                <span class="push-status-dot" aria-hidden="true"></span>${escapeHTML(meta.pill)}
              </span>
            </div>
          </div>
          <button type="button" id="pushToggleBtn"
            class="btn ${meta.active ? 'btn-secondary' : 'btn-primary'} btn-full push-toggle-btn"
            aria-pressed="${meta.active}" ${meta.buttonDisabled ? 'disabled' : ''}>
            ${escapeHTML(meta.button)}
          </button>
          <p id="pushHelperText" class="push-helper">${escapeHTML(meta.helper)}</p>
        </div>
        <div class="push-prefs" role="group" aria-label="Tipos de aviso">
          ${prefRows}
        </div>
        <div class="push-test-row" ${meta.active ? '' : 'hidden'}>
          <button type="button" id="pushTestBtn" class="push-test-btn" ${testDisabled ? 'disabled' : ''}>
            ${escapeHTML(testLabel)}
          </button>
        </div>
      </section>
    `;
  }

  refreshPushCard() {
    const card = this.panels.profile.querySelector('#pushSettingsCard');
    if (card) card.outerHTML = this.renderPushCardHtml();
  }

  async setPushPref(prefId, value) {
    if (!(prefId in store.push.prefs)) return;
    await store.updatePushPreference(prefId, Boolean(value));
    window.dispatchEvent(
      new CustomEvent('cylo:push-pref', { detail: { pref: prefId, value: Boolean(value) } })
    );
  }

  async handlePushToggle() {
    if (navigator.vibrate) navigator.vibrate(8);
    const meta = this.getPushStatusMeta();

    if (meta.active) {
      await store.disablePushNotifications();
      window.dispatchEvent(new CustomEvent('cylo:push-toggle', { detail: { enabled: false } }));
      this.refreshPushCard();
      this.showToast('Avisos desactivados en este dispositivo', 'neutral');
      return;
    }

    if (meta.buttonDisabled) return;

    const result = await store.enablePushNotifications();
    if (result.ok) {
      window.dispatchEvent(
        new CustomEvent('cylo:push-toggle', {
          detail: {
            enabled: true,
            endpoint: result.endpoint,
            prefs: { ...store.push.prefs },
          },
        })
      );
      this.showToast('Avisos activados en este dispositivo', 'sync');
    } else if (result.message) {
      this.showToast(
        result.message,
        result.reason === 'blocked' || result.reason === 'dismissed' ? 'neutral' : 'amber'
      );
    }
    this.refreshPushCard();
  }

  async handlePushTest() {
    if (!this.getPushStatusMeta().active || store.push.testing) return;
    window.dispatchEvent(new CustomEvent('cylo:push-test'));
    const res = await store.sendTestPushNotification();
    this.refreshPushCard();
    this.showToast(res.message, res.ok ? 'sync' : 'amber');
  }

  renderProfile() {
    const p = store.profile;
    const { stats, contraceptiveMeta } = store.predictions;
    const syncMeta = this.getSyncBadgeMeta();
    const manualCycle = p.cycle_length_override || stats.avgCycleLength;
    const manualPeriod = p.period_length_override || stats.avgPeriodDuration;

    this.panels.profile.innerHTML = `
      <header class="page-section-head">
        <h1 class="screen-title">Perfil</h1>
        ${this.renderSyncBadgeHtml(syncMeta)}
      </header>

      <div class="profile-container">
        <p class="settings-group-title">Perfil de seguimiento</p>
        <form id="profileDetailsForm" class="surface-card" style="display:flex;flex-direction:column;gap:12px;">
          <div class="field-group">
            <label class="field-label" for="profName">Nombre o alias</label>
            <input id="profName" class="field-input" type="text" autocomplete="off"
              value="${escapeHTML(p.subject_name || '')}" placeholder="Ej. Mi perfil…" />
          </div>

          <div class="profile-form-grid">
            <div class="field-group">
              <label class="field-label" for="profAge">Edad</label>
              <input id="profAge" class="field-input tabular" type="number" min="12" max="99"
                inputmode="numeric" autocomplete="off" placeholder="Ej. 26…"
                value="${p.age ?? ''}" />
            </div>
            <div class="field-group">
              <label class="field-label" for="profWeight">Peso (kg)</label>
              <input id="profWeight" class="field-input tabular" type="number" step="0.1" min="25" max="250"
                inputmode="decimal" autocomplete="off" placeholder="Ej. 58.0…"
                value="${p.weight_kg ?? ''}" />
            </div>
          </div>

          <div class="field-group">
            <label class="field-label" for="profMethod">Método anticonceptivo actual</label>
            <select id="profMethod" class="field-select">
              ${CONTRACEPTIVE_OPTIONS.map(
                (opt) => `<option value="${opt.id}" ${p.contraceptive_method === opt.id ? 'selected' : ''}>${opt.label}</option>`
              ).join('')}
            </select>
          </div>

          <div class="field-group">
            <label class="field-label" for="profMethodStartDate">Fecha de inicio del método</label>
            <input id="profMethodStartDate" class="field-input tabular" type="date"
              value="${escapeHTML(p.contraceptive_start_date || '')}" />
          </div>

          <div id="iudAdaptationPreviewHost">
            ${
              contraceptiveMeta.isInAdaptation
                ? `<div class="iud-info-card" role="status">
                     <div class="iud-info-head tabular">${iconSvg('shield', 16)}<span>${escapeHTML(contraceptiveMeta.pillLabel)}</span></div>
                     <p class="iud-info-note">${escapeHTML(contraceptiveMeta.noteText)}</p>
                   </div>`
                : ''
            }
          </div>

          <div class="field-group">
            <label class="field-label" for="profNotes">Notas médicas o de método</label>
            <textarea id="profNotes" class="field-textarea" autocomplete="off"
              placeholder="Notas opcionales sobre método o recordatorios…">${escapeHTML(p.contraceptive_notes || '')}</textarea>
          </div>

          <button type="submit" class="btn btn-primary btn-full">Guardar perfil</button>
        </form>

        <p class="settings-group-title">Ajustes del ciclo</p>
        <section class="surface-group" aria-label="Ajustes del ciclo">
          <div class="settings-row">
            <div class="settings-row-info">
              <div class="settings-row-label">Cálculo automático</div>
              <div class="settings-row-desc">Pronóstico EWMA (α=0.38) y bandas P10–P90</div>
            </div>
            <label class="ios-switch">
              <input type="checkbox" id="toggleAutoCalc" ${p.auto_calculate ? 'checked' : ''} aria-label="Cálculo automático del ciclo" />
              <span class="ios-switch-track"><span class="ios-switch-thumb"></span></span>
            </label>
          </div>

          ${
            !p.auto_calculate
              ? `<div class="settings-row">
                   <div class="settings-row-info">
                     <div class="settings-row-label">Duración del ciclo</div>
                     <div class="settings-row-desc">Valor manual (18–60 días)</div>
                   </div>
                   <div class="stepper">
                     <button type="button" class="stepper-btn" data-step-field="cycle_length_override" data-step-delta="-1" aria-label="Disminuir duración del ciclo">−</button>
                     <span class="stepper-val tabular">${manualCycle} d</span>
                     <button type="button" class="stepper-btn" data-step-field="cycle_length_override" data-step-delta="1" aria-label="Aumentar duración del ciclo">+</button>
                   </div>
                 </div>
                 <div class="settings-row">
                   <div class="settings-row-info">
                     <div class="settings-row-label">Duración del periodo</div>
                     <div class="settings-row-desc">Valor manual (1–15 días)</div>
                   </div>
                   <div class="stepper">
                     <button type="button" class="stepper-btn" data-step-field="period_length_override" data-step-delta="-1" aria-label="Disminuir duración del periodo">−</button>
                     <span class="stepper-val tabular">${manualPeriod} d</span>
                     <button type="button" class="stepper-btn" data-step-field="period_length_override" data-step-delta="1" aria-label="Aumentar duración del periodo">+</button>
                   </div>
                 </div>`
              : ''
          }

          <div class="settings-row">
            <div class="settings-row-info">
              <div class="settings-row-label">Duración de fase lútea</div>
              <div class="settings-row-desc">Ajusta la fecha estimada de ovulación (10–16 días)</div>
            </div>
            <div class="stepper">
              <button type="button" class="stepper-btn" data-step-field="luteal_phase_length" data-step-delta="-1" aria-label="Disminuir fase lútea">−</button>
              <span class="stepper-val tabular">${p.luteal_phase_length || 14} d</span>
              <button type="button" class="stepper-btn" data-step-field="luteal_phase_length" data-step-delta="1" aria-label="Aumentar fase lútea">+</button>
            </div>
          </div>

          <div class="settings-row">
            <div class="settings-row-info">
              <div class="settings-row-label">Mostrar ventana fértil</div>
              <div class="settings-row-desc">Resalta días fértiles y ovulación en turquesa</div>
            </div>
            <label class="ios-switch">
              <input type="checkbox" id="toggleFertileWindow" ${p.show_fertile_window ? 'checked' : ''} aria-label="Mostrar ventana fértil" />
              <span class="ios-switch-track"><span class="ios-switch-thumb"></span></span>
            </label>
          </div>

          <div class="settings-row">
            <div class="settings-row-info">
              <div class="settings-row-label">Mostrar días del ciclo</div>
              <div class="settings-row-desc">Muestra el número de día del ciclo sobre el calendario</div>
            </div>
            <label class="ios-switch">
              <input type="checkbox" id="toggleShowCycleDays" ${p.show_cycle_days ? 'checked' : ''} aria-label="Mostrar días del ciclo" />
              <span class="ios-switch-track"><span class="ios-switch-thumb"></span></span>
            </label>
          </div>
        </section>

        <p class="settings-group-title">Avisos y notificaciones</p>
        ${this.renderPushCardHtml()}

        <p class="settings-group-title">Espacio compartido</p>
        <section class="surface-card" style="display:flex;flex-direction:column;gap:12px;" aria-label="Espacio compartido de pareja">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <div>
              <div class="settings-row-label">${escapeHTML(store.space?.name || 'Espacio Cylo')}</div>
              <div class="settings-row-desc">${
                store.mode === 'demo'
                  ? 'Modo vista previa local (sin conexión a Supabase)'
                  : store.realtimeConnected
                    ? 'Sincronización en tiempo real activa'
                    : 'Conectado a Supabase'
              }</div>
            </div>
            ${iconSvg('shield', 20)}
          </div>

          <div class="partner-chips">
            ${store.members
              .map((m) => {
                const isMe = m.user_id === store.currentMember?.user_id;
                if (store.mode === 'demo') {
                  return `<button type="button" class="partner-pill${isMe ? ' is-me' : ''}" data-switch-demo-partner="${escapeHTML(m.display_name)}">
                    <span>${escapeHTML(m.display_name)}${isMe ? ' (activo)' : ''}</span>
                  </button>`;
                }
                return `<span class="partner-pill${isMe ? ' is-me' : ''}">${escapeHTML(m.display_name)}${isMe ? ' (tú)' : ''}</span>`;
              })
              .join('')}
          </div>
          ${
            store.mode === 'demo'
              ? '<div class="settings-row-desc">Toca un nombre arriba para simular qué pareja realiza los registros en modo local.</div>'
              : ''
          }

          <div>
            <div class="settings-row-desc" style="margin-bottom:4px;">Identificador de espacio (cycle_space_id)</div>
            <code class="space-id-code">${escapeHTML(store.space?.id || '—')}</code>
          </div>
        </section>

        <p class="settings-group-title">Datos y respaldo</p>
        <section class="surface-group" aria-label="Herramientas de datos y respaldo">
          <button type="button" class="action-list-btn" data-action="open-quick-history">
            <span class="action-list-left">
              <span class="action-list-icon">${iconSvg('edit', 18)}</span>
              <span>
                <span class="settings-row-label" style="display:block;">Carga rápida de historial</span>
                <span class="settings-row-desc" style="display:block;">Agrega varios rangos de periodo a la vez</span>
              </span>
            </span>
            ${iconSvg('chevron-right', 18)}
          </button>

          <button type="button" class="action-list-btn" data-action="open-import-json">
            <span class="action-list-left">
              <span class="action-list-icon">${iconSvg('upload', 18)}</span>
              <span>
                <span class="settings-row-label" style="display:block;">Importar JSON</span>
                <span class="settings-row-desc" style="display:block;">Cargar respaldo o historial inicial 2025–2026</span>
              </span>
            </span>
            ${iconSvg('chevron-right', 18)}
          </button>

          <button type="button" class="action-list-btn" data-action="export-json">
            <span class="action-list-left">
              <span class="action-list-icon">${iconSvg('download', 18)}</span>
              <span>
                <span class="settings-row-label" style="display:block;">Exportar respaldo JSON</span>
                <span class="settings-row-desc" style="display:block;">Descarga una copia completa de tus datos</span>
              </span>
            </span>
            ${iconSvg('chevron-right', 18)}
          </button>
        </section>

        <p class="medical-footnote">
          El seguimiento del ciclo en Cylo es informativo y no constituye un método anticonceptivo.
        </p>

        <button type="button" class="btn btn-danger-soft btn-full" data-action="sign-out">
          ${iconSvg('logout', 18)}
          <span>Cerrar sesión</span>
        </button>
      </div>
    `;
  }
}

const app = new CyloApp();
app.start();
