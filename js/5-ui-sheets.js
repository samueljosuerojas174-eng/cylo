/* ============================================================================
   Cylo iOS Gesture-Driven Bottom Sheets (v3.0)
   - 1:1 Pointer Drag-to-Dismiss with rubber-banding & velocity handoff
   - Flo-Style Period Calendar Editor (5-Day Auto-Fill + Cancelar / Guardar)
   - Tactile "Sexo y deseo sexual" Sheet (multi-select SVG pills + Veces stepper)
   - Tactile "Síntomas y ánimo" Sheet (categorized circular SVG icon pills)
   - "Revisión diaria" Day Detail Sheet (Bleeding/Spotting/Withdrawal + Health)
   - Pregnancy-Chance Informational Popover Sheet, Quick History & JSON Import
   ============================================================================ */

import {
  BLEEDING_MODE_OPTIONS,
  PERIOD_FLOW_OPTIONS,
  INTIMACY_ACTIVITY_OPTIONS,
  DESIRE_OPTIONS,
  DESIRE_TAG_IDS,
  SEX_ACTIVITY_TAG_IDS,
  INTIMACY_TAG_LABELS,
  INTIMACY_LABELS,
  SYMPTOM_OPTIONS,
  MOOD_OPTIONS,
  HEALTH_TAG_OPTIONS,
  SPANISH_MONTHS,
  SPANISH_WEEKDAYS_SHORT,
  getTodayISO,
  addDaysISO,
  getDaysInMonth,
  getWeekdayUTC,
  makeISODate,
  formatSpanishDayHeader,
  formatSpanishFullDate,
  formatSpanishShortDate,
  clamp,
  escapeHTML,
  iconSvg,
} from './1-config.js';
import { store, deriveIntimacyTypeFromTags } from './2-store-sync.js';

const SEX_ACTIVITY_SET = new Set(SEX_ACTIVITY_TAG_IDS);
const DESIRE_SET = new Set(DESIRE_TAG_IDS);

function rubberband(overshoot, dimension = 300, constant = 0.25) {
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
}

function getBleedingHintText(mode, isWithdrawal) {
  if (mode === 'spotting') {
    return 'Manchado intermenstrual: no inicia un ciclo nuevo ni reinicia el Día 1.';
  }
  if (mode === 'period' && isWithdrawal) {
    return 'Sangrado por pastilla o retirada: aparece en ámbar-rosa y no altera tus promedios.';
  }
  if (mode === 'period') {
    return 'Solo necesitas marcar el Día 1; Cylo proyecta los días restantes automáticamente.';
  }
  return 'Sin sangrado registrado en esta fecha.';
}

function formatDateSubtitle(dateIso, cycleDay) {
  const todayIso = getTodayISO();
  const prefix = dateIso === todayIso ? 'Hoy' : formatSpanishDayHeader(dateIso);
  return cycleDay ? `${prefix} • Día ${cycleDay} del ciclo` : formatSpanishFullDate(dateIso);
}

function renderTactilePillHtml({ attrName, id, label, icon, pressed, toneClass = '' }) {
  return `
    <button type="button" class="tactile-pill${toneClass ? ' ' + toneClass : ''}"
      ${attrName}="${escapeHTML(id)}" aria-pressed="${Boolean(pressed)}">
      <span class="tactile-pill-icon" aria-hidden="true">${iconSvg(icon, 17)}</span>
      <span>${escapeHTML(label)}</span>
    </button>
  `;
}

export class SheetController {
  constructor(rootEl) {
    this.root = rootEl;
    this.backdrop = rootEl.querySelector('.sheet-backdrop');
    this.panel = rootEl.querySelector('.sheet-panel');
    this.handleZone = rootEl.querySelector('.sheet-handle-zone');
    this.titleEl = rootEl.querySelector('.sheet-title');
    this.subtitleEl = rootEl.querySelector('.sheet-subtitle');
    this.bodyEl = rootEl.querySelector('.sheet-body');
    this.footerEl = rootEl.querySelector('.sheet-footer');
    this.closeBtn = rootEl.querySelector('.sheet-close-btn');

    this.isOpen = false;
    this.lastTriggerEl = null;
    this.activeSheetCleanup = null;

    this.isDragging = false;
    this.dragPointerId = null;
    this.dragStartY = 0;
    this.dragCurrentY = 0;
    this.dragSamples = [];

    this.bindCoreEvents();
  }

  bindCoreEvents() {
    this.backdrop.addEventListener('click', () => this.close());
    this.closeBtn.addEventListener('click', () => this.close());

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen) {
        this.close();
      }
    });

    this.handleZone.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      if (this.isDragging || !this.isOpen) return;

      this.isDragging = true;
      this.dragPointerId = e.pointerId;
      this.dragStartY = e.clientY;
      this.dragCurrentY = 0;
      this.dragSamples = [{ y: e.clientY, t: performance.now() }];

      this.handleZone.setPointerCapture(e.pointerId);
      this.panel.classList.add('is-dragging');
      this.backdrop.classList.add('is-dragging');
    });

    this.handleZone.addEventListener('pointermove', (e) => {
      if (!this.isDragging || e.pointerId !== this.dragPointerId) return;
      const rawDy = e.clientY - this.dragStartY;
      const clampedDy = rawDy < 0 ? rubberband(rawDy, 260, 0.22) : rawDy;
      this.dragCurrentY = clampedDy;

      const now = performance.now();
      this.dragSamples.push({ y: e.clientY, t: now });
      if (this.dragSamples.length > 6) this.dragSamples.shift();

      this.panel.style.transform = `translateY(${clampedDy}px)`;
      const height = this.panel.offsetHeight || 420;
      const progress = Math.max(0, Math.min(1, clampedDy / height));
      this.backdrop.style.opacity = String(1 - progress * 0.85);
    });

    const finishDrag = (e) => {
      if (!this.isDragging || e.pointerId !== this.dragPointerId) return;
      this.isDragging = false;
      try {
        this.handleZone.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if capture was lost
      }

      const samples = this.dragSamples;
      let velocityPxPerMs = 0;
      if (samples.length >= 2) {
        const first = samples[0];
        const last = samples[samples.length - 1];
        const dt = Math.max(1, last.t - first.t);
        velocityPxPerMs = (last.y - first.y) / dt;
      }

      this.panel.classList.remove('is-dragging');
      this.backdrop.classList.remove('is-dragging');
      this.panel.style.transform = '';
      this.backdrop.style.opacity = '';

      const height = this.panel.offsetHeight || 420;
      const shouldDismiss =
        this.dragCurrentY > Math.min(130, height * 0.32) || velocityPxPerMs > 0.42;

      if (shouldDismiss) {
        this.close();
      }
    };

    this.handleZone.addEventListener('pointerup', finishDrag);
    this.handleZone.addEventListener('pointercancel', finishDrag);
  }

  open({ title, subtitle = '', bodyHtml, footerHtml = '', isTall = false, splitFooter = false }) {
    this.lastTriggerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (this.activeSheetCleanup) {
      this.activeSheetCleanup();
      this.activeSheetCleanup = null;
    }

    this.panel.classList.toggle('is-tall', Boolean(isTall));
    this.footerEl.classList.toggle('is-split', Boolean(splitFooter));

    this.titleEl.textContent = title;
    this.subtitleEl.textContent = subtitle;
    this.subtitleEl.hidden = !subtitle;
    this.bodyEl.innerHTML = bodyHtml;
    this.footerEl.innerHTML = footerHtml;
    this.footerEl.hidden = !footerHtml;
    this.bodyEl.scrollTop = 0;

    this.isOpen = true;
    this.root.classList.add('is-open');
    this.root.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';

    requestAnimationFrame(() => {
      this.closeBtn.focus({ preventScroll: true });
    });
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.root.classList.remove('is-open');
    this.root.setAttribute('aria-hidden', 'true');
    this.panel.classList.remove('is-tall');
    this.footerEl.classList.remove('is-split');
    document.body.style.overflow = '';

    if (this.activeSheetCleanup) {
      this.activeSheetCleanup();
      this.activeSheetCleanup = null;
    }

    if (this.lastTriggerEl && document.contains(this.lastTriggerEl)) {
      this.lastTriggerEl.focus({ preventScroll: true });
    }
  }

  /* --------------------------------------------------------------------------
     Sheet 0: Flo-Style Period Calendar Editor (5-Day Auto-Fill + Cancelar / Guardar)
     -------------------------------------------------------------------------- */

  openPeriodCalendarEditor(focusDateIso = getTodayISO()) {
    const todayIso = getTodayISO();
    const expectedLen = store.predictions.stats.avgPeriodDuration || 5;

    // Collect existing confirmed normal period dates (excluding spotting & withdrawal)
    const initialDates = new Set();
    for (const row of Object.values(store.dailyLogsMap || {})) {
      if (
        row &&
        row.log_date &&
        row.is_period &&
        row.bleeding_type !== 'spotting' &&
        row.bleeding_type !== 'withdrawal' &&
        (row.bleeding_type || row.flow_level !== 'spotting')
      ) {
        initialDates.add(row.log_date);
      }
    }

    const draftDates = new Set(initialDates);

    // Compute projected future dates (> todayIso) for any ongoing checked period near today
    const computeProjectedFutureSet = () => {
      const projected = new Set();
      const sorted = [...draftDates].sort();
      if (!sorted.length) return projected;
      // Group contiguous episodes and check the latest episode
      let epStart = sorted[sorted.length - 1];
      let cur = epStart;
      for (let i = sorted.length - 2; i >= 0; i--) {
        if (addDaysISO(sorted[i], 1) === cur) {
          epStart = sorted[i];
          cur = sorted[i];
        } else {
          break;
        }
      }
      for (let offset = 0; offset < expectedLen; offset++) {
        const d = addDaysISO(epStart, offset);
        if (d > todayIso) projected.add(d);
      }
      return projected;
    };

    const todayYear = Number(todayIso.slice(0, 4));
    const todayMonthIdx = Number(todayIso.slice(5, 7)) - 1;
    const endMonthDate = new Date(Date.UTC(todayYear, todayMonthIdx + 1, 1));
    const endYear = endMonthDate.getUTCFullYear();
    const endMonth = endMonthDate.getUTCMonth();

    let projectedFuture = computeProjectedFutureSet();

    const monthsHtml = [];
    for (let y = 2025; y <= endYear; y++) {
      const maxM = y === endYear ? endMonth : 11;
      for (let m = 0; m <= maxM; m++) {
        const monthKey = `${y}-${String(m + 1).padStart(2, '0')}`;
        const firstIso = makeISODate(y, m, 1);
        const startWeekday = getWeekdayUTC(firstIso);
        const totalDays = getDaysInMonth(y, m);
        const cells = [];

        for (let p = 0; p < startWeekday; p++) {
          cells.push('<div class="pe-day-empty" aria-hidden="true"></div>');
        }

        for (let d = 1; d <= totalDays; d++) {
          const iso = makeISODate(y, m, d);
          const isFuture = iso > todayIso;
          const isToday = iso === todayIso;
          const isChecked = draftDates.has(iso);
          const isProjected = isFuture && projectedFuture.has(iso);
          const cls = ['pe-day-btn', 'tabular'];
          if (isToday) cls.push('is-today');
          if (isChecked) cls.push('is-checked');
          if (isProjected) cls.push('is-projected');

          cells.push(`
            <button type="button" class="${cls.join(' ')}" data-pe-iso="${iso}"
              ${isFuture ? 'disabled aria-disabled="true"' : `aria-pressed="${isChecked}"`}
              aria-label="${d} de ${SPANISH_MONTHS[m].toLowerCase()} de ${y}${
                isFuture ? ', fecha futura no seleccionable' : isChecked ? ', periodo marcado' : ''
              }">
              <span class="pe-day-num">${d}</span>
              <span class="pe-check-ring" aria-hidden="true">${iconSvg('check', 16)}</span>
            </button>
          `);
        }

        monthsHtml.push(`
          <section class="pe-month-block" data-pe-month="${monthKey}">
            <h3 class="pe-month-heading">
              <span>${SPANISH_MONTHS[m]}</span>
              <span class="month-heading-year tabular">${y}</span>
            </h3>
            <div class="pe-month-grid">${cells.join('')}</div>
          </section>
        `);
      }
    }

    const bodyHtml = `
      <div class="pe-sticky-bar">
        <p class="pe-hint">Toca el Día 1 para marcar los ${expectedLen} días estimados; ajusta cualquier día tocándolo.</p>
        <div class="pe-weekdays" aria-hidden="true">
          ${SPANISH_WEEKDAYS_SHORT.map((d) => `<span>${d}</span>`).join('')}
        </div>
      </div>
      <div class="pe-months-list" id="peMonthsList">
        ${monthsHtml.join('')}
      </div>
    `;

    const footerHtml = `
      <button type="button" class="btn btn-secondary" id="peCancelBtn">Cancelar</button>
      <button type="button" class="btn btn-primary" id="peSaveBtn">Guardar</button>
    `;

    this.open({
      title: 'Editar periodo',
      subtitle: 'Selecciona las fechas de tu periodo',
      bodyHtml,
      footerHtml,
      isTall: true,
      splitFooter: true,
    });

    // Scroll smoothly to focus month (clamped to today's month)
    const targetIsoForScroll = focusDateIso <= todayIso ? focusDateIso : todayIso;
    const focusMonthKey = targetIsoForScroll.slice(0, 7);
    requestAnimationFrame(() => {
      const targetBlock = this.bodyEl.querySelector(`[data-pe-month="${focusMonthKey}"]`);
      if (targetBlock) {
        targetBlock.scrollIntoView({ behavior: 'auto', block: 'center' });
      } else {
        this.bodyEl.scrollTop = this.bodyEl.scrollHeight;
      }
    });

    const syncButtonsDom = (touchedDates) => {
      for (const iso of touchedDates) {
        const btn = this.bodyEl.querySelector(`[data-pe-iso="${iso}"]`);
        if (!btn) continue;
        const checked = draftDates.has(iso);
        btn.classList.toggle('is-checked', checked);
        btn.setAttribute('aria-pressed', String(checked));
      }

      // Refresh dashed projection indicators for future dates (> todayIso)
      const nextProjected = computeProjectedFutureSet();
      const allProjCandidates = new Set([...projectedFuture, ...nextProjected]);
      for (const iso of allProjCandidates) {
        const btn = this.bodyEl.querySelector(`[data-pe-iso="${iso}"]`);
        if (btn) btn.classList.toggle('is-projected', nextProjected.has(iso));
      }
      projectedFuture = nextProjected;
    };

    const onBodyClick = (e) => {
      const btn = e.target.closest('[data-pe-iso]');
      if (!btn || btn.disabled) return;
      const iso = btn.dataset.peIso;
      if (!iso || iso > todayIso) return;

      if (navigator.vibrate) navigator.vibrate(10);
      const touched = [];

      if (draftDates.has(iso)) {
        // Toggle off ONLY this single day
        draftDates.delete(iso);
        touched.push(iso);
      } else {
        // Check if starting a NEW episode (no checked day in the preceding 3 days)
        const hasPreceding =
          draftDates.has(addDaysISO(iso, -1)) ||
          draftDates.has(addDaysISO(iso, -2)) ||
          draftDates.has(addDaysISO(iso, -3));

        if (!hasPreceding) {
          for (let offset = 0; offset < expectedLen; offset++) {
            const target = addDaysISO(iso, offset);
            if (target > todayIso) break;
            draftDates.add(target);
            touched.push(target);
          }
        } else {
          draftDates.add(iso);
          touched.push(iso);
        }
      }

      syncButtonsDom(touched);
    };

    const cancelBtn = this.footerEl.querySelector('#peCancelBtn');
    const saveBtn = this.footerEl.querySelector('#peSaveBtn');

    const onCancel = () => this.close();
    const onSave = async () => {
      const added = [];
      const removed = [];
      for (const d of draftDates) {
        if (!initialDates.has(d)) added.push(d);
      }
      for (const d of initialDates) {
        if (!draftDates.has(d)) removed.push(d);
      }

      if (added.length > 0 || removed.length > 0) {
        await store.applyPeriodDatesDiff(added, removed);
        this.close();
        store.notifyToast('Periodo actualizado · Predicciones recalculadas', 'sync');
      } else {
        this.close();
      }
    };

    this.bodyEl.addEventListener('click', onBodyClick);
    cancelBtn.addEventListener('click', onCancel);
    saveBtn.addEventListener('click', onSave);

    this.activeSheetCleanup = () => {
      this.bodyEl.removeEventListener('click', onBodyClick);
      cancelBtn.removeEventListener('click', onCancel);
      saveBtn.removeEventListener('click', onSave);
    };
  }

  /* --------------------------------------------------------------------------
     Sheet 1: Expressive "Sexo y deseo sexual" Sheet (Multi-Select + Counter)
     -------------------------------------------------------------------------- */

  openSexSheet(dateIso) {
    const existing = store.dailyLogsMap[dateIso] || {};
    const meta = store.predictions.dateMeta[dateIso];

    const initialTags = new Set(Array.isArray(existing.intimacy_tags) ? existing.intimacy_tags : []);
    // Hydrate matching pill from legacy intimacy_type when intimacy_tags is empty
    const hasActivityInTags = [...initialTags].some((t) => SEX_ACTIVITY_SET.has(t));
    if (!hasActivityInTags && !initialTags.has('no_sex')) {
      if (existing.intimacy_type === 'protected') initialTags.add('protected');
      else if (existing.intimacy_type === 'unprotected') initialTags.add('unprotected');
      else if (existing.intimacy_type === 'iud_only') initialTags.add('iud_only');
      else if (existing.intimacy_type === 'none') initialTags.add('no_sex');
    }

    const draft = {
      tags: initialTags,
      count:
        initialTags.has('no_sex')
          ? 0
          : Number(existing.intimacy_count) > 0
            ? clamp(Number(existing.intimacy_count), 0, 10)
            : hasActivityInTags || (existing.intimacy_type && existing.intimacy_type !== 'none')
              ? 1
              : 0,
      emergency_pill: Boolean(existing.emergency_pill),
    };

    const bodyHtml = `
      <div class="sex-counter-card">
        <div class="sex-counter-copy">
          <span class="sex-counter-title">Veces ese día</span>
          <span class="sex-counter-sub">Toca una actividad o ajusta el contador</span>
        </div>
        <div class="sex-counter-pill" role="group" aria-label="Cantidad de veces ese día">
          <button type="button" class="sex-counter-btn" data-sex-step="-1" aria-label="Disminuir veces">−</button>
          <span class="sex-counter-val tabular" id="sexCountValue">${draft.count}</span>
          <button type="button" class="sex-counter-btn is-plus" data-sex-step="1" aria-label="Aumentar veces">+</button>
        </div>
      </div>

      <div class="sheet-section">
        <h3 class="sheet-section-title">${iconSvg('heart-filled', 17)}<span>Actividad</span></h3>
        <div class="tactile-pill-grid" role="group" aria-label="Actividad sexual">
          ${INTIMACY_ACTIVITY_OPTIONS.map((opt) =>
            renderTactilePillHtml({
              attrName: 'data-sex-tag',
              id: opt.id,
              label: opt.label,
              icon: opt.icon,
              pressed: draft.tags.has(opt.id),
              toneClass: opt.exclusive ? 'tone-muted' : '',
            })
          ).join('')}
        </div>
      </div>

      <div class="sheet-section">
        <h3 class="sheet-section-title">${iconSvg('flame', 17)}<span>Deseo sexual</span></h3>
        <div class="tactile-pill-grid" role="group" aria-label="Nivel de deseo sexual">
          ${DESIRE_OPTIONS.map((opt) =>
            renderTactilePillHtml({
              attrName: 'data-desire-tag',
              id: opt.id,
              label: opt.label,
              icon: opt.icon,
              pressed: draft.tags.has(opt.id),
              toneClass: 'tone-orchid',
            })
          ).join('')}
        </div>
      </div>

      <div class="sheet-section">
        <div class="pill-toggle-card${draft.emergency_pill ? ' is-active' : ''}" id="sexPillCard">
          <div class="pill-toggle-copy">
            <span class="pill-toggle-title">Pastilla del día después</span>
            <span class="pill-toggle-sub">Marca este ciclo como alterado para proteger tus predicciones.</span>
          </div>
          <label class="ios-switch is-amber">
            <input type="checkbox" id="sexEmergencyPillInput" ${draft.emergency_pill ? 'checked' : ''} aria-label="Pastilla del día después" />
            <span class="ios-switch-track"><span class="ios-switch-thumb"></span></span>
          </label>
        </div>
      </div>
    `;

    const footerHtml = `
      <div class="sheet-attribution">Se guardará como ${escapeHTML(store.getActorInfo().displayName)}</div>
      <button type="button" class="btn btn-primary btn-full" id="saveSexSheetBtn">Guardar</button>
    `;

    this.open({
      title: 'Sexo y deseo sexual',
      subtitle: formatDateSubtitle(dateIso, meta?.cycleDay),
      bodyHtml,
      footerHtml,
    });

    const countValEl = this.bodyEl.querySelector('#sexCountValue');
    const pillInput = this.bodyEl.querySelector('#sexEmergencyPillInput');
    const pillCard = this.bodyEl.querySelector('#sexPillCard');

    const syncUi = () => {
      countValEl.textContent = String(draft.count);
      this.bodyEl.querySelectorAll('[data-sex-tag]').forEach((btn) => {
        btn.setAttribute('aria-pressed', String(draft.tags.has(btn.dataset.sexTag)));
      });
      this.bodyEl.querySelectorAll('[data-desire-tag]').forEach((btn) => {
        btn.setAttribute('aria-pressed', String(draft.tags.has(btn.dataset.desireTag)));
      });
    };

    const onBodyClick = (e) => {
      const stepBtn = e.target.closest('[data-sex-step]');
      if (stepBtn) {
        const delta = Number(stepBtn.dataset.sexStep);
        draft.count = clamp(draft.count + delta, 0, 10);
        if (draft.count > 0) {
          draft.tags.delete('no_sex');
        } else {
          // Count dropped to 0: clear activity tags while keeping desire tags
          for (const id of SEX_ACTIVITY_TAG_IDS) draft.tags.delete(id);
        }
        syncUi();
        return;
      }

      const tagBtn = e.target.closest('[data-sex-tag]');
      if (tagBtn) {
        const id = tagBtn.dataset.sexTag;
        if (id === 'no_sex') {
          const turningOn = !draft.tags.has('no_sex');
          for (const actId of SEX_ACTIVITY_TAG_IDS) draft.tags.delete(actId);
          if (turningOn) {
            draft.tags.add('no_sex');
            draft.count = 0;
          } else {
            draft.tags.delete('no_sex');
          }
        } else {
          draft.tags.delete('no_sex');
          if (draft.tags.has(id)) {
            draft.tags.delete(id);
            const stillHasActivity = [...draft.tags].some((t) => SEX_ACTIVITY_SET.has(t));
            if (!stillHasActivity && draft.count === 1) {
              draft.count = 0;
            }
          } else {
            draft.tags.add(id);
            if (draft.count === 0) draft.count = 1;
          }
        }
        syncUi();
        return;
      }

      const desireBtn = e.target.closest('[data-desire-tag]');
      if (desireBtn) {
        const id = desireBtn.dataset.desireTag;
        const alreadySelected = draft.tags.has(id);
        for (const dId of DESIRE_SET) draft.tags.delete(dId);
        if (!alreadySelected) draft.tags.add(id);
        syncUi();
      }
    };

    const onPillChange = () => {
      draft.emergency_pill = pillInput.checked;
      pillCard.classList.toggle('is-active', draft.emergency_pill);
    };

    const saveBtn = this.footerEl.querySelector('#saveSexSheetBtn');
    const onSave = async () => {
      const finalTags = [...draft.tags];
      const hasActivity = finalTags.some((t) => SEX_ACTIVITY_SET.has(t));
      const finalCount = finalTags.includes('no_sex') ? 0 : draft.count;
      const syncedType =
        finalTags.includes('no_sex')
          ? 'none'
          : hasActivity || finalCount > 0
            ? deriveIntimacyTypeFromTags(finalTags, finalCount, 'logged')
            : null;

      await store.saveDailyLog(dateIso, {
        intimacy_type: syncedType,
        intimacy_count: finalCount,
        intimacy_tags: finalTags,
        emergency_pill: draft.emergency_pill,
      });

      this.close();
      store.notifyToast(
        draft.emergency_pill
          ? 'Guardado · Ciclo marcado con pastilla de emergencia'
          : finalCount > 1
            ? `Guardado (${finalCount} veces registradas)`
            : 'Registro de relaciones guardado',
        draft.emergency_pill ? 'amber' : 'sync'
      );
    };

    this.bodyEl.addEventListener('click', onBodyClick);
    pillInput.addEventListener('change', onPillChange);
    saveBtn.addEventListener('click', onSave);

    this.activeSheetCleanup = () => {
      this.bodyEl.removeEventListener('click', onBodyClick);
      pillInput.removeEventListener('change', onPillChange);
      saveBtn.removeEventListener('click', onSave);
    };
  }

  /* --------------------------------------------------------------------------
     Sheet 2: Expressive "Síntomas y estado de ánimo" Sheet
     -------------------------------------------------------------------------- */

  openSymptomsSheet(dateIso) {
    const existing = store.dailyLogsMap[dateIso] || {};
    const meta = store.predictions.dateMeta[dateIso];
    const draft = {
      symptoms: new Set(existing.symptoms || []),
      moods: new Set(existing.moods || []),
    };

    const bodyHtml = `
      <div class="sheet-section">
        <h3 class="sheet-section-title">${iconSvg('bolt', 17)}<span>Síntomas físicos</span></h3>
        <div class="tactile-pill-grid" role="group" aria-label="Síntomas físicos">
          ${SYMPTOM_OPTIONS.map((opt) =>
            renderTactilePillHtml({
              attrName: 'data-sym-tag',
              id: opt.id,
              label: opt.label,
              icon: opt.icon,
              pressed: draft.symptoms.has(opt.id),
            })
          ).join('')}
        </div>
      </div>

      <div class="sheet-section">
        <h3 class="sheet-section-title">${iconSvg('sparkles', 17)}<span>Estado de ánimo</span></h3>
        <div class="tactile-pill-grid" role="group" aria-label="Estado de ánimo">
          ${MOOD_OPTIONS.map((opt) =>
            renderTactilePillHtml({
              attrName: 'data-mood-tag',
              id: opt.id,
              label: opt.label,
              icon: opt.icon,
              pressed: draft.moods.has(opt.id),
              toneClass: 'tone-orchid',
            })
          ).join('')}
        </div>
      </div>
    `;

    const footerHtml = `
      <div class="sheet-attribution">Se guardará como ${escapeHTML(store.getActorInfo().displayName)}</div>
      <button type="button" class="btn btn-primary btn-full" id="saveSymptomsBtn">Guardar síntomas</button>
    `;

    this.open({
      title: 'Síntomas y ánimo',
      subtitle: formatDateSubtitle(dateIso, meta?.cycleDay),
      bodyHtml,
      footerHtml,
    });

    const onBodyClick = (e) => {
      const symBtn = e.target.closest('[data-sym-tag]');
      if (symBtn) {
        const id = symBtn.dataset.symTag;
        if (draft.symptoms.has(id)) draft.symptoms.delete(id);
        else draft.symptoms.add(id);
        symBtn.setAttribute('aria-pressed', String(draft.symptoms.has(id)));
        return;
      }

      const moodBtn = e.target.closest('[data-mood-tag]');
      if (moodBtn) {
        const id = moodBtn.dataset.moodTag;
        if (draft.moods.has(id)) draft.moods.delete(id);
        else draft.moods.add(id);
        moodBtn.setAttribute('aria-pressed', String(draft.moods.has(id)));
      }
    };

    const saveBtn = this.footerEl.querySelector('#saveSymptomsBtn');
    const onSave = async () => {
      await store.saveDailyLog(dateIso, {
        symptoms: [...draft.symptoms],
        moods: [...draft.moods],
      });
      this.close();
      store.notifyToast(`Síntomas guardados para el ${formatSpanishDayHeader(dateIso)}`, 'sync');
    };

    this.bodyEl.addEventListener('click', onBodyClick);
    saveBtn.addEventListener('click', onSave);

    this.activeSheetCleanup = () => {
      this.bodyEl.removeEventListener('click', onBodyClick);
      saveBtn.removeEventListener('click', onSave);
    };
  }

  /* --------------------------------------------------------------------------
     Sheet 3: "Revisión diaria" Full Day Detail Sheet
     (Spotting / Period / Withdrawal + Intimate Health & Medication + Quick Sex + Notes)
     -------------------------------------------------------------------------- */

  openDaySheet(dateIso, focusSection = null) {
    const existing = store.dailyLogsMap[dateIso] || {
      log_date: dateIso,
      is_period: false,
      bleeding_type: null,
      flow_level: null,
      intimacy_type: null,
      intimacy_count: 0,
      intimacy_tags: [],
      emergency_pill: false,
      symptoms: [],
      moods: [],
      health_tags: [],
      medication_notes: '',
      weight_kg: null,
      notes: '',
      updated_by_name: '',
    };

    const existingIsSpotting =
      existing.bleeding_type === 'spotting' ||
      (!existing.bleeding_type && existing.flow_level === 'spotting');
    const existingIsWithdrawal = existing.bleeding_type === 'withdrawal';
    const existingIsPeriod = Boolean(
      !existingIsSpotting && (existing.is_period || existing.bleeding_type === 'period' || existingIsWithdrawal)
    );

    const meta = store.predictions.dateMeta[dateIso];
    const draft = {
      bleeding_mode: existingIsSpotting ? 'spotting' : existingIsPeriod ? 'period' : 'none',
      is_withdrawal: existingIsWithdrawal,
      period_flow:
        existing.flow_level && existing.flow_level !== 'spotting'
          ? existing.flow_level
          : 'medium',
      emergency_pill: Boolean(existing.emergency_pill),
      symptoms: new Set(existing.symptoms || []),
      moods: new Set(existing.moods || []),
      health_tags: new Set(existing.health_tags || []),
      medication_notes: existing.medication_notes || '',
      weight_kg: existing.weight_kg ?? '',
      notes: existing.notes || '',
    };

    const dayHeader = formatSpanishDayHeader(dateIso);
    const title = `Revisión · ${dayHeader}`;
    const subtitle = formatDateSubtitle(dateIso, meta?.cycleDay);

    // Compact summary of intimacy on this date with 1-tap open into Sex Sheet
    const sexSummaryParts = [];
    if (existing.intimacy_count > 0) {
      sexSummaryParts.push(
        existing.intimacy_count === 1 ? '1 vez' : `${existing.intimacy_count} veces`
      );
    }
    if (Array.isArray(existing.intimacy_tags) && existing.intimacy_tags.length > 0) {
      sexSummaryParts.push(
        ...existing.intimacy_tags.slice(0, 2).map((t) => INTIMACY_TAG_LABELS[t] || t)
      );
    } else if (existing.intimacy_type && existing.intimacy_type !== 'none') {
      sexSummaryParts.push(INTIMACY_LABELS[existing.intimacy_type] || 'Registrado');
    }
    const sexSummaryText =
      sexSummaryParts.length > 0 ? sexSummaryParts.join(' · ') : 'Sin registro · Toca para añadir';

    const bodyHtml = `
      <div class="sheet-section" data-section="flow">
        <h3 class="sheet-section-title">${iconSvg('droplet', 17)}<span>Sangrado y periodo</span></h3>
        <div class="bleed-segmented" role="group" aria-label="Tipo de sangrado">
          ${BLEEDING_MODE_OPTIONS.map((opt) => {
            const selected = draft.bleeding_mode === opt.id;
            return `<button type="button" class="bleed-seg-btn" data-bleed-mode="${opt.id}" aria-pressed="${selected}">${opt.label}</button>`;
          }).join('')}
        </div>
        <p class="sheet-section-hint" id="bleedModeHint">${escapeHTML(
          getBleedingHintText(draft.bleeding_mode, draft.is_withdrawal)
        )}</p>

        <div class="flow-subpanel" id="periodFlowSubpanel" ${draft.bleeding_mode === 'period' ? '' : 'hidden'}>
          <span class="flow-subpanel-label">Intensidad del flujo</span>
          <div class="chip-grid" role="group" aria-label="Intensidad de flujo menstrual">
            ${PERIOD_FLOW_OPTIONS.map((opt) => {
              const selected = draft.period_flow === opt.id;
              return `<button type="button" class="chip" data-period-flow="${opt.id}" aria-pressed="${selected}">${opt.label}</button>`;
            }).join('')}
          </div>
        </div>

        <div class="pill-toggle-card${draft.is_withdrawal ? ' is-active' : ''}" id="dayWithdrawalCard">
          <div class="pill-toggle-copy">
            <span class="pill-toggle-title">Sangrado por pastilla / retirada</span>
            <span class="pill-toggle-sub">No reinicia tu Día 1 normal ni contamina las estadísticas.</span>
          </div>
          <label class="ios-switch is-amber">
            <input type="checkbox" id="dayWithdrawalInput" ${draft.is_withdrawal ? 'checked' : ''} aria-label="Sangrado por pastilla o retirada" />
            <span class="ios-switch-track"><span class="ios-switch-thumb"></span></span>
          </label>
        </div>
      </div>

      <div class="sheet-section" data-section="health">
        <h3 class="sheet-section-title">${iconSvg('medical', 17)}<span>Salud íntima y medicación</span></h3>
        <p class="sheet-section-hint">Registro clínico personal · Excluido de los cálculos del ciclo.</p>
        <div class="tactile-pill-grid" role="group" aria-label="Indicadores de salud íntima">
          ${HEALTH_TAG_OPTIONS.map((opt) =>
            renderTactilePillHtml({
              attrName: 'data-health-val',
              id: opt.id,
              label: opt.label,
              icon: opt.icon,
              pressed: draft.health_tags.has(opt.id),
              toneClass: 'tone-health',
            })
          ).join('')}
        </div>
        <div class="field-group">
          <label class="field-label" for="dayMedicationInput">Medicamento / dosis</label>
          <input id="dayMedicationInput" class="field-input" type="text" autocomplete="off"
            placeholder="Ej: óvulos, antibiótico, analgésico…"
            value="${escapeHTML(draft.medication_notes)}" />
        </div>
      </div>

      <div class="sheet-section" data-section="intimacy">
        <button type="button" class="surface-card" id="openSexFromDayBtn"
          style="display:flex;align-items:center;justify-content:space-between;gap:10px;text-align:left;width:100%;">
          <span style="display:flex;align-items:center;gap:10px;min-width:0;">
            <span class="tactile-pill-icon" style="background:var(--accent-period-soft);color:var(--raw-coral-300);">
              ${iconSvg('heart-filled', 17)}
            </span>
            <span style="min-width:0;">
              <span class="settings-row-label" style="display:block;">Sexo y deseo sexual</span>
              <span class="settings-row-desc" style="display:block;">${escapeHTML(sexSummaryText)}</span>
            </span>
          </span>
          ${iconSvg('chevron-right', 18)}
        </button>
      </div>

      <div class="sheet-section" data-section="pill">
        <div class="pill-toggle-card${draft.emergency_pill ? ' is-active' : ''}" id="dayPillCard">
          <div class="pill-toggle-copy">
            <span class="pill-toggle-title">Pastilla del día después</span>
            <span class="pill-toggle-sub">Marca este ciclo como alterado para proteger las predicciones.</span>
          </div>
          <label class="ios-switch is-amber">
            <input type="checkbox" id="dayEmergencyPillInput" ${draft.emergency_pill ? 'checked' : ''} aria-label="Pastilla del día después" />
            <span class="ios-switch-track"><span class="ios-switch-thumb"></span></span>
          </label>
        </div>
      </div>

      <div class="sheet-section" data-section="symptoms">
        <h3 class="sheet-section-title">${iconSvg('bolt', 17)}<span>Síntomas</span></h3>
        <div class="tactile-pill-grid" role="group" aria-label="Síntomas del día">
          ${SYMPTOM_OPTIONS.map((opt) =>
            renderTactilePillHtml({
              attrName: 'data-symptom-val',
              id: opt.id,
              label: opt.label,
              icon: opt.icon,
              pressed: draft.symptoms.has(opt.id),
            })
          ).join('')}
        </div>
      </div>

      <div class="sheet-section" data-section="moods">
        <h3 class="sheet-section-title">${iconSvg('sparkles', 17)}<span>Estado de ánimo</span></h3>
        <div class="tactile-pill-grid" role="group" aria-label="Estado de ánimo">
          ${MOOD_OPTIONS.map((opt) =>
            renderTactilePillHtml({
              attrName: 'data-mood-val',
              id: opt.id,
              label: opt.label,
              icon: opt.icon,
              pressed: draft.moods.has(opt.id),
              toneClass: 'tone-orchid',
            })
          ).join('')}
        </div>
      </div>

      <div class="sheet-section" data-section="notes">
        <div class="field-group">
          <label class="field-label" for="dayWeightInput">Peso (kg)</label>
          <input id="dayWeightInput" class="field-input tabular" type="number" step="0.1" min="25" max="250"
            inputmode="decimal" autocomplete="off" placeholder="Ej. 58.5…"
            value="${draft.weight_kg !== '' && draft.weight_kg !== null ? escapeHTML(draft.weight_kg) : ''}" />
        </div>
        <div class="field-group">
          <label class="field-label" for="dayNotesInput">Nota del día</label>
          <textarea id="dayNotesInput" class="field-textarea" autocomplete="off"
            placeholder="Anota cualquier detalle relevante…">${escapeHTML(draft.notes)}</textarea>
        </div>
      </div>
    `;

    const attributionText = existing.updated_by_name
      ? `Registrado por ${escapeHTML(existing.updated_by_name)}`
      : `Se guardará como ${escapeHTML(store.getActorInfo().displayName)}`;

    const footerHtml = `
      <div class="sheet-attribution">${attributionText}</div>
      <button type="button" class="btn btn-primary btn-full" id="saveDayLogBtn">Guardar registro</button>
    `;

    this.open({ title, subtitle, bodyHtml, footerHtml });

    const flowSubpanelEl = this.bodyEl.querySelector('#periodFlowSubpanel');
    const bleedHintEl = this.bodyEl.querySelector('#bleedModeHint');
    const withdrawalInput = this.bodyEl.querySelector('#dayWithdrawalInput');
    const withdrawalCard = this.bodyEl.querySelector('#dayWithdrawalCard');

    const syncBleedingUi = () => {
      this.bodyEl.querySelectorAll('[data-bleed-mode]').forEach((btn) => {
        btn.setAttribute('aria-pressed', String(btn.dataset.bleedMode === draft.bleeding_mode));
      });
      this.bodyEl.querySelectorAll('[data-period-flow]').forEach((btn) => {
        btn.setAttribute('aria-pressed', String(btn.dataset.periodFlow === draft.period_flow));
      });
      flowSubpanelEl.hidden = draft.bleeding_mode !== 'period';
      withdrawalInput.checked = draft.is_withdrawal;
      withdrawalCard.classList.toggle('is-active', draft.is_withdrawal);
      bleedHintEl.textContent = getBleedingHintText(draft.bleeding_mode, draft.is_withdrawal);
    };

    const onWithdrawalChange = () => {
      draft.is_withdrawal = withdrawalInput.checked;
      if (draft.is_withdrawal && draft.bleeding_mode !== 'period') {
        draft.bleeding_mode = 'period';
      }
      syncBleedingUi();
    };

    const onBodyClick = (e) => {
      if (e.target.closest('#openSexFromDayBtn')) {
        this.openSexSheet(dateIso);
        return;
      }

      const modeBtn = e.target.closest('[data-bleed-mode]');
      if (modeBtn) {
        const nextMode = modeBtn.dataset.bleedMode;
        draft.bleeding_mode = nextMode;
        if (nextMode !== 'period') {
          draft.is_withdrawal = false;
        }
        syncBleedingUi();
        return;
      }

      const pFlowBtn = e.target.closest('[data-period-flow]');
      if (pFlowBtn) {
        draft.period_flow = pFlowBtn.dataset.periodFlow || 'medium';
        syncBleedingUi();
        return;
      }

      const healthBtn = e.target.closest('[data-health-val]');
      if (healthBtn) {
        const id = healthBtn.dataset.healthVal;
        if (draft.health_tags.has(id)) draft.health_tags.delete(id);
        else draft.health_tags.add(id);
        healthBtn.setAttribute('aria-pressed', String(draft.health_tags.has(id)));
        return;
      }

      const symBtn = e.target.closest('[data-symptom-val]');
      if (symBtn) {
        const id = symBtn.dataset.symptomVal;
        if (draft.symptoms.has(id)) draft.symptoms.delete(id);
        else draft.symptoms.add(id);
        symBtn.setAttribute('aria-pressed', String(draft.symptoms.has(id)));
        return;
      }

      const moodBtn = e.target.closest('[data-mood-val]');
      if (moodBtn) {
        const id = moodBtn.dataset.moodVal;
        if (draft.moods.has(id)) draft.moods.delete(id);
        else draft.moods.add(id);
        moodBtn.setAttribute('aria-pressed', String(draft.moods.has(id)));
      }
    };

    const pillInput = this.bodyEl.querySelector('#dayEmergencyPillInput');
    const pillCard = this.bodyEl.querySelector('#dayPillCard');
    const onPillChange = () => {
      draft.emergency_pill = pillInput.checked;
      pillCard.classList.toggle('is-active', draft.emergency_pill);
    };

    withdrawalInput.addEventListener('change', onWithdrawalChange);
    pillInput.addEventListener('change', onPillChange);
    this.bodyEl.addEventListener('click', onBodyClick);

    const saveBtn = this.footerEl.querySelector('#saveDayLogBtn');
    const onSave = async () => {
      const medVal = this.bodyEl.querySelector('#dayMedicationInput').value.trim();
      const weightRaw = this.bodyEl.querySelector('#dayWeightInput').value.trim();
      const notesVal = this.bodyEl.querySelector('#dayNotesInput').value.trim();
      const weightParsed = weightRaw !== '' ? Number(weightRaw) : null;

      let isPeriod = false;
      let bleedingType = null;
      let flowLevel = null;

      if (draft.bleeding_mode === 'spotting') {
        isPeriod = false;
        bleedingType = 'spotting';
        flowLevel = 'spotting';
      } else if (draft.bleeding_mode === 'period') {
        isPeriod = true;
        bleedingType = draft.is_withdrawal ? 'withdrawal' : 'period';
        flowLevel = draft.period_flow || 'medium';
      }

      await store.saveDailyLog(dateIso, {
        is_period: isPeriod,
        bleeding_type: bleedingType,
        flow_level: flowLevel,
        emergency_pill: draft.emergency_pill,
        symptoms: [...draft.symptoms],
        moods: [...draft.moods],
        health_tags: [...draft.health_tags],
        medication_notes: medVal,
        weight_kg: Number.isFinite(weightParsed) ? weightParsed : null,
        notes: notesVal,
      });

      this.close();
      const isAlteredToast = draft.emergency_pill || bleedingType === 'withdrawal';
      store.notifyToast(
        bleedingType === 'withdrawal'
          ? 'Guardado · Sangrado por retirada excluido del promedio basal'
          : draft.emergency_pill
            ? 'Registro guardado · Ciclo marcado con pastilla de emergencia'
            : bleedingType === 'spotting'
              ? 'Manchado guardado · Tu Día 1 se mantiene intacto'
              : `Registro guardado para el ${dayHeader}`,
        isAlteredToast ? 'amber' : 'neutral'
      );
    };
    saveBtn.addEventListener('click', onSave);

    this.activeSheetCleanup = () => {
      this.bodyEl.removeEventListener('click', onBodyClick);
      withdrawalInput.removeEventListener('change', onWithdrawalChange);
      pillInput.removeEventListener('change', onPillChange);
      saveBtn.removeEventListener('click', onSave);
    };

    if (focusSection) {
      requestAnimationFrame(() => {
        const sec = this.bodyEl.querySelector(`[data-section="${focusSection}"]`);
        if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  }

  /* --------------------------------------------------------------------------
     Sheet 4: Pregnancy-Chance Informational Popover Sheet
     -------------------------------------------------------------------------- */

  openChanceInfoSheet(insight, contraceptiveMeta = null) {
    const bodyHtml = `
      <div class="surface-card" style="display:flex;flex-direction:column;gap:10px;">
        <div class="settings-row-label">${escapeHTML(insight?.contextPill?.label || 'Estimación informativa')}</div>
        <p class="iud-info-note">
          Las estimaciones de ventana fértil y ovulación de Cylo se calculan con base en el historial de ciclos y son únicamente informativas. El calendario <strong>no es un método anticonceptivo</strong> ni sustituye asesoría médica.
        </p>
      </div>
      ${
        contraceptiveMeta?.isInAdaptation
          ? `<div class="iud-info-card" role="status">
               <div class="iud-info-head tabular">${iconSvg('shield', 16)}<span>${escapeHTML(contraceptiveMeta.pillLabel)}</span></div>
               <p class="iud-info-note">${escapeHTML(contraceptiveMeta.noteText)}</p>
             </div>`
          : ''
      }
      <p class="sheet-section-hint">
        Puedes consultar el pronóstico EWMA, la ventana reciente y el rango extendido P10–P90 en la pestaña <strong>Análisis</strong>.
      </p>
    `;

    const footerHtml = `
      <button type="button" class="btn btn-primary btn-full" id="closeChanceInfoBtn">Entendido</button>
    `;

    this.open({
      title: 'Sobre esta estimación',
      subtitle: formatSpanishFullDate(insight?.date || getTodayISO()),
      bodyHtml,
      footerHtml,
    });

    const okBtn = this.footerEl.querySelector('#closeChanceInfoBtn');
    const onClose = () => this.close();
    okBtn.addEventListener('click', onClose);
    this.activeSheetCleanup = () => okBtn.removeEventListener('click', onClose);
  }

  /* --------------------------------------------------------------------------
     Sheet 5: Quick History Bulk Period Range Entry
     -------------------------------------------------------------------------- */

  openQuickHistorySheet() {
    const buildRowHtml = (idx) => `
      <div class="quick-range-row" data-range-row="${idx}">
        <div class="field-group">
          <label class="field-label" for="qrStart${idx}">Inicio</label>
          <input id="qrStart${idx}" type="date" class="field-input" data-qr-start />
        </div>
        <div class="field-group">
          <label class="field-label" for="qrEnd${idx}">Fin</label>
          <input id="qrEnd${idx}" type="date" class="field-input" data-qr-end />
        </div>
        <button type="button" class="sheet-close-btn" data-remove-row aria-label="Quitar episodio">
          ${iconSvg('close', 16)}
        </button>
        <label class="quick-range-altered">
          <input type="checkbox" data-qr-altered />
          <span>Marcar como ciclo alterado (pastilla / estrés)</span>
        </label>
      </div>
    `;

    const bodyHtml = `
      <p class="auth-demo-caption" style="text-align:left;">
        Agrega uno o varios rangos pasados de periodo. Si dejas "Fin" vacío, se registrará únicamente el Día 1.
      </p>
      <div id="quickRangesContainer" style="display:flex;flex-direction:column;gap:10px;">
        ${buildRowHtml(1)}
      </div>
      <button type="button" class="btn btn-secondary btn-full" id="addQuickRangeRowBtn">
        ${iconSvg('plus', 17)}
        <span>Agregar otro episodio</span>
      </button>
    `;

    const footerHtml = `
      <button type="button" class="btn btn-primary btn-full" id="saveQuickRangesBtn">Guardar episodios</button>
    `;

    this.open({
      title: 'Carga rápida de historial',
      subtitle: 'Registra periodos anteriores en bloque',
      bodyHtml,
      footerHtml,
    });

    let rowCounter = 1;
    const listEl = this.bodyEl.querySelector('#quickRangesContainer');
    const addBtn = this.bodyEl.querySelector('#addQuickRangeRowBtn');
    const saveBtn = this.footerEl.querySelector('#saveQuickRangesBtn');

    addBtn.addEventListener('click', () => {
      rowCounter++;
      listEl.insertAdjacentHTML('beforeend', buildRowHtml(rowCounter));
    });

    listEl.addEventListener('click', (e) => {
      const rm = e.target.closest('[data-remove-row]');
      if (rm && listEl.children.length > 1) {
        rm.closest('.quick-range-row').remove();
      }
    });

    saveBtn.addEventListener('click', async () => {
      const ranges = [];
      listEl.querySelectorAll('.quick-range-row').forEach((row) => {
        const startDate = row.querySelector('[data-qr-start]').value;
        const endDate = row.querySelector('[data-qr-end]').value || startDate;
        const isAltered = row.querySelector('[data-qr-altered]').checked;
        if (startDate && endDate >= startDate) {
          ranges.push({ startDate, endDate, isAltered });
        }
      });

      if (!ranges.length) {
        store.notifyToast('Ingresa al menos una fecha de inicio válida', 'amber');
        return;
      }

      const addedDays = await store.bulkAddPeriodRanges(ranges);
      this.close();
      store.notifyToast(`Se guardaron ${addedDays} días de periodo en el historial`, 'sync');
    });
  }

  /* --------------------------------------------------------------------------
     Sheet 6: JSON Backup Import & 1-Click Initial Seed Loader
     -------------------------------------------------------------------------- */

  openImportJsonSheet() {
    const bodyHtml = `
      <div class="surface-card" style="display:flex;flex-direction:column;gap:12px;">
        <div class="settings-row-label">Historial pre-verificado (Abr 2025 – Dic 2026)</div>
        <p class="auth-demo-caption" style="text-align:left;">
          Carga con un toque los 22 episodios de periodo, 73 registros de intimidad, 14 notas históricas y 3 ciclos alterados.
        </p>
        <button type="button" class="btn btn-secondary btn-full" id="loadBundledSeedBtn">
          ${iconSvg('download', 17)}
          <span>Cargar historial inicial Cylo</span>
        </button>
      </div>

      <div class="surface-card" style="display:flex;flex-direction:column;gap:12px;">
        <div class="field-group">
          <label class="field-label" for="jsonFileInput">Importar archivo de respaldo (.json)</label>
          <input id="jsonFileInput" type="file" accept="application/json,.json" class="field-input" />
        </div>
        <label class="quick-range-altered">
          <input type="checkbox" id="replaceAllImportToggle" />
          <span>Reemplazar todos los registros actuales (si se desmarca, se combinan)</span>
        </label>
        <div id="importErrorBox" class="auth-error" hidden></div>
      </div>
    `;

    const footerHtml = `
      <button type="button" class="btn btn-primary btn-full" id="confirmImportJsonBtn">Importar archivo seleccionado</button>
    `;

    this.open({
      title: 'Importar respaldo JSON',
      subtitle: 'Restaura o combina tu historial local y en la nube',
      bodyHtml,
      footerHtml,
    });

    const errBox = this.bodyEl.querySelector('#importErrorBox');
    const fileInput = this.bodyEl.querySelector('#jsonFileInput');
    const replaceCheck = this.bodyEl.querySelector('#replaceAllImportToggle');
    const seedBtn = this.bodyEl.querySelector('#loadBundledSeedBtn');
    const confirmBtn = this.footerEl.querySelector('#confirmImportJsonBtn');

    seedBtn.addEventListener('click', async () => {
      errBox.hidden = true;
      const ok = await store.loadInitialSeed();
      if (ok) {
        if (store.mode === 'supabase') {
          await store.importJsonBackup(store.exportJsonBackup(), { replaceAll: false });
        }
        this.close();
        store.notifyToast('Historial inicial (2025–2026) cargado correctamente', 'sync');
      } else {
        errBox.textContent =
          'Este despliegue no incluye data/initial-seed.json. Selecciona un archivo .json desde tu dispositivo.';
        errBox.hidden = false;
      }
    });

    confirmBtn.addEventListener('click', async () => {
      errBox.hidden = true;
      const file = fileInput.files?.[0];
      if (!file) {
        errBox.textContent = 'Selecciona primero un archivo .json válido.';
        errBox.hidden = false;
        return;
      }
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        await store.importJsonBackup(parsed, { replaceAll: replaceCheck.checked });
        this.close();
        store.notifyToast('Respaldo JSON importado correctamente', 'sync');
      } catch (err) {
        errBox.textContent = err.message || 'El archivo JSON no pudo ser procesado.';
        errBox.hidden = false;
      }
    });
  }
}
