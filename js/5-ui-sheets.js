/* ============================================================================
   Cylo iOS Gesture-Driven Bottom Sheets
   - 1:1 Pointer Drag-to-Dismiss with rubber-banding & velocity handoff
   - 1-Tap Period Quick Action Sheet ("Me llego hoy (Dia 1)")
   - Upgraded Day Detail Sheet (Spotting / Period / Withdrawal, Solo DIU,
     Intimate Health & Medication)
   - Quick History Bulk Range Entry & JSON Import Sheet
   ============================================================================ */

import {
  BLEEDING_MODE_OPTIONS,
  PERIOD_FLOW_OPTIONS,
  INTIMACY_OPTIONS,
  SYMPTOM_OPTIONS,
  MOOD_OPTIONS,
  HEALTH_TAG_OPTIONS,
  getTodayISO,
  formatSpanishDayHeader,
  formatSpanishFullDate,
  escapeHTML,
  iconSvg,
} from './1-config.js';
import { store } from './2-store-sync.js';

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

    // Drag tracking state (Pointer Events 1:1 direct manipulation)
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

  open({ title, subtitle = '', bodyHtml, footerHtml = '' }) {
    this.lastTriggerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (this.activeSheetCleanup) {
      this.activeSheetCleanup();
      this.activeSheetCleanup = null;
    }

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
     Sheet 0: 1-Tap Period Quick Action Sheet ("Me llego hoy (Dia 1)")
     -------------------------------------------------------------------------- */

  openPeriodQuickSheet({ onOpenCalendarEdit } = {}) {
    const todayIso = getTodayISO();
    const todayLog = store.dailyLogsMap[todayIso] || null;
    const isTodaySpotting = Boolean(
      todayLog?.bleeding_type === 'spotting' ||
        (!todayLog?.bleeding_type && todayLog?.flow_level === 'spotting')
    );
    const isTodayPeriod = Boolean(todayLog?.is_period && !isTodaySpotting);
    const activeFlow =
      todayLog?.flow_level && todayLog.flow_level !== 'spotting'
        ? todayLog.flow_level
        : 'medium';

    const pred = store.predictions;
    const isOngoingUnconfirmedDay = Boolean(
      pred.current.isInActivePeriod &&
        !isTodayPeriod &&
        pred.lastEpisode &&
        pred.lastEpisode.startDate < todayIso
    );

    const bodyHtml = `
      <div class="period-quick-stack">
        ${
          !isTodayPeriod && !isOngoingUnconfirmedDay
            ? `<button type="button" class="btn btn-primary btn-full" id="quickMarkDay1Btn">
                 ${iconSvg('droplet-filled', 18)}
                 <span>Me llegó hoy (Día 1)</span>
               </button>`
            : isOngoingUnconfirmedDay
              ? `<button type="button" class="btn btn-primary btn-full" id="quickConfirmOngoingBtn">
                   ${iconSvg('droplet-filled', 18)}
                   <span>Confirmar sangrado hoy (Día ${pred.current.activePeriodDay})</span>
                 </button>`
              : `<div class="surface-card" style="display:flex;flex-direction:column;gap:10px;">
                   <div class="settings-row-label">Periodo activo hoy · Ajustar flujo</div>
                   <div class="chip-grid" role="group" aria-label="Intensidad de flujo hoy">
                     ${PERIOD_FLOW_OPTIONS.map(
                       (opt) =>
                         `<button type="button" class="chip" data-quick-flow="${opt.id}" aria-pressed="${
                           activeFlow === opt.id
                         }">${opt.label}</button>`
                     ).join('')}
                   </div>
                   <button type="button" class="btn btn-secondary btn-full" id="quickClearTodayPeriodBtn">
                     Quitar periodo de hoy
                   </button>
                 </div>`
        }

        <button type="button" class="btn btn-secondary btn-full" id="quickToggleSpottingBtn">
          <span>${isTodaySpotting ? 'Quitar manchado de hoy' : 'Registrar manchado hoy (no inicia ciclo)'}</span>
        </button>

        <button type="button" class="btn btn-secondary btn-full" id="quickOpenCalEditBtn">
          ${iconSvg('calendar', 18)}
          <span>Editar varias fechas en Calendario</span>
        </button>

        <button type="button" class="btn btn-ghost btn-full" id="quickOpenFullDayBtn">
          <span>Abrir detalle completo de hoy</span>
        </button>
      </div>
    `;

    this.open({
      title: 'Registro rápido de periodo',
      subtitle: `${formatSpanishFullDate(todayIso)} · Sin necesidad de marcar fecha de fin`,
      bodyHtml,
    });

    const onClick = async (e) => {
      if (e.target.closest('#quickMarkDay1Btn')) {
        if (navigator.vibrate) navigator.vibrate(12);
        await store.markPeriodDayOne(todayIso);
        this.close();
        store.notifyToast('Día 1 registrado · Periodo proyectado automáticamente', 'sync');
        return;
      }

      if (e.target.closest('#quickConfirmOngoingBtn') && pred.lastEpisode) {
        if (navigator.vibrate) navigator.vibrate(12);
        await store.bulkAddPeriodRanges([
          { startDate: pred.lastEpisode.startDate, endDate: todayIso, isAltered: false },
        ]);
        this.close();
        store.notifyToast(`Periodo confirmado hasta hoy (Día ${pred.current.activePeriodDay})`, 'sync');
        return;
      }

      if (e.target.closest('#quickClearTodayPeriodBtn')) {
        await store.saveDailyLog(todayIso, {
          is_period: false,
          bleeding_type: null,
          flow_level: null,
        });
        this.close();
        store.notifyToast('Periodo de hoy eliminado', 'neutral');
        return;
      }

      const flowChip = e.target.closest('[data-quick-flow]');
      if (flowChip) {
        const flow = flowChip.dataset.quickFlow;
        await store.saveDailyLog(todayIso, {
          is_period: true,
          bleeding_type: todayLog?.bleeding_type === 'withdrawal' ? 'withdrawal' : 'period',
          flow_level: flow,
        });
        this.close();
        store.notifyToast('Flujo de hoy actualizado', 'neutral');
        return;
      }

      if (e.target.closest('#quickToggleSpottingBtn')) {
        if (isTodaySpotting) {
          await store.saveDailyLog(todayIso, {
            is_period: false,
            bleeding_type: null,
            flow_level: null,
          });
          this.close();
          store.notifyToast('Manchado de hoy eliminado', 'neutral');
        } else {
          await store.saveDailyLog(todayIso, {
            is_period: false,
            bleeding_type: 'spotting',
            flow_level: 'spotting',
          });
          this.close();
          store.notifyToast('Manchado registrado · Tu Día 1 no se reinicia', 'neutral');
        }
        return;
      }

      if (e.target.closest('#quickOpenCalEditBtn')) {
        this.close();
        if (typeof onOpenCalendarEdit === 'function') onOpenCalendarEdit();
        return;
      }

      if (e.target.closest('#quickOpenFullDayBtn')) {
        this.openDaySheet(todayIso, 'flow');
      }
    };

    this.bodyEl.addEventListener('click', onClick);
    this.activeSheetCleanup = () => {
      this.bodyEl.removeEventListener('click', onClick);
    };
  }

  /* --------------------------------------------------------------------------
     Sheet 1: Upgraded Daily Detail Log Sheet
     -------------------------------------------------------------------------- */

  openDaySheet(dateIso, focusSection = null) {
    const existing = store.dailyLogsMap[dateIso] || {
      log_date: dateIso,
      is_period: false,
      bleeding_type: null,
      flow_level: null,
      intimacy_type: null,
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
      intimacy_type: existing.intimacy_type || null,
      emergency_pill: Boolean(existing.emergency_pill),
      symptoms: new Set(existing.symptoms || []),
      moods: new Set(existing.moods || []),
      health_tags: new Set(existing.health_tags || []),
      medication_notes: existing.medication_notes || '',
      weight_kg: existing.weight_kg ?? '',
      notes: existing.notes || '',
    };

    const dayHeader = formatSpanishDayHeader(dateIso);
    const cycleDayLabel = meta?.cycleDay ? `Día ${meta.cycleDay} del ciclo` : formatSpanishFullDate(dateIso);
    const title = `${dayHeader} · ${cycleDayLabel}`;
    const subtitle = meta?.cycleDay ? formatSpanishFullDate(dateIso) : '';

    // Preserve legacy 'logged' intimacy option when inspecting imported Flo entries
    const intimacyOptions =
      draft.intimacy_type === 'logged'
        ? [{ id: 'logged', label: 'Registrado (Flo)' }, ...INTIMACY_OPTIONS]
        : INTIMACY_OPTIONS;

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
            <span class="pill-toggle-sub">No reinicia tu Día 1 normal ni contamina las estadísticas del ciclo.</span>
          </div>
          <label class="ios-switch is-amber">
            <input type="checkbox" id="dayWithdrawalInput" ${draft.is_withdrawal ? 'checked' : ''} aria-label="Sangrado por pastilla o retirada" />
            <span class="ios-switch-track"><span class="ios-switch-thumb"></span></span>
          </label>
        </div>
      </div>

      <div class="sheet-section" data-section="intimacy">
        <h3 class="sheet-section-title">${iconSvg('heart', 17)}<span>Relaciones</span></h3>
        <div class="chip-grid" role="group" aria-label="Registro de relaciones">
          ${intimacyOptions.map((opt) => {
            const selected = draft.intimacy_type === opt.id;
            return `<button type="button" class="chip" data-intimacy-val="${opt.id ?? ''}" aria-pressed="${selected}">${opt.label}</button>`;
          }).join('')}
        </div>
      </div>

      <div class="sheet-section" data-section="health">
        <h3 class="sheet-section-title">${iconSvg('medical', 17)}<span>Salud íntima y medicación</span></h3>
        <p class="sheet-section-hint">Registro clínico personal · Excluido de los cálculos del ciclo.</p>
        <div class="chip-grid" role="group" aria-label="Indicadores de salud íntima">
          ${HEALTH_TAG_OPTIONS.map((opt) => {
            const selected = draft.health_tags.has(opt.id);
            return `<button type="button" class="chip tone-health" data-health-val="${opt.id}" aria-pressed="${selected}">${opt.label}</button>`;
          }).join('')}
        </div>
        <div class="field-group">
          <label class="field-label" for="dayMedicationInput">Medicamento / dosis</label>
          <input id="dayMedicationInput" class="field-input" type="text" autocomplete="off"
            placeholder="Ej: óvulos, antibiótico, analgésico…"
            value="${escapeHTML(draft.medication_notes)}" />
        </div>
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
        <h3 class="sheet-section-title">${iconSvg('plus', 17)}<span>Síntomas</span></h3>
        <div class="chip-grid" role="group" aria-label="Síntomas del día">
          ${SYMPTOM_OPTIONS.map((opt) => {
            const selected = draft.symptoms.has(opt.id);
            return `<button type="button" class="chip" data-symptom-val="${opt.id}" aria-pressed="${selected}">${opt.label}</button>`;
          }).join('')}
        </div>
      </div>

      <div class="sheet-section" data-section="moods">
        <h3 class="sheet-section-title">${iconSvg('sparkles', 17)}<span>Estado de ánimo</span></h3>
        <div class="chip-grid" role="group" aria-label="Estado de ánimo">
          ${MOOD_OPTIONS.map((opt) => {
            const selected = draft.moods.has(opt.id);
            return `<button type="button" class="chip tone-fertile" data-mood-val="${opt.id}" aria-pressed="${selected}">${opt.label}</button>`;
          }).join('')}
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

      const intBtn = e.target.closest('[data-intimacy-val]');
      if (intBtn) {
        const val = intBtn.dataset.intimacyVal || null;
        draft.intimacy_type = val;
        this.bodyEl.querySelectorAll('[data-intimacy-val]').forEach((b) => {
          b.setAttribute('aria-pressed', String((b.dataset.intimacyVal || null) === val));
        });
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
        intimacy_type: draft.intimacy_type,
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
     Sheet 2: Quick History Bulk Period Range Entry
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
     Sheet 3: JSON Backup Import & 1-Click Initial Seed Loader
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
