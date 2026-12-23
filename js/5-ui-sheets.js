/* ============================================================================
   Cylo iOS Gesture-Driven Bottom Sheets
   - 1:1 Pointer Drag-to-Dismiss with rubber-banding & velocity handoff
   - Day Detail Log Sheet, Quick History Bulk Range Entry, JSON Import Sheet
   ============================================================================ */

import {
  FLOW_OPTIONS,
  INTIMACY_OPTIONS,
  SYMPTOM_OPTIONS,
  MOOD_OPTIONS,
  formatSpanishDayHeader,
  formatSpanishFullDate,
  escapeHTML,
  iconSvg,
} from './1-config.js';
import { store } from './2-store-sync.js';

function rubberband(overshoot, dimension = 300, constant = 0.25) {
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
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

    // 1:1 Pointer drag on the sheet handle / header zone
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

      // Write transform directly on element (avoid inheritable CSS var recalc)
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
     Sheet 1: Daily Detail Log Sheet
     -------------------------------------------------------------------------- */

  openDaySheet(dateIso, focusSection = null) {
    const existing = store.dailyLogsMap[dateIso] || {
      log_date: dateIso,
      is_period: false,
      flow_level: null,
      intimacy_type: null,
      emergency_pill: false,
      symptoms: [],
      moods: [],
      weight_kg: null,
      notes: '',
      updated_by_name: '',
    };

    const meta = store.predictions.dateMeta[dateIso];
    const draft = {
      is_period: Boolean(existing.is_period),
      flow_level: existing.is_period ? existing.flow_level || 'medium' : null,
      intimacy_type: existing.intimacy_type || null,
      emergency_pill: Boolean(existing.emergency_pill),
      symptoms: new Set(existing.symptoms || []),
      moods: new Set(existing.moods || []),
      weight_kg: existing.weight_kg ?? '',
      notes: existing.notes || '',
    };

    const dayHeader = formatSpanishDayHeader(dateIso);
    const cycleDayLabel = meta?.cycleDay ? `Día ${meta.cycleDay} del ciclo` : formatSpanishFullDate(dateIso);
    const title = `${dayHeader} · ${cycleDayLabel}`;
    const subtitle = meta?.cycleDay ? formatSpanishFullDate(dateIso) : '';

    // Normalize legacy 'logged' intimacy so user sees an explicit selected option
    const intimacyOptions =
      draft.intimacy_type === 'logged'
        ? [{ id: 'logged', label: 'Registrado (Flo)' }, ...INTIMACY_OPTIONS]
        : INTIMACY_OPTIONS;

    const bodyHtml = `
      <div class="sheet-section" data-section="flow">
        <h3 class="sheet-section-title">${iconSvg('droplet', 17)}<span>Periodo y flujo</span></h3>
        <div class="chip-grid" role="group" aria-label="Nivel de flujo menstrual">
          ${FLOW_OPTIONS.map((opt) => {
            const selected = (draft.is_period ? draft.flow_level : null) === opt.id;
            return `<button type="button" class="chip" data-flow-val="${opt.id ?? ''}" aria-pressed="${selected}">${opt.label}</button>`;
          }).join('')}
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

    const onBodyClick = (e) => {
      const flowBtn = e.target.closest('[data-flow-val]');
      if (flowBtn) {
        const val = flowBtn.dataset.flowVal || null;
        draft.flow_level = val;
        draft.is_period = Boolean(val);
        this.bodyEl.querySelectorAll('[data-flow-val]').forEach((b) => {
          b.setAttribute('aria-pressed', String((b.dataset.flowVal || null) === val));
        });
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
    pillInput.addEventListener('change', onPillChange);
    this.bodyEl.addEventListener('click', onBodyClick);

    const saveBtn = this.footerEl.querySelector('#saveDayLogBtn');
    const onSave = async () => {
      const weightRaw = this.bodyEl.querySelector('#dayWeightInput').value.trim();
      const notesVal = this.bodyEl.querySelector('#dayNotesInput').value.trim();
      const weightParsed = weightRaw !== '' ? Number(weightRaw) : null;

      await store.saveDailyLog(dateIso, {
        is_period: draft.is_period,
        flow_level: draft.is_period ? draft.flow_level || 'medium' : null,
        intimacy_type: draft.intimacy_type,
        emergency_pill: draft.emergency_pill,
        symptoms: [...draft.symptoms],
        moods: [...draft.moods],
        weight_kg: Number.isFinite(weightParsed) ? weightParsed : null,
        notes: notesVal,
      });

      this.close();
      store.notifyToast(
        draft.emergency_pill
          ? 'Registro guardado · Ciclo marcado con pastilla de emergencia'
          : `Registro guardado para el ${dayHeader}`,
        draft.emergency_pill ? 'amber' : 'neutral'
      );
    };
    saveBtn.addEventListener('click', onSave);

    this.activeSheetCleanup = () => {
      this.bodyEl.removeEventListener('click', onBodyClick);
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
        Agrega uno o varios rangos pasados de periodo. Cada día dentro del rango se registrará automáticamente.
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
