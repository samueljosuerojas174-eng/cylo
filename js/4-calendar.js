/* ============================================================================
   Cylo Calendar View — Continuous Month Scroll (2025-2027), 12-Month Year Grid,
   Spotting & Withdrawal Bleed Distinction, Rich Intimacy & Health Markers,
   and Launch Hook to Flo-Style Period Editor
   ============================================================================ */

import {
  SPANISH_MONTHS,
  SPANISH_WEEKDAYS_SHORT,
  getTodayISO,
  getDaysInMonth,
  getWeekdayUTC,
  makeISODate,
  iconSvg,
} from './1-config.js';
import { store } from './2-store-sync.js';

const START_YEAR = 2025;
const END_YEAR = 2027;

/**
 * Run a window scroll operation with zero visible travel. The root element
 * declares `scroll-behavior: smooth`, which would otherwise turn 'auto'
 * scrolls into animated ones, so it is overridden inline for the call.
 */
export function withInstantScroll(fn) {
  const root = document.documentElement;
  const prev = root.style.scrollBehavior;
  root.style.scrollBehavior = 'auto';
  try {
    fn();
  } finally {
    root.style.scrollBehavior = prev;
  }
}

export function scrollPanelInstant(panelEl, top = 0) {
  if (!panelEl) return;
  const prev = panelEl.style.scrollBehavior;
  panelEl.style.scrollBehavior = 'auto';
  try {
    panelEl.scrollTop = top;
  } finally {
    panelEl.style.scrollBehavior = prev;
  }
}

export function scrollWindowInstant(top = 0) {
  withInstantScroll(() => window.scrollTo({ top, left: 0, behavior: 'instant' }));
}

function classifyDayBleeding(meta, log) {
  const isSpotting = Boolean(
    meta?.isSpotting ||
      log?.bleeding_type === 'spotting' ||
      (!log?.bleeding_type && log?.flow_level === 'spotting')
  );
  const isTruePeriod = Boolean(!isSpotting && (meta?.isPeriod || log?.is_period));
  const isWithdrawal = Boolean(
    isTruePeriod && (meta?.isWithdrawal || log?.bleeding_type === 'withdrawal')
  );
  return { isSpotting, isTruePeriod, isWithdrawal };
}

export function renderIntimacyMarkerHtml(log) {
  if (!log) return '';
  const type = log.intimacy_type;
  const count = Number(log.intimacy_count) || 0;
  const tags = Array.isArray(log.intimacy_tags) ? log.intimacy_tags : [];

  const hasSex =
    (type && type !== 'none') ||
    count > 0 ||
    tags.some((t) => t !== 'no_sex' && !t.startsWith('desire_'));

  if (!hasSex) return '';

  let iconName = 'heart-filled';
  let extraCls = '';
  if (type === 'unprotected' || tags.includes('unprotected')) {
    iconName = 'heart-unlock';
    extraCls = ' is-unprotected';
  } else if (type === 'iud_only' || tags.includes('iud_only')) {
    iconName = 'iud';
    extraCls = ' is-iud';
  } else if (type === 'protected' || tags.includes('protected')) {
    iconName = 'heart-lock';
  }

  const countBadge =
    count > 1 ? `<span class="marker-count tabular">×${count}</span>` : '';

  return `<span class="marker-heart${extraCls}">${iconSvg(iconName, 10)}${countBadge}</span>`;
}

export class CalendarController {
  constructor(containerEl, { onSelectDay, onOpenPeriodEditor }) {
    this.container = containerEl;
    this.onSelectDay = onSelectDay;
    this.onOpenPeriodEditor = onOpenPeriodEditor;
    this.subView = 'month'; // 'month' | 'year'
    this.selectedYear = Number(getTodayISO().slice(0, 4));
    if (this.selectedYear < START_YEAR || this.selectedYear > END_YEAR) {
      this.selectedYear = 2026;
    }
    this.hasScrolledToToday = false;
    this.pendingScrollMonthKey = null;

    this.bindDelegatedEvents();
  }

  jumpToMonth(year, monthIndex) {
    this.subView = 'month';
    this.pendingScrollMonthKey = `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
    this.render({ preserveScroll: false });
    this.flushPendingScroll();
  }

  scrollToMonthKey(key, smooth = false) {
    const el = this.container.querySelector(`[data-month-key="${key}"]`);
    if (!el) return false;
    const stickyHead = this.container.querySelector('.cal-sticky-head');
    const headHeight = stickyHead ? stickyHead.offsetHeight : 0;
    const containerRect = this.container.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const targetTop = Math.max(
      0,
      Math.round(this.container.scrollTop + (elRect.top - containerRect.top) - headHeight - 8)
    );

    if (smooth) {
      const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      this.container.scrollTo({
        top: targetTop,
        left: 0,
        behavior: reduceMotion ? 'auto' : 'smooth',
      });
    } else {
      scrollPanelInstant(this.container, targetTop);
    }
    return true;
  }

  /** Smooth travel is reserved for the in-calendar "Volver a Hoy" pill. */
  scrollToToday(smooth = false) {
    return this.scrollToMonthKey(getTodayISO().slice(0, 7), smooth);
  }

  /**
   * Called synchronously right before sliding into the panel so the first
   * painted frame is already positioned on the target month with zero jump.
   */
  positionOnEnter() {
    if (this.subView !== 'month') {
      scrollPanelInstant(this.container, 0);
      return;
    }
    const key = this.pendingScrollMonthKey || getTodayISO().slice(0, 7);
    this.pendingScrollMonthKey = null;
    this.hasScrolledToToday = true;
    if (!this.scrollToMonthKey(key, false)) scrollPanelInstant(this.container, 0);
  }

  flushPendingScroll() {
    if (this.subView !== 'month') return;
    if (this.pendingScrollMonthKey) {
      const key = this.pendingScrollMonthKey;
      this.pendingScrollMonthKey = null;
      this.scrollToMonthKey(key, false);
      return;
    }

    if (!this.hasScrolledToToday) {
      this.hasScrolledToToday = true;
      this.scrollToToday(false);
    }
  }

  bindDelegatedEvents() {
    this.container.addEventListener('click', (e) => {
      const subBtn = e.target.closest('[data-cal-subview]');
      if (subBtn) {
        const nextView = subBtn.dataset.calSubview;
        if (nextView !== this.subView) {
          this.subView = nextView;
          this.render({ preserveScroll: false });
          if (nextView === 'month') this.scrollToToday(false);
          else scrollPanelInstant(this.container, 0);
        }
        return;
      }

      const yearBtn = e.target.closest('[data-cal-year]');
      if (yearBtn) {
        this.selectedYear = Number(yearBtn.dataset.calYear);
        this.render();
        return;
      }

      const miniMonth = e.target.closest('[data-jump-month]');
      if (miniMonth) {
        const [y, m] = miniMonth.dataset.jumpMonth.split('-').map(Number);
        this.jumpToMonth(y, m - 1);
        return;
      }

      if (e.target.closest('[data-action="open-period-editor"]')) {
        if (typeof this.onOpenPeriodEditor === 'function') {
          this.onOpenPeriodEditor(getTodayISO());
        }
        return;
      }

      if (e.target.closest('[data-action="jump-today"]')) {
        if (this.subView !== 'month') {
          this.subView = 'month';
          this.render({ preserveScroll: false });
          this.scrollToToday(false);
          return;
        }
        // Explicit user intent while already inside the month stream: smooth travel
        this.scrollToToday(true);
        return;
      }

      const dayBtn = e.target.closest('[data-day-iso]');
      if (dayBtn) {
        this.onSelectDay(dayBtn.dataset.dayIso);
      }
    });
  }

  render({ preserveScroll = true } = {}) {
    const prevScrollTop = this.container.scrollTop;
    const wasInMonth = Boolean(this.container.querySelector('.cal-months-stream'));

    const todayIso = getTodayISO();
    const { dateMeta } = store.predictions;
    const logsMap = store.dailyLogsMap;
    const showCycleDays = Boolean(store.profile.show_cycle_days);

    const headerHtml = `
      <header class="cal-sticky-head">
        <div class="cal-head-row">
          <h1 class="screen-title">Calendario</h1>
          <div class="segmented-control" role="tablist" aria-label="Vista del calendario">
            <button type="button" class="segmented-btn" role="tab"
              aria-selected="${this.subView === 'month'}" data-cal-subview="month">Mes</button>
            <button type="button" class="segmented-btn" role="tab"
              aria-selected="${this.subView === 'year'}" data-cal-subview="year">Año</button>
          </div>
        </div>
        ${
          this.subView === 'month'
            ? `<div class="cal-weekdays-bar" aria-hidden="true">
                 ${SPANISH_WEEKDAYS_SHORT.map((d) => `<span>${d}</span>`).join('')}
               </div>`
            : ''
        }
      </header>
    `;

    const legendHtml = `
      <div class="cal-legend" aria-label="Leyenda del calendario">
        <span class="legend-item"><span class="legend-swatch is-period"></span>Periodo</span>
        <span class="legend-item"><span class="legend-swatch is-predicted"></span>Previsto</span>
        <span class="legend-item"><span class="legend-swatch is-spotting"></span>Manchado</span>
        <span class="legend-item"><span class="legend-swatch is-withdrawal"></span>Retirada</span>
        ${
          store.profile.show_fertile_window
            ? `<span class="legend-item"><span class="legend-swatch is-fertile"></span>Fértil</span>
               <span class="legend-item"><span class="legend-swatch is-ovulation"></span>Ovulación</span>`
            : ''
        }
        <span class="legend-item"><span class="marker-heart">${iconSvg('heart-filled', 10)}</span>Sexo</span>
        <span class="legend-item"><span class="legend-swatch is-health"></span>Salud</span>
      </div>
    `;

    let bodyHtml = '';
    if (this.subView === 'month') {
      bodyHtml = this.renderMonthStream(todayIso, dateMeta, logsMap, showCycleDays);
    } else {
      bodyHtml = this.renderYearGrid(todayIso, dateMeta, logsMap);
    }

    const floatingHtml =
      this.subView === 'month'
        ? `<div class="cal-floating-bar">
             <div class="cal-floating-inner">
               <button type="button" class="cal-floating-pill is-today-jump" data-action="jump-today" aria-label="Volver al mes actual">
                 ${iconSvg('chevron-down', 16)}
                 <span>Volver a Hoy</span>
               </button>
               <button type="button" class="cal-floating-pill is-edit-period" data-action="open-period-editor">
                 ${iconSvg('droplet-filled', 15)}
                 <span>Editar periodo</span>
               </button>
             </div>
           </div>`
        : '';

    this.container.innerHTML = headerHtml + legendHtml + bodyHtml + floatingHtml;

    if (
      preserveScroll &&
      wasInMonth &&
      this.subView === 'month' &&
      !this.pendingScrollMonthKey &&
      this.hasScrolledToToday
    ) {
      scrollPanelInstant(this.container, prevScrollTop);
    }
  }

  renderMonthStream(todayIso, dateMeta, logsMap, showCycleDays) {
    const months = [];
    for (let y = START_YEAR; y <= END_YEAR; y++) {
      for (let m = 0; m < 12; m++) {
        months.push(this.renderMonthBlock(y, m, todayIso, dateMeta, logsMap, showCycleDays));
      }
    }
    return `<div class="cal-months-stream">${months.join('')}</div>`;
  }

  renderMonthBlock(year, monthIndex, todayIso, dateMeta, logsMap, showCycleDays) {
    const monthKey = `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
    const firstIso = makeISODate(year, monthIndex, 1);
    const startWeekday = getWeekdayUTC(firstIso);
    const totalDays = getDaysInMonth(year, monthIndex);

    const cells = [];
    for (let pad = 0; pad < startWeekday; pad++) {
      cells.push('<div class="cal-day-cell is-empty" aria-hidden="true"></div>');
    }

    for (let day = 1; day <= totalDays; day++) {
      const iso = makeISODate(year, monthIndex, day);
      const meta = dateMeta[iso];
      const log = logsMap[iso];
      const isToday = iso === todayIso;
      const { isSpotting, isTruePeriod, isWithdrawal } = classifyDayBleeding(meta, log);

      const circleClasses = ['day-circle', 'tabular'];
      const statusParts = [];

      if (isTruePeriod) {
        circleClasses.push('is-period');
        if (isWithdrawal) {
          circleClasses.push('is-period-withdrawal');
          statusParts.push('sangrado por pastilla o retirada');
        } else if (meta?.isAlteredEpisode) {
          circleClasses.push('is-period-altered');
          statusParts.push('periodo en ciclo alterado');
        } else {
          statusParts.push('periodo');
        }
      } else if (meta?.isPredictedPeriod) {
        circleClasses.push('is-predicted-period');
        statusParts.push('periodo previsto');
      } else if (isSpotting) {
        circleClasses.push('is-spotting');
      } else if (meta?.isOvulation) {
        circleClasses.push('is-ovulation');
        statusParts.push('ovulación estimada');
      } else if (meta?.isFertile) {
        circleClasses.push('is-fertile');
        statusParts.push('ventana fértil');
      }

      if (isToday) {
        circleClasses.push('is-today');
        statusParts.push('hoy');
      }

      const markers = [];
      if (isSpotting) {
        markers.push('<span class="marker-dot is-spotting"></span>');
        statusParts.push('manchado');
      }
      const intimacyHtml = renderIntimacyMarkerHtml(log);
      if (intimacyHtml) {
        markers.push(intimacyHtml);
        statusParts.push('relación registrada');
      }
      if (log?.emergency_pill) {
        markers.push('<span class="marker-dot is-pill"></span>');
        statusParts.push('pastilla de emergencia');
      }
      const hasIntimateHealth = Boolean(
        (log?.health_tags && log.health_tags.length > 0) ||
          (log?.medication_notes && log.medication_notes.trim() !== '')
      );
      if (hasIntimateHealth) {
        markers.push('<span class="marker-dot is-health"></span>');
        statusParts.push('salud íntima o medicación');
      }
      const hasExtra = Boolean(
        (log?.symptoms && log.symptoms.length > 0) ||
          (log?.moods && log.moods.length > 0) ||
          (log?.notes && log.notes.trim() !== '') ||
          log?.weight_kg
      );
      if (hasExtra) {
        markers.push('<span class="marker-dot is-note"></span>');
        statusParts.push('registro adicional');
      }

      const ariaLabel = `${day} de ${SPANISH_MONTHS[monthIndex].toLowerCase()} de ${year}${
        statusParts.length ? `, ${statusParts.join(', ')}` : ''
      }`;

      cells.push(`
        <button type="button" class="cal-day-cell" data-day-iso="${iso}" aria-label="${ariaLabel}">
          ${
            showCycleDays
              ? `<span class="cal-cycle-day-tag tabular">${meta?.cycleDay ?? ''}</span>`
              : ''
          }
          <span class="${circleClasses.join(' ')}">${day}</span>
          <span class="day-markers" aria-hidden="true">${markers.join('')}</span>
        </button>
      `);
    }

    return `
      <section class="month-block" data-month-key="${monthKey}" aria-label="${SPANISH_MONTHS[monthIndex]} ${year}">
        <h2 class="month-heading">
          <span>${SPANISH_MONTHS[monthIndex]}</span>
          <span class="month-heading-year tabular">${year}</span>
        </h2>
        <div class="month-grid">${cells.join('')}</div>
      </section>
    `;
  }

  renderYearGrid(todayIso, dateMeta, logsMap) {
    const years = [2025, 2026, 2027];
    const switcherHtml = `
      <div class="year-switcher" role="tablist" aria-label="Seleccionar año">
        ${years
          .map(
            (y) => `<button type="button" class="year-tab-btn tabular" role="tab"
              aria-selected="${y === this.selectedYear}" data-cal-year="${y}">${y}</button>`
          )
          .join('')}
      </div>
    `;

    const cards = [];
    for (let m = 0; m < 12; m++) {
      const firstIso = makeISODate(this.selectedYear, m, 1);
      const startWeekday = getWeekdayUTC(firstIso);
      const totalDays = getDaysInMonth(this.selectedYear, m);
      const monthKey = `${this.selectedYear}-${String(m + 1).padStart(2, '0')}`;

      const miniDays = [];
      for (let p = 0; p < startWeekday; p++) {
        miniDays.push('<span class="mini-day" aria-hidden="true"></span>');
      }
      for (let d = 1; d <= totalDays; d++) {
        const iso = makeISODate(this.selectedYear, m, d);
        const meta = dateMeta[iso];
        const log = logsMap[iso];
        const { isSpotting, isTruePeriod, isWithdrawal } = classifyDayBleeding(meta, log);
        const cls = ['mini-day', 'tabular'];
        if (isTruePeriod) {
          cls.push('is-period');
          if (isWithdrawal) cls.push('is-period-withdrawal');
          else if (meta?.isAlteredEpisode) cls.push('is-period-altered');
        } else if (meta?.isPredictedPeriod) {
          cls.push('is-predicted');
        } else if (isSpotting) {
          cls.push('is-spotting');
        } else if (meta?.isOvulation) {
          cls.push('is-ovulation');
        } else if (meta?.isFertile) {
          cls.push('is-fertile');
        }
        if (iso === todayIso) cls.push('is-today');
        miniDays.push(`<span class="${cls.join(' ')}">${d}</span>`);
      }

      cards.push(`
        <button type="button" class="mini-month-card" data-jump-month="${monthKey}"
          aria-label="Abrir ${SPANISH_MONTHS[m]} de ${this.selectedYear}">
          <span class="mini-month-title">${SPANISH_MONTHS[m]}</span>
          <div class="mini-month-days" aria-hidden="true">${miniDays.join('')}</div>
        </button>
      `);
    }

    return `${switcherHtml}<div class="year-grid">${cards.join('')}</div>`;
  }
}
