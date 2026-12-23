/* ============================================================================
   Cylo Irregular-Cycle Prediction & Ovulation Engine (Pure ES Module)
   Handles episode grouping, altered/outlier filtering, weighted moving average,
   weighted dispersion, adaptive fertile windows, and smart delay detection.
   ============================================================================ */

import {
  PREDICTION_DEFAULTS,
  DEFAULT_PROFILE,
  PHASE_META,
  getTodayISO,
  addDaysISO,
  diffDaysISO,
  clamp,
} from './1-config.js';

/**
 * Compute median of a numeric array.
 */
function computeMedian(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

/**
 * Compute linearly weighted standard deviation across valid cycle lengths.
 */
function computeWeightedStdDev(values) {
  if (values.length < 2) return 0;
  const weights = values.map((_, i) => 1 + i * 0.5);
  const weightSum = weights.reduce((acc, w) => acc + w, 0);
  const weightedMean =
    values.reduce((acc, v, i) => acc + v * weights[i], 0) / weightSum;

  const variance =
    values.reduce((acc, v, i) => acc + weights[i] * Math.pow(v - weightedMean, 2), 0) /
    weightSum;
  return Math.sqrt(variance);
}

/**
 * Group consecutive is_period = true dates into discrete bleeding episodes.
 */
export function groupPeriodEpisodes(dailyLogsMap) {
  const periodDates = Object.values(dailyLogsMap || {})
    .filter((entry) => Boolean(entry && entry.is_period && entry.log_date))
    .map((entry) => entry.log_date)
    .sort();

  const episodes = [];
  for (const dateIso of periodDates) {
    const last = episodes[episodes.length - 1];
    if (last && diffDaysISO(last.endDate, dateIso) === 1) {
      last.endDate = dateIso;
      last.dates.push(dateIso);
      last.durationDays = last.dates.length;
    } else {
      episodes.push({
        id: dateIso,
        startDate: dateIso,
        endDate: dateIso,
        durationDays: 1,
        dates: [dateIso],
      });
    }
  }
  return episodes;
}

/**
 * Build adaptive fertile window bounds [startOffset, endOffset] (0-indexed from cycleStart).
 */
function computeFertileWindowOffsets({
  cycleLength,
  avgPeriodDuration,
  lutealPhase,
  isIrregularMode,
  shortestValidCycle,
  longestValidCycle,
}) {
  const lowerBound = Math.min(
    Math.max(avgPeriodDuration, 8),
    Math.max(1, cycleLength - 4)
  );
  const upperBound = Math.max(lowerBound, cycleLength - 6);
  const ovulationOffset = clamp(cycleLength - lutealPhase, lowerBound, upperBound);

  let startOffset;
  let endOffset;

  if (isIrregularMode && Number.isFinite(shortestValidCycle) && Number.isFinite(longestValidCycle)) {
    // Adaptive formula: [shortestValidCycle - 18, longestValidCycle - 11] anchored to cycle start
    // Convert 1-based cycle day to 0-based offset from cycleStart
    let rawStart = Math.max(avgPeriodDuration, shortestValidCycle - 18 - 1);
    let rawEnd = Math.min(cycleLength - 3, longestValidCycle - 11 - 1);

    if (rawEnd < ovulationOffset) rawEnd = ovulationOffset + 1;
    if (rawStart > ovulationOffset) rawStart = Math.max(avgPeriodDuration, ovulationOffset - 5);

    const maxSpan = PREDICTION_DEFAULTS.maxFertileWindowDays;
    if (rawEnd - rawStart + 1 > maxSpan) {
      // Center sensibly around ovulation (sperm survival biases ~7 days pre-ovulation, 4 post)
      startOffset = Math.max(rawStart, ovulationOffset - 7);
      endOffset = startOffset + maxSpan - 1;
      if (endOffset > rawEnd) {
        endOffset = rawEnd;
        startOffset = Math.max(rawStart, endOffset - maxSpan + 1);
      }
    } else {
      startOffset = rawStart;
      endOffset = rawEnd;
    }
  } else {
    // Classic fertile window: 5 days prior through 1 day after ovulation
    startOffset = Math.max(avgPeriodDuration, ovulationOffset - 5);
    endOffset = Math.min(cycleLength - 3, ovulationOffset + 1);
  }

  // Guarantee ovulation sits cleanly inside fertile bounds
  startOffset = Math.min(startOffset, ovulationOffset);
  endOffset = Math.max(endOffset, ovulationOffset);

  return { ovulationOffset, startOffset, endOffset };
}

/**
 * Main Prediction Engine Entry Point.
 * Pure, deterministic function given logs, overrides, profile, and referenceDate.
 */
export function computePredictions({
  dailyLogsMap = {},
  cycleOverridesMap = {},
  profile = DEFAULT_PROFILE,
  referenceDate = getTodayISO(),
} = {}) {
  const cfg = { ...DEFAULT_PROFILE, ...(profile || {}) };
  const lutealPhase = clamp(
    Number(cfg.luteal_phase_length) || PREDICTION_DEFAULTS.defaultLutealPhase,
    10,
    16
  );

  const allLogs = Object.values(dailyLogsMap || {});
  const episodes = groupPeriodEpisodes(dailyLogsMap);

  // Determine whether the latest episode is currently ongoing around referenceDate
  const lastEpisode = episodes.length ? episodes[episodes.length - 1] : null;
  const priorEpisodes = episodes.length > 1 ? episodes.slice(0, -1) : [];
  let prelimPeriodDuration = PREDICTION_DEFAULTS.defaultPeriodLength;
  if (!cfg.auto_calculate && Number(cfg.period_length_override) > 0) {
    prelimPeriodDuration = clamp(Math.round(Number(cfg.period_length_override)), 1, 15);
  } else if (priorEpisodes.length > 0) {
    const recentPrior = priorEpisodes.slice(-PREDICTION_DEFAULTS.recentEpisodesWindow);
    const priorDays = recentPrior.reduce((sum, ep) => sum + ep.durationDays, 0);
    prelimPeriodDuration = clamp(Math.round(priorDays / recentPrior.length), 1, 12);
  }

  const lastEpisodeLooksOngoing = Boolean(
    lastEpisode &&
      referenceDate >= lastEpisode.startDate &&
      referenceDate <= addDaysISO(lastEpisode.startDate, prelimPeriodDuration - 1) &&
      lastEpisode.durationDays < prelimPeriodDuration
  );

  // Compute average period duration from the last 8 completed episodes
  const completedEpisodesForDuration =
    lastEpisodeLooksOngoing && episodes.length > 1 ? priorEpisodes : episodes;

  let avgPeriodDuration = PREDICTION_DEFAULTS.defaultPeriodLength;
  if (!cfg.auto_calculate && Number(cfg.period_length_override) > 0) {
    avgPeriodDuration = clamp(Math.round(Number(cfg.period_length_override)), 1, 15);
  } else if (completedEpisodesForDuration.length > 0) {
    const recentEps = completedEpisodesForDuration.slice(-PREDICTION_DEFAULTS.recentEpisodesWindow);
    const totalDays = recentEps.reduce((sum, ep) => sum + ep.durationDays, 0);
    avgPeriodDuration = clamp(Math.round(totalDays / recentEps.length), 1, 12);
  }

  // Build completed cycles between consecutive episodes
  const completedCycles = [];
  for (let i = 0; i < episodes.length - 1; i++) {
    const currentEp = episodes[i];
    const nextEp = episodes[i + 1];
    const startDate = currentEp.startDate;
    const endDate = addDaysISO(nextEp.startDate, -1);
    const cycleLength = diffDaysISO(startDate, nextEp.startDate);

    // Inspect daily_logs inside [startDate, endDate] for emergency pill records
    const pillDates = allLogs
      .filter(
        (log) =>
          log.emergency_pill &&
          log.log_date >= startDate &&
          log.log_date <= endDate
      )
      .map((log) => log.log_date)
      .sort();

    const hasEmergencyPill = pillDates.length > 0;
    const override = cycleOverridesMap[startDate] || null;
    const nextOverride = cycleOverridesMap[nextEp.startDate] || null;
    const isManualAltered = Boolean(override && override.is_altered);
    const isOutlierShort = cycleLength < PREDICTION_DEFAULTS.minValidCycle;
    const isOutlierLong = cycleLength > PREDICTION_DEFAULTS.maxValidCycle;
    const isOutlierLength = isOutlierShort || isOutlierLong;

    const isAltered = isManualAltered || hasEmergencyPill || isOutlierLength;

    let alterationReason = '';
    if (isManualAltered && override.alteration_reason) {
      alterationReason = override.alteration_reason;
    } else if (isManualAltered) {
      alterationReason = 'Ciclo marcado como alterado';
    } else if (hasEmergencyPill) {
      alterationReason = 'Pastilla de emergencia registrada';
    } else if (isOutlierShort && nextOverride?.is_altered) {
      alterationReason = 'Ciclo corto interrumpido por sangrado de emergencia';
    } else if (isOutlierShort) {
      alterationReason = `Ciclo corto (< ${PREDICTION_DEFAULTS.minValidCycle} días)`;
    } else if (isOutlierLong) {
      alterationReason = `Ciclo atípico (> ${PREDICTION_DEFAULTS.maxValidCycle} días)`;
    }

    completedCycles.push({
      index: i,
      startDate,
      endDate,
      nextStartDate: nextEp.startDate,
      periodEndDate: currentEp.endDate,
      periodDuration: currentEp.durationDays,
      cycleLength,
      hasEmergencyPill,
      pillDates,
      isManualAltered,
      isOutlierLength,
      isAltered,
      alterationReason,
    });
  }

  // Filter out altered and outlier cycles for baseline statistics
  const validCycles = completedCycles.filter((c) => !c.isAltered);
  const validLengths = validCycles.map((c) => c.cycleLength);

  let weightedAvgRaw = PREDICTION_DEFAULTS.defaultCycleLength;
  let overallMedian = PREDICTION_DEFAULTS.defaultCycleLength;
  let predictedCycleLength = PREDICTION_DEFAULTS.defaultCycleLength;
  let sigma = 0;

  if (!cfg.auto_calculate && Number(cfg.cycle_length_override) > 0) {
    predictedCycleLength = clamp(Math.round(Number(cfg.cycle_length_override)), 18, 60);
    weightedAvgRaw = predictedCycleLength;
    overallMedian = validLengths.length ? computeMedian(validLengths) : predictedCycleLength;
    sigma = validLengths.length >= 2 ? computeWeightedStdDev(validLengths) : 0;
  } else if (validCycles.length > 0) {
    const recentValid = validCycles.slice(-PREDICTION_DEFAULTS.recentCyclesWindow);
    const configuredWeights = PREDICTION_DEFAULTS.recentWeights || [];
    const weightOffset = Math.max(0, configuredWeights.length - recentValid.length);
    const weights = recentValid.map(
      (_, idx) => configuredWeights[weightOffset + idx] ?? 1 + idx * 0.5
    );
    const weightSum = weights.reduce((a, b) => a + b, 0);
    weightedAvgRaw =
      recentValid.reduce((sum, c, idx) => sum + c.cycleLength * weights[idx], 0) /
      weightSum;

    overallMedian = computeMedian(validLengths);
    const blended = 0.8 * weightedAvgRaw + 0.2 * overallMedian;
    predictedCycleLength = clamp(Math.round(blended), 21, 60);
    sigma = computeWeightedStdDev(validLengths);
  }

  const marginDays = clamp(
    Math.round(sigma),
    PREDICTION_DEFAULTS.minMarginDays,
    PREDICTION_DEFAULTS.maxMarginDays
  );
  const isIrregularMode = sigma >= PREDICTION_DEFAULTS.irregularSigmaThreshold;
  const shortestValidCycle = validLengths.length ? Math.min(...validLengths) : predictedCycleLength;
  const longestValidCycle = validLengths.length ? Math.max(...validLengths) : predictedCycleLength;

  // Count emergency pills logged + altered pill overrides not already linked to a logged pill
  const loggedEmergencyPillDates = allLogs
    .filter((l) => Boolean(l.emergency_pill))
    .map((l) => l.log_date);
  const pillAssociatedOverrides = Object.values(cycleOverridesMap || {}).filter(
    (ov) =>
      ov &&
      ov.is_altered &&
      /pastilla|emergencia/i.test(ov.alteration_reason || '')
  );
  const alteredCyclesCount = completedCycles.filter((c) => c.isAltered).length;

  // Build per-date metadata map for fast calendar & strip rendering
  const dateMeta = {};
  const ensureDateMeta = (iso) => {
    if (!dateMeta[iso]) {
      dateMeta[iso] = {
        date: iso,
        isPeriod: false,
        isPredictedPeriod: false,
        isOngoingProjection: false,
        isFertile: false,
        isOvulation: false,
        isAlteredEpisode: false,
        cycleDay: null,
        phase: null,
      };
    }
    return dateMeta[iso];
  };

  // 1. Mark all historical confirmed periods & assign historical cycle-day numbers
  for (let i = 0; i < episodes.length; i++) {
    const ep = episodes[i];
    const nextEp = episodes[i + 1] || null;
    const epOverride = cycleOverridesMap[ep.startDate];
    const cycleRecord = completedCycles[i] || null;
    const epAltered = Boolean(epOverride?.is_altered || cycleRecord?.isAltered);

    for (const d of ep.dates) {
      const m = ensureDateMeta(d);
      m.isPeriod = true;
      m.isAlteredEpisode = epAltered;
      m.phase = 'menstrual';
    }

    // Assign 1-based cycle day numbers across each historical completed cycle
    if (nextEp) {
      const len = diffDaysISO(ep.startDate, nextEp.startDate);
      for (let offset = 0; offset < len; offset++) {
        const iso = addDaysISO(ep.startDate, offset);
        const m = ensureDateMeta(iso);
        m.cycleDay = offset + 1;
        if (!m.phase) m.phase = offset < ep.durationDays ? 'menstrual' : 'follicular';
      }
    }
  }

  // 2. Active cycle state, ongoing period projection, and 6-cycle forward projections
  let predictedStart = null;
  let probableRangeStart = null;
  let probableRangeEnd = null;
  let ovulationDate = null;
  let fertileStart = null;
  let fertileEnd = null;
  let ongoingProjectedDates = [];
  let isInActivePeriod = false;
  let activePeriodConfirmed = false;
  let activePeriodDay = null;
  let currentCycleDay = null;
  let currentCycleHasEmergencyPill = false;
  let currentCycleIsAltered = false;
  let daysUntilNext = null;
  let delayDays = 0;
  let delayStatus = 'none'; // 'none' | 'within_variation' | 'outside_pattern'
  let currentPhaseKey = 'follicular';
  let ringProgress = 0;

  if (lastEpisode) {
    currentCycleDay = diffDaysISO(lastEpisode.startDate, referenceDate) + 1;
    const projectedPeriodEnd = addDaysISO(lastEpisode.startDate, avgPeriodDuration - 1);

    // Check emergency pill or override inside the active cycle
    currentCycleHasEmergencyPill = allLogs.some(
      (log) => log.emergency_pill && log.log_date >= lastEpisode.startDate
    );
    const activeOverride = cycleOverridesMap[lastEpisode.startDate];
    currentCycleIsAltered = Boolean(
      currentCycleHasEmergencyPill || activeOverride?.is_altered
    );

    // Ongoing period projection: if today is within [startDate .. startDate + avgPeriodDuration - 1]
    if (referenceDate >= lastEpisode.startDate && referenceDate <= projectedPeriodEnd) {
      isInActivePeriod = true;
      activePeriodDay = currentCycleDay;
      activePeriodConfirmed = Boolean(dailyLogsMap[referenceDate]?.is_period);

      // Project remaining days past lastEpisode.endDate up to projectedPeriodEnd
      const nextUnloggedStart = addDaysISO(lastEpisode.endDate, 1);
      if (nextUnloggedStart <= projectedPeriodEnd) {
        let cur = nextUnloggedStart;
        while (cur <= projectedPeriodEnd) {
          if (!dailyLogsMap[cur]?.is_period) {
            const m = ensureDateMeta(cur);
            m.isPredictedPeriod = true;
            m.isOngoingProjection = true;
            m.phase = 'menstrual';
            ongoingProjectedDates.push(cur);
          }
          cur = addDaysISO(cur, 1);
        }
      }
    } else if (dailyLogsMap[referenceDate]?.is_period) {
      // User explicitly logged period past average duration (e.g. day 6 or 7)
      isInActivePeriod = true;
      activePeriodDay = currentCycleDay;
      activePeriodConfirmed = true;
    }

    // Primary next predicted period
    predictedStart = addDaysISO(lastEpisode.startDate, predictedCycleLength);
    probableRangeStart = addDaysISO(predictedStart, -marginDays);
    probableRangeEnd = addDaysISO(predictedStart, marginDays);

    daysUntilNext = diffDaysISO(referenceDate, predictedStart);
    if (!isInActivePeriod && daysUntilNext < 0) {
      delayDays = Math.abs(daysUntilNext);
      delayStatus =
        referenceDate <= probableRangeEnd ? 'within_variation' : 'outside_pattern';
    }

    // Project current cycle (k=0) and future cycles (k=1..N)
    const totalCyclesToProject = PREDICTION_DEFAULTS.futureCyclesToProject;
    for (let k = 0; k <= totalCyclesToProject; k++) {
      const cycleStart =
        k === 0
          ? lastEpisode.startDate
          : addDaysISO(lastEpisode.startDate, k * predictedCycleLength);
      const nextStart = addDaysISO(lastEpisode.startDate, (k + 1) * predictedCycleLength);

      // Cycle-day numbering across active & projected cycles
      for (let offset = 0; offset < predictedCycleLength; offset++) {
        const iso = addDaysISO(cycleStart, offset);
        const m = ensureDateMeta(iso);
        if (m.cycleDay === null) m.cycleDay = offset + 1;
      }

      // Future predicted period circles (skip k=0 since ongoing is handled above)
      if (k > 0) {
        for (let p = 0; p < avgPeriodDuration; p++) {
          const iso = addDaysISO(cycleStart, p);
          const m = ensureDateMeta(iso);
          if (!m.isPeriod) {
            m.isPredictedPeriod = true;
            m.phase = 'menstrual';
          }
        }
      }

      // Ovulation & adaptive fertile window
      const { ovulationOffset, startOffset, endOffset } = computeFertileWindowOffsets({
        cycleLength: predictedCycleLength,
        avgPeriodDuration,
        lutealPhase,
        isIrregularMode,
        shortestValidCycle,
        longestValidCycle,
      });

      const ovDate = addDaysISO(cycleStart, ovulationOffset);
      const fertStart = addDaysISO(cycleStart, startOffset);
      const fertEnd = addDaysISO(cycleStart, endOffset);

      if (k === 0) {
        ovulationDate = ovDate;
        fertileStart = fertStart;
        fertileEnd = fertEnd;
      }

      if (cfg.show_fertile_window) {
        let cur = fertStart;
        while (cur <= fertEnd) {
          const m = ensureDateMeta(cur);
          if (!m.isPeriod && !m.isPredictedPeriod) {
            m.isFertile = true;
            m.phase = cur === ovDate ? 'ovulation' : 'fertile';
          }
          cur = addDaysISO(cur, 1);
        }
        const ovMeta = ensureDateMeta(ovDate);
        if (!ovMeta.isPeriod && !ovMeta.isPredictedPeriod) {
          ovMeta.isOvulation = true;
          ovMeta.isFertile = true;
          ovMeta.phase = 'ovulation';
        }
      }

      // Fill follicular / luteal phase labels for remaining cycle days
      for (let offset = 0; offset < predictedCycleLength; offset++) {
        const iso = addDaysISO(cycleStart, offset);
        const m = ensureDateMeta(iso);
        if (!m.phase) {
          m.phase = offset < ovulationOffset ? 'follicular' : 'luteal';
        }
      }
    }

    // Current phase & ring progress
    const todayMeta = dateMeta[referenceDate];
    if (isInActivePeriod) {
      currentPhaseKey = 'menstrual';
      ringProgress = clamp(activePeriodDay / Math.max(avgPeriodDuration, 1), 0.12, 1);
    } else if (todayMeta?.isOvulation) {
      currentPhaseKey = 'ovulation';
      ringProgress = clamp(currentCycleDay / predictedCycleLength, 0.08, 1);
    } else if (todayMeta?.isFertile) {
      currentPhaseKey = 'fertile';
      ringProgress = clamp(currentCycleDay / predictedCycleLength, 0.08, 1);
    } else if (ovulationDate && referenceDate < ovulationDate) {
      currentPhaseKey = 'follicular';
      ringProgress = clamp(currentCycleDay / predictedCycleLength, 0.06, 1);
    } else {
      currentPhaseKey = 'luteal';
      ringProgress = clamp(currentCycleDay / predictedCycleLength, 0.08, 1);
    }
  }

  return {
    referenceDate,
    episodes,
    completedCycles,
    validCycles,
    lastEpisode,
    stats: {
      avgCycleLength: predictedCycleLength,
      weightedAvgRaw: Number(weightedAvgRaw.toFixed(2)),
      overallMedian,
      avgPeriodDuration,
      sigma: Number(sigma.toFixed(2)),
      marginDays,
      isIrregularMode,
      shortestValidCycle,
      longestValidCycle,
      totalEpisodes: episodes.length,
      validCyclesCount: validCycles.length,
      alteredCyclesCount,
      loggedEmergencyPillCount: loggedEmergencyPillDates.length,
      pillOverridesCount: pillAssociatedOverrides.length,
      totalPillEventsCount: Math.max(
        loggedEmergencyPillDates.length,
        pillAssociatedOverrides.length
      ),
    },
    current: {
      isInActivePeriod,
      activePeriodConfirmed,
      activePeriodDay,
      ongoingProjectedDates,
      currentCycleDay,
      predictedStart,
      probableRangeStart,
      probableRangeEnd,
      ovulationDate,
      fertileStart,
      fertileEnd,
      daysUntilNext,
      delayDays,
      delayStatus,
      currentCycleHasEmergencyPill,
      currentCycleIsAltered,
      phaseKey: currentPhaseKey,
      phaseLabel: PHASE_META[currentPhaseKey]?.label || 'Ciclo activo',
      phaseTone: PHASE_META[currentPhaseKey]?.tone || 'neutral',
      ringProgress,
    },
    dateMeta,
  };
}
