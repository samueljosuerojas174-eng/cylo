/* ============================================================================
   Cylo Irregular-Cycle Prediction & Ovulation Engine v2.0 (Pure ES Module)
   - True Period vs Spotting vs Withdrawal bleed separation
   - 1-Day ("Day 1 only") period protection (anchors cycle without shrinking duration)
   - EWMA (alpha = 0.38) central forecast with post-contraceptive milestone weighting
   - Double-band range: tight recent trend window + asymmetric P10-P90 extended range
   - Live walk-forward accuracy backtesting (MAE, +-3d hit rate, P10-P90 coverage)
   - Personal pre-period symptom & mood pattern detector (-3..0 days before Day 1)
   - Copper IUD 6-month adaptation timeline metadata
   ============================================================================ */

import {
  PREDICTION_DEFAULTS,
  DEFAULT_PROFILE,
  SYMPTOM_OPTIONS,
  MOOD_OPTIONS,
  PHASE_META,
  getTodayISO,
  addDaysISO,
  diffDaysISO,
  formatSpanishShortDate,
  formatSpanishRange,
  clamp,
} from './1-config.js';

const SYMPTOM_LABEL_BY_ID = Object.fromEntries(SYMPTOM_OPTIONS.map((o) => [o.id, o.label]));
const MOOD_LABEL_BY_ID = Object.fromEntries(MOOD_OPTIONS.map((o) => [o.id, o.label]));

/**
 * Determine whether a daily log entry represents non-cycle-resetting spotting.
 */
export function isSpottingEntry(entry) {
  if (!entry || !entry.log_date) return false;
  if (entry.bleeding_type === 'spotting') return true;
  if (!entry.bleeding_type && entry.flow_level === 'spotting') return true;
  return false;
}

/**
 * Determine whether a daily log entry counts as period/withdrawal bleeding (excludes spotting).
 */
export function isPeriodBleedingEntry(entry) {
  if (!entry || !entry.log_date) return false;
  if (entry.bleeding_type === 'spotting') return false;
  if (!entry.bleeding_type && entry.flow_level === 'spotting') return false;
  return Boolean(entry.is_period === true);
}

/**
 * Determine whether a bleeding entry is explicitly tagged as pill/withdrawal bleeding.
 */
export function isWithdrawalBleedingEntry(entry) {
  return Boolean(isPeriodBleedingEntry(entry) && entry.bleeding_type === 'withdrawal');
}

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
 * Compute exact percentile (0..1) via linear interpolation (R-7 / PERCENTILE.INC).
 */
export function computePercentile(values, percentile) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0];
  const p = clamp(percentile, 0, 1);
  const pos = p * (sorted.length - 1);
  const lower = Math.floor(pos);
  const frac = pos - lower;
  const upper = Math.min(lower + 1, sorted.length - 1);
  return sorted[lower] + frac * (sorted[upper] - sorted[lower]);
}

/**
 * Compute unweighted population standard deviation of a numeric array.
 */
function computeStdDev(values) {
  if (values.length < 2) return 0;
  const mean = values.reduce((acc, v) => acc + v, 0) / values.length;
  const variance =
    values.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / values.length;
  return Math.sqrt(variance);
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
 * Compute EWMA central cycle length forecast (alpha = 0.38).
 * When contraceptiveStartDate is provided and >= 3 valid cycles exist on/after it,
 * smoothly re-weights in favor of post-milestone cycles while preserving stability.
 */
export function computeEwmaForecast(
  validCycles,
  {
    alpha = PREDICTION_DEFAULTS.ewmaAlpha,
    contraceptiveStartDate = null,
    postThreshold = PREDICTION_DEFAULTS.iudPostCyclesThreshold,
  } = {}
) {
  if (!validCycles || validCycles.length === 0) {
    return PREDICTION_DEFAULTS.defaultCycleLength;
  }

  const runEwmaSeries = (lengths, initialSeed = lengths[0]) => {
    let ewma = initialSeed;
    for (let i = 1; i < lengths.length; i++) {
      ewma = alpha * lengths[i] + (1 - alpha) * ewma;
    }
    return ewma;
  };

  if (contraceptiveStartDate && /^\d{4}-\d{2}-\d{2}$/.test(contraceptiveStartDate)) {
    const preCycles = validCycles.filter((c) => c.startDate < contraceptiveStartDate);
    const postCycles = validCycles.filter((c) => c.startDate >= contraceptiveStartDate);

    if (postCycles.length >= postThreshold) {
      const postLengths = postCycles.map((c) => c.cycleLength);
      if (preCycles.length === 0) {
        return runEwmaSeries(postLengths);
      }
      const preEwma = runEwmaSeries(preCycles.map((c) => c.cycleLength));
      const smoothSeed = 0.25 * preEwma + 0.75 * postLengths[0];
      return runEwmaSeries(postLengths, smoothSeed);
    }
  }

  return runEwmaSeries(validCycles.map((c) => c.cycleLength));
}

/**
 * Compute tight recent-trend margin and asymmetric P10-P90 extended cycle day bounds.
 */
function computeDoubleBandStats(validCycles, predictedCycleLength) {
  const validLengths = validCycles.map((c) => c.cycleLength);
  const recentLengths = validLengths.slice(-PREDICTION_DEFAULTS.recentCyclesWindow);
  const recentSigma = recentLengths.length >= 2 ? computeStdDev(recentLengths) : 0;

  let recentMarginDays = 2;
  if (recentLengths.length >= 2) {
    if (recentSigma < PREDICTION_DEFAULTS.irregularSigmaThreshold) {
      // Steady recent cycles: tight +-1 to +-3 day primary window
      recentMarginDays = clamp(
        Math.round(recentSigma * 1.4),
        PREDICTION_DEFAULTS.minRecentMarginDays,
        PREDICTION_DEFAULTS.maxSteadyRecentMarginDays
      );
    } else {
      recentMarginDays = clamp(Math.round(recentSigma), 3, 5);
    }
  }

  const rawP10 =
    validLengths.length >= 2
      ? computePercentile(validLengths, 0.1)
      : predictedCycleLength - recentMarginDays - 2;
  const rawP90 =
    validLengths.length >= 2
      ? computePercentile(validLengths, 0.9)
      : predictedCycleLength + recentMarginDays + 2;

  const p10CycleDays = clamp(
    Math.min(Math.round(rawP10), predictedCycleLength - recentMarginDays),
    18,
    60
  );
  const p90CycleDays = clamp(
    Math.max(Math.round(rawP90), predictedCycleLength + recentMarginDays),
    18,
    65
  );

  return {
    recentSigma,
    recentMarginDays,
    rawP10,
    rawP90,
    p10CycleDays,
    p90CycleDays,
  };
}

/**
 * Live causal walk-forward backtest across valid cycles (starts once >= 3 prior valid cycles exist).
 */
export function computeWalkForwardBacktest(validCycles, contraceptiveStartDate = null) {
  if (!Array.isArray(validCycles) || validCycles.length < 4) {
    return {
      hasEnoughData: false,
      evaluatedCount: 0,
      maeLast6: null,
      maeOverall: null,
      within3DaysPct: null,
      within3DaysLast6Pct: null,
      rangeCoveragePct: null,
      records: [],
    };
  }

  const records = [];
  for (let t = 3; t < validCycles.length; t++) {
    const priorValid = validCycles.slice(0, t);
    const target = validCycles[t];
    const causalMilestone =
      contraceptiveStartDate && contraceptiveStartDate <= priorValid[priorValid.length - 1].startDate
        ? contraceptiveStartDate
        : null;

    const ewmaRaw = computeEwmaForecast(priorValid, {
      alpha: PREDICTION_DEFAULTS.ewmaAlpha,
      contraceptiveStartDate: causalMilestone,
    });
    const predictedLen = clamp(Math.round(ewmaRaw), 21, 60);
    const bands = computeDoubleBandStats(priorValid, predictedLen);

    const actualLen = target.cycleLength;
    const absError = Math.abs(actualLen - predictedLen);
    const within3Days = absError <= 3;
    const insideExtendedRange =
      actualLen >= bands.p10CycleDays && actualLen <= bands.p90CycleDays;

    records.push({
      startDate: target.startDate,
      actualLength: actualLen,
      predictedLength: predictedLen,
      p10Days: bands.p10CycleDays,
      p90Days: bands.p90CycleDays,
      absError,
      within3Days,
      insideExtendedRange,
    });
  }

  const last6 = records.slice(-6);
  const maeOverall = Number(
    (records.reduce((sum, r) => sum + r.absError, 0) / records.length).toFixed(1)
  );
  const maeLast6 = Number(
    (last6.reduce((sum, r) => sum + r.absError, 0) / last6.length).toFixed(1)
  );
  const within3DaysPct = Math.round(
    (records.filter((r) => r.within3Days).length / records.length) * 100
  );
  const within3DaysLast6Pct = Math.round(
    (last6.filter((r) => r.within3Days).length / last6.length) * 100
  );
  const rangeCoveragePct = Math.round(
    (records.filter((r) => r.insideExtendedRange).length / records.length) * 100
  );

  return {
    hasEnoughData: true,
    evaluatedCount: records.length,
    maeLast6,
    maeOverall,
    within3DaysPct,
    within3DaysLast6Pct,
    rangeCoveragePct,
    records,
  };
}

/**
 * Analyze recurring symptoms & moods in the [-3 .. 0] day window prior to confirmed period starts.
 * Surfaces signals appearing in >= 2 distinct true period cycles.
 */
export function computeSymptomPatterns(episodes, dailyLogsMap = {}) {
  const trueEpisodes = (episodes || []).filter((ep) => !ep.isWithdrawal);
  if (trueEpisodes.length < 2) return [];

  const tracker = new Map();

  for (const ep of trueEpisodes) {
    const seenInEpisode = new Set();
    for (let offset = -3; offset <= 0; offset++) {
      const iso = addDaysISO(ep.startDate, offset);
      const log = dailyLogsMap[iso];
      if (!log) continue;

      const daysBefore = Math.abs(offset);
      const signals = [
        ...(Array.isArray(log.symptoms)
          ? log.symptoms.map((id) => ({ key: `symptom:${id}`, id, kind: 'symptom', label: SYMPTOM_LABEL_BY_ID[id] || id }))
          : []),
        ...(Array.isArray(log.moods)
          ? log.moods.map((id) => ({ key: `mood:${id}`, id, kind: 'mood', label: MOOD_LABEL_BY_ID[id] || id }))
          : []),
      ];

      for (const sig of signals) {
        if (!sig.id) continue;
        let rec = tracker.get(sig.key);
        if (!rec) {
          rec = {
            id: sig.id,
            kind: sig.kind,
            label: sig.label,
            episodesSet: new Set(),
            daysBeforeList: [],
          };
          tracker.set(sig.key, rec);
        }
        if (!seenInEpisode.has(sig.key)) {
          seenInEpisode.add(sig.key);
          rec.episodesSet.add(ep.startDate);
        }
        rec.daysBeforeList.push(daysBefore);
      }
    }
  }

  const patterns = [];
  for (const rec of tracker.values()) {
    const cyclesCount = rec.episodesSet.size;
    if (cyclesCount < 2) continue;

    const preDays = rec.daysBeforeList.filter((d) => d > 0);
    let minDaysBefore = 0;
    let maxDaysBefore = 0;
    let summary = '';

    if (preDays.length > 0) {
      minDaysBefore = Math.min(...preDays);
      maxDaysBefore = Math.max(...preDays);
      if (minDaysBefore === maxDaysBefore) {
        summary = `${rec.label} suele aparecer ${minDaysBefore} ${
          minDaysBefore === 1 ? 'día' : 'días'
        } antes del Día 1`;
      } else {
        summary = `${rec.label} suele aparecer ${minDaysBefore}–${maxDaysBefore} días antes del Día 1`;
      }
    } else {
      summary = `${rec.label} suele aparecer al iniciar el Día 1`;
    }

    patterns.push({
      id: rec.id,
      kind: rec.kind,
      label: rec.label,
      cyclesCount,
      totalEvaluatedCycles: trueEpisodes.length,
      prevalencePct: Math.round((cyclesCount / trueEpisodes.length) * 100),
      minDaysBefore,
      maxDaysBefore,
      summary,
    });
  }

  patterns.sort((a, b) => {
    if (b.cyclesCount !== a.cyclesCount) return b.cyclesCount - a.cyclesCount;
    if (a.kind !== b.kind) return a.kind === 'symptom' ? -1 : 1;
    return a.label.localeCompare(b.label, 'es');
  });

  return patterns.slice(0, 6);
}

/**
 * Compute contraceptive timeline & Copper IUD 6-month adaptation status.
 */
export function computeContraceptiveMeta(profile = DEFAULT_PROFILE, referenceDate = getTodayISO()) {
  const method = profile?.contraceptive_method || 'none';
  const rawStart =
    typeof profile?.contraceptive_start_date === 'string'
      ? profile.contraceptive_start_date.trim().slice(0, 10)
      : null;
  const startDate = rawStart && /^\d{4}-\d{2}-\d{2}$/.test(rawStart) ? rawStart : null;
  const isCopperIud = method === 'copper_iud';

  if (!startDate) {
    return {
      method,
      startDate: null,
      isCopperIud,
      isInAdaptation: false,
      adaptationMonth: null,
      totalAdaptationMonths: PREDICTION_DEFAULTS.iudAdaptationMonths,
      pillLabel: '',
      noteText: '',
    };
  }

  const [sy, sm, sd] = startDate.split('-').map(Number);
  const [ry, rm, rd] = referenceDate.split('-').map(Number);
  const monthsElapsed = (ry - sy) * 12 + (rm - sm) - (rd < sd ? 1 : 0);
  const totalMonths = PREDICTION_DEFAULTS.iudAdaptationMonths || 6;

  const isInAdaptation =
    isCopperIud && startDate <= referenceDate && monthsElapsed >= 0 && monthsElapsed < totalMonths;
  const adaptationMonth = isInAdaptation ? monthsElapsed + 1 : null;

  return {
    method,
    startDate,
    isCopperIud,
    isInAdaptation,
    adaptationMonth,
    totalAdaptationMonths: totalMonths,
    pillLabel: isInAdaptation
      ? `Adaptación DIU de cobre • Mes ${adaptationMonth} de ${totalMonths}`
      : '',
    noteText: isInAdaptation
      ? 'Durante los primeros 6 meses es normal notar flujo más abundante o manchado intermenstrual. Regístralo como Manchado para mantener intactos tus cálculos.'
      : '',
  };
}

/**
 * Group consecutive true period / withdrawal bleeding dates into discrete episodes.
 * Spotting-only dates NEVER create an episode or reset Day 1; mid-period spotting
 * between two adjacent period days of the same type bridges smoothly without splitting.
 */
export function groupPeriodEpisodes(dailyLogsMap) {
  const map = dailyLogsMap || {};
  const bleedingEntries = Object.values(map)
    .filter(isPeriodBleedingEntry)
    .sort((a, b) => a.log_date.localeCompare(b.log_date));

  const episodes = [];
  for (const entry of bleedingEntries) {
    const dateIso = entry.log_date;
    const entryIsWithdrawal = isWithdrawalBleedingEntry(entry);
    const last = episodes[episodes.length - 1];

    let canMergeWithLast = false;
    if (last && last.isWithdrawal === entryIsWithdrawal) {
      const gap = diffDaysISO(last.endDate, dateIso);
      if (gap === 1) {
        canMergeWithLast = true;
      } else if (gap > 1 && gap <= 3) {
        // Bridge if every intermediate day is logged as spotting (prevents splitting one period)
        let allIntermediateSpotting = true;
        for (let step = 1; step < gap; step++) {
          const midIso = addDaysISO(last.endDate, step);
          if (!isSpottingEntry(map[midIso])) {
            allIntermediateSpotting = false;
            break;
          }
        }
        canMergeWithLast = allIntermediateSpotting;
      }
    }

    if (canMergeWithLast) {
      last.endDate = dateIso;
      last.dates.push(dateIso);
      last.durationDays = diffDaysISO(last.startDate, last.endDate) + 1;
      last.isSingleDay = last.durationDays === 1;
    } else {
      episodes.push({
        id: dateIso,
        startDate: dateIso,
        endDate: dateIso,
        durationDays: 1,
        dates: [dateIso],
        isWithdrawal: entryIsWithdrawal,
        isSingleDay: true,
      });
    }
  }
  return episodes;
}

/**
 * Compute average period duration while excluding withdrawal episodes AND excluding
 * single-day ("Day 1 only", duration === 1) episodes whenever multi-day episodes exist
 * (and preserving the 5-day default if only single-day starts exist).
 */
function computeEffectivePeriodDuration(episodesPool, cfg) {
  if (!cfg.auto_calculate && Number(cfg.period_length_override) > 0) {
    return clamp(Math.round(Number(cfg.period_length_override)), 1, 15);
  }

  const normalPool = (episodesPool || []).filter((ep) => !ep.isWithdrawal);
  const multiDayPool = normalPool.filter((ep) => ep.durationDays > 1);
  if (multiDayPool.length === 0) {
    return PREDICTION_DEFAULTS.defaultPeriodLength;
  }

  const recentMultiDay = multiDayPool.slice(-PREDICTION_DEFAULTS.recentEpisodesWindow);
  const totalDays = recentMultiDay.reduce((sum, ep) => sum + ep.durationDays, 0);
  return clamp(Math.round(totalDays / recentMultiDay.length), 1, 12);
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
    let rawStart = Math.max(avgPeriodDuration, shortestValidCycle - 18 - 1);
    let rawEnd = Math.min(cycleLength - 3, longestValidCycle - 11 - 1);

    if (rawEnd < ovulationOffset) rawEnd = ovulationOffset + 1;
    if (rawStart > ovulationOffset) rawStart = Math.max(avgPeriodDuration, ovulationOffset - 5);

    const maxSpan = PREDICTION_DEFAULTS.maxFertileWindowDays;
    if (rawEnd - rawStart + 1 > maxSpan) {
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
    startOffset = Math.max(avgPeriodDuration, ovulationOffset - 5);
    endOffset = Math.min(cycleLength - 3, ovulationOffset + 1);
  }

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

  const contraceptiveMeta = computeContraceptiveMeta(cfg, referenceDate);
  const allLogs = Object.values(dailyLogsMap || {});
  const episodes = groupPeriodEpisodes(dailyLogsMap);

  // Determine the active baseline anchor episode:
  // A trailing withdrawal bleed does NOT reset the normal baseline anchor unless
  // no prior normal period exists or > 60 days have elapsed without another normal period.
  const rawLastEpisode = episodes.length ? episodes[episodes.length - 1] : null;
  const lastNormalEpisode = [...episodes].reverse().find((ep) => !ep.isWithdrawal) || null;

  let anchorEpisode = rawLastEpisode;
  let trailingWithdrawalEpisodes = [];
  if (rawLastEpisode && rawLastEpisode.isWithdrawal && lastNormalEpisode) {
    const daysSinceLastNormal = diffDaysISO(lastNormalEpisode.startDate, referenceDate);
    if (daysSinceLastNormal <= PREDICTION_DEFAULTS.maxValidCycle) {
      anchorEpisode = lastNormalEpisode;
      const anchorIdx = episodes.indexOf(lastNormalEpisode);
      trailingWithdrawalEpisodes = episodes.slice(anchorIdx + 1);
    }
  }

  const priorEpisodesBeforeAnchor = anchorEpisode
    ? episodes.slice(0, episodes.indexOf(anchorEpisode))
    : [];

  const prelimPeriodDuration = computeEffectivePeriodDuration(priorEpisodesBeforeAnchor, cfg);
  const anchorLooksOngoing = Boolean(
    anchorEpisode &&
      !anchorEpisode.isWithdrawal &&
      referenceDate >= anchorEpisode.startDate &&
      referenceDate <= addDaysISO(anchorEpisode.startDate, prelimPeriodDuration - 1) &&
      anchorEpisode.durationDays < prelimPeriodDuration
  );

  const completedEpisodesForDuration =
    anchorLooksOngoing && priorEpisodesBeforeAnchor.length > 0
      ? priorEpisodesBeforeAnchor
      : episodes.filter((ep) => !trailingWithdrawalEpisodes.includes(ep));

  const avgPeriodDuration = computeEffectivePeriodDuration(completedEpisodesForDuration, cfg);

  // Build completed cycles between consecutive episodes (excluding trailing in-cycle withdrawal bleeds)
  const episodesForCompletedCycles =
    trailingWithdrawalEpisodes.length > 0
      ? episodes.slice(0, episodes.indexOf(anchorEpisode) + 1)
      : episodes;

  const completedCycles = [];
  for (let i = 0; i < episodesForCompletedCycles.length - 1; i++) {
    const currentEp = episodesForCompletedCycles[i];
    const nextEp = episodesForCompletedCycles[i + 1];
    const startDate = currentEp.startDate;
    const endDate = addDaysISO(nextEp.startDate, -1);
    const cycleLength = diffDaysISO(startDate, nextEp.startDate);

    const pillDates = allLogs
      .filter(
        (log) =>
          log &&
          log.emergency_pill &&
          log.log_date >= startDate &&
          log.log_date <= endDate
      )
      .map((log) => log.log_date)
      .sort();

    const hasEmergencyPill = pillDates.length > 0;
    const isWithdrawalEpisode = Boolean(currentEp.isWithdrawal);
    const interruptedByWithdrawal = Boolean(nextEp.isWithdrawal);
    const override = cycleOverridesMap[startDate] || null;
    const nextOverride = cycleOverridesMap[nextEp.startDate] || null;
    const isManualAltered = Boolean(override && override.is_altered);
    const isOutlierShort = cycleLength < PREDICTION_DEFAULTS.minValidCycle;
    const isOutlierLong = cycleLength > PREDICTION_DEFAULTS.maxValidCycle;
    const isOutlierLength = isOutlierShort || isOutlierLong;

    const isAltered =
      isManualAltered ||
      isWithdrawalEpisode ||
      interruptedByWithdrawal ||
      hasEmergencyPill ||
      isOutlierLength;

    let alterationReason = '';
    if (isManualAltered && override.alteration_reason) {
      alterationReason = override.alteration_reason;
    } else if (isWithdrawalEpisode) {
      alterationReason = 'Sangrado por pastilla / retirada';
    } else if (interruptedByWithdrawal) {
      alterationReason = 'Ciclo interrumpido por sangrado de pastilla / retirada';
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
      isSingleDayStart: currentEp.isSingleDay,
      isWithdrawalEpisode,
      cycleLength,
      hasEmergencyPill,
      pillDates,
      isManualAltered,
      isOutlierLength,
      isAltered,
      alterationReason,
    });
  }

  // Filter out altered, withdrawal, and outlier cycles for baseline statistics
  const validCycles = completedCycles.filter((c) => !c.isAltered);
  const validLengths = validCycles.map((c) => c.cycleLength);

  let ewmaRaw = PREDICTION_DEFAULTS.defaultCycleLength;
  let overallMedian = PREDICTION_DEFAULTS.defaultCycleLength;
  let predictedCycleLength = PREDICTION_DEFAULTS.defaultCycleLength;
  let sigma = 0;

  if (!cfg.auto_calculate && Number(cfg.cycle_length_override) > 0) {
    predictedCycleLength = clamp(Math.round(Number(cfg.cycle_length_override)), 18, 60);
    ewmaRaw = predictedCycleLength;
    overallMedian = validLengths.length ? computeMedian(validLengths) : predictedCycleLength;
    sigma = validLengths.length >= 2 ? computeWeightedStdDev(validLengths) : 0;
  } else if (validCycles.length > 0) {
    ewmaRaw = computeEwmaForecast(validCycles, {
      alpha: PREDICTION_DEFAULTS.ewmaAlpha,
      contraceptiveStartDate: contraceptiveMeta.startDate,
    });
    overallMedian = computeMedian(validLengths);
    predictedCycleLength = clamp(Math.round(ewmaRaw), 21, 60);
    sigma = computeWeightedStdDev(validLengths);
  }

  const bandStats = computeDoubleBandStats(validCycles, predictedCycleLength);
  const marginDays = clamp(
    Math.round(sigma),
    PREDICTION_DEFAULTS.minMarginDays,
    PREDICTION_DEFAULTS.maxMarginDays
  );
  const isIrregularMode = sigma >= PREDICTION_DEFAULTS.irregularSigmaThreshold;
  const shortestValidCycle = validLengths.length ? Math.min(...validLengths) : predictedCycleLength;
  const longestValidCycle = validLengths.length ? Math.max(...validLengths) : predictedCycleLength;

  // Live walk-forward accuracy metrics & recurring pre-period symptom patterns
  const backtest = computeWalkForwardBacktest(validCycles, contraceptiveMeta.startDate);
  const symptomPatterns = computeSymptomPatterns(episodes, dailyLogsMap);

  const loggedEmergencyPillDates = allLogs
    .filter((l) => Boolean(l && l.emergency_pill))
    .map((l) => l.log_date);
  const withdrawalEpisodeCount = episodes.filter((ep) => ep.isWithdrawal).length;
  const pillAssociatedOverrides = Object.values(cycleOverridesMap || {}).filter(
    (ov) =>
      ov &&
      ov.is_altered &&
      /pastilla|emergencia|retirada/i.test(ov.alteration_reason || '')
  );
  const alteredCyclesCount = completedCycles.filter((c) => c.isAltered).length;

  // Build per-date metadata map for fast calendar & strip rendering
  const dateMeta = {};
  const ensureDateMeta = (iso) => {
    if (!dateMeta[iso]) {
      dateMeta[iso] = {
        date: iso,
        isPeriod: false,
        isSpotting: false,
        isWithdrawal: false,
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

  // Mark spotting days distinctly (never starts a cycle or marks isPeriod)
  for (const log of allLogs) {
    if (isSpottingEntry(log)) {
      const m = ensureDateMeta(log.log_date);
      m.isSpotting = true;
    }
  }

  // 1. Mark all historical confirmed periods & withdrawal bleeds
  for (let i = 0; i < episodes.length; i++) {
    const ep = episodes[i];
    const epOverride = cycleOverridesMap[ep.startDate];
    const cycleRecord = completedCycles.find((c) => c.startDate === ep.startDate) || null;
    const epAltered = Boolean(ep.isWithdrawal || epOverride?.is_altered || cycleRecord?.isAltered);

    for (const d of ep.dates) {
      const m = ensureDateMeta(d);
      m.isPeriod = true;
      m.isSpotting = false;
      m.isWithdrawal = Boolean(ep.isWithdrawal || isWithdrawalBleedingEntry(dailyLogsMap[d]));
      m.isAlteredEpisode = epAltered;
      m.phase = 'menstrual';
    }
  }

  // Assign 1-based cycle day numbers across historical completed cycles
  for (const c of completedCycles) {
    for (let offset = 0; offset < c.cycleLength; offset++) {
      const iso = addDaysISO(c.startDate, offset);
      const m = ensureDateMeta(iso);
      m.cycleDay = offset + 1;
      if (!m.phase) m.phase = offset < c.periodDuration ? 'menstrual' : 'follicular';
    }
  }

  // 2. Active cycle state, ongoing period projection, double-band ranges, and 6-cycle forward projections
  let predictedStart = null;
  let recentWindowStart = null;
  let recentWindowEnd = null;
  let extendedRangeStart = null;
  let extendedRangeEnd = null;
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
  let currentCycleHasWithdrawal = trailingWithdrawalEpisodes.length > 0;
  let currentCycleIsAltered = false;
  let daysUntilNext = null;
  let delayDays = 0;
  let delayStatus = 'none'; // 'none' | 'within_recent_trend' | 'within_extended_range' | 'outside_pattern'
  let currentPhaseKey = 'follicular';
  let ringProgress = 0;

  if (anchorEpisode) {
    currentCycleDay = diffDaysISO(anchorEpisode.startDate, referenceDate) + 1;
    const projectedPeriodEnd = addDaysISO(anchorEpisode.startDate, avgPeriodDuration - 1);

    currentCycleHasEmergencyPill = allLogs.some(
      (log) => log && log.emergency_pill && log.log_date >= anchorEpisode.startDate
    );
    const activeOverride = cycleOverridesMap[anchorEpisode.startDate];
    currentCycleIsAltered = Boolean(
      currentCycleHasEmergencyPill ||
        currentCycleHasWithdrawal ||
        anchorEpisode.isWithdrawal ||
        activeOverride?.is_altered
    );

    const todayEntry = dailyLogsMap[referenceDate];
    const todayIsTruePeriod = Boolean(
      isPeriodBleedingEntry(todayEntry) && !isWithdrawalBleedingEntry(todayEntry)
    );

    // Ongoing period projection from Day 1 (including 1-day "Me llego hoy" logs)
    if (
      !anchorEpisode.isWithdrawal &&
      referenceDate >= anchorEpisode.startDate &&
      referenceDate <= projectedPeriodEnd
    ) {
      isInActivePeriod = true;
      activePeriodDay = currentCycleDay;
      activePeriodConfirmed = todayIsTruePeriod;

      const nextUnloggedStart = addDaysISO(anchorEpisode.endDate, 1);
      if (nextUnloggedStart <= projectedPeriodEnd) {
        let cur = nextUnloggedStart;
        while (cur <= projectedPeriodEnd) {
          if (!isPeriodBleedingEntry(dailyLogsMap[cur])) {
            const m = ensureDateMeta(cur);
            m.isPredictedPeriod = true;
            m.isOngoingProjection = true;
            m.phase = 'menstrual';
            ongoingProjectedDates.push(cur);
          }
          cur = addDaysISO(cur, 1);
        }
      }
    } else if (
      todayIsTruePeriod &&
      anchorEpisode === rawLastEpisode
    ) {
      isInActivePeriod = true;
      activePeriodDay = currentCycleDay;
      activePeriodConfirmed = true;
    }

    // EWMA central prediction + Double-Band ranges anchored to anchorEpisode.startDate
    predictedStart = addDaysISO(anchorEpisode.startDate, predictedCycleLength);
    recentWindowStart = addDaysISO(predictedStart, -bandStats.recentMarginDays);
    recentWindowEnd = addDaysISO(predictedStart, bandStats.recentMarginDays);
    extendedRangeStart = addDaysISO(anchorEpisode.startDate, bandStats.p10CycleDays);
    extendedRangeEnd = addDaysISO(anchorEpisode.startDate, bandStats.p90CycleDays);

    // Keep legacy aliases pointing to primary recent trend window / extended bounds cleanly
    probableRangeStart = recentWindowStart;
    probableRangeEnd = extendedRangeEnd;

    daysUntilNext = diffDaysISO(referenceDate, predictedStart);
    if (!isInActivePeriod && daysUntilNext < 0) {
      delayDays = Math.abs(daysUntilNext);
      if (referenceDate <= recentWindowEnd) {
        delayStatus = 'within_recent_trend';
      } else if (referenceDate <= extendedRangeEnd) {
        delayStatus = 'within_extended_range';
      } else {
        delayStatus = 'outside_pattern';
      }
    }

    // Project current cycle (k=0) and future cycles (k=1..N)
    const totalCyclesToProject = PREDICTION_DEFAULTS.futureCyclesToProject;
    for (let k = 0; k <= totalCyclesToProject; k++) {
      const cycleStart =
        k === 0
          ? anchorEpisode.startDate
          : addDaysISO(anchorEpisode.startDate, k * predictedCycleLength);

      for (let offset = 0; offset < predictedCycleLength; offset++) {
        const iso = addDaysISO(cycleStart, offset);
        const m = ensureDateMeta(iso);
        if (m.cycleDay === null) m.cycleDay = offset + 1;
      }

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

      for (let offset = 0; offset < predictedCycleLength; offset++) {
        const iso = addDaysISO(cycleStart, offset);
        const m = ensureDateMeta(iso);
        if (!m.phase) {
          m.phase = offset < ovulationOffset ? 'follicular' : 'luteal';
        }
      }
    }

    // Ensure cycleDay continues incrementing past predictedCycleLength during late/extended cycles
    if (currentCycleDay > predictedCycleLength) {
      for (let offset = predictedCycleLength; offset < currentCycleDay; offset++) {
        const iso = addDaysISO(anchorEpisode.startDate, offset);
        const m = ensureDateMeta(iso);
        if (m.cycleDay === null || iso <= referenceDate) {
          m.cycleDay = offset + 1;
        }
      }
    }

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
    lastEpisode: anchorEpisode,
    rawLastEpisode,
    contraceptiveMeta,
    backtest,
    symptomPatterns,
    stats: {
      avgCycleLength: predictedCycleLength,
      ewmaRaw: Number(ewmaRaw.toFixed(2)),
      weightedAvgRaw: Number(ewmaRaw.toFixed(2)),
      overallMedian,
      avgPeriodDuration,
      sigma: Number(sigma.toFixed(2)),
      recentSigma: Number(bandStats.recentSigma.toFixed(2)),
      recentMarginDays: bandStats.recentMarginDays,
      p10CycleDays: bandStats.p10CycleDays,
      p90CycleDays: bandStats.p90CycleDays,
      marginDays,
      isIrregularMode,
      shortestValidCycle,
      longestValidCycle,
      totalEpisodes: episodes.length,
      validCyclesCount: validCycles.length,
      alteredCyclesCount,
      withdrawalEpisodesCount: withdrawalEpisodeCount,
      loggedEmergencyPillCount: loggedEmergencyPillDates.length,
      pillOverridesCount: pillAssociatedOverrides.length,
      totalPillEventsCount: Math.max(
        loggedEmergencyPillDates.length + withdrawalEpisodeCount,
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
      recentWindowStart,
      recentWindowEnd,
      extendedRangeStart,
      extendedRangeEnd,
      probableRangeStart,
      probableRangeEnd,
      ovulationDate,
      fertileStart,
      fertileEnd,
      daysUntilNext,
      delayDays,
      delayStatus,
      currentCycleHasEmergencyPill,
      currentCycleHasWithdrawal,
      currentCycleIsAltered,
      phaseKey: currentPhaseKey,
      phaseLabel: PHASE_META[currentPhaseKey]?.label || 'Ciclo activo',
      phaseTone: PHASE_META[currentPhaseKey]?.tone || 'neutral',
      ringProgress,
    },
    dateMeta,
  };
}

/**
 * Compute Flo-style Hero presentation, phase choreography, and pregnancy-chance
 * context for ANY selected date (past, today, or future projected cycle).
 */
export function getDayInsight(
  predictions,
  targetDateIso = getTodayISO(),
  dailyLogsMap = {},
  profile = DEFAULT_PROFILE
) {
  const pred = predictions || computePredictions({ dailyLogsMap, profile });
  const cfg = { ...DEFAULT_PROFILE, ...(profile || {}) };
  const lutealPhase = clamp(
    Number(cfg.luteal_phase_length) || PREDICTION_DEFAULTS.defaultLutealPhase,
    10,
    16
  );

  if (!pred.lastEpisode) {
    return {
      date: targetDateIso,
      cycleDay: null,
      phaseKey: 'follicular',
      ambientPhase: 'follicular',
      tone: 'period',
      eyebrow: 'Ciclo',
      value: 'Empieza hoy',
      sizeMode: 'compact',
      subline: 'Toca Registrar periodo',
      ringProgress: 0.14,
      isPeriodDay: false,
      contextPill: {
        type: 'empty',
        label: 'Registra tu último periodo para comenzar',
        tone: 'neutral',
        showInfo: false,
      },
    };
  }

  const todayIso = pred.referenceDate || getTodayISO();
  const meta = pred.dateMeta?.[targetDateIso] || null;
  const log = dailyLogsMap?.[targetDateIso] || null;
  const avgLen = pred.stats.avgCycleLength || PREDICTION_DEFAULTS.defaultCycleLength;
  const avgPeriod = pred.stats.avgPeriodDuration || PREDICTION_DEFAULTS.defaultPeriodLength;

  // Check if date falls before earliest recorded episode
  const earliestStart = pred.episodes?.[0]?.startDate || pred.lastEpisode.startDate;
  if (targetDateIso < earliestStart) {
    return {
      date: targetDateIso,
      cycleDay: null,
      phaseKey: 'follicular',
      ambientPhase: 'follicular',
      tone: 'follicular',
      eyebrow: 'Historial',
      value: formatSpanishShortDate(targetDateIso),
      sizeMode: 'compact',
      subline: 'Antes del primer registro',
      ringProgress: 0.12,
      isPeriodDay: false,
      contextPill: {
        type: 'pregnancy_chance',
        level: 'low',
        label: 'Sin registros en esta fecha',
        tone: 'neutral',
        showInfo: false,
      },
    };
  }

  // Locate cycle context (historical completed cycle vs active/future cycle)
  let cycleStart = pred.lastEpisode.startDate;
  let nextPeriodStart = pred.current.predictedStart;
  let cycleLength = avgLen;
  let prevCycleLength = pred.completedCycles?.length
    ? pred.completedCycles[pred.completedCycles.length - 1].cycleLength
    : null;
  let ovulationDate = pred.current.ovulationDate;
  let fertileStart = pred.current.fertileStart;
  let fertileEnd = pred.current.fertileEnd;
  let periodRangeEnd = pred.lastEpisode.endDate;
  let cycleIndexFuture = 0;
  let isHistorical = false;
  let isAlteredCycle = Boolean(
    pred.current.currentCycleHasEmergencyPill || pred.current.currentCycleHasWithdrawal
  );

  const histCycle = (pred.completedCycles || []).find(
    (c) => targetDateIso >= c.startDate && targetDateIso <= c.endDate
  );

  if (histCycle) {
    isHistorical = true;
    cycleStart = histCycle.startDate;
    nextPeriodStart = histCycle.nextStartDate;
    cycleLength = histCycle.cycleLength;
    prevCycleLength =
      histCycle.index > 0 ? pred.completedCycles[histCycle.index - 1].cycleLength : null;
    periodRangeEnd = histCycle.periodEndDate;
    isAlteredCycle = Boolean(
      histCycle.isAltered && (histCycle.hasEmergencyPill || histCycle.isWithdrawalEpisode)
    );

    const offsets = computeFertileWindowOffsets({
      cycleLength: histCycle.cycleLength,
      avgPeriodDuration: Math.min(histCycle.periodDuration || avgPeriod, avgPeriod),
      lutealPhase,
      isIrregularMode: pred.stats.isIrregularMode,
      shortestValidCycle: pred.stats.shortestValidCycle,
      longestValidCycle: pred.stats.longestValidCycle,
    });
    ovulationDate = addDaysISO(cycleStart, offsets.ovulationOffset);
    fertileStart = addDaysISO(cycleStart, offsets.startOffset);
    fertileEnd = addDaysISO(cycleStart, offsets.endOffset);
  } else {
    const daysFromAnchor = diffDaysISO(pred.lastEpisode.startDate, targetDateIso);
    const activeLate = targetDateIso <= todayIso && targetDateIso >= pred.current.predictedStart;

    if (!activeLate && daysFromAnchor >= avgLen) {
      cycleIndexFuture = Math.floor(daysFromAnchor / avgLen);
      cycleStart = addDaysISO(pred.lastEpisode.startDate, cycleIndexFuture * avgLen);
      nextPeriodStart = addDaysISO(pred.lastEpisode.startDate, (cycleIndexFuture + 1) * avgLen);
      ovulationDate = addDaysISO(pred.current.ovulationDate, cycleIndexFuture * avgLen);
      fertileStart = addDaysISO(pred.current.fertileStart, cycleIndexFuture * avgLen);
      fertileEnd = addDaysISO(pred.current.fertileEnd, cycleIndexFuture * avgLen);
      periodRangeEnd = addDaysISO(cycleStart, avgPeriod - 1);
      prevCycleLength = avgLen;
      isAlteredCycle = false;
    } else if (pred.current.ongoingProjectedDates?.length) {
      periodRangeEnd =
        pred.current.ongoingProjectedDates[pred.current.ongoingProjectedDates.length - 1];
    }
  }

  const cycleDay = diffDaysISO(cycleStart, targetDateIso) + 1;
  const isConfirmedPeriod = Boolean(
    isPeriodBleedingEntry(log) && !isWithdrawalBleedingEntry(log)
  );
  const isProjectedPeriod = Boolean(
    !isConfirmedPeriod &&
      (meta?.isPredictedPeriod ||
        (!isHistorical &&
          cycleIndexFuture > 0 &&
          cycleDay >= 1 &&
          cycleDay <= avgPeriod))
  );
  const isPeriodDay = isConfirmedPeriod || isProjectedPeriod;

  // 1. Period Day (confirmed or projected)
  if (isPeriodDay) {
    const periodDay = clamp(cycleDay, 1, 20);
    const rangeEnd =
      periodRangeEnd && periodRangeEnd > cycleStart
        ? periodRangeEnd
        : addDaysISO(cycleStart, avgPeriod - 1);
    const subline =
      cycleIndexFuture > 0
        ? 'Periodo previsto'
        : rangeEnd > cycleStart
          ? formatSpanishRange(cycleStart, rangeEnd)
          : 'Ciclo actual';

    const showCycleDuration = periodDay === 1 && Number.isFinite(prevCycleLength) && prevCycleLength > 0;
    return {
      date: targetDateIso,
      cycleDay,
      phaseKey: 'menstrual',
      ambientPhase: isAlteredCycle ? 'altered' : 'menstrual',
      tone: isAlteredCycle ? 'amber' : 'period',
      eyebrow: 'Periodo:',
      value: `día ${periodDay}`,
      sizeMode: 'hero',
      subline,
      ringProgress: clamp(periodDay / Math.max(avgPeriod, 1), 0.14, 1),
      isPeriodDay: true,
      contextPill: showCycleDuration
        ? {
            type: 'cycle_duration',
            label: `El ciclo duró ${prevCycleLength} días`,
            tone: 'period',
            showInfo: false,
          }
        : {
            type: 'pregnancy_chance',
            level: 'low',
            label: 'Baja probabilidad de embarazo',
            tone: 'neutral',
            showInfo: true,
          },
    };
  }

  // 2. Late Period (active cycle past predicted start with no logged period)
  if (!isHistorical && cycleIndexFuture === 0 && nextPeriodStart && targetDateIso > nextPeriodStart) {
    const delayDays = diffDaysISO(nextPeriodStart, targetDateIso);
    const isOutsidePattern = Boolean(
      pred.current.extendedRangeEnd && targetDateIso > pred.current.extendedRangeEnd
    );
    return {
      date: targetDateIso,
      cycleDay,
      phaseKey: 'luteal',
      ambientPhase: isOutsidePattern || isAlteredCycle ? 'altered' : 'luteal',
      tone: isOutsidePattern || isAlteredCycle ? 'amber' : 'luteal',
      eyebrow: 'Retraso estimado',
      value: `+${delayDays} ${delayDays === 1 ? 'día' : 'días'}`,
      sizeMode: 'hero',
      subline: `Previsto ${formatSpanishShortDate(nextPeriodStart)}`,
      ringProgress: 1,
      isPeriodDay: false,
      contextPill: {
        type: 'pregnancy_chance',
        level: 'low',
        label: 'Baja probabilidad de embarazo',
        tone: 'neutral',
        showInfo: true,
      },
    };
  }

  // 3. Predicted Ovulation Day
  if (ovulationDate && (targetDateIso === ovulationDate || meta?.isOvulation)) {
    return {
      date: targetDateIso,
      cycleDay,
      phaseKey: 'ovulation',
      ambientPhase: isAlteredCycle ? 'altered' : 'ovulation',
      tone: 'fertile',
      eyebrow: 'Predicción: día de',
      value: 'ovulación',
      sizeMode: 'compact',
      subline: formatSpanishShortDate(targetDateIso),
      ringProgress: clamp(cycleDay / Math.max(cycleLength, 1), 0.12, 1),
      isPeriodDay: false,
      contextPill: {
        type: 'pregnancy_chance',
        level: 'high',
        label: 'Alta probabilidad de quedar embarazada',
        tone: 'fertile',
        showInfo: true,
      },
    };
  }

  // 4. Fertile Window (non-ovulation day)
  const inFertile = Boolean(
    meta?.isFertile || (fertileStart && fertileEnd && targetDateIso >= fertileStart && targetDateIso <= fertileEnd)
  );
  if (inFertile && ovulationDate) {
    const daysToOv = diffDaysISO(targetDateIso, ovulationDate);
    const isHighChance = daysToOv >= 0 && daysToOv <= 2;
    return {
      date: targetDateIso,
      cycleDay,
      phaseKey: 'fertile',
      ambientPhase: isAlteredCycle ? 'altered' : 'fertile',
      tone: 'fertile',
      eyebrow: 'Ventana fértil',
      value:
        daysToOv > 0
          ? `Ovulación en ${daysToOv} ${daysToOv === 1 ? 'día' : 'días'}`
          : 'Día fértil',
      sizeMode: daysToOv > 0 ? 'medium' : 'compact',
      subline: `Aprox. ${formatSpanishShortDate(ovulationDate)}`,
      ringProgress: clamp(cycleDay / Math.max(cycleLength, 1), 0.12, 1),
      isPeriodDay: false,
      contextPill: {
        type: 'pregnancy_chance',
        level: isHighChance ? 'high' : 'medium',
        label: isHighChance
          ? 'Alta probabilidad de quedar embarazada'
          : 'Probabilidad media de embarazo',
        tone: 'fertile',
        showInfo: true,
      },
    };
  }

  // 5. Follicular (pre-ovulation)
  if (ovulationDate && targetDateIso < ovulationDate) {
    const daysToOv = Math.max(1, diffDaysISO(targetDateIso, ovulationDate));
    return {
      date: targetDateIso,
      cycleDay,
      phaseKey: 'follicular',
      ambientPhase: isAlteredCycle ? 'altered' : 'follicular',
      tone: 'follicular',
      eyebrow: 'Ovulación en',
      value: `${daysToOv} ${daysToOv === 1 ? 'día' : 'días'}`,
      sizeMode: 'hero',
      subline: `Aprox. ${formatSpanishShortDate(ovulationDate)}`,
      ringProgress: clamp(cycleDay / Math.max(cycleLength, 1), 0.08, 1),
      isPeriodDay: false,
      contextPill: {
        type: 'pregnancy_chance',
        level: 'low',
        label: 'Baja probabilidad de embarazo',
        tone: 'neutral',
        showInfo: true,
      },
    };
  }

  // 6. Luteal (post-ovulation countdown to next period)
  const daysToNext = nextPeriodStart ? Math.max(0, diffDaysISO(targetDateIso, nextPeriodStart)) : 0;
  return {
    date: targetDateIso,
    cycleDay,
    phaseKey: 'luteal',
    ambientPhase: isAlteredCycle ? 'altered' : 'luteal',
    tone: isAlteredCycle ? 'amber' : 'luteal',
    eyebrow: 'Próximo periodo',
    value:
      daysToNext === 0
        ? 'Hoy'
        : `En ${daysToNext} ${daysToNext === 1 ? 'día' : 'días'}`,
    sizeMode: 'hero',
    subline: nextPeriodStart ? `Aprox. ${formatSpanishShortDate(nextPeriodStart)}` : '',
    ringProgress: clamp(cycleDay / Math.max(cycleLength, 1), 0.1, 1),
    isPeriodDay: false,
    contextPill: {
      type: 'pregnancy_chance',
      level: 'low',
      label: 'Baja probabilidad de embarazo',
      tone: 'neutral',
      showInfo: true,
    },
  };
}
