import type { AttemptInput } from './storage';

/** Counts active play only; one identity prevents reload/restart duplicate attempts. */
export class AttemptSession {
  durationMs = 0;
  private current: Pick<AttemptInput, 'id' | 'dateISO' | 'mode'> | null = null;
  get id(): string | null { return this.current?.id ?? null; }
  begin(mode: 'play' | 'demo', now = Date.now()): void {
    this.durationMs = 0;
    this.current = {
      id: globalThis.crypto?.randomUUID?.() ?? `${now}-${Math.random().toString(36).slice(2)}`,
      dateISO: new Date(now).toISOString(), mode,
    };
  }
  update(dt: number): void { if (this.current && Number.isFinite(dt) && dt > 0) this.durationMs += Math.min(dt, 250); }
  finish(score: number, lines: number, maxCombo: number, outcome: AttemptInput['outcome']): AttemptInput | null {
    if (!this.current) return null;
    const result = { ...this.current, score, lines, maxCombo, durationMs: Math.round(this.durationMs), outcome };
    this.current = null;
    return result;
  }
}
