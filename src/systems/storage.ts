import { UI_BALANCE } from '../game/config';
import type { ControlMode } from '../input';

export interface Settings {
  best: number;
  volume: number;
  voices: boolean;
  reducedEffects: boolean;
  textSpeed: number;
  controlMode: ControlMode;
}

export const defaultSettings: Settings = {
  best: 0, volume: 0.35, voices: true, reducedEffects: false, textSpeed: UI_BALANCE.textSpeedDefault, controlMode: 'buttons',
};
export const SETTINGS_KEY = 'blackout-schedule-v1';
export const PROGRESS_KEY = 'blackout-history-v2';
type Reader = Pick<Storage, 'getItem'>;
type Writer = Pick<Storage, 'setItem'> & Partial<Reader>;
const integer = (value: unknown, fallback = 0) => typeof value === 'number' && Number.isFinite(value)
  ? Math.max(0, Math.min(1e12, Math.floor(value))) : fallback;

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function settingsFrom(value: unknown): Settings {
  const data = object(value);
  return {
    best: integer(data.best),
    volume: typeof data.volume === 'number' && Number.isFinite(data.volume) ? Math.max(0, Math.min(1, data.volume)) : defaultSettings.volume,
    voices: typeof data.voices === 'boolean' ? data.voices : defaultSettings.voices,
    reducedEffects: typeof data.reducedEffects === 'boolean' ? data.reducedEffects : defaultSettings.reducedEffects,
    textSpeed: typeof data.textSpeed === 'number' && Number.isFinite(data.textSpeed)
      ? Math.max(UI_BALANCE.textSpeedMin, Math.min(UI_BALANCE.textSpeedMax, Math.round(data.textSpeed))) : UI_BALANCE.textSpeedDefault,
    controlMode: data.controlMode === 'gestures' ? 'gestures' : 'buttons',
  };
}

export function loadSettings(storage?: Reader): Settings {
  try {
    const source = storage ?? globalThis.localStorage;
    const raw = source.getItem(SETTINGS_KEY);
    // The original key remains intact; old preferences need no destructive migration.
    return settingsFrom(raw ? JSON.parse(raw) : {});
  } catch { return { ...defaultSettings }; }
}

export function saveSettings(settings: Settings, storage?: Writer): boolean {
  try {
    const target = storage ?? globalThis.localStorage;
    const raw = target.getItem?.(SETTINGS_KEY);
    let existing: Record<string, unknown> = {};
    try { existing = object(raw ? JSON.parse(raw) : {}); } catch { /* Repair a corrupt record. */ }
    if (typeof existing.version === 'number' && existing.version > 1) return false;
    const clean = settingsFrom(settings);
    clean.best = Math.max(clean.best, integer(existing.best));
    target.setItem(SETTINGS_KEY, JSON.stringify({ version: 1, ...clean }));
    return true;
  } catch { return false; }
}

export interface Attempt {
  id: string;
  score: number;
  lines: number;
  maxCombo: number;
  durationMs: number;
  dateISO: string;
  mode: 'play' | 'demo';
  outcome: 'gameover' | 'restart' | 'menu';
}
export type AttemptInput = Attempt;
export interface Progress {
  version: 2;
  attempts: Attempt[];
  bestAttempts: Attempt[];
  totals: { games: number; score: number; lines: number; durationMs: number; maxCombo: number };
  galleryViewed: string[];
  recentAttemptIds: string[];
  /** A save written by a later version can be viewed, but must not be overwritten. */
  readOnly?: boolean;
}

export function defaultProgress(): Progress {
  return { version: 2, attempts: [], bestAttempts: [], totals: { games: 0, score: 0, lines: 0, durationMs: 0, maxCombo: 0 }, galleryViewed: [], recentAttemptIds: [] };
}

function attemptFrom(value: unknown): Attempt | null {
  const data = object(value);
  if (typeof data.id !== 'string' || !data.id.trim() || data.id.length > 160
    || typeof data.dateISO !== 'string' || !Number.isFinite(Date.parse(data.dateISO))
    || typeof data.score !== 'number' || !Number.isFinite(data.score)
    || typeof data.lines !== 'number' || !Number.isFinite(data.lines)
    || typeof data.maxCombo !== 'number' || !Number.isFinite(data.maxCombo)
    || typeof data.durationMs !== 'number' || !Number.isFinite(data.durationMs)) return null;
  return {
    id: data.id, score: integer(data.score), lines: integer(data.lines), maxCombo: integer(data.maxCombo),
    durationMs: integer(data.durationMs), dateISO: new Date(data.dateISO).toISOString(),
    mode: data.mode === 'demo' ? 'demo' : 'play',
    outcome: data.outcome === 'restart' || data.outcome === 'menu' ? data.outcome : 'gameover',
  };
}

function progressFrom(value: unknown): Progress {
  const data = object(value);
  const progress = defaultProgress();
  if (typeof data.version === 'number' && data.version > 2) { progress.readOnly = true; return progress; }
  const unique = new Map<string, Attempt>();
  if (Array.isArray(data.attempts)) for (const raw of data.attempts) {
    const attempt = attemptFrom(raw);
    if (attempt && !unique.has(attempt.id)) unique.set(attempt.id, attempt);
  }
  const attempts = [...unique.values()].sort((a, b) => Date.parse(b.dateISO) - Date.parse(a.dateISO));
  progress.attempts = attempts.slice(0, UI_BALANCE.historyLimit);
  const best = new Map<string, Attempt>();
  if (Array.isArray(data.bestAttempts)) for (const raw of data.bestAttempts) {
    const attempt = attemptFrom(raw); if (attempt) best.set(attempt.id, attempt);
  }
  for (const attempt of attempts) best.set(attempt.id, attempt);
  progress.bestAttempts = [...best.values()].sort(rankAttempts).slice(0, UI_BALANCE.historyLimit);
  const totals = object(data.totals);
  progress.totals = {
    games: Math.max(integer(totals.games), attempts.length),
    score: Math.max(integer(totals.score), attempts.reduce((sum, a) => sum + a.score, 0)),
    lines: Math.max(integer(totals.lines), attempts.reduce((sum, a) => sum + a.lines, 0)),
    durationMs: Math.max(integer(totals.durationMs), attempts.reduce((sum, a) => sum + a.durationMs, 0)),
    maxCombo: Math.max(integer(totals.maxCombo), ...attempts.map(a => a.maxCombo)),
  };
  progress.galleryViewed = Array.isArray(data.galleryViewed)
    ? [...new Set(data.galleryViewed.filter(id => typeof id === 'string' && id.length > 0 && id.length < 160))].slice(-500) : [];
  progress.recentAttemptIds = [...new Set([
    ...(Array.isArray(data.recentAttemptIds) ? data.recentAttemptIds.filter(id => typeof id === 'string' && id.length < 160) : []),
    ...attempts.map(a => a.id), ...progress.bestAttempts.map(a => a.id),
  ])].slice(-UI_BALANCE.historyLimit * 10);
  return progress;
}

export function loadProgress(storage?: Reader): Progress {
  try {
    const raw = (storage ?? globalThis.localStorage).getItem(PROGRESS_KEY);
    return progressFrom(raw ? JSON.parse(raw) : {});
  } catch { return defaultProgress(); }
}

export function saveProgress(progress: Progress, storage?: Writer): boolean {
  if (progress.readOnly) return false;
  try {
    const target = storage ?? globalThis.localStorage;
    const raw = target.getItem?.(PROGRESS_KEY);
    let existing: Record<string, unknown> = {};
    try { existing = object(raw ? JSON.parse(raw) : {}); } catch { /* Repair corrupt data only. */ }
    if (typeof existing.version === 'number' && existing.version > 2) return false;
    target.setItem(PROGRESS_KEY, JSON.stringify(progressFrom(progress)));
    return true;
  } catch { return false; }
}

/** Records an attempt once. Rendering or reopening the result screen cannot duplicate it. */
export function recordAttempt(progress: Progress, input: AttemptInput): Attempt | null {
  const attempt = attemptFrom(input);
  if (!attempt || progress.readOnly || progress.recentAttemptIds.includes(attempt.id)
    || progress.attempts.some(item => item.id === attempt.id) || progress.bestAttempts.some(item => item.id === attempt.id)) return null;
  progress.attempts.unshift(attempt);
  progress.attempts.sort((a, b) => Date.parse(b.dateISO) - Date.parse(a.dateISO));
  progress.attempts.length = Math.min(progress.attempts.length, UI_BALANCE.historyLimit);
  progress.bestAttempts.push(attempt);
  progress.bestAttempts.sort(rankAttempts);
  progress.bestAttempts.length = Math.min(progress.bestAttempts.length, UI_BALANCE.historyLimit);
  progress.recentAttemptIds.push(attempt.id);
  progress.recentAttemptIds = progress.recentAttemptIds.slice(-UI_BALANCE.historyLimit * 10);
  progress.totals.games++;
  progress.totals.score += attempt.score;
  progress.totals.lines += attempt.lines;
  progress.totals.durationMs += attempt.durationMs;
  progress.totals.maxCombo = Math.max(progress.totals.maxCombo, attempt.maxCombo);
  return attempt;
}

function rankAttempts(a: Attempt, b: Attempt): number {
  return b.score - a.score || b.lines - a.lines || b.maxCombo - a.maxCombo || Date.parse(b.dateISO) - Date.parse(a.dateISO);
}

export function getBestAttempts(progress: Progress, limit = 10): Attempt[] {
  return [...progress.bestAttempts].sort(rankAttempts).slice(0, Math.max(0, Math.floor(limit)));
}

export function markGalleryViewed(progress: Progress, id: string): boolean {
  if (!id || progress.readOnly || progress.galleryViewed.includes(id)) return false;
  progress.galleryViewed.push(id);
  progress.galleryViewed = progress.galleryViewed.slice(-500);
  return true;
}
