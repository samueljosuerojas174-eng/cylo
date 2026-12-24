/* ============================================================================
   Cylo Configuration, Domain Constants, Timezone-Safe Dates & SVG Icon Set
   ============================================================================ */

// Replace with your Supabase Project URL and public/publishable anon key.
// NEVER place a service_role or secret key in client-side code.
export const SUPABASE_CONFIG = {
  url: 'https://zvtpodkbeugzzghkwgls.supabase.co',
  publishableKey: 'sb_publishable_ot34LwJnhCyhzzeV7ulW8g_s1hm_AL0',
};

export const STORAGE_KEYS = {
  STATE: 'cylo_v1_state',
  SESSION: 'cylo_v1_session',
  QUEUE: 'cylo_v1_queue',
  MODE: 'cylo_v1_mode',
  LAST_SYNC: 'cylo_v1_last_sync',
  CUSTOM_CONFIG: 'cylo_v1_supabase_cfg',
};

export const PREDICTION_DEFAULTS = {
  defaultCycleLength: 29,
  defaultPeriodLength: 5,
  defaultLutealPhase: 14,
  ewmaAlpha: 0.38,
  minValidCycle: 21,
  maxValidCycle: 60,
  recentCyclesWindow: 6,
  recentEpisodesWindow: 8,
  recentWeights: [1, 1.5, 2, 2.5, 3, 3.5],
  minRecentMarginDays: 1,
  maxSteadyRecentMarginDays: 3,
  minMarginDays: 2,
  maxMarginDays: 7,
  irregularSigmaThreshold: 4,
  maxFertileWindowDays: 12,
  futureCyclesToProject: 6,
  iudPostCyclesThreshold: 3,
  iudAdaptationMonths: 6,
};

export const DEFAULT_PROFILE = {
  subject_name: 'Perfil principal',
  age: null,
  weight_kg: null,
  contraceptive_method: 'none',
  contraceptive_start_date: null,
  contraceptive_notes: '',
  auto_calculate: true,
  cycle_length_override: null,
  period_length_override: null,
  luteal_phase_length: 14,
  show_fertile_window: true,
  show_cycle_days: false,
};

export const BLEEDING_MODE_OPTIONS = [
  { id: 'none', label: 'Ninguno' },
  { id: 'spotting', label: 'Manchado' },
  { id: 'period', label: 'Periodo' },
];

export const PERIOD_FLOW_OPTIONS = [
  { id: 'light', label: 'Ligero' },
  { id: 'medium', label: 'Medio' },
  { id: 'heavy', label: 'Abundante' },
];

export const FLOW_OPTIONS = [
  { id: null, label: 'Ninguno' },
  { id: 'spotting', label: 'Manchado' },
  { id: 'light', label: 'Ligero' },
  { id: 'medium', label: 'Medio' },
  { id: 'heavy', label: 'Abundante' },
];

export const INTIMACY_OPTIONS = [
  { id: null, label: 'No' },
  { id: 'protected', label: 'Con protección' },
  { id: 'unprotected', label: 'Sin protección' },
  { id: 'iud_only', label: 'Solo DIU' },
  { id: 'other', label: 'Otro' },
];

export const INTIMACY_LABELS = {
  logged: 'Registrado',
  protected: 'Con protección',
  unprotected: 'Sin protección',
  iud_only: 'Solo DIU',
  other: 'Otro',
};

export const HEALTH_TAG_OPTIONS = [
  { id: 'uti', label: 'Infección urinaria' },
  { id: 'vaginal_infection', label: 'Infección / molestia vaginal' },
  { id: 'burning_discomfort', label: 'Ardor / molestia' },
  { id: 'unusual_discharge', label: 'Flujo inusual' },
];

export const SYMPTOM_OPTIONS = [
  { id: 'cramps', label: 'Cólicos' },
  { id: 'bloating', label: 'Hinchazón' },
  { id: 'headache', label: 'Dolor de cabeza' },
  { id: 'tenderness', label: 'Sensibilidad' },
  { id: 'fatigue', label: 'Cansancio' },
  { id: 'acne', label: 'Acné' },
  { id: 'nausea', label: 'Náuseas' },
  { id: 'backache', label: 'Dolor lumbar' },
  { id: 'discharge', label: 'Flujo' },
];

export const MOOD_OPTIONS = [
  { id: 'good', label: 'Bien' },
  { id: 'happy', label: 'Feliz' },
  { id: 'sensitive', label: 'Sensible' },
  { id: 'irritable', label: 'Irritable' },
  { id: 'anxious', label: 'Ansiedad' },
  { id: 'low', label: 'Bajo ánimo' },
];

export const CONTRACEPTIVE_OPTIONS = [
  { id: 'none', label: 'Ninguno' },
  { id: 'copper_iud', label: 'DIU de cobre' },
  { id: 'condom', label: 'Preservativo' },
  { id: 'daily_pill', label: 'Pastillas diarias' },
  { id: 'iud', label: 'DIU hormonal' },
  { id: 'implant', label: 'Implante' },
  { id: 'injection', label: 'Inyección' },
  { id: 'other', label: 'Otro' },
];

export const PHASE_META = {
  menstrual: { label: 'Fase menstrual', tone: 'period' },
  follicular: { label: 'Fase folicular', tone: 'neutral' },
  fertile: { label: 'Ventana fértil', tone: 'fertile' },
  ovulation: { label: 'Día de ovulación', tone: 'fertile' },
  luteal: { label: 'Fase lútea', tone: 'neutral' },
};

export const SPANISH_WEEKDAYS_SHORT = ['D', 'L', 'M', 'X', 'J', 'V', 'S'];

export const SPANISH_MONTHS = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
];

export const SPANISH_MONTHS_LOWER = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

export const SPANISH_MONTHS_SHORT = [
  'Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun',
  'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic',
];

export function getEffectiveSupabaseConfig() {
  let saved = null;
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(STORAGE_KEYS.CUSTOM_CONFIG);
      if (raw) saved = JSON.parse(raw);
    }
  } catch {
    saved = null;
  }
  const url = (saved?.url || SUPABASE_CONFIG.url || '').trim().replace(/\/+$/, '');
  const publishableKey = (saved?.publishableKey || SUPABASE_CONFIG.publishableKey || '').trim();
  return { url, publishableKey };
}

export function isSupabaseConfigured() {
  const { url, publishableKey } = getEffectiveSupabaseConfig();
  return Boolean(url && publishableKey && url.startsWith('https://'));
}

/* ============================================================================
   Timezone-Safe ISO Date Utilities (Pure UTC calendar math, immune to DST)
   ============================================================================ */

export function getTodayISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseISODate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
}

export function formatISODate(utcDate) {
  const y = utcDate.getUTCFullYear();
  const m = String(utcDate.getUTCMonth() + 1).padStart(2, '0');
  const d = String(utcDate.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysISO(iso, deltaDays) {
  const dt = parseISODate(iso);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return formatISODate(dt);
}

export function diffDaysISO(startIso, endIso) {
  const a = parseISODate(startIso);
  const b = parseISODate(endIso);
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

export function getWeekdayUTC(iso) {
  return parseISODate(iso).getUTCDay();
}

export function getDaysInMonth(year, monthIndex) {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

export function makeISODate(year, monthIndex, day) {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function formatSpanishLongDate(iso) {
  const dt = parseISODate(iso);
  return `${dt.getUTCDate()} de ${SPANISH_MONTHS_LOWER[dt.getUTCMonth()]}`;
}

export function formatSpanishFullDate(iso) {
  const dt = parseISODate(iso);
  return `${dt.getUTCDate()} de ${SPANISH_MONTHS_LOWER[dt.getUTCMonth()]} de ${dt.getUTCFullYear()}`;
}

export function formatSpanishDayHeader(iso) {
  const dt = parseISODate(iso);
  return `${SPANISH_MONTHS_SHORT[dt.getUTCMonth()]} ${dt.getUTCDate()}`;
}

export function formatSpanishShortDate(iso) {
  const dt = parseISODate(iso);
  return `${dt.getUTCDate()} ${SPANISH_MONTHS_SHORT[dt.getUTCMonth()].toLowerCase()}`;
}

export function formatSpanishRange(startIso, endIso) {
  const a = parseISODate(startIso);
  const b = parseISODate(endIso);
  const sameMonth = a.getUTCMonth() === b.getUTCMonth() && a.getUTCFullYear() === b.getUTCFullYear();
  if (sameMonth) {
    return `${a.getUTCDate()} – ${b.getUTCDate()} ${SPANISH_MONTHS_SHORT[b.getUTCMonth()].toLowerCase()}`;
  }
  return `${a.getUTCDate()} ${SPANISH_MONTHS_SHORT[a.getUTCMonth()].toLowerCase()} – ${b.getUTCDate()} ${SPANISH_MONTHS_SHORT[b.getUTCMonth()].toLowerCase()}`;
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function escapeHTML(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/* ============================================================================
   Uniform Vector Icon Set (1.75px rounded strokes, zero emoji UI icons)
   ============================================================================ */

export function iconSvg(name, size = 22, extraClass = '') {
  const cls = extraClass ? ` class="icon ${extraClass}"` : ' class="icon"';
  const base = `width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${cls}`;

  switch (name) {
    case 'today':
      return `<svg ${base}><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v4.8l3 1.8"/></svg>`;
    case 'calendar':
      return `<svg ${base}><rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M8 3.2v3.3M16 3.2v3.3M3.5 9.8h17"/></svg>`;
    case 'insights':
      return `<svg ${base}><path d="M4 19.5h16"/><rect x="5.5" y="11" width="3" height="8.5" rx="1"/><rect x="10.5" y="6.5" width="3" height="13" rx="1"/><rect x="15.5" y="9" width="3" height="10.5" rx="1"/></svg>`;
    case 'profile':
      return `<svg ${base}><circle cx="12" cy="8.5" r="3.6"/><path d="M5.2 19.5a6.8 6.8 0 0 1 13.6 0"/></svg>`;
    case 'droplet':
      return `<svg ${base}><path d="M12 3.2C12 3.2 6.2 9.8 6.2 14.3a5.8 5.8 0 0 0 11.6 0C17.8 9.8 12 3.2 12 3.2Z"/></svg>`;
    case 'droplet-filled':
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"${cls}><path d="M12 3.2C12 3.2 6.2 9.8 6.2 14.3a5.8 5.8 0 0 0 11.6 0C17.8 9.8 12 3.2 12 3.2Z"/></svg>`;
    case 'plus':
      return `<svg ${base}><path d="M12 5v14M5 12h14"/></svg>`;
    case 'heart':
      return `<svg ${base}><path d="M12 20.2s-7.4-4.7-9.1-9.2C1.7 7.7 4 4.5 7.4 4.5c2 0 3.5 1.1 4.6 2.7 1.1-1.6 2.6-2.7 4.6-2.7 3.4 0 5.7 3.2 4.5 6.5-1.7 4.5-9.1 9.2-9.1 9.2Z"/></svg>`;
    case 'heart-filled':
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"${cls}><path d="M12 20.4s-7.6-4.8-9.3-9.4C1.5 7.6 3.9 4.3 7.4 4.3c2 0 3.5 1.1 4.6 2.8 1.1-1.7 2.6-2.8 4.6-2.8 3.5 0 5.9 3.3 4.7 6.7-1.7 4.6-9.3 9.4-9.3 9.4Z"/></svg>`;
    case 'pill':
      return `<svg ${base}><path d="m10.5 20.5 10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7Z"/><path d="m8.5 8.5 7 7"/></svg>`;
    case 'note':
      return `<svg ${base}><path d="M14.5 3.5H7a2.5 2.5 0 0 0-2.5 2.5v12A2.5 2.5 0 0 0 7 20.5h10a2.5 2.5 0 0 0 2.5-2.5V8.5l-5-5Z"/><path d="M14.5 3.5v5h5M8.5 13h7M8.5 16.5h4.5"/></svg>`;
    case 'check':
      return `<svg ${base}><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>`;
    case 'close':
      return `<svg ${base}><path d="M6 6l12 12M18 6 6 18"/></svg>`;
    case 'chevron-right':
      return `<svg ${base}><path d="m9 6 6 6-6 6"/></svg>`;
    case 'chevron-down':
      return `<svg ${base}><path d="m6 9 6 6 6-6"/></svg>`;
    case 'alert':
      return `<svg ${base}><path d="M12 3.8 20.6 19a1.4 1.4 0 0 1-1.2 2.1H4.6A1.4 1.4 0 0 1 3.4 19L12 3.8Z"/><path d="M12 9.5v4.5M12 17.2h.01"/></svg>`;
    case 'sync':
      return `<svg ${base}><path d="M20 11a8 8 0 0 0-14.5-4.6L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.5 4.6L20 16"/><path d="M20 20v-4h-4"/></svg>`;
    case 'download':
      return `<svg ${base}><path d="M12 4v11.5M7.5 11.5 12 16l4.5-4.5M4.5 19.5h15"/></svg>`;
    case 'upload':
      return `<svg ${base}><path d="M12 16V4.5M7.5 8.5 12 4l4.5 4.5M4.5 19.5h15"/></svg>`;
    case 'sparkles':
      return `<svg ${base}><path d="M12 3l1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7L12 3Z"/></svg>`;
    case 'shield':
      return `<svg ${base}><path d="M12 3.5 5 6.4v5.3c0 4.5 3 8.4 7 9.8 4-1.4 7-5.3 7-9.8V6.4L12 3.5Z"/></svg>`;
    case 'logout':
      return `<svg ${base}><path d="M9.5 20H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h3.5M15.5 16.5 20 12l-4.5-4.5M20 12H9.5"/></svg>`;
    case 'edit':
      return `<svg ${base}><path d="M15.5 4.5 19.5 8.5 8.5 19.5H4.5v-4l11-11Z"/></svg>`;
    case 'medical':
      return `<svg ${base}><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8.5v7M8.5 12h7"/></svg>`;
    case 'target':
      return `<svg ${base}><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/></svg>`;
    default:
      return '';
  }
}
