/* ============================================================================
   Cylo Application Bootstrap, Router, Today View, Analytics Charts & Profile
   v2.0: 1-Tap "Me llego hoy (Dia 1)", Double-Band EWMA & P10-P90 Ranges,
   Copper IUD Timeline & SVG Milestone, Live Walk-Forward Accuracy & Patterns
   ============================================================================ */

import {
  STORAGE_KEYS,
  FLOW_OPTIONS,
  INTIMACY_LABELS,
  SYMPTOM_OPTIONS,
  MOOD_OPTIONS,
  HEALTH_TAG_OPTIONS,
  CONTRACEPTIVE_OPTIONS,
  SPANISH_WEEKDAYS_SHORT,
  SPANISH_MONTHS_SHORT,
  getEffectiveSupabaseConfig,
  isSupabaseConfigured,
  getTodayISO,
  addDaysISO,
  getWeekdayUTC,
  formatSpanishLongDate,
  formatSpanishShortDate,
  formatSpanishRange,
  formatSpanishDayHeader,
  clamp,
  escapeHTML,
  iconSvg,
} from './1-config.js';
import { store } from './2-store-sync.js';
import { computeContraceptiveMeta } from './3-prediction.js';
import { CalendarController } from './4-calendar.js';
import { SheetController } from './5-ui-sheets.js';

const FLOW_LABEL_MAP = Object.fromEntries(FLOW_OPTIONS.map((o) => [o.id, o.label]));
const SYMPTOM_LABEL_MAP = Object.fromEntries(SYMPTOM_OPTIONS.map((o) => [o.id, o.label]));
const MOOD_LABEL_MAP = Object.fromEntries(MOOD_OPTIONS.map((o) => [o.id, o.label]));
const HEALTH_LABEL_MAP = Object.fromEntries(HEALTH_TAG_OPTIONS.map((o) => [o.id, o.label]));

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

class CyloApp {
  constructor() {
    this.activeTab = 'today'; // 'today' | 'calendar' | 'insights' | 'profile'
    this.selectedChartIndex = null;
    this.toastTimer = null;

    this.authOverlayEl = document.getElementById('authOverlay');
    this.appShellEl = document.getElementById('appShell');
    this.toastRegionEl = document.getElementById('toastRegion');
    this.toastPillEl = document.getElementById('toastPill');

    this.panels = {
      today: document.getElementById('viewToday'),
      calendar: document.getElementById('viewCalendar'),
      insights: document.getElementById('viewInsights'),
      profile: document.getElementById('viewProfile'),
    };

    this.sheet = new SheetController(document.getElementById('sheetRoot'));
    this.calendar = new CalendarController(this.panels.calendar, {
      onSelectDay: (dateIso) => this.sheet.openDaySheet(dateIso),
    });

    this.bindGlobalControls();
    this.bindAuthEvents();
    this.bindTodayEvents();
    this.bindInsightsEvents();
    this.bindProfileEvents();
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
    document.getElementById('tabDock').addEventListener('click', (e) => {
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

  switchTab(tabName, options = {}) {
    if (!this.panels[tabName]) return;
    this.activeTab = tabName;

    document.querySelectorAll('#tabDock [data-tab]').forEach((btn) => {
      btn.setAttribute('aria-selected', String(btn.dataset.tab === tabName));
    });

    Object.entries(this.panels).forEach(([key, panel]) => {
      const active = key === tabName;
      panel.classList.toggle('is-active', active);
      panel.hidden = !active;
    });

    if (tabName === 'calendar') {
      if (options.editPeriod) {
        this.calendar.setEditMode(true);
      } else {
        this.calendar.render();
      }
      if (options.jumpToday) {
        requestAnimationFrame(() => this.calendar.scrollToToday(false));
      } else {
        this.calendar.flushPendingScroll();
      }
    } else if (tabName === 'today') {
      this.renderToday();
      window.scrollTo({ top: 0, behavior: 'auto' });
    } else if (tabName === 'insights') {
      this.renderInsights();
      window.scrollTo({ top: 0, behavior: 'auto' });
    } else if (tabName === 'profile') {
      this.renderProfile();
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }

  onStateChange() {
    const isAuthenticated = store.mode === 'demo' || store.mode === 'supabase';
    this.authOverlayEl.hidden = isAuthenticated;
    this.appShellEl.hidden = !isAuthenticated;

    if (!isAuthenticated) {
      this.syncAuthFormDefaults();
      return;
    }

    document.body.dataset.phase = store.predictions.current.phaseKey || 'follicular';

    if (this.activeTab === 'today') this.renderToday();
    else if (this.activeTab === 'calendar') this.calendar.render();
    else if (this.activeTab === 'insights') this.renderInsights();
    else if (this.activeTab === 'profile') this.renderProfile();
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
        this.switchTab('today');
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
      this.switchTab('today');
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
     TAB 1: HOY (TODAY VIEW)
     -------------------------------------------------------------------------- */

  bindTodayEvents() {
    this.panels.today.addEventListener('click', async (e) => {
      if (e.target.closest('[data-action="open-calendar-today"]')) {
        this.switchTab('calendar', { jumpToday: true });
        return;
      }

      if (e.target.closest('[data-action="mark-period-today"]')) {
        if (navigator.vibrate) navigator.vibrate(12);
        await store.markPeriodDayOne(getTodayISO());
        this.showToast('Día 1 registrado · Periodo proyectado automáticamente', 'sync');
        return;
      }

      if (e.target.closest('[data-action="quick-edit-period"]')) {
        this.sheet.openPeriodQuickSheet({
          onOpenCalendarEdit: () =>
            this.switchTab('calendar', { editPeriod: true, jumpToday: true }),
        });
        return;
      }

      const quickSheet = e.target.closest('[data-quick-sheet]');
      if (quickSheet) {
        this.sheet.openDaySheet(getTodayISO(), quickSheet.dataset.quickSheet);
        return;
      }

      const stripDay = e.target.closest('[data-strip-date]');
      if (stripDay) {
        this.sheet.openDaySheet(stripDay.dataset.stripDate);
      }
    });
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

  renderToday() {
    const todayIso = getTodayISO();
    const pred = store.predictions;
    const { current, stats, dateMeta, contraceptiveMeta } = pred;
    const todayLog = store.dailyLogsMap[todayIso] || null;
    const syncMeta = this.getSyncBadgeMeta();

    // Build 7-day calendar week Sun (D) .. Sat (S) containing todayIso
    const todayWeekday = getWeekdayUTC(todayIso);
    const weekStartIso = addDaysISO(todayIso, -todayWeekday);
    const weekDaysHtml = Array.from({ length: 7 }, (_, idx) => {
      const iso = addDaysISO(weekStartIso, idx);
      const dayNum = Number(iso.slice(8, 10));
      const meta = dateMeta[iso];
      const log = store.dailyLogsMap[iso];
      const isToday = iso === todayIso;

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
      if (log?.intimacy_type) {
        markers.push(`<span class="marker-heart">${iconSvg('heart-filled', 9)}</span>`);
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
        <button type="button" class="week-day-btn${isToday ? ' is-today' : ''}" data-strip-date="${iso}"
          aria-label="${formatSpanishLongDate(iso)}${isToday ? ' (hoy)' : ''}">
          <span class="week-day-letter">${SPANISH_WEEKDAYS_SHORT[idx]}</span>
          <span class="${circleCls.join(' ')}">${dayNum}</span>
          <span class="day-markers" aria-hidden="true">${markers.join('')}</span>
        </button>
      `;
    }).join('');

    // Hero Ring calculation & strictly uncluttered 3-line interior
    const radius = 116;
    const circumference = 2 * Math.PI * radius;
    const progress = clamp(current.ringProgress || 0.14, 0.08, 1);
    const dashOffset = circumference * (1 - progress);
    const angleRad = progress * Math.PI * 2;
    const beadX = 134 + radius * Math.cos(angleRad);
    const beadY = 134 + radius * Math.sin(angleRad);

    let ringTone = current.phaseTone;
    if (
      current.delayStatus === 'outside_pattern' ||
      current.currentCycleHasEmergencyPill ||
      current.currentCycleHasWithdrawal
    ) {
      ringTone = 'amber';
    }

    const strokeGradId =
      ringTone === 'fertile'
        ? 'ringGradFertile'
        : ringTone === 'amber'
          ? 'ringGradAmber'
          : 'ringGradPeriod';
    const beadFill =
      ringTone === 'fertile' ? '#5EEAD4' : ringTone === 'amber' ? '#FCD34D' : '#FF8AA8';

    let heroEyebrow = '';
    let heroValue = '';
    let heroCompact = false;
    let heroDateLine = '';
    let heroPhaseLabel = pred.lastEpisode ? current.phaseLabel : 'Sin registros';
    let heroContextText = '';
    let heroSubRangeText = '';

    if (!pred.lastEpisode) {
      heroEyebrow = 'Ciclo';
      heroValue = 'Empieza hoy';
      heroCompact = true;
      heroDateLine = 'Marca tu Día 1 abajo';
      heroContextText = 'Registra el inicio de tu periodo para calibrar predicciones';
    } else if (current.isInActivePeriod) {
      heroEyebrow = 'Periodo';
      heroValue = `Día ${current.activePeriodDay}`;
      const periodEndIso =
        current.ongoingProjectedDates.length > 0
          ? current.ongoingProjectedDates[current.ongoingProjectedDates.length - 1]
          : pred.lastEpisode.endDate;
      heroDateLine =
        periodEndIso > pred.lastEpisode.startDate
          ? formatSpanishRange(pred.lastEpisode.startDate, periodEndIso)
          : formatSpanishShortDate(pred.lastEpisode.startDate);
      if (current.predictedStart) {
        const nextLabel = `Próximo aprox. ${formatSpanishShortDate(current.predictedStart)}`;
        heroContextText = current.activePeriodConfirmed
          ? nextLabel
          : `Estimado · ${nextLabel}`;
        heroSubRangeText = `Tendencia: ${formatSpanishRange(current.recentWindowStart, current.recentWindowEnd)} · P10–P90: ${formatSpanishRange(current.extendedRangeStart, current.extendedRangeEnd)}`;
      } else {
        heroContextText = `Duración habitual: ${stats.avgPeriodDuration} días`;
      }
    } else if (current.delayStatus === 'within_recent_trend') {
      heroEyebrow = 'Tendencia';
      heroValue = `+${current.delayDays} ${current.delayDays === 1 ? 'día' : 'días'}`;
      heroDateLine = `Central ${formatSpanishShortDate(current.predictedStart)}`;
      heroContextText = `Dentro de tendencia reciente (${formatSpanishRange(current.recentWindowStart, current.recentWindowEnd)})`;
      heroSubRangeText = `Rango extendido P10–P90 hasta ${formatSpanishShortDate(current.extendedRangeEnd)}`;
    } else if (current.delayStatus === 'within_extended_range') {
      heroEyebrow = 'Variación';
      heroValue = `+${current.delayDays} ${current.delayDays === 1 ? 'día' : 'días'}`;
      heroDateLine = `Central ${formatSpanishShortDate(current.predictedStart)}`;
      heroContextText = `Dentro de rango extendido P10–P90 (${formatSpanishRange(current.extendedRangeStart, current.extendedRangeEnd)})`;
    } else if (current.delayStatus === 'outside_pattern') {
      heroEyebrow = 'Retraso';
      heroValue = `+${current.delayDays} ${current.delayDays === 1 ? 'día' : 'días'}`;
      heroDateLine = `Previsto ${formatSpanishShortDate(current.predictedStart)}`;
      heroContextText = `Retraso fuera de patrón (> P90 · ${formatSpanishShortDate(current.extendedRangeEnd)})`;
    } else if (current.daysUntilNext === 0) {
      heroEyebrow = 'Próximo periodo';
      heroValue = 'Hoy';
      heroDateLine = `Aprox. ${formatSpanishShortDate(current.predictedStart)}`;
      heroContextText = `Tendencia reciente: ${formatSpanishRange(current.recentWindowStart, current.recentWindowEnd)}`;
      heroSubRangeText = `Rango P10–P90: ${formatSpanishRange(current.extendedRangeStart, current.extendedRangeEnd)}`;
    } else {
      heroEyebrow = 'Próximo periodo';
      heroValue = `En ${current.daysUntilNext} ${current.daysUntilNext === 1 ? 'día' : 'días'}`;
      heroDateLine = `Aprox. ${formatSpanishShortDate(current.predictedStart)}`;
      heroContextText = `Tendencia reciente: ${formatSpanishRange(current.recentWindowStart, current.recentWindowEnd)}`;
      heroSubRangeText = `Rango P10–P90: ${formatSpanishRange(current.extendedRangeStart, current.extendedRangeEnd)}`;
    }

    // Build Today's Activity Summary Pills
    const todayTags = [];
    const todayIsSpotting = Boolean(
      todayLog?.bleeding_type === 'spotting' ||
        (!todayLog?.bleeding_type && todayLog?.flow_level === 'spotting')
    );
    const todayIsWithdrawal = Boolean(todayLog?.bleeding_type === 'withdrawal');
    const todayIsTruePeriod = Boolean(todayLog?.is_period && !todayIsSpotting);

    if (todayIsWithdrawal) {
      const flowTxt = FLOW_LABEL_MAP[todayLog.flow_level] || 'Medio';
      todayTags.push(
        `<span class="status-tag tone-amber">${iconSvg('droplet-filled', 13)}Sangrado retirada (${escapeHTML(flowTxt)})</span>`
      );
    } else if (todayIsTruePeriod) {
      const flowTxt = FLOW_LABEL_MAP[todayLog.flow_level] || 'Medio';
      todayTags.push(
        `<span class="status-tag tone-period">${iconSvg('droplet-filled', 13)}Periodo: ${escapeHTML(flowTxt)}</span>`
      );
    } else if (todayIsSpotting) {
      todayTags.push(
        `<span class="status-tag tone-period">${iconSvg('droplet', 13)}Manchado (no inicia ciclo)</span>`
      );
    }

    if (todayLog?.intimacy_type) {
      const intTxt = INTIMACY_LABELS[todayLog.intimacy_type] || 'Registrado';
      todayTags.push(
        `<span class="status-tag tone-period">${iconSvg('heart-filled', 13)}Relaciones: ${escapeHTML(intTxt)}</span>`
      );
    }
    if (todayLog?.emergency_pill) {
      todayTags.push(
        `<span class="status-tag tone-amber">${iconSvg('pill', 13)}Pastilla de emergencia</span>`
      );
    }
    for (const h of todayLog?.health_tags || []) {
      todayTags.push(
        `<span class="status-tag tone-health">${iconSvg('medical', 12)}${escapeHTML(HEALTH_LABEL_MAP[h] || h)}</span>`
      );
    }
    if (todayLog?.medication_notes && todayLog.medication_notes.trim()) {
      todayTags.push(
        `<span class="status-tag tone-health">${iconSvg('pill', 12)}${escapeHTML(todayLog.medication_notes.trim())}</span>`
      );
    }
    for (const s of todayLog?.symptoms || []) {
      todayTags.push(`<span class="status-tag">${escapeHTML(SYMPTOM_LABEL_MAP[s] || s)}</span>`);
    }
    for (const m of todayLog?.moods || []) {
      todayTags.push(
        `<span class="status-tag tone-fertile">${escapeHTML(MOOD_LABEL_MAP[m] || m)}</span>`
      );
    }
    if (todayLog?.weight_kg) {
      todayTags.push(`<span class="status-tag tabular">${escapeHTML(todayLog.weight_kg)} kg</span>`);
    }

    const spaceLabel = (store.space?.name || 'Espacio compartido').trim();
    const lastAttr = store.lastActivityMeta
      ? `Última actualización por ${escapeHTML(store.lastActivityMeta.updatedByName)}`
      : /^espacio\b/i.test(spaceLabel)
        ? escapeHTML(spaceLabel)
        : `Espacio de ${escapeHTML(spaceLabel)}`;

    const hasTodaySymptoms = Boolean(
      (todayLog?.symptoms && todayLog.symptoms.length) ||
        (todayLog?.moods && todayLog.moods.length)
    );
    const hasTodayIntimacy = Boolean(todayLog?.intimacy_type);
    const hasTodayHealth = Boolean(
      (todayLog?.health_tags && todayLog.health_tags.length) ||
        (todayLog?.medication_notes && todayLog.medication_notes.trim())
    );
    const hasTodayPillOrNote = Boolean(
      todayLog?.emergency_pill || (todayLog?.notes && todayLog.notes.trim())
    );

    const showOneTapDay1Btn = !todayIsTruePeriod && !current.isInActivePeriod;

    this.panels.today.innerHTML = `
      <header class="top-bar">
        <div class="brand-lockup">
          <img src="./assets/logo.svg" alt="Cylo" width="68" height="28" />
        </div>
        <div class="top-bar-right">
          ${this.renderSyncBadgeHtml(syncMeta)}
          <button type="button" class="date-pill-btn tabular" data-action="open-calendar-today"
            aria-label="Abrir calendario en ${formatSpanishLongDate(todayIso)}">
            <span class="date-pill-long">${formatSpanishLongDate(todayIso)}</span>
            <span class="date-pill-short">${formatSpanishShortDate(todayIso)}</span>
          </button>
        </div>
      </header>

      <div class="today-container">
        <section class="week-strip" aria-label="Semana actual">
          ${weekDaysHtml}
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

        <section class="hero-stage" aria-label="Estado actual del ciclo">
          <div class="hero-ring-wrap" data-tone="${ringTone}">
            <div class="hero-ring-aura" aria-hidden="true"></div>
            <svg class="hero-ring-svg" viewBox="0 0 268 268" aria-hidden="true">
              <defs>
                <linearGradient id="ringGradPeriod" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stop-color="#FF7A9E"/>
                  <stop offset="100%" stop-color="#FF2D6B"/>
                </linearGradient>
                <linearGradient id="ringGradFertile" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stop-color="#5EEAD4"/>
                  <stop offset="100%" stop-color="#2DD4BF"/>
                </linearGradient>
                <linearGradient id="ringGradAmber" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stop-color="#FCD34D"/>
                  <stop offset="100%" stop-color="#F59E0B"/>
                </linearGradient>
              </defs>
              <circle class="hero-ring-track" cx="134" cy="134" r="${radius}" />
              <circle class="hero-ring-inner-rim" cx="134" cy="134" r="103" />
              <circle
                class="hero-ring-progress"
                cx="134"
                cy="134"
                r="${radius}"
                stroke="url(#${strokeGradId})"
                stroke-dasharray="${circumference.toFixed(2)}"
                stroke-dashoffset="${dashOffset.toFixed(2)}"
              />
              <circle cx="${beadX.toFixed(1)}" cy="${beadY.toFixed(1)}" r="5.5" fill="${beadFill}" />
            </svg>

            <div class="hero-ring-center">
              <p class="hero-eyebrow">${escapeHTML(heroEyebrow)}</p>
              <h1 class="hero-value tabular${heroCompact ? ' is-compact' : ''}">${escapeHTML(heroValue)}</h1>
              <p class="hero-date-line tabular">${escapeHTML(heroDateLine)}</p>
            </div>
          </div>

          <div class="hero-context">
            <span class="phase-pill" data-tone="${ringTone}">${escapeHTML(heroPhaseLabel)}</span>
            ${heroContextText ? `<p class="hero-context-text tabular">${escapeHTML(heroContextText)}</p>` : ''}
            ${heroSubRangeText ? `<p class="hero-subrange-text tabular">${escapeHTML(heroSubRangeText)}</p>` : ''}
            ${
              contraceptiveMeta.isInAdaptation
                ? `<span class="iud-adapt-pill tabular">${escapeHTML(contraceptiveMeta.pillLabel)}</span>`
                : ''
            }
          </div>
        </section>

        ${
          showOneTapDay1Btn
            ? `<button type="button" class="day1-quick-btn" data-action="mark-period-today">
                 <span class="day1-quick-left">
                   ${iconSvg('droplet-filled', 17)}
                   <span>Me llegó hoy (Día 1)</span>
                 </span>
                 <span class="day1-quick-badge">1 toque</span>
               </button>`
            : ''
        }

        <section class="quick-actions" aria-label="Acciones rápidas">
          <button type="button" class="quick-action-btn is-primary" data-action="quick-edit-period">
            <span class="quick-action-circle">${iconSvg('droplet-filled', 23)}</span>
            <span class="quick-action-label">Editar periodo</span>
          </button>

          <button type="button" class="quick-action-btn${hasTodaySymptoms ? ' is-active-marker' : ''}" data-quick-sheet="symptoms">
            <span class="quick-action-circle">${iconSvg('plus', 24)}</span>
            <span class="quick-action-label">Síntomas</span>
          </button>

          <button type="button" class="quick-action-btn${hasTodayIntimacy ? ' is-active-marker' : ''}" data-quick-sheet="intimacy">
            <span class="quick-action-circle">${iconSvg(hasTodayIntimacy ? 'heart-filled' : 'heart', 22)}</span>
            <span class="quick-action-label">Relaciones</span>
          </button>

          <button type="button" class="quick-action-btn${
            hasTodayHealth ? ' is-health-marker' : hasTodayPillOrNote ? ' is-amber-marker' : ''
          }" data-quick-sheet="health">
            <span class="quick-action-circle">${iconSvg('medical', 21)}</span>
            <span class="quick-action-label">Salud / Nota</span>
          </button>
        </section>

        <section class="today-card" aria-label="Resumen de hoy">
          <div class="today-card-head">
            <h2 class="today-card-title">Actividad de hoy</h2>
            <button type="button" class="today-card-link" data-quick-sheet="flow">Registrar</button>
          </div>

          ${
            todayTags.length
              ? `<div class="today-pills">${todayTags.join('')}</div>`
              : `<p class="today-empty">Sin síntomas ni notas registradas hoy. Toca cualquier acción rápida para añadir un registro.</p>`
          }

          ${
            todayLog?.notes && todayLog.notes.trim()
              ? `<p class="today-note-preview">${escapeHTML(todayLog.notes)}</p>`
              : ''
          }

          <div class="attribution-row">
            <span>${lastAttr}</span>
            ${
              current.currentCycleDay
                ? `<span class="tabular">Día ${current.currentCycleDay} del ciclo</span>`
                : ''
            }
          </div>
        </section>

        ${
          stats.isIrregularMode
            ? `<p class="medical-footnote">
                 Modo de ciclo irregular activo (P10–P90: ${stats.p10CycleDays}–${stats.p90CycleDays} días · ventana fértil ampliada). El seguimiento en Cylo es informativo y no constituye un método anticonceptivo.
               </p>`
            : `<p class="medical-footnote">
                 El seguimiento del ciclo en Cylo es únicamente informativo y no sustituye un método anticonceptivo ni asesoría médica.
               </p>`
        }
      </div>
    `;
  }

  /* --------------------------------------------------------------------------
     TAB 3: ANÁLISIS (INSIGHTS CHART, ENGINE ACCURACY, PATTERNS & HISTORY)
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

    // Reverse chronological history including ongoing active cycle at top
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
        // Live-update the Copper IUD adaptation informational preview inside the form before/on save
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
      }
    });

    this.panels.profile.addEventListener('click', async (e) => {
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
