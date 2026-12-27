/* ============================================================================
   Cylo Local-First Store, Durable Offline Outbox, Bidirectional Partner Sync,
   Supabase REST Auth & Phoenix WebSocket Realtime (iOS Safari Resilient)
   Zero external CDN dependencies: native fetch + WebSocket v1.0.0 + IndexedDB
   ============================================================================ */

import {
  STORAGE_KEYS,
  DEFAULT_PROFILE,
  DEFAULT_PUSH_PREFS,
  SEX_ACTIVITY_TAG_IDS,
  getEffectiveSupabaseConfig,
  isSupabaseConfigured,
  isVapidConfigured,
  urlBase64ToUint8Array,
  getTodayISO,
  addDaysISO,
  formatSpanishShortDate,
  clamp,
} from './1-config.js';
import { computePredictions } from './3-prediction.js';

const IDB_NAME = 'cylo_pwa_db';
const IDB_STORE = 'kv';
const TOKEN_REFRESH_BUFFER_SEC = 60;
const DELTA_CLOCK_SKEW_BUFFER_MS = 10000;
const FOREGROUND_POLL_INTERVAL_MS = 60000;

const LOG_DATA_FIELDS = [
  'is_period',
  'bleeding_type',
  'flow_level',
  'intimacy_type',
  'intimacy_count',
  'intimacy_tags',
  'emergency_pill',
  'symptoms',
  'moods',
  'health_tags',
  'medication_notes',
  'weight_kg',
  'notes',
];

const BLEEDING_TRIAD_FIELDS = ['is_period', 'bleeding_type', 'flow_level'];
const SEX_ACTIVITY_SET = new Set(SEX_ACTIVITY_TAG_IDS);

const PROFILE_DATA_FIELDS = [
  'subject_name',
  'age',
  'weight_kg',
  'contraceptive_method',
  'contraceptive_start_date',
  'contraceptive_notes',
  'auto_calculate',
  'cycle_length_override',
  'period_length_override',
  'luteal_phase_length',
  'show_fertile_window',
  'show_cycle_days',
];

/* ----------------------------------------------------------------------------
   Value Equality & Normalization Helpers for Field-Level Merge
   ---------------------------------------------------------------------------- */

function areFieldValuesEqual(a, b) {
  if (a === b) return true;
  if ((a === null || a === undefined || a === '') && (b === null || b === undefined || b === '')) {
    return true;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    const sa = [...a].sort();
    const sb = [...b].sort();
    return sa.every((val, i) => val === sb[i]);
  }
  return false;
}

function isFieldMeaningfullySet(field, value) {
  if (field === 'is_period' || field === 'emergency_pill') return Boolean(value);
  if (field === 'intimacy_count') return Number(value) > 0;
  if (
    field === 'symptoms' ||
    field === 'moods' ||
    field === 'health_tags' ||
    field === 'intimacy_tags'
  ) {
    return Array.isArray(value) && value.length > 0;
  }
  if (field === 'weight_kg') return value !== null && value !== undefined && value !== '';
  if (field === 'notes' || field === 'medication_notes') {
    return typeof value === 'string' && value.trim() !== '';
  }
  return value !== null && value !== undefined && value !== '';
}

export function deriveIntimacyTypeFromTags(tags = [], count = 0, fallbackType = null) {
  const set = new Set(Array.isArray(tags) ? tags : []);
  if (set.has('no_sex')) return 'none';
  if (set.has('unprotected')) return 'unprotected';
  if (set.has('iud_only')) return 'iud_only';
  if (set.has('protected')) return 'protected';
  const hasAnySexActivity = [...set].some((t) => SEX_ACTIVITY_SET.has(t));
  if (hasAnySexActivity || Number(count) > 0) {
    return fallbackType && fallbackType !== 'none' ? fallbackType : 'logged';
  }
  if (fallbackType === 'none') return 'none';
  return fallbackType || null;
}

function normalizeProfileRecord(rawProfile = {}) {
  const merged = { ...DEFAULT_PROFILE, ...(rawProfile || {}) };
  const rawStart =
    typeof merged.contraceptive_start_date === 'string'
      ? merged.contraceptive_start_date.trim().slice(0, 10)
      : null;
  merged.contraceptive_start_date =
    rawStart && /^\d{4}-\d{2}-\d{2}$/.test(rawStart) ? rawStart : null;
  return merged;
}

function normalizeLogRecord(row = {}) {
  const rawType = typeof row.bleeding_type === 'string' ? row.bleeding_type.trim() : null;
  const validType =
    rawType === 'period' || rawType === 'spotting' || rawType === 'withdrawal' ? rawType : null;

  let isPeriod = Boolean(row.is_period);
  let bleedingType = validType;
  let flowLevel = row.flow_level || null;

  if (bleedingType === 'spotting') {
    isPeriod = false;
    flowLevel = 'spotting';
  } else if (bleedingType === 'period' || bleedingType === 'withdrawal') {
    isPeriod = true;
    flowLevel = flowLevel && flowLevel !== 'spotting' ? flowLevel : 'medium';
  } else {
    // Backward compatibility for legacy rows without bleeding_type
    bleedingType = isPeriod ? 'period' : null;
    if (!isPeriod) flowLevel = null;
    else if (!flowLevel) flowLevel = 'medium';
  }

  let intimacyTags = Array.isArray(row.intimacy_tags)
    ? [...new Set(row.intimacy_tags.filter(Boolean))]
    : [];
  const hasSexActivityTag = intimacyTags.some((t) => SEX_ACTIVITY_SET.has(t));
  if (hasSexActivityTag && intimacyTags.includes('no_sex')) {
    intimacyTags = intimacyTags.filter((t) => t !== 'no_sex');
  }

  const rawIntType =
    typeof row.intimacy_type === 'string' && row.intimacy_type.trim() !== ''
      ? row.intimacy_type.trim()
      : null;

  let intimacyCount;
  if (intimacyTags.includes('no_sex') || rawIntType === 'none') {
    intimacyCount = 0;
  } else if (row.intimacy_count !== undefined && row.intimacy_count !== null && row.intimacy_count !== '') {
    const parsed = Math.round(Number(row.intimacy_count));
    intimacyCount = Number.isFinite(parsed) ? clamp(parsed, 0, 10) : 0;
  } else if (hasSexActivityTag || (rawIntType && rawIntType !== 'none')) {
    intimacyCount = 1;
  } else {
    intimacyCount = 0;
  }

  if (hasSexActivityTag && intimacyCount === 0) {
    intimacyCount = 1;
  }

  const intimacyType =
    intimacyTags.length > 0 || intimacyCount > 0 || rawIntType === 'none'
      ? deriveIntimacyTypeFromTags(intimacyTags, intimacyCount, rawIntType)
      : rawIntType;

  return {
    log_date: row.log_date,
    is_period: isPeriod,
    bleeding_type: bleedingType,
    flow_level: flowLevel,
    intimacy_type: intimacyType,
    intimacy_count: intimacyCount,
    intimacy_tags: intimacyTags,
    emergency_pill: Boolean(row.emergency_pill),
    symptoms: Array.isArray(row.symptoms) ? [...new Set(row.symptoms.filter(Boolean))] : [],
    moods: Array.isArray(row.moods) ? [...new Set(row.moods.filter(Boolean))] : [],
    health_tags: Array.isArray(row.health_tags) ? [...new Set(row.health_tags.filter(Boolean))] : [],
    medication_notes: typeof row.medication_notes === 'string' ? row.medication_notes : '',
    weight_kg: row.weight_kg !== '' && row.weight_kg !== undefined ? row.weight_kg : null,
    notes: typeof row.notes === 'string' ? row.notes : '',
    updated_by: row.updated_by || null,
    updated_by_name: row.updated_by_name || '',
    updated_at: row.updated_at || new Date().toISOString(),
  };
}

function clonePlain(obj) {
  return obj ? JSON.parse(JSON.stringify(obj)) : obj;
}

export function getPushEnvironment() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return { isIOS: false, isStandalone: false, supported: false, permission: 'default' };
  }
  const ua = navigator.userAgent || '';
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone =
    Boolean(window.matchMedia?.('(display-mode: standalone)').matches) ||
    navigator.standalone === true;
  const supported =
    'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const permission = 'Notification' in window ? Notification.permission : 'default';
  return { isIOS, isStandalone, supported, permission };
}

function arrayBufferToBase64Url(buffer) {
  if (!buffer) return '';
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function extractPushSubscriptionFields(sub) {
  const json = typeof sub.toJSON === 'function' ? sub.toJSON() : null;
  const endpoint = sub.endpoint || json?.endpoint || '';
  const p256dh =
    json?.keys?.p256dh ||
    (typeof sub.getKey === 'function' ? arrayBufferToBase64Url(sub.getKey('p256dh')) : '');
  const auth =
    json?.keys?.auth ||
    (typeof sub.getKey === 'function' ? arrayBufferToBase64Url(sub.getKey('auth')) : '');
  return { endpoint, p256dh, auth };
}

function areApplicationServerKeysEqual(existingBuffer, expectedBytes) {
  if (!existingBuffer || !expectedBytes) return true;
  const existingBytes = new Uint8Array(existingBuffer);
  if (existingBytes.byteLength !== expectedBytes.byteLength) return false;
  for (let i = 0; i < expectedBytes.byteLength; i++) {
    if (existingBytes[i] !== expectedBytes[i]) return false;
  }
  return true;
}

/* ----------------------------------------------------------------------------
   Custom Auth Error Classification (Revoked Refresh Token vs Network Failure)
   ---------------------------------------------------------------------------- */

class AuthRevokedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuthRevokedError';
    this.isAuthRevoked = true;
  }
}

/* ----------------------------------------------------------------------------
   IndexedDB Durable Storage (Mirrors Session, Outbox, Dataset & Sync Cursors)
   ---------------------------------------------------------------------------- */

let cachedDbPromise = null;

function openIDB() {
  if (cachedDbPromise) return cachedDbPromise;
  cachedDbPromise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(null);
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        cachedDbPromise = null;
        resolve(null);
      };
    } catch {
      cachedDbPromise = null;
      resolve(null);
    }
  });
  return cachedDbPromise;
}

async function idbSetMany(entries) {
  const db = await openIDB();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      for (const [key, value] of entries) {
        if (value === undefined || value === null) {
          store.delete(key);
        } else {
          store.put(value, key);
        }
      }
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function idbGet(key) {
  const db = await openIDB();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbClearKeys(keys) {
  const db = await openIDB();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      for (const key of keys) {
        store.delete(key);
      }
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

function readLocalJson(key) {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/* ----------------------------------------------------------------------------
   Central Offline-First Store & Bidirectional Sync Engine
   ---------------------------------------------------------------------------- */

export class CyloStore {
  constructor() {
    this.listeners = new Set();
    this.toastListeners = new Set();

    this.mode = null; // 'demo' | 'supabase' | null (unauthenticated)
    this.session = null; // { access_token, refresh_token, expires_at, user }
    this.space = null; // { id, name }
    this.members = []; // [{ space_id, user_id, display_name, role }]
    this.currentMember = null; // { space_id, user_id, display_name, role }

    this.profile = { ...DEFAULT_PROFILE };
    this.dailyLogsMap = {}; // keyed by log_date YYYY-MM-DD
    this.cycleOverridesMap = {}; // keyed by period_start_date YYYY-MM-DD
    this.lastActivityMeta = null; // { updatedByName, updatedAt, logDate }

    this.offlineQueue = [];
    this.lastSyncedAtBySpace = {}; // { [spaceId]: ISO timestamp }
    this.syncStatus = 'idle'; // 'idle' | 'syncing' | 'synced' | 'offline' | 'demo' | 'error'
    this.realtimeConnected = false;

    // Single-flight mutexes & timers
    this.syncPromise = null;
    this.pendingFollowUpSync = false;
    this.syncDebounceTimer = null;
    this.tokenRefreshPromise = null;
    this.foregroundPollTimer = null;
    this.lifecycleBound = false;

    // Phoenix WebSocket state
    this.ws = null;
    this.wsConnId = 0;
    this.wsRef = 1;
    this.wsJoinRef = null;
    this.wsTopic = null;
    this.wsLastSeenAt = 0;
    this.wsHeartbeatTimer = null;
    this.wsReconnectTimer = null;
    this.wsReconnectAttempts = 0;

    // Authoritative Web Push controller state (v4.0)
    this.push = {
      enabled: false,
      prefs: { ...DEFAULT_PUSH_PREFS },
      hasSubscription: false,
      synced: false,
      endpoint: '',
      busy: false,
      testing: false,
      lastError: '',
    };

    this.predictions = computePredictions({
      dailyLogsMap: this.dailyLogsMap,
      cycleOverridesMap: this.cycleOverridesMap,
      profile: this.profile,
    });
  }

  /* --------------------------------------------------------------------------
     Subscriptions & Notifications
     -------------------------------------------------------------------------- */

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onToast(fn) {
    this.toastListeners.add(fn);
    return () => this.toastListeners.delete(fn);
  }

  emit() {
    this.recomputePredictions();
    for (const fn of this.listeners) {
      try {
        fn(this);
      } catch (err) {
        console.error('[CyloStore] listener error:', err);
      }
    }
  }

  notifyToast(message, tone = 'neutral') {
    for (const fn of this.toastListeners) {
      try {
        fn({ message, tone });
      } catch {
        // Ignore toast listener errors
      }
    }
  }

  recomputePredictions(referenceDate = getTodayISO()) {
    this.predictions = computePredictions({
      dailyLogsMap: this.dailyLogsMap,
      cycleOverridesMap: this.cycleOverridesMap,
      profile: this.profile,
      referenceDate,
    });
    this.computeLastActivityMeta();
  }

  computeLastActivityMeta() {
    let latest = null;
    for (const log of Object.values(this.dailyLogsMap)) {
      if (!log.updated_at && !log.updated_by_name) continue;
      if (
        !latest ||
        (log.updated_at || '') > (latest.updatedAt || '') ||
        (!latest.updatedAt && log.log_date > (latest.logDate || ''))
      ) {
        latest = {
          updatedByName: log.updated_by_name || 'Historial',
          updatedAt: log.updated_at || null,
          logDate: log.log_date,
        };
      }
    }
    this.lastActivityMeta = latest;
  }

  /* --------------------------------------------------------------------------
     Dual Persistence (localStorage synchronous + IndexedDB durable mirror)
     -------------------------------------------------------------------------- */

  persistLocal() {
    const savedAt = new Date().toISOString();
    const snapshot = {
      savedAt,
      mode: this.mode,
      space: this.space,
      members: this.members,
      currentMember: this.currentMember,
      profile: this.profile,
      dailyLogsMap: this.dailyLogsMap,
      cycleOverridesMap: this.cycleOverridesMap,
    };

    const customCfg = readLocalJson(STORAGE_KEYS.CUSTOM_CONFIG);

    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEYS.STATE, JSON.stringify(snapshot));
        localStorage.setItem(STORAGE_KEYS.QUEUE, JSON.stringify(this.offlineQueue));
        localStorage.setItem(STORAGE_KEYS.LAST_SYNC, JSON.stringify(this.lastSyncedAtBySpace));
        if (this.mode) {
          localStorage.setItem(STORAGE_KEYS.MODE, this.mode);
        } else {
          localStorage.removeItem(STORAGE_KEYS.MODE);
        }
        if (this.session) {
          localStorage.setItem(STORAGE_KEYS.SESSION, JSON.stringify(this.session));
        } else {
          localStorage.removeItem(STORAGE_KEYS.SESSION);
        }
      }
    } catch (err) {
      console.warn('[CyloStore] localStorage write warning:', err);
    }

    return idbSetMany([
      [STORAGE_KEYS.STATE, snapshot],
      [STORAGE_KEYS.QUEUE, this.offlineQueue],
      [STORAGE_KEYS.LAST_SYNC, this.lastSyncedAtBySpace],
      [STORAGE_KEYS.MODE, this.mode],
      [STORAGE_KEYS.SESSION, this.session],
      [STORAGE_KEYS.CUSTOM_CONFIG, customCfg],
    ]);
  }

  async restoreLocal() {
    const [idbState, idbQueue, idbSession, idbMode, idbLastSync, idbCustomCfg] = await Promise.all([
      idbGet(STORAGE_KEYS.STATE),
      idbGet(STORAGE_KEYS.QUEUE),
      idbGet(STORAGE_KEYS.SESSION),
      idbGet(STORAGE_KEYS.MODE),
      idbGet(STORAGE_KEYS.LAST_SYNC),
      idbGet(STORAGE_KEYS.CUSTOM_CONFIG),
    ]);

    // Restore custom Supabase URL/key from IndexedDB if localStorage was evicted on iOS
    if (!readLocalJson(STORAGE_KEYS.CUSTOM_CONFIG) && idbCustomCfg && typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(STORAGE_KEYS.CUSTOM_CONFIG, JSON.stringify(idbCustomCfg));
      } catch {
        // Ignore write error
      }
    }

    const lsState = readLocalJson(STORAGE_KEYS.STATE);
    let snapshot = lsState;
    if (!snapshot || (idbState?.savedAt && (!lsState?.savedAt || idbState.savedAt > lsState.savedAt))) {
      snapshot = idbState || lsState;
    }

    const lsQueue = readLocalJson(STORAGE_KEYS.QUEUE);
    if (Array.isArray(lsQueue) && lsQueue.length > 0) {
      this.offlineQueue = lsQueue;
    } else if (Array.isArray(idbQueue)) {
      this.offlineQueue = idbQueue;
    } else {
      this.offlineQueue = [];
    }

    this.session = readLocalJson(STORAGE_KEYS.SESSION) || idbSession || null;
    this.lastSyncedAtBySpace = readLocalJson(STORAGE_KEYS.LAST_SYNC) || idbLastSync || {};

    let rawMode = null;
    try {
      if (typeof localStorage !== 'undefined') {
        rawMode = localStorage.getItem(STORAGE_KEYS.MODE);
      }
    } catch {
      rawMode = null;
    }

    if (snapshot) {
      this.mode = snapshot.mode || rawMode || idbMode || (this.session ? 'supabase' : null);
      this.space = snapshot.space || null;
      this.members = Array.isArray(snapshot.members) ? snapshot.members : [];
      this.currentMember = snapshot.currentMember || null;
      this.profile = normalizeProfileRecord(snapshot.profile);
      const restoredLogs = {};
      for (const [dateKey, rawRow] of Object.entries(snapshot.dailyLogsMap || {})) {
        if (!rawRow) continue;
        restoredLogs[dateKey] = normalizeLogRecord({ ...rawRow, log_date: rawRow.log_date || dateKey });
      }
      this.dailyLogsMap = restoredLogs;
      this.cycleOverridesMap = snapshot.cycleOverridesMap || {};
    } else if (this.session) {
      // Session survived even if state snapshot was missing: keep user authenticated offline
      this.mode = 'supabase';
    }

    // Re-mirror restored state across both stores so neither is stale
    if (this.mode || this.offlineQueue.length > 0) {
      this.persistLocal();
    }

    this.restorePushPrefsLocal();
    this.recomputePredictions();
  }

  /* --------------------------------------------------------------------------
     Bootstrap & iOS Safari Lifecycle Triggers
     -------------------------------------------------------------------------- */

  isOnline() {
    if (typeof navigator === 'undefined' || typeof navigator.onLine !== 'boolean') {
      return true;
    }
    return navigator.onLine;
  }

  bindLifecycleEvents() {
    if (this.lifecycleBound || typeof window === 'undefined') return;
    this.lifecycleBound = true;

    window.addEventListener('online', () => {
      if (this.mode === 'supabase') {
        this.scheduleSync('online', 60);
      }
    });

    window.addEventListener('offline', () => {
      if (this.mode === 'supabase') {
        this.disconnectRealtime();
        this.syncStatus = 'offline';
        this.emit();
      }
    });

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && this.mode === 'supabase') {
          this.scheduleSync('visibilitychange', 80);
        }
      });
    }

    window.addEventListener('focus', () => {
      if (this.mode === 'supabase') {
        this.scheduleSync('focus', 140);
      }
    });

    window.addEventListener('pageshow', (event) => {
      if (this.mode === 'supabase') {
        this.scheduleSync(event.persisted ? 'pageshow-bfcache' : 'pageshow', 80);
      }
    });

    window.addEventListener('pagehide', () => {
      this.disconnectRealtime();
    });

    // Periodic 60s foreground health check when visible & online (recovers frozen iOS WebSockets)
    this.foregroundPollTimer = setInterval(() => {
      if (this.mode !== 'supabase' || !this.session || !this.isOnline()) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;

      const wsOpen = this.ws && this.ws.readyState === WebSocket.OPEN && this.realtimeConnected;
      const wsStale = this.wsLastSeenAt > 0 && Date.now() - this.wsLastSeenAt > 70000;
      if (!wsOpen || wsStale || this.offlineQueue.length > 0) {
        this.syncNow({ reason: 'foreground-check' });
      }
    }, FOREGROUND_POLL_INTERVAL_MS);
  }

  scheduleSync(reason = 'lifecycle', delayMs = 100) {
    clearTimeout(this.syncDebounceTimer);
    this.syncDebounceTimer = setTimeout(() => {
      this.syncNow({ reason });
    }, delayMs);
  }

  async init() {
    await this.restoreLocal();
    this.bindLifecycleEvents();

    if (this.mode === 'demo') {
      if (Object.keys(this.dailyLogsMap).length === 0) {
        await this.loadInitialSeed();
      }
      this.syncStatus = 'demo';
      await this.reconcilePushSubscription({ syncRemote: false });
      this.emit();
      return;
    }

    // 100% Offline Boot Guarantee: if cached session exists, enter app immediately
    if (this.mode === 'supabase' && this.session) {
      if (!this.isOnline() || !isSupabaseConfigured()) {
        this.syncStatus = 'offline';
        await this.reconcilePushSubscription({ syncRemote: false });
        this.emit();
        return;
      }

      // Render cached dataset right away, then sync in background
      await this.reconcilePushSubscription({ syncRemote: false });
      this.syncStatus = 'syncing';
      this.emit();
      await this.syncNow({ reason: 'init' });
      return;
    }

    await this.reconcilePushSubscription({ syncRemote: false });
    this.emit();
  }

  /* --------------------------------------------------------------------------
     Demo / Local Preview Mode (Privacy-Clean, Graceful if Seed JSON Omitted)
     -------------------------------------------------------------------------- */

  async enterDemoMode(activePartnerName = 'Pareja A') {
    this.disconnectRealtime();
    this.mode = 'demo';
    this.session = null;
    this.space = {
      id: 'demo-shared-space-cylo',
      name: 'Espacio compartido',
    };
    this.members = [
      { user_id: 'demo-partner-a', display_name: 'Pareja A', role: 'owner' },
      { user_id: 'demo-partner-b', display_name: 'Pareja B', role: 'partner' },
    ];
    this.currentMember =
      this.members.find((m) => m.display_name === activePartnerName) || this.members[0];

    let seedLoaded = Object.keys(this.dailyLogsMap).length > 0;
    if (!seedLoaded) {
      seedLoaded = await this.loadInitialSeed();
    }

    this.syncStatus = 'demo';
    await this.persistLocal();
    this.emit();
    return { seedLoaded };
  }

  switchDemoPartner(displayName) {
    if (this.mode !== 'demo') return;
    const target = this.members.find((m) => m.display_name === displayName);
    if (!target) return;
    this.currentMember = target;
    this.persistLocal();
    this.emit();
    this.notifyToast(`Registrando ahora como ${target.display_name}`, 'neutral');
  }

  async loadInitialSeed() {
    try {
      const res = await fetch('./data/initial-seed.json', { cache: 'no-cache' });
      if (res.status === 404) {
        return false;
      }
      if (!res.ok) return false;
      const payload = await res.json();
      if (!payload || payload.missing) return false;
      this.applySeedObject(payload, { replaceAll: true });
      return true;
    } catch {
      return false;
    }
  }

  applySeedObject(payload, { replaceAll = false } = {}) {
    if (replaceAll) {
      this.dailyLogsMap = {};
      this.cycleOverridesMap = {};
    }

    if (payload.profile) {
      this.profile = normalizeProfileRecord({
        ...(replaceAll ? {} : this.profile),
        ...payload.profile,
      });
    }

    if (Array.isArray(payload.cycle_overrides)) {
      for (const ov of payload.cycle_overrides) {
        if (!ov?.period_start_date) continue;
        this.cycleOverridesMap[ov.period_start_date] = {
          period_start_date: ov.period_start_date,
          is_altered: Boolean(ov.is_altered),
          alteration_reason: ov.alteration_reason || '',
          updated_at: ov.updated_at || '2026-12-22T23:59:00Z',
        };
      }
    }

    if (Array.isArray(payload.daily_logs)) {
      for (const row of payload.daily_logs) {
        if (!row?.log_date) continue;
        this.dailyLogsMap[row.log_date] = normalizeLogRecord({
          ...row,
          updated_by_name: row.updated_by_name || 'Historial Flo',
          updated_at: row.updated_at || '2026-12-22T23:59:00Z',
        });
      }
    }

    this.persistLocal();
    this.emit();
  }

  /* --------------------------------------------------------------------------
     Supabase REST Auth, Single-Flight Token Refresh & PostgREST Client
     -------------------------------------------------------------------------- */

  getAuthHeaders(extra = {}) {
    const { publishableKey } = getEffectiveSupabaseConfig();
    const headers = {
      apikey: publishableKey,
      'Content-Type': 'application/json',
      ...extra,
    };
    if (this.session?.access_token) {
      headers.Authorization = `Bearer ${this.session.access_token}`;
    }
    return headers;
  }

  async signInWithPassword(email, password) {
    if (!isSupabaseConfigured()) {
      throw new Error(
        'Configura primero la URL y la clave pública de Supabase en el panel desplegable o en js/1-config.js.'
      );
    }

    const { url, publishableKey } = getEffectiveSupabaseConfig();
    const res = await fetch(`${url}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: {
        apikey: publishableKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email: email.trim(), password }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      throw new Error(
        data.error_description || data.msg || 'Correo o contraseña incorrectos.'
      );
    }

    // If re-authenticating as a different user with no shared space yet, keep existing queue only if same user
    const prevUserId = this.session?.user?.id;
    if (prevUserId && data.user?.id && prevUserId !== data.user.id) {
      this.offlineQueue = [];
      this.dailyLogsMap = {};
      this.cycleOverridesMap = {};
      this.lastSyncedAtBySpace = {};
    }

    this.session = {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
      user: data.user,
    };
    this.mode = 'supabase';
    this.syncStatus = 'syncing';
    await this.persistLocal();

    await this.syncNow({ reason: 'signin', throwOnError: true });
    this.emit();
  }

  isTokenExpiringSoon() {
    if (!this.session?.access_token) return true;
    if (!this.session?.expires_at) return false;
    const nowSec = Math.floor(Date.now() / 1000);
    return this.session.expires_at - nowSec <= TOKEN_REFRESH_BUFFER_SEC;
  }

  async ensureFreshToken({ force = false } = {}) {
    if (!this.session?.refresh_token) return;
    if (!force && !this.isTokenExpiringSoon()) return;

    if (this.tokenRefreshPromise) {
      return this.tokenRefreshPromise;
    }

    this.tokenRefreshPromise = (async () => {
      const { url, publishableKey } = getEffectiveSupabaseConfig();
      const res = await fetch(`${url}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: {
          apikey: publishableKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ refresh_token: this.session.refresh_token }),
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        const errCode = String(data.error_code || data.error || '').toLowerCase();
        const errDesc = String(data.error_description || data.msg || '').toLowerCase();
        const explicitlyRevoked =
          (res.status === 400 || res.status === 401 || res.status === 403) &&
          (errCode === 'invalid_grant' ||
            errCode === 'refresh_token_not_found' ||
            errCode === 'refresh_token_already_used' ||
            errCode === 'session_not_found' ||
            errCode === 'bad_jwt' ||
            errCode === 'user_banned' ||
            errDesc.includes('invalid refresh token') ||
            errDesc.includes('revoked'));

        if (explicitlyRevoked && this.isOnline()) {
          throw new AuthRevokedError('Tu sesión expiró. Inicia sesión nuevamente para sincronizar.');
        }

        throw new Error(`No se pudo renovar el token (${res.status}).`);
      }

      if (!data.access_token) {
        throw new Error('Respuesta de renovación de sesión incompleta.');
      }

      this.session = {
        access_token: data.access_token,
        refresh_token: data.refresh_token || this.session.refresh_token,
        expires_at: Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
        user: data.user || this.session.user,
      };
      await this.persistLocal();

      // Push refreshed access_token to active Phoenix Realtime channel so RLS subscription stays alive
      this.pushRealtimeAccessToken();
    })();

    try {
      await this.tokenRefreshPromise;
    } finally {
      this.tokenRefreshPromise = null;
    }
  }

  handleRevokedSession(message) {
    this.disconnectRealtime();
    this.clearPushSyncMetaLocal();
    this.push.hasSubscription = false;
    this.push.synced = false;
    this.push.endpoint = '';
    // Preserve local dailyLogsMap, cycleOverridesMap, and offlineQueue so user never loses offline work!
    this.mode = null;
    this.session = null;
    this.syncStatus = 'idle';
    this.persistLocal();
    this.emit();
    this.notifyToast(message || 'Tu sesión expiró. Inicia sesión nuevamente.', 'amber');
  }

  async supabaseRest(path, options = {}) {
    await this.ensureFreshToken();
    const { url } = getEffectiveSupabaseConfig();
    const res = await fetch(`${url}/rest/v1/${path}`, {
      ...options,
      headers: this.getAuthHeaders(options.headers || {}),
    });

    // Retry once if server rejected a drifted/expired access token
    if (res.status === 401 && !options._retriedAuth && this.session?.refresh_token) {
      await this.ensureFreshToken({ force: true });
      return this.supabaseRest(path, { ...options, _retriedAuth: true });
    }

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`Supabase REST ${res.status}: ${errBody}`);
    }

    if (res.status === 204) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  /* --------------------------------------------------------------------------
     Unified Bidirectional Sync Engine: syncNow()
     (Token Refresh -> Space Resolution -> Delta Pull + Smart Merge -> Push Outbox -> Realtime)
     -------------------------------------------------------------------------- */

  async syncNow({ reason = 'auto', manual = false, throwOnError = false } = {}) {
    if (this.mode === 'demo') {
      this.syncStatus = 'demo';
      this.emit();
      if (manual) {
        this.notifyToast('Modo local activo • Datos guardados en este dispositivo', 'neutral');
      }
      return false;
    }

    if (this.mode !== 'supabase' || !this.session || !isSupabaseConfigured()) {
      return false;
    }

    if (!this.isOnline()) {
      this.disconnectRealtime();
      this.syncStatus = 'offline';
      this.emit();
      if (manual) {
        const pending = this.offlineQueue.length;
        this.notifyToast(
          pending > 0
            ? `Sin conexión • ${pending} ${pending === 1 ? 'cambio pendiente' : 'cambios pendientes'}`
            : 'Sin conexión • Usando tus datos guardados localmente',
          'amber'
        );
      }
      return false;
    }

    // Mutex: prevent overlapping sync runs when online/focus/visibilitychange fire together
    if (this.syncPromise) {
      this.pendingFollowUpSync = true;
      return this.syncPromise;
    }

    this.syncPromise = (async () => {
      this.syncStatus = 'syncing';
      this.emit();

      try {
        await this.ensureFreshToken();
        await this.ensureSpaceResolved();

        const pullResult = await this.pullRemoteDeltas();
        const flushResult = await this.flushOutboxInternal();

        if (flushResult.remainingCount === 0) {
          this.syncStatus = 'synced';
        } else {
          this.syncStatus = this.isOnline() ? 'error' : 'offline';
        }

        await this.persistLocal();
        await this.reconcilePushSubscription({ syncRemote: true });
        this.ensureRealtimeConnected();
        this.emit();

        if (pullResult.partnerChangesCount > 0 && reason !== 'signin') {
          this.notifyToast('Actualizado • Cambios nuevos de tu pareja', 'sync');
        } else if (manual && flushResult.remainingCount === 0) {
          this.notifyToast('Sincronizado con tu espacio compartido', 'sync');
        } else if (manual && flushResult.remainingCount > 0) {
          this.notifyToast('No se pudieron enviar algunos cambios. Toca para reintentar.', 'amber');
        }

        return true;
      } catch (err) {
        if (err?.isAuthRevoked) {
          this.handleRevokedSession(err.message);
          if (throwOnError) throw err;
          return false;
        }

        console.warn(`[CyloStore] syncNow (${reason}) deferred:`, err?.message || err);
        this.syncStatus = this.isOnline() ? 'error' : 'offline';
        this.emit();

        if (manual) {
          this.notifyToast(
            this.isOnline()
              ? 'Error de red al sincronizar. Toca el estado para reintentar.'
              : 'Sin conexión • Tus cambios siguen seguros en el dispositivo',
            'amber'
          );
        }

        if (throwOnError) throw err;
        return false;
      } finally {
        this.syncPromise = null;
        if (this.pendingFollowUpSync) {
          this.pendingFollowUpSync = false;
          if (this.offlineQueue.length > 0 && this.isOnline() && this.mode === 'supabase') {
            this.scheduleSync('followup', 120);
          }
        }
      }
    })();

    return this.syncPromise;
  }

  async ensureSpaceResolved() {
    const userId = this.session?.user?.id;
    if (!userId) throw new Error('Sesión sin identificador de usuario.');

    // Refresh memberships & space metadata when missing or on initial login
    const myMemberships = await this.supabaseRest(
      `space_members?user_id=eq.${encodeURIComponent(userId)}&select=space_id,user_id,display_name,role`
    );

    if (!Array.isArray(myMemberships) || myMemberships.length === 0) {
      throw new Error(
        'Tu cuenta aún no está vinculada a un espacio compartido (space_members).'
      );
    }

    const activeMembership = myMemberships[0];
    const spaceId = activeMembership.space_id;

    // If switching into a different spaceId cleanly reset local dataset cache for the new space
    if (this.space?.id && this.space.id !== spaceId && this.space.id !== 'demo-shared-space-cylo') {
      this.dailyLogsMap = {};
      this.cycleOverridesMap = {};
      this.offlineQueue = [];
    }

    this.currentMember = activeMembership;

    const [spaces, members] = await Promise.all([
      this.supabaseRest(`cycle_spaces?id=eq.${encodeURIComponent(spaceId)}&select=id,name`),
      this.supabaseRest(
        `space_members?space_id=eq.${encodeURIComponent(spaceId)}&select=space_id,user_id,display_name,role`
      ),
    ]);

    this.space = spaces?.[0] || { id: spaceId, name: 'Espacio compartido' };
    this.members = Array.isArray(members) && members.length ? members : [activeMembership];
  }

  /* --------------------------------------------------------------------------
     Delta Pull & Non-Destructive Field-Level Conflict Resolution
     -------------------------------------------------------------------------- */

  mergeRemoteLogRow(remoteRaw) {
    const remote = normalizeLogRecord(remoteRaw);
    const logDate = remote.log_date;
    const pendingIdx = this.offlineQueue.findIndex((item) => item.key === `log:${logDate}`);

    if (pendingIdx === -1) {
      const prev = this.dailyLogsMap[logDate];
      const changed =
        !prev ||
        prev.updated_at !== remote.updated_at ||
        LOG_DATA_FIELDS.some((f) => !areFieldValuesEqual(prev[f], remote[f]));
      this.dailyLogsMap[logDate] = remote;
      return changed;
    }

    // Pending offline mutation exists for this exact date: perform 3-way field-level merge!
    const op = this.offlineQueue[pendingIdx];
    const base = op.baseRecord || {};
    const fieldTimestamps = op.fieldTimestamps || {};
    const localRec = op.record || {};

    if (op.type === 'delete_log') {
      // Check if remote partner added/modified any field compared to what local user deleted
      const partnerAddedData = LOG_DATA_FIELDS.some(
        (f) => !areFieldValuesEqual(remote[f], base[f]) && isFieldMeaningfullySet(f, remote[f])
      );
      if (!partnerAddedData) {
        // Partner didn't add new fields; keep local delete queued
        delete this.dailyLogsMap[logDate];
        return false;
      }
      // Partner added new data while local cleared old fields: preserve partner's new fields!
      const resurrected = normalizeLogRecord({
        ...remote,
        ...Object.fromEntries(
          LOG_DATA_FIELDS.map((f) => {
            const remoteChanged = !areFieldValuesEqual(remote[f], base[f]);
            return [f, remoteChanged ? remote[f] : null];
          })
        ),
      });
      if (!this.isLogEmpty(resurrected)) {
        this.dailyLogsMap[logDate] = resurrected;
        this.offlineQueue[pendingIdx] = {
          key: `log:${logDate}`,
          type: 'upsert_log',
          logDate,
          client_updated_at: new Date().toISOString(),
          baseRecord: clonePlain(remote),
          fieldTimestamps,
          record: clonePlain(resurrected),
        };
        return true;
      }
      return false;
    }

    // Both local pending upsert_log and remote row exist on same date: merge field by field
    const baseNormalized = normalizeLogRecord({ log_date: logDate, ...base });
    const localNormalized = normalizeLogRecord({ log_date: logDate, ...localRec });
    const merged = { ...remote };

    // Resolve bleeding triad (is_period, bleeding_type, flow_level) atomically so states stay coherent
    const localEditedBleeding = BLEEDING_TRIAD_FIELDS.some((f) => Boolean(fieldTimestamps[f]));
    const remoteChangedBleeding = BLEEDING_TRIAD_FIELDS.some(
      (f) => !areFieldValuesEqual(remote[f], baseNormalized[f])
    );

    if (!localEditedBleeding) {
      for (const f of BLEEDING_TRIAD_FIELDS) merged[f] = remote[f];
    } else if (!remoteChangedBleeding) {
      for (const f of BLEEDING_TRIAD_FIELDS) merged[f] = localNormalized[f];
    } else {
      const localHasBleed = Boolean(localNormalized.is_period || localNormalized.bleeding_type);
      const remoteHasBleed = Boolean(remote.is_period || remote.bleeding_type);
      const localBleedTs = Math.max(
        ...BLEEDING_TRIAD_FIELDS.map((f) => Date.parse(fieldTimestamps[f] || 0)),
        Date.parse(op.client_updated_at || 0)
      );
      const remoteTs = Date.parse(remote.updated_at || 0);
      const winner =
        localHasBleed && !remoteHasBleed
          ? localNormalized
          : remoteHasBleed && !localHasBleed
            ? remote
            : localBleedTs >= remoteTs
              ? localNormalized
              : remote;
      for (const f of BLEEDING_TRIAD_FIELDS) merged[f] = winner[f];
    }

    for (const field of LOG_DATA_FIELDS) {
      if (BLEEDING_TRIAD_FIELDS.includes(field)) continue;

      const localEdited = Boolean(fieldTimestamps[field]);
      if (!localEdited) {
        // Local partner did not touch this field -> keep remote partner's value
        merged[field] = remote[field];
        continue;
      }

      const remoteChangedFromBase = !areFieldValuesEqual(remote[field], baseNormalized[field]);
      if (!remoteChangedFromBase) {
        // Remote partner did not touch this field -> local partner's edit always wins
        merged[field] = localNormalized[field];
        continue;
      }

      // Both partners modified the exact same field while offline:
      if (field === 'symptoms' || field === 'moods' || field === 'health_tags') {
        // Union non-empty symptom/mood/health tags when both added tags
        const union = [...new Set([...(remote[field] || []), ...(localNormalized[field] || [])])];
        merged[field] = union;
      } else if (field === 'intimacy_tags') {
        const union = [...new Set([...(remote.intimacy_tags || []), ...(localNormalized.intimacy_tags || [])])];
        const hasActivity = union.some((t) => SEX_ACTIVITY_SET.has(t));
        merged.intimacy_tags = hasActivity ? union.filter((t) => t !== 'no_sex') : union;
      } else if (field === 'intimacy_count') {
        const localCount = Number(localNormalized.intimacy_count) || 0;
        const remoteCount = Number(remote.intimacy_count) || 0;
        const localTs = Date.parse(fieldTimestamps[field] || op.client_updated_at || 0);
        const remoteTs = Date.parse(remote.updated_at || 0);
        if (localCount > 0 && remoteCount > 0) {
          merged.intimacy_count = Math.max(localCount, remoteCount);
        } else {
          merged.intimacy_count = localTs >= remoteTs ? localCount : remoteCount;
        }
      } else if (
        (field === 'notes' || field === 'medication_notes') &&
        remote[field] &&
        localNormalized[field] &&
        remote[field].trim() !== localNormalized[field].trim()
      ) {
        const rTrim = remote[field].trim();
        const lTrim = localNormalized[field].trim();
        merged[field] = rTrim.includes(lTrim)
          ? rTrim
          : lTrim.includes(rTrim)
            ? lTrim
            : `${rTrim} · ${lTrim}`;
      } else {
        // Scalar conflict: preserve non-empty value if one side is empty, otherwise timestamp LWW
        const localSet = isFieldMeaningfullySet(field, localNormalized[field]);
        const remoteSet = isFieldMeaningfullySet(field, remote[field]);
        if (localSet && !remoteSet) {
          merged[field] = localNormalized[field];
        } else if (remoteSet && !localSet) {
          merged[field] = remote[field];
        } else {
          const localTs = Date.parse(fieldTimestamps[field] || op.client_updated_at || 0);
          const remoteTs = Date.parse(remote.updated_at || 0);
          merged[field] = localTs >= remoteTs ? localNormalized[field] : remote[field];
        }
      }
    }

    const actor = this.getActorInfo();
    const normalizedMerged = normalizeLogRecord({
      ...merged,
      log_date: logDate,
      updated_by: actor.userId,
      updated_by_name: localRec.updated_by_name || actor.displayName,
      updated_at: new Date().toISOString(),
    });

    const prevLocal = this.dailyLogsMap[logDate];
    const partnerContributed = LOG_DATA_FIELDS.some(
      (f) => !areFieldValuesEqual(prevLocal?.[f], normalizedMerged[f])
    );

    this.dailyLogsMap[logDate] = normalizedMerged;
    this.offlineQueue[pendingIdx] = {
      ...op,
      baseRecord: clonePlain(remote),
      record: clonePlain(normalizedMerged),
    };

    return partnerContributed;
  }

  async pullRemoteDeltas() {
    const spaceId = this.space?.id;
    if (!spaceId) return { partnerChangesCount: 0 };

    const myUserId = this.session?.user?.id;
    const prevCursor = this.lastSyncedAtBySpace[spaceId] || null;
    const syncStartedAt = new Date().toISOString();
    let partnerChangesCount = 0;
    let maxObservedIso = syncStartedAt;

    const trackTimestamp = (ts) => {
      if (ts && ts > maxObservedIso) maxObservedIso = ts;
    };

    if (!prevCursor) {
      // Initial full snapshot for this space_id
      const [profiles, overrides, logs] = await Promise.all([
        this.supabaseRest(`cycle_profiles?space_id=eq.${encodeURIComponent(spaceId)}&select=*`),
        this.supabaseRest(`cycle_overrides?space_id=eq.${encodeURIComponent(spaceId)}&select=*`),
        this.supabaseRest(
          `daily_logs?space_id=eq.${encodeURIComponent(spaceId)}&order=log_date.asc&select=*`
        ),
      ]);

      if (profiles?.[0]) {
        trackTimestamp(profiles[0].updated_at);
        this.mergeRemoteProfile(profiles[0]);
      }

      const remoteOverrideDates = new Set();
      for (const ov of overrides || []) {
        remoteOverrideDates.add(ov.period_start_date);
        trackTimestamp(ov.updated_at);
        this.mergeRemoteOverride(ov);
      }
      for (const localStart of Object.keys(this.cycleOverridesMap)) {
        const hasPending = this.offlineQueue.some((op) => op.key === `ov:${localStart}`);
        if (!remoteOverrideDates.has(localStart) && !hasPending) {
          delete this.cycleOverridesMap[localStart];
        }
      }

      const remoteLogDates = new Set();
      for (const row of logs || []) {
        remoteLogDates.add(row.log_date);
        trackTimestamp(row.updated_at);
        const changed = this.mergeRemoteLogRow(row);
        if (changed && row.updated_by && row.updated_by !== myUserId) {
          partnerChangesCount++;
        }
      }
      for (const localDate of Object.keys(this.dailyLogsMap)) {
        const hasPending = this.offlineQueue.some((op) => op.key === `log:${localDate}`);
        if (!remoteLogDates.has(localDate) && !hasPending) {
          delete this.dailyLogsMap[localDate];
        }
      }
    } else {
      // Incremental delta pull since (last_synced_at - 10s overlap buffer) + lightweight key manifest for remote deletes
      const bufferedMs = Math.max(0, Date.parse(prevCursor) - DELTA_CLOCK_SKEW_BUFFER_MS);
      const bufferedIso = new Date(bufferedMs).toISOString();
      const encSpace = encodeURIComponent(spaceId);
      const encSince = encodeURIComponent(bufferedIso);

      const [deltaProfiles, deltaOverrides, allOverrideKeys, deltaLogs, allLogKeys] =
        await Promise.all([
          this.supabaseRest(
            `cycle_profiles?space_id=eq.${encSpace}&updated_at=gte.${encSince}&select=*`
          ),
          this.supabaseRest(
            `cycle_overrides?space_id=eq.${encSpace}&updated_at=gte.${encSince}&select=*`
          ),
          this.supabaseRest(
            `cycle_overrides?space_id=eq.${encSpace}&select=period_start_date`
          ),
          this.supabaseRest(
            `daily_logs?space_id=eq.${encSpace}&updated_at=gte.${encSince}&order=log_date.asc&select=*`
          ),
          this.supabaseRest(`daily_logs?space_id=eq.${encSpace}&select=log_date`),
        ]);

      if (deltaProfiles?.[0]) {
        const rp = deltaProfiles[0];
        trackTimestamp(rp.updated_at);
        const profChanged = this.mergeRemoteProfile(rp);
        if (profChanged && rp.updated_by && rp.updated_by !== myUserId) {
          partnerChangesCount++;
        }
      }

      for (const ov of deltaOverrides || []) {
        trackTimestamp(ov.updated_at);
        const ovChanged = this.mergeRemoteOverride(ov);
        if (ovChanged && ov.updated_by && ov.updated_by !== myUserId) {
          partnerChangesCount++;
        }
      }

      if (Array.isArray(allOverrideKeys)) {
        const activeOvSet = new Set(allOverrideKeys.map((r) => r.period_start_date));
        for (const localStart of Object.keys(this.cycleOverridesMap)) {
          const hasPending = this.offlineQueue.some((op) => op.key === `ov:${localStart}`);
          if (!activeOvSet.has(localStart) && !hasPending) {
            delete this.cycleOverridesMap[localStart];
            partnerChangesCount++;
          }
        }
      }

      for (const row of deltaLogs || []) {
        trackTimestamp(row.updated_at);
        const logChanged = this.mergeRemoteLogRow(row);
        if (logChanged && row.updated_by && row.updated_by !== myUserId) {
          partnerChangesCount++;
        }
      }

      if (Array.isArray(allLogKeys)) {
        const activeLogSet = new Set(allLogKeys.map((r) => r.log_date));
        for (const localDate of Object.keys(this.dailyLogsMap)) {
          const hasPending = this.offlineQueue.some((op) => op.key === `log:${localDate}`);
          if (!activeLogSet.has(localDate) && !hasPending) {
            delete this.dailyLogsMap[localDate];
            partnerChangesCount++;
          }
        }
      }
    }

    this.lastSyncedAtBySpace[spaceId] = maxObservedIso;
    return { partnerChangesCount };
  }

  mergeRemoteOverride(remoteOv) {
    const key = remoteOv.period_start_date;
    const pendingIdx = this.offlineQueue.findIndex((op) => op.key === `ov:${key}`);
    if (pendingIdx !== -1) {
      const op = this.offlineQueue[pendingIdx];
      const localTs = Date.parse(op.client_updated_at || 0);
      const remoteTs = Date.parse(remoteOv.updated_at || 0);
      if (localTs >= remoteTs) {
        return false;
      }
      // Remote override is strictly newer than queued override
      this.offlineQueue.splice(pendingIdx, 1);
    }

    const prev = this.cycleOverridesMap[key];
    const changed =
      !prev ||
      Boolean(prev.is_altered) !== Boolean(remoteOv.is_altered) ||
      (prev.alteration_reason || '') !== (remoteOv.alteration_reason || '');
    this.cycleOverridesMap[key] = remoteOv;
    return changed;
  }

  mergeRemoteProfile(remoteProf) {
    const normalizedRemote = normalizeProfileRecord(remoteProf);
    const pendingIdx = this.offlineQueue.findIndex((op) => op.key === 'profile');
    if (pendingIdx === -1) {
      const prev = this.profile;
      const changed = PROFILE_DATA_FIELDS.some((f) => !areFieldValuesEqual(prev[f], normalizedRemote[f]));
      this.profile = normalizedRemote;
      return changed;
    }

    // Merge non-conflicting profile fields using fieldTimestamps
    const op = this.offlineQueue[pendingIdx];
    const base = normalizeProfileRecord(op.baseRecord || DEFAULT_PROFILE);
    const fieldTimestamps = op.fieldTimestamps || {};
    const localProf = normalizeProfileRecord(op.record || this.profile);
    const merged = { ...normalizedRemote };

    for (const f of PROFILE_DATA_FIELDS) {
      if (!fieldTimestamps[f]) {
        merged[f] = normalizedRemote[f] ?? DEFAULT_PROFILE[f];
      } else if (areFieldValuesEqual(normalizedRemote[f], base[f])) {
        merged[f] = localProf[f];
      } else {
        const localTs = Date.parse(fieldTimestamps[f] || op.client_updated_at || 0);
        const remoteTs = Date.parse(normalizedRemote.updated_at || 0);
        merged[f] = localTs >= remoteTs ? localProf[f] : normalizedRemote[f];
      }
    }

    const normalizedMerged = normalizeProfileRecord(merged);
    const changed = PROFILE_DATA_FIELDS.some(
      (f) => !areFieldValuesEqual(this.profile[f], normalizedMerged[f])
    );
    this.profile = normalizedMerged;
    this.offlineQueue[pendingIdx] = {
      ...op,
      baseRecord: clonePlain(normalizedRemote),
      record: clonePlain(normalizedMerged),
    };
    return changed;
  }

  /* --------------------------------------------------------------------------
     Outbox Flush via PostgREST (Prefer: resolution=merge-duplicates,return=representation)
     -------------------------------------------------------------------------- */

  async flushOutboxInternal() {
    if (this.mode !== 'supabase' || !this.space?.id || this.offlineQueue.length === 0) {
      return { remainingCount: this.offlineQueue.length };
    }

    const spaceId = this.space.id;
    const queueSnapshot = [...this.offlineQueue];
    const remaining = [];

    for (const op of queueSnapshot) {
      try {
        if (op.type === 'upsert_log') {
          const r = normalizeLogRecord(op.record);
          const v3Body = {
            space_id: spaceId,
            log_date: r.log_date,
            is_period: Boolean(r.is_period),
            bleeding_type: r.bleeding_type || null,
            flow_level: r.flow_level || null,
            intimacy_type: r.intimacy_type || null,
            intimacy_count: Number(r.intimacy_count) || 0,
            intimacy_tags: Array.isArray(r.intimacy_tags) ? r.intimacy_tags : [],
            emergency_pill: Boolean(r.emergency_pill),
            symptoms: Array.isArray(r.symptoms) ? r.symptoms : [],
            moods: Array.isArray(r.moods) ? r.moods : [],
            health_tags: Array.isArray(r.health_tags) ? r.health_tags : [],
            medication_notes: r.medication_notes || '',
            weight_kg: r.weight_kg ?? null,
            notes: r.notes || '',
            updated_by: this.session?.user?.id || null,
            updated_by_name: r.updated_by_name || this.getActorInfo().displayName,
          };

          let rows;
          let usedLegacyV2Fallback = false;
          try {
            rows = await this.supabaseRest('daily_logs?on_conflict=space_id,log_date', {
              method: 'POST',
              headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
              body: JSON.stringify(v3Body),
            });
          } catch (postErr) {
            const msg = String(postErr?.message || '');
            const missingV3Schema =
              msg.includes('intimacy_count') ||
              msg.includes('intimacy_tags') ||
              msg.includes('PGRST204') ||
              msg.includes('daily_logs_intimacy_type_check');
            if (!missingV3Schema) throw postErr;

            // Graceful fallback when remote DB has not executed 04_upgrade_v3.sql yet
            usedLegacyV2Fallback = true;
            const { intimacy_count: _ic, intimacy_tags: _it, ...v2Body } = v3Body;
            if (v2Body.intimacy_type === 'none') v2Body.intimacy_type = null;
            rows = await this.supabaseRest('daily_logs?on_conflict=space_id,log_date', {
              method: 'POST',
              headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
              body: JSON.stringify(v2Body),
            });
          }

          if (Array.isArray(rows) && rows[0]) {
            const canonical = usedLegacyV2Fallback
              ? {
                  ...rows[0],
                  intimacy_count: r.intimacy_count,
                  intimacy_tags: r.intimacy_tags,
                  intimacy_type: r.intimacy_type,
                }
              : rows[0];
            this.dailyLogsMap[r.log_date] = normalizeLogRecord(canonical);
            if (rows[0].updated_at && rows[0].updated_at > (this.lastSyncedAtBySpace[spaceId] || '')) {
              this.lastSyncedAtBySpace[spaceId] = rows[0].updated_at;
            }
          }
        } else if (op.type === 'delete_log') {
          await this.supabaseRest(
            `daily_logs?space_id=eq.${encodeURIComponent(spaceId)}&log_date=eq.${encodeURIComponent(op.logDate)}`,
            {
              method: 'DELETE',
              headers: { Prefer: 'return=representation' },
            }
          );
        } else if (op.type === 'upsert_override') {
          const ov = op.record;
          const rows = await this.supabaseRest(
            'cycle_overrides?on_conflict=space_id,period_start_date',
            {
              method: 'POST',
              headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
              body: JSON.stringify({
                space_id: spaceId,
                period_start_date: ov.period_start_date,
                is_altered: Boolean(ov.is_altered),
                alteration_reason: ov.alteration_reason || '',
                updated_by: this.session?.user?.id || null,
              }),
            }
          );
          if (Array.isArray(rows) && rows[0]) {
            this.cycleOverridesMap[ov.period_start_date] = rows[0];
            if (rows[0].updated_at && rows[0].updated_at > (this.lastSyncedAtBySpace[spaceId] || '')) {
              this.lastSyncedAtBySpace[spaceId] = rows[0].updated_at;
            }
          }
        } else if (op.type === 'upsert_profile') {
          const p = normalizeProfileRecord(op.record);
          const rows = await this.supabaseRest('cycle_profiles?on_conflict=space_id', {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
            body: JSON.stringify({
              space_id: spaceId,
              subject_name: p.subject_name || DEFAULT_PROFILE.subject_name,
              age: p.age ?? null,
              weight_kg: p.weight_kg ?? null,
              contraceptive_method: p.contraceptive_method || 'none',
              contraceptive_start_date: p.contraceptive_start_date || null,
              contraceptive_notes: p.contraceptive_notes || '',
              auto_calculate: Boolean(p.auto_calculate),
              cycle_length_override: p.cycle_length_override ?? null,
              period_length_override: p.period_length_override ?? null,
              luteal_phase_length: p.luteal_phase_length || 14,
              show_fertile_window: Boolean(p.show_fertile_window),
              show_cycle_days: Boolean(p.show_cycle_days),
              updated_by: this.session?.user?.id || null,
            }),
          });
          if (Array.isArray(rows) && rows[0]) {
            this.profile = normalizeProfileRecord(rows[0]);
            if (rows[0].updated_at && rows[0].updated_at > (this.lastSyncedAtBySpace[spaceId] || '')) {
              this.lastSyncedAtBySpace[spaceId] = rows[0].updated_at;
            }
          }
        }
      } catch (err) {
        if (err?.isAuthRevoked) throw err;
        console.warn('[CyloStore] Outbox item deferred:', op.key, err?.message || err);
        remaining.push(op);
      }
    }

    // Preserve any newer mutations enqueued while network calls were awaiting
    const snapshotSet = new Set(queueSnapshot);
    const newlyAddedDuringFlush = this.offlineQueue.filter((item) => !snapshotSet.has(item));
    const mergedRemaining = [...remaining];
    for (const freshOp of newlyAddedDuringFlush) {
      const idx = mergedRemaining.findIndex((r) => r.key === freshOp.key);
      if (idx !== -1) mergedRemaining[idx] = freshOp;
      else mergedRemaining.push(freshOp);
    }

    this.offlineQueue = mergedRemaining;
    return { remainingCount: this.offlineQueue.length };
  }

  async flushQueue() {
    if (this.mode !== 'supabase') return;
    return this.syncNow({ reason: 'mutation' });
  }

  async pullRemoteState() {
    return this.syncNow({ reason: 'pull' });
  }

  async signOut() {
    this.disconnectRealtime();
    clearTimeout(this.syncDebounceTimer);

    // Cleanly unlink active Web Push subscription and delete endpoint row before revoking JWT
    await this.unlinkPushDevice({ silent: true, resetEnabled: true });

    if (this.mode === 'supabase' && this.session?.access_token && isSupabaseConfigured() && this.isOnline()) {
      try {
        const { url } = getEffectiveSupabaseConfig();
        await fetch(`${url}/auth/v1/logout`, {
          method: 'POST',
          headers: this.getAuthHeaders(),
        });
      } catch {
        // Ignore network logout failures
      }
    }

    this.mode = null;
    this.session = null;
    this.space = null;
    this.members = [];
    this.currentMember = null;
    this.offlineQueue = [];
    this.lastSyncedAtBySpace = {};
    this.syncStatus = 'idle';
    this.realtimeConnected = false;

    const keysToClear = [
      STORAGE_KEYS.SESSION,
      STORAGE_KEYS.MODE,
      STORAGE_KEYS.STATE,
      STORAGE_KEYS.QUEUE,
      STORAGE_KEYS.LAST_SYNC,
    ];

    try {
      if (typeof localStorage !== 'undefined') {
        for (const k of keysToClear) localStorage.removeItem(k);
      }
    } catch {
      // Ignore storage cleanup errors
    }

    await idbClearKeys(keysToClear);

    this.dailyLogsMap = {};
    this.cycleOverridesMap = {};
    this.profile = { ...DEFAULT_PROFILE };
    this.emit();
  }

  /* --------------------------------------------------------------------------
     Supabase Realtime via Native Phoenix WebSocket (Zero Duplicate Subscriptions)
     -------------------------------------------------------------------------- */

  ensureRealtimeConnected() {
    if (
      this.mode !== 'supabase' ||
      !this.space?.id ||
      !this.session?.access_token ||
      !this.isOnline() ||
      typeof WebSocket === 'undefined'
    ) {
      return;
    }

    const expectedTopic = `realtime:cylo-space-${this.space.id}`;
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) &&
      this.wsTopic === expectedTopic
    ) {
      return;
    }

    this.connectRealtime();
  }

  pushRealtimeAccessToken() {
    if (
      this.ws &&
      this.ws.readyState === WebSocket.OPEN &&
      this.wsTopic &&
      this.session?.access_token
    ) {
      try {
        this.ws.send(
          JSON.stringify({
            topic: this.wsTopic,
            event: 'access_token',
            payload: { access_token: this.session.access_token },
            ref: String(this.wsRef++),
            join_ref: this.wsJoinRef,
          })
        );
      } catch {
        // Ignore socket write warnings
      }
    }
  }

  async connectRealtime() {
    if (
      this.mode !== 'supabase' ||
      !this.space?.id ||
      !this.session?.access_token ||
      !this.isOnline() ||
      typeof WebSocket === 'undefined'
    ) {
      return;
    }

    const connId = ++this.wsConnId;
    this.disconnectRealtime({ keepConnId: true });

    try {
      await this.ensureFreshToken();
    } catch (err) {
      if (err?.isAuthRevoked) {
        this.handleRevokedSession(err.message);
      }
      return;
    }

    // Abort if another connect/disconnect superseded us while awaiting token refresh
    if (connId !== this.wsConnId || this.mode !== 'supabase' || !this.space?.id || !this.isOnline()) {
      return;
    }

    const { url, publishableKey } = getEffectiveSupabaseConfig();
    const wsBase = url.replace(/^https:\/\//, 'wss://').replace(/^http:\/\//, 'ws://');
    const wsUrl = `${wsBase}/realtime/v1/websocket?apikey=${encodeURIComponent(publishableKey)}&vsn=1.0.0`;
    const topic = `realtime:cylo-space-${this.space.id}`;

    try {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;
      this.wsTopic = topic;

      ws.onopen = () => {
        if (connId !== this.wsConnId) {
          try {
            ws.close();
          } catch {
            // Ignore close errors
          }
          return;
        }

        this.wsReconnectAttempts = 0;
        this.wsLastSeenAt = Date.now();
        const spaceFilter = `space_id=eq.${this.space.id}`;
        const joinRef = String(this.wsRef++);
        this.wsJoinRef = joinRef;

        const joinPayload = {
          topic,
          event: 'phx_join',
          payload: {
            config: {
              broadcast: { self: false },
              presence: { key: '' },
              postgres_changes: [
                { event: '*', schema: 'public', table: 'daily_logs', filter: spaceFilter },
                { event: '*', schema: 'public', table: 'cycle_profiles', filter: spaceFilter },
                { event: '*', schema: 'public', table: 'cycle_overrides', filter: spaceFilter },
              ],
            },
            access_token: this.session.access_token,
          },
          ref: joinRef,
          join_ref: joinRef,
        };
        ws.send(JSON.stringify(joinPayload));

        clearInterval(this.wsHeartbeatTimer);
        this.wsHeartbeatTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                topic: 'phoenix',
                event: 'heartbeat',
                payload: {},
                ref: String(this.wsRef++),
              })
            );
          }
        }, 25000);
      };

      ws.onmessage = (event) => {
        if (connId !== this.wsConnId) return;
        this.wsLastSeenAt = Date.now();

        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }

        if (
          msg.event === 'phx_reply' &&
          msg.payload?.status === 'ok' &&
          typeof msg.topic === 'string' &&
          msg.topic.startsWith('realtime:')
        ) {
          this.realtimeConnected = true;
          if (this.offlineQueue.length === 0) {
            this.syncStatus = 'synced';
          }
          this.emit();
          return;
        }

        if (msg.event === 'postgres_changes' && msg.payload?.data) {
          this.handleRealtimeChange(msg.payload.data);
        }
      };

      ws.onclose = () => {
        if (connId !== this.wsConnId) return;
        this.realtimeConnected = false;
        this.ws = null;
        clearInterval(this.wsHeartbeatTimer);

        if (this.mode === 'supabase' && this.isOnline()) {
          const delay = Math.min(30000, 1500 * Math.pow(2, this.wsReconnectAttempts++));
          clearTimeout(this.wsReconnectTimer);
          this.wsReconnectTimer = setTimeout(() => {
            this.connectRealtime();
          }, delay);
        }
        this.emit();
      };

      ws.onerror = () => {
        if (connId !== this.wsConnId) return;
        this.realtimeConnected = false;
      };
    } catch (err) {
      console.warn('[CyloStore] Realtime connection warning:', err);
    }
  }

  disconnectRealtime({ keepConnId = false } = {}) {
    if (!keepConnId) {
      this.wsConnId++;
    }
    clearInterval(this.wsHeartbeatTimer);
    clearTimeout(this.wsReconnectTimer);
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onerror = null;
      this.ws.onclose = null;
      try {
        this.ws.close();
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
    this.wsTopic = null;
    this.wsJoinRef = null;
    this.realtimeConnected = false;
  }

  handleRealtimeChange(change) {
    const table = change.table;
    const changeType = change.type || change.eventType;
    const record = change.record || change.new;
    const oldRecord = change.old_record || change.old;
    const myId = this.session?.user?.id;
    const spaceId = this.space?.id;
    let partnerUpdated = false;

    if (table === 'daily_logs') {
      if (changeType === 'DELETE' && oldRecord?.log_date) {
        const hasPending = this.offlineQueue.some((op) => op.key === `log:${oldRecord.log_date}`);
        if (!hasPending && this.dailyLogsMap[oldRecord.log_date]) {
          delete this.dailyLogsMap[oldRecord.log_date];
          partnerUpdated = true;
        }
      } else if (record?.log_date) {
        const changed = this.mergeRemoteLogRow(record);
        if (record.updated_at && spaceId && record.updated_at > (this.lastSyncedAtBySpace[spaceId] || '')) {
          this.lastSyncedAtBySpace[spaceId] = record.updated_at;
        }
        if (changed && record.updated_by && record.updated_by !== myId) {
          partnerUpdated = true;
        }
      }
    } else if (table === 'cycle_overrides') {
      if (changeType === 'DELETE' && oldRecord?.period_start_date) {
        const hasPending = this.offlineQueue.some(
          (op) => op.key === `ov:${oldRecord.period_start_date}`
        );
        if (!hasPending && this.cycleOverridesMap[oldRecord.period_start_date]) {
          delete this.cycleOverridesMap[oldRecord.period_start_date];
          partnerUpdated = true;
        }
      } else if (record?.period_start_date) {
        const changed = this.mergeRemoteOverride(record);
        if (record.updated_at && spaceId && record.updated_at > (this.lastSyncedAtBySpace[spaceId] || '')) {
          this.lastSyncedAtBySpace[spaceId] = record.updated_at;
        }
        if (changed && record.updated_by && record.updated_by !== myId) {
          partnerUpdated = true;
        }
      }
    } else if (table === 'cycle_profiles' && record) {
      const changed = this.mergeRemoteProfile(record);
      if (record.updated_at && spaceId && record.updated_at > (this.lastSyncedAtBySpace[spaceId] || '')) {
        this.lastSyncedAtBySpace[spaceId] = record.updated_at;
      }
      if (changed && record.updated_by && record.updated_by !== myId) {
        partnerUpdated = true;
      }
    }

    this.persistLocal();
    this.emit();

    if (partnerUpdated) {
      this.notifyToast('Actualizado • Cambios nuevos de tu pareja', 'sync');
    }
  }

  getPartnerNameById(userId) {
    const found = this.members.find((m) => m.user_id === userId);
    return found?.display_name || 'tu pareja';
  }

  getActorInfo() {
    return {
      userId: this.currentMember?.user_id || this.session?.user?.id || null,
      displayName: this.currentMember?.display_name || this.profile.subject_name || 'Tú',
    };
  }

  /* --------------------------------------------------------------------------
     Optimistic Local-First Mutations + Deduplicated Durable Outbox
     -------------------------------------------------------------------------- */

  isLogEmpty(log) {
    return (
      !log.is_period &&
      !log.bleeding_type &&
      !log.flow_level &&
      !log.intimacy_type &&
      (!log.intimacy_count || Number(log.intimacy_count) === 0) &&
      (!log.intimacy_tags || log.intimacy_tags.length === 0) &&
      !log.emergency_pill &&
      (!log.symptoms || log.symptoms.length === 0) &&
      (!log.moods || log.moods.length === 0) &&
      (!log.health_tags || log.health_tags.length === 0) &&
      (!log.medication_notes || log.medication_notes.trim() === '') &&
      (log.weight_kg === null || log.weight_kg === '' || log.weight_kg === undefined) &&
      (!log.notes || log.notes.trim() === '')
    );
  }

  enqueueLogMutation({ logDate, prevRecord, nextRecord, isDelete, clientUpdatedAt, explicitFields = null }) {
    if (this.mode !== 'supabase') return;

    const opKey = `log:${logDate}`;
    const existingOp = this.offlineQueue.find((item) => item.key === opKey);
    const baseRecord = existingOp?.baseRecord
      ? existingOp.baseRecord
      : clonePlain(
          prevRecord || {
            log_date: logDate,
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
          }
        );

    const fieldTimestamps = { ...(existingOp?.fieldTimestamps || {}) };
    const fieldsToCheck = explicitFields || LOG_DATA_FIELDS;
    for (const f of fieldsToCheck) {
      if (isDelete || !areFieldValuesEqual(prevRecord?.[f], nextRecord?.[f])) {
        fieldTimestamps[f] = clientUpdatedAt;
      }
    }

    this.offlineQueue = this.offlineQueue.filter((item) => item.key !== opKey);
    if (isDelete) {
      this.offlineQueue.push({
        key: opKey,
        type: 'delete_log',
        logDate,
        client_updated_at: clientUpdatedAt,
        baseRecord,
        fieldTimestamps,
      });
    } else {
      this.offlineQueue.push({
        key: opKey,
        type: 'upsert_log',
        logDate,
        client_updated_at: clientUpdatedAt,
        baseRecord,
        fieldTimestamps,
        record: clonePlain(nextRecord),
      });
    }
  }

  enqueueOverrideMutation(record, clientUpdatedAt) {
    if (this.mode !== 'supabase') return;
    const opKey = `ov:${record.period_start_date}`;
    this.offlineQueue = this.offlineQueue.filter((item) => item.key !== opKey);
    this.offlineQueue.push({
      key: opKey,
      type: 'upsert_override',
      client_updated_at: clientUpdatedAt,
      record: clonePlain(record),
    });
  }

  enqueueProfileMutation({ prevProfile, nextProfile, clientUpdatedAt }) {
    if (this.mode !== 'supabase') return;
    const opKey = 'profile';
    const existingOp = this.offlineQueue.find((item) => item.key === opKey);
    const baseRecord = existingOp?.baseRecord ? existingOp.baseRecord : clonePlain(prevProfile);
    const fieldTimestamps = { ...(existingOp?.fieldTimestamps || {}) };

    for (const f of PROFILE_DATA_FIELDS) {
      if (!areFieldValuesEqual(prevProfile?.[f], nextProfile?.[f])) {
        fieldTimestamps[f] = clientUpdatedAt;
      }
    }

    this.offlineQueue = this.offlineQueue.filter((item) => item.key !== opKey);
    this.offlineQueue.push({
      key: opKey,
      type: 'upsert_profile',
      client_updated_at: clientUpdatedAt,
      baseRecord,
      fieldTimestamps,
      record: clonePlain(nextProfile),
    });
  }

  async saveDailyLog(logDate, patch) {
    const actor = this.getActorInfo();
    const clientUpdatedAt = new Date().toISOString();
    const prevRecord = this.dailyLogsMap[logDate] ? clonePlain(this.dailyLogsMap[logDate]) : null;
    const existing = prevRecord || {
      log_date: logDate,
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
    };

    const draft = {
      ...existing,
      ...patch,
      log_date: logDate,
      updated_by: actor.userId,
      updated_by_name: actor.displayName,
      updated_at: clientUpdatedAt,
    };

    // Keep bleeding_type, is_period, and flow_level coherent across partial & full patches
    if ('bleeding_type' in patch) {
      if (patch.bleeding_type === 'spotting') {
        draft.is_period = false;
        draft.bleeding_type = 'spotting';
        draft.flow_level = 'spotting';
      } else if (patch.bleeding_type === 'period' || patch.bleeding_type === 'withdrawal') {
        draft.is_period = true;
        draft.bleeding_type = patch.bleeding_type;
        draft.flow_level =
          draft.flow_level && draft.flow_level !== 'spotting' ? draft.flow_level : 'medium';
      } else {
        draft.is_period = false;
        draft.bleeding_type = null;
        draft.flow_level = null;
      }
    } else {
      if (patch.flow_level === 'spotting') {
        draft.is_period = false;
        draft.bleeding_type = 'spotting';
        draft.flow_level = 'spotting';
      } else if (patch.flow_level && patch.is_period === undefined) {
        draft.is_period = true;
        draft.bleeding_type =
          draft.bleeding_type === 'withdrawal' ? 'withdrawal' : 'period';
      } else if (patch.is_period === true) {
        draft.bleeding_type =
          draft.bleeding_type === 'withdrawal' ? 'withdrawal' : 'period';
        draft.flow_level =
          draft.flow_level && draft.flow_level !== 'spotting' ? draft.flow_level : 'medium';
      } else if (patch.is_period === false) {
        draft.bleeding_type = null;
        draft.flow_level = null;
      }
    }

    const next = normalizeLogRecord(draft);

    if (this.isLogEmpty(next)) {
      delete this.dailyLogsMap[logDate];
      this.enqueueLogMutation({
        logDate,
        prevRecord,
        nextRecord: next,
        isDelete: true,
        clientUpdatedAt,
      });
    } else {
      this.dailyLogsMap[logDate] = next;
      this.enqueueLogMutation({
        logDate,
        prevRecord,
        nextRecord: next,
        isDelete: false,
        clientUpdatedAt,
      });
    }

    if (this.mode === 'supabase' && !this.isOnline()) {
      this.syncStatus = 'offline';
    }

    await this.persistLocal();
    this.emit();
    const syncedOk = await this.flushQueue();

    // Fire-and-forget partner Web Push alert once the log is persisted online
    if (syncedOk && this.offlineQueue.length === 0) {
      const partnerSummary = this.buildPartnerEventSummary(logDate, prevRecord, next);
      if (partnerSummary) {
        this.notifyPartnerPushEvent(partnerSummary);
      }
    }
  }

  async togglePeriodDate(logDate) {
    const existing = this.dailyLogsMap[logDate];
    const isTruePeriod = Boolean(existing && existing.is_period && existing.bleeding_type !== 'spotting');
    const nextIsPeriod = !isTruePeriod;
    await this.saveDailyLog(logDate, {
      is_period: nextIsPeriod,
      bleeding_type: nextIsPeriod ? 'period' : null,
      flow_level: nextIsPeriod
        ? existing?.flow_level && existing.flow_level !== 'spotting'
          ? existing.flow_level
          : 'medium'
        : null,
    });
  }

  async markPeriodDayOne(logDate = getTodayISO()) {
    const existing = this.dailyLogsMap[logDate];
    await this.saveDailyLog(logDate, {
      is_period: true,
      bleeding_type: 'period',
      flow_level:
        existing?.flow_level && existing.flow_level !== 'spotting'
          ? existing.flow_level
          : 'medium',
    });
  }

  async toggleCycleAltered(
    periodStartDate,
    reason = 'Ciclo marcado como alterado (pastilla / estrés)'
  ) {
    const actor = this.getActorInfo();
    const clientUpdatedAt = new Date().toISOString();
    const existing = this.cycleOverridesMap[periodStartDate];
    const nextAltered = !(existing && existing.is_altered);

    const record = {
      period_start_date: periodStartDate,
      is_altered: nextAltered,
      alteration_reason: nextAltered ? existing?.alteration_reason || reason : '',
      updated_by: actor.userId,
      updated_at: clientUpdatedAt,
    };

    this.cycleOverridesMap[periodStartDate] = record;
    this.enqueueOverrideMutation(record, clientUpdatedAt);

    if (this.mode === 'supabase' && !this.isOnline()) {
      this.syncStatus = 'offline';
    }

    await this.persistLocal();
    this.emit();
    await this.flushQueue();
  }

  async saveProfile(patch) {
    const actor = this.getActorInfo();
    const clientUpdatedAt = new Date().toISOString();
    const prevProfile = clonePlain(this.profile);

    this.profile = normalizeProfileRecord({
      ...this.profile,
      ...patch,
      updated_by: actor.userId,
      updated_at: clientUpdatedAt,
    });

    this.enqueueProfileMutation({
      prevProfile,
      nextProfile: this.profile,
      clientUpdatedAt,
    });

    if (this.mode === 'supabase' && !this.isOnline()) {
      this.syncStatus = 'offline';
    }

    await this.persistLocal();
    this.emit();
    await this.flushQueue();
  }

  async applyPeriodDatesDiff(addedDates = [], removedDates = []) {
    const actor = this.getActorInfo();
    const clientUpdatedAt = new Date().toISOString();
    let changedCount = 0;

    for (const dateIso of addedDates) {
      const prevRecord = this.dailyLogsMap[dateIso] ? clonePlain(this.dailyLogsMap[dateIso]) : null;
      const existing = prevRecord || {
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
      };
      const next = normalizeLogRecord({
        ...existing,
        is_period: true,
        bleeding_type: 'period',
        flow_level:
          existing.flow_level && existing.flow_level !== 'spotting'
            ? existing.flow_level
            : 'medium',
        updated_by: actor.userId,
        updated_by_name: actor.displayName,
        updated_at: clientUpdatedAt,
      });
      this.dailyLogsMap[dateIso] = next;
      this.enqueueLogMutation({
        logDate: dateIso,
        prevRecord,
        nextRecord: next,
        isDelete: false,
        clientUpdatedAt,
        explicitFields: ['is_period', 'bleeding_type', 'flow_level'],
      });
      changedCount++;
    }

    for (const dateIso of removedDates) {
      const prevRecord = this.dailyLogsMap[dateIso] ? clonePlain(this.dailyLogsMap[dateIso]) : null;
      if (!prevRecord) continue;
      const next = normalizeLogRecord({
        ...prevRecord,
        is_period: false,
        bleeding_type: null,
        flow_level: null,
        updated_by: actor.userId,
        updated_by_name: actor.displayName,
        updated_at: clientUpdatedAt,
      });
      if (this.isLogEmpty(next)) {
        delete this.dailyLogsMap[dateIso];
        this.enqueueLogMutation({
          logDate: dateIso,
          prevRecord,
          nextRecord: next,
          isDelete: true,
          clientUpdatedAt,
          explicitFields: ['is_period', 'bleeding_type', 'flow_level'],
        });
      } else {
        this.dailyLogsMap[dateIso] = next;
        this.enqueueLogMutation({
          logDate: dateIso,
          prevRecord,
          nextRecord: next,
          isDelete: false,
          clientUpdatedAt,
          explicitFields: ['is_period', 'bleeding_type', 'flow_level'],
        });
      }
      changedCount++;
    }

    if (changedCount === 0) return 0;

    if (this.mode === 'supabase' && !this.isOnline()) {
      this.syncStatus = 'offline';
    }

    await this.persistLocal();
    this.emit();
    const syncedOk = await this.flushQueue();

    if (syncedOk && this.offlineQueue.length === 0) {
      if (addedDates.length > 0) {
        this.notifyPartnerPushEvent(
          addedDates.length === 1 ? 'Se registró inicio de periodo' : 'Fechas de periodo actualizadas'
        );
      } else if (removedDates.length > 0) {
        this.notifyPartnerPushEvent('Fechas de periodo actualizadas');
      }
    }

    return changedCount;
  }

  async bulkAddPeriodRanges(ranges) {
    const actor = this.getActorInfo();
    const clientUpdatedAt = new Date().toISOString();
    let countDays = 0;

    for (const { startDate, endDate, isAltered, reason } of ranges) {
      if (!startDate || !endDate || startDate > endDate) continue;
      let cur = startDate;
      while (cur <= endDate) {
        const prevRecord = this.dailyLogsMap[cur] ? clonePlain(this.dailyLogsMap[cur]) : null;
        const existing = prevRecord || {
          log_date: cur,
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
        };
        const updated = normalizeLogRecord({
          ...existing,
          is_period: true,
          bleeding_type: 'period',
          flow_level:
            existing.flow_level && existing.flow_level !== 'spotting'
              ? existing.flow_level
              : 'medium',
          updated_by: actor.userId,
          updated_by_name: actor.displayName,
          updated_at: clientUpdatedAt,
        });
        this.dailyLogsMap[cur] = updated;
        this.enqueueLogMutation({
          logDate: cur,
          prevRecord,
          nextRecord: updated,
          isDelete: false,
          clientUpdatedAt,
          explicitFields: ['is_period', 'bleeding_type', 'flow_level'],
        });
        countDays++;
        cur = addDaysISO(cur, 1);
      }

      if (isAltered) {
        const ov = {
          period_start_date: startDate,
          is_altered: true,
          alteration_reason: reason || 'Ciclo alterado (carga rápida)',
          updated_by: actor.userId,
          updated_at: clientUpdatedAt,
        };
        this.cycleOverridesMap[startDate] = ov;
        this.enqueueOverrideMutation(ov, clientUpdatedAt);
      }
    }

    if (this.mode === 'supabase' && !this.isOnline()) {
      this.syncStatus = 'offline';
    }

    await this.persistLocal();
    this.emit();
    await this.flushQueue();
    return countDays;
  }

  async importJsonBackup(payload, { replaceAll = false } = {}) {
    if (!payload || typeof payload !== 'object') {
      throw new Error('El archivo JSON no tiene un formato válido.');
    }
    const prevProfile = clonePlain(this.profile);
    const clientUpdatedAt = new Date().toISOString();
    this.applySeedObject(payload, { replaceAll });

    if (this.mode === 'supabase') {
      for (const row of Object.values(this.dailyLogsMap)) {
        this.enqueueLogMutation({
          logDate: row.log_date,
          prevRecord: null,
          nextRecord: row,
          isDelete: false,
          clientUpdatedAt,
        });
      }
      for (const ov of Object.values(this.cycleOverridesMap)) {
        this.enqueueOverrideMutation(ov, clientUpdatedAt);
      }
      this.enqueueProfileMutation({
        prevProfile,
        nextProfile: this.profile,
        clientUpdatedAt,
      });
      await this.persistLocal();
      await this.flushQueue();
    }
  }

  exportJsonBackup() {
    return {
      version: 3,
      app: 'Cylo',
      exported_at: new Date().toISOString(),
      space: this.space,
      profile: this.profile,
      cycle_overrides: Object.values(this.cycleOverridesMap).sort((a, b) =>
        a.period_start_date.localeCompare(b.period_start_date)
      ),
      daily_logs: Object.values(this.dailyLogsMap).sort((a, b) =>
        a.log_date.localeCompare(b.log_date)
      ),
    };
  }

  /* --------------------------------------------------------------------------
     Authoritative Web Push Controller (VAPID + PostgREST + Edge Function)
     -------------------------------------------------------------------------- */

  restorePushPrefsLocal() {
    const raw = readLocalJson(STORAGE_KEYS.PUSH_PREFS);
    if (raw && typeof raw === 'object') {
      this.push.enabled = Boolean(raw.enabled);
      this.push.prefs = { ...DEFAULT_PUSH_PREFS, ...(raw.prefs || {}) };
    } else {
      this.push.enabled = false;
      this.push.prefs = { ...DEFAULT_PUSH_PREFS };
    }
    this.push.hasSubscription = false;
    this.push.synced = false;
    this.push.endpoint = '';
  }

  persistPushPrefsLocal() {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(
          STORAGE_KEYS.PUSH_PREFS,
          JSON.stringify({
            enabled: Boolean(this.push.enabled),
            prefs: { ...this.push.prefs },
          })
        );
      }
    } catch {
      // Ignore storage write errors
    }
  }

  savePushSyncMetaLocal(endpoint) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(
          STORAGE_KEYS.PUSH_SYNC_META,
          JSON.stringify({
            endpoint,
            userId: this.session?.user?.id || '',
            spaceId: this.space?.id || '',
            syncedAt: new Date().toISOString(),
          })
        );
      }
    } catch {
      // Ignore storage write errors
    }
  }

  clearPushSyncMetaLocal() {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(STORAGE_KEYS.PUSH_SYNC_META);
      }
    } catch {
      // Ignore storage cleanup errors
    }
  }

  async getReadyServiceWorkerRegistration({ registerIfMissing = false } = {}) {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
    try {
      let reg =
        (await navigator.serviceWorker.getRegistration('./')) ||
        (await navigator.serviceWorker.getRegistration());
      if (!reg && registerIfMissing && typeof window !== 'undefined' && window.location.protocol.startsWith('http')) {
        reg = await navigator.serviceWorker.register('./sw.js', { scope: './' });
      }
      if (!reg) return null;
      if (reg.active) return reg;
      return await navigator.serviceWorker.ready;
    } catch {
      return null;
    }
  }

  async upsertPushSubscriptionRow(sub) {
    if (this.mode !== 'supabase' || !this.session?.user?.id) {
      throw new Error('Inicia sesión en tu cuenta de pareja para vincular avisos.');
    }
    if (!this.space?.id) {
      await this.ensureSpaceResolved();
    }

    const { endpoint, p256dh, auth } = extractPushSubscriptionFields(sub);
    if (!endpoint || !p256dh || !auth) {
      throw new Error('El navegador no devolvió las llaves criptográficas de suscripción.');
    }

    const env = getPushEnvironment();
    const deviceLabel = env.isIOS ? 'iPhone (Pantalla de Inicio)' : 'Navegador Web';

    const rows = await this.supabaseRest('push_subscriptions?on_conflict=endpoint', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
      body: JSON.stringify({
        space_id: this.space.id,
        user_id: this.session.user.id,
        endpoint,
        p256dh,
        auth,
        device_label: deviceLabel,
        prefs: { ...this.push.prefs },
      }),
    });

    if (Array.isArray(rows) && rows[0]?.prefs && typeof rows[0].prefs === 'object') {
      this.push.prefs = { ...DEFAULT_PUSH_PREFS, ...rows[0].prefs, ...this.push.prefs };
    }

    this.savePushSyncMetaLocal(endpoint);
    return endpoint;
  }

  /**
   * Silently inspects existing PushSubscription without EVER requesting permission.
   */
  async reconcilePushSubscription({ syncRemote = true } = {}) {
    const env = getPushEnvironment();
    if (
      !env.supported ||
      (env.isIOS && !env.isStandalone) ||
      env.permission !== 'granted' ||
      !isVapidConfigured()
    ) {
      this.push.hasSubscription = false;
      this.push.synced = false;
      this.push.endpoint = '';
      return;
    }

    const reg = await this.getReadyServiceWorkerRegistration({ registerIfMissing: false });
    if (!reg || !reg.pushManager) {
      this.push.hasSubscription = false;
      this.push.synced = false;
      this.push.endpoint = '';
      return;
    }

    let sub = null;
    try {
      sub = await reg.pushManager.getSubscription();
    } catch {
      sub = null;
    }

    if (!sub) {
      this.push.hasSubscription = false;
      this.push.synced = false;
      this.push.endpoint = '';
      this.clearPushSyncMetaLocal();
      return;
    }

    this.push.hasSubscription = true;
    this.push.endpoint = sub.endpoint || '';

    if (this.mode !== 'supabase' || !this.session?.user?.id || !this.space?.id) {
      this.push.synced = false;
      return;
    }

    // If user previously turned push off locally, clean up any lingering browser subscription
    if (!this.push.enabled) {
      await this.unlinkPushDevice({ silent: true, resetEnabled: false });
      return;
    }

    if (!syncRemote || !this.isOnline()) {
      const cached = readLocalJson(STORAGE_KEYS.PUSH_SYNC_META);
      this.push.synced = Boolean(
        cached &&
          cached.endpoint === sub.endpoint &&
          cached.userId === this.session.user.id &&
          cached.spaceId === this.space.id
      );
      return;
    }

    try {
      await this.upsertPushSubscriptionRow(sub);
      this.push.synced = true;
      this.push.lastError = '';
      this.persistPushPrefsLocal();
    } catch (err) {
      console.warn('[CyloStore] Push subscription sync check deferred:', err?.message || err);
      this.push.synced = false;
    }
  }

  /**
   * Must be invoked directly from a user tap/click handler so iOS Safari
   * preserves transient user activation for Notification.requestPermission().
   */
  async enablePushNotifications() {
    const env = getPushEnvironment();
    if (env.isIOS && !env.isStandalone) {
      return {
        ok: false,
        reason: 'home-screen',
        message: 'Abre Cylo desde su icono en la Pantalla de Inicio para activar avisos.',
      };
    }
    if (!env.supported) {
      return {
        ok: false,
        reason: 'unsupported',
        message: 'Este navegador no admite avisos Web Push.',
      };
    }
    if (!isVapidConfigured()) {
      return {
        ok: false,
        reason: 'unconfigured',
        message: 'Configura primero la clave pública VAPID en js/1-config.js.',
      };
    }
    if (this.mode !== 'supabase' || !this.session) {
      return {
        ok: false,
        reason: 'auth-required',
        message: 'Inicia sesión con tu cuenta privada para activar avisos reales.',
      };
    }
    if (!this.isOnline()) {
      return {
        ok: false,
        reason: 'offline',
        message: 'Conéctate a internet para registrar los avisos de este dispositivo.',
      };
    }

    // First async boundary MUST be Notification.requestPermission() on iOS Safari
    let permission = Notification.permission;
    if (permission === 'default') {
      try {
        permission = await Notification.requestPermission();
      } catch {
        permission = Notification.permission;
      }
    }

    if (permission !== 'granted') {
      this.push.hasSubscription = false;
      this.push.synced = false;
      this.emit();
      return {
        ok: false,
        reason: permission === 'denied' ? 'blocked' : 'dismissed',
        message:
          permission === 'denied'
            ? 'Avisos bloqueados en los ajustes del sistema'
            : 'Permiso de notificaciones no concedido',
      };
    }

    this.push.busy = true;
    this.push.lastError = '';
    this.push.enabled = true;
    this.persistPushPrefsLocal();
    this.emit();

    try {
      const { vapidPublicKey } = getEffectiveSupabaseConfig();
      let applicationServerKey;
      try {
        applicationServerKey = urlBase64ToUint8Array(vapidPublicKey);
      } catch {
        throw new Error('La clave pública VAPID configurada no tiene un formato Base64 válido.');
      }

      const reg = await this.getReadyServiceWorkerRegistration({ registerIfMissing: true });
      if (!reg || !reg.pushManager) {
        throw new Error('El Service Worker aún no está activo. Recarga la app e intenta de nuevo.');
      }

      let sub = await reg.pushManager.getSubscription();
      if (sub && !areApplicationServerKeysEqual(sub.options?.applicationServerKey, applicationServerKey)) {
        try {
          await sub.unsubscribe();
        } catch {
          // Ignore old subscription unsubscribe error
        }
        sub = null;
      }

      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey,
        });
      }

      await this.ensureFreshToken();

      try {
        await this.upsertPushSubscriptionRow(sub);
      } catch (upsertErr) {
        const msg = String(upsertErr?.message || '');
        // If an orphaned endpoint on this browser belonged to another user (RLS 403 / 42501), rotate subscription once
        if (msg.includes('403') || msg.includes('42501')) {
          await sub.unsubscribe();
          sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey,
          });
          await this.upsertPushSubscriptionRow(sub);
        } else {
          throw upsertErr;
        }
      }

      this.push.hasSubscription = true;
      this.push.synced = true;
      this.push.endpoint = sub.endpoint || '';
      this.push.lastError = '';
      this.persistPushPrefsLocal();
      return { ok: true, endpoint: this.push.endpoint };
    } catch (err) {
      const rawMsg = String(err?.message || '');
      let friendlyMsg = 'No se pudo completar la suscripción push en este momento.';
      if (rawMsg.includes('push_subscriptions') || rawMsg.includes('PGRST205') || rawMsg.includes('404')) {
        friendlyMsg = 'Ejecuta primero 05_push_notifications.sql en Supabase para guardar suscripciones.';
      } else if (rawMsg.includes('VAPID') || rawMsg.includes('applicationServerKey')) {
        friendlyMsg = 'Verifica que la clave pública VAPID en js/1-config.js sea válida.';
      } else if (rawMsg) {
        friendlyMsg = rawMsg;
      }

      this.push.synced = false;
      this.push.lastError = friendlyMsg;
      return { ok: false, reason: 'error', message: friendlyMsg };
    } finally {
      this.push.busy = false;
      this.emit();
    }
  }

  async unlinkPushDevice({ silent = false, resetEnabled = true } = {}) {
    let sub = null;
    try {
      const reg = await this.getReadyServiceWorkerRegistration({ registerIfMissing: false });
      if (reg?.pushManager) {
        sub = await reg.pushManager.getSubscription();
      }
    } catch {
      sub = null;
    }

    const cached = readLocalJson(STORAGE_KEYS.PUSH_SYNC_META);
    const endpoint = sub?.endpoint || this.push.endpoint || cached?.endpoint || '';
    const userId = this.session?.user?.id || cached?.userId || '';

    if (
      endpoint &&
      userId &&
      this.mode === 'supabase' &&
      this.session?.access_token &&
      isSupabaseConfigured() &&
      this.isOnline()
    ) {
      try {
        await this.supabaseRest(
          `push_subscriptions?endpoint=eq.${encodeURIComponent(endpoint)}&user_id=eq.${encodeURIComponent(userId)}`,
          { method: 'DELETE' }
        );
      } catch (err) {
        if (!silent) {
          console.warn('[CyloStore] Remote push_subscriptions delete warning:', err?.message || err);
        }
      }
    }

    if (sub) {
      try {
        await sub.unsubscribe();
      } catch {
        // Ignore browser unsubscribe errors
      }
    }

    this.clearPushSyncMetaLocal();
    this.push.hasSubscription = false;
    this.push.synced = false;
    this.push.endpoint = '';
    this.push.lastError = '';
    if (resetEnabled) {
      this.push.enabled = false;
      this.persistPushPrefsLocal();
    }
  }

  async disablePushNotifications() {
    this.push.busy = true;
    this.emit();
    try {
      await this.unlinkPushDevice({ silent: false, resetEnabled: true });
      return { ok: true };
    } finally {
      this.push.busy = false;
      this.emit();
    }
  }

  async updatePushPreference(prefId, value) {
    if (!(prefId in DEFAULT_PUSH_PREFS)) return;
    this.push.prefs = {
      ...this.push.prefs,
      [prefId]: Boolean(value),
    };
    this.persistPushPrefsLocal();
    this.emit();

    if (
      this.mode !== 'supabase' ||
      !this.session?.user?.id ||
      !this.push.hasSubscription ||
      !this.push.endpoint ||
      !this.isOnline()
    ) {
      return;
    }

    try {
      await this.supabaseRest(
        `push_subscriptions?endpoint=eq.${encodeURIComponent(this.push.endpoint)}&user_id=eq.${encodeURIComponent(this.session.user.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ prefs: { ...this.push.prefs } }),
        }
      );
    } catch (err) {
      console.warn('[CyloStore] Push prefs update deferred until next sync:', err?.message || err);
    }
  }

  async invokePushEdgeFunction(payload, { silent = false } = {}) {
    if (this.mode !== 'supabase' || !this.session?.access_token || !isSupabaseConfigured()) {
      throw new Error('Inicia sesión en Supabase para usar avisos push.');
    }

    await this.ensureFreshToken();
    const { url, publishableKey, pushFunctionName } = getEffectiveSupabaseConfig();
    const res = await fetch(`${url}/functions/v1/${encodeURIComponent(pushFunctionName)}`, {
      method: 'POST',
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${this.session.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.ok === false) {
      const error = new Error(data?.error || `HTTP ${res.status}`);
      error.status = res.status;
      error.payload = data;
      if (!silent) throw error;
      return null;
    }
    return data;
  }

  async sendTestPushNotification() {
    if (
      this.mode !== 'supabase' ||
      !this.session ||
      !isVapidConfigured() ||
      !this.push.hasSubscription ||
      !this.push.synced
    ) {
      return {
        ok: false,
        message: 'Activa y vincula primero la suscripción push en este dispositivo.',
      };
    }
    if (!this.isOnline()) {
      return {
        ok: false,
        message: 'Necesitas conexión a internet para enviar el aviso de prueba.',
      };
    }

    this.push.testing = true;
    this.emit();
    try {
      const res = await this.invokePushEdgeFunction({
        action: 'test',
        space_id: this.space?.id || null,
      });
      return {
        ok: true,
        sent: res?.sent || 1,
        message: 'Aviso de prueba enviado',
      };
    } catch (err) {
      const status = Number(err?.status || 0);
      const rawMsg = String(err?.message || '');

      if (status === 410 || (status === 404 && rawMsg.includes('No active push subscription'))) {
        await this.unlinkPushDevice({ silent: true, resetEnabled: false });
        this.push.lastError = 'El token de este dispositivo expiró. Toca arriba para vincularlo de nuevo.';
        return {
          ok: false,
          message: 'La suscripción expiró. Toca para vincularla nuevamente.',
        };
      }

      if (status === 404) {
        return {
          ok: false,
          message: 'Despliega primero la función cylo-push en Supabase Dashboard.',
        };
      }

      if (rawMsg.includes('VAPID')) {
        return {
          ok: false,
          message: 'Faltan los secretos VAPID en la función cylo-push de Supabase.',
        };
      }

      return {
        ok: false,
        message: 'No se pudo enviar el aviso de prueba. Verifica cylo-push en Supabase.',
      };
    } finally {
      this.push.testing = false;
      this.emit();
    }
  }

  buildPartnerEventSummary(logDate, prevRecord, nextRecord) {
    if (!nextRecord || this.isLogEmpty(nextRecord)) {
      return prevRecord ? 'Se actualizó un registro en el calendario' : '';
    }

    const wasPeriod = Boolean(prevRecord?.is_period && prevRecord?.bleeding_type !== 'spotting');
    const isNowPeriod = Boolean(nextRecord.is_period && nextRecord.bleeding_type === 'period');
    if (!wasPeriod && isNowPeriod) {
      return 'Se registró inicio de periodo';
    }

    if (nextRecord.bleeding_type === 'withdrawal' && prevRecord?.bleeding_type !== 'withdrawal') {
      return 'Se registró sangrado por retirada';
    }

    if (nextRecord.bleeding_type === 'spotting' && prevRecord?.bleeding_type !== 'spotting') {
      return 'Se registró manchado';
    }

    if (nextRecord.emergency_pill && !prevRecord?.emergency_pill) {
      return 'Se registró pastilla de emergencia';
    }

    return logDate === getTodayISO()
      ? 'Nuevo registro compartido hoy'
      : `Registro compartido actualizado (${formatSpanishShortDate(logDate)})`;
  }

  notifyPartnerPushEvent(summary) {
    if (
      this.mode !== 'supabase' ||
      !this.session?.access_token ||
      !this.space?.id ||
      !this.isOnline() ||
      !isSupabaseConfigured() ||
      !isVapidConfigured()
    ) {
      return;
    }

    void (async () => {
      try {
        await this.invokePushEdgeFunction(
          {
            action: 'partner_event',
            space_id: this.space.id,
            summary,
          },
          { silent: true }
        );
      } catch {
        // Never block daily log saves or emit noisy errors when Edge Function is unreachable
      }
    })();
  }
}

export const store = new CyloStore();
