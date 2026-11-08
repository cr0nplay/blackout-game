import { EVENT_BALANCE } from '../game/config';
export { EVENT_BALANCE } from '../game/config';
export type EventKind = 'scheduled' | 'emergency' | 'crew' | 'forecast';
export interface OutageState {
  kind: EventKind;
  phase: 'warning' | 'active';
  remainingMs: number;
  elapsedMs: number;
  columns: number[];
}
export interface OutageEvent {
  type: 'warning' | 'begin' | 'end' | 'garbage' | 'dismissed';
  kind: EventKind;
}

export interface EventDirectorSnapshot {
  current: OutageState | null; gameTimeMs: number; speedReturnRemainingMs: number;
  crewDismissalsLeft: number; seed: number; nextAt: Record<EventKind, number>;
  events: OutageEvent[]; cooldownUntil: number; chances: Partial<Record<EventKind, number>>;
}

export function eventChanceAllowed(chance: number, roll: number): boolean {
  if (!Number.isFinite(chance)) return false;
  const probability = Math.max(0, Math.min(1, chance));
  return probability === 1 || probability > 0 && Number.isFinite(roll) && roll >= 0 && roll < probability;
}

/** A single game-time clock. The caller deliberately does not tick it while paused. */
export class EventDirector {
  current: OutageState | null = null;
  gameTimeMs = 0;
  speedReturnRemainingMs = 0;
  crewDismissalsLeft: number = EVENT_BALANCE.crew.dismissalsPerRun;
  private seed = 1;
  private nextAt: Record<EventKind, number> = { scheduled: 0, emergency: 0, crew: 0, forecast: 0 };
  private events: OutageEvent[] = [];
  private cooldownUntil = 0;
  private readonly kinds: readonly EventKind[] = ['scheduled', 'emergency', 'crew', 'forecast'];

  constructor(seed = Date.now(), private chances: Partial<Record<EventKind, number>> = {}) { this.reset(seed); }

  snapshot(): EventDirectorSnapshot {
    return {
      current: this.current ? { ...this.current, columns: [...this.current.columns] } : null,
      gameTimeMs: this.gameTimeMs, speedReturnRemainingMs: this.speedReturnRemainingMs,
      crewDismissalsLeft: this.crewDismissalsLeft, seed: this.seed, nextAt: { ...this.nextAt },
      events: this.events.map(event => ({ ...event })), cooldownUntil: this.cooldownUntil, chances: { ...this.chances },
    };
  }

  /** Restores a trusted server checkpoint including pending event transitions. */
  restore(snapshot: EventDirectorSnapshot): void {
    this.current = snapshot.current ? { ...snapshot.current, columns: [...snapshot.current.columns] } : null;
    this.gameTimeMs = snapshot.gameTimeMs; this.speedReturnRemainingMs = snapshot.speedReturnRemainingMs;
    this.crewDismissalsLeft = snapshot.crewDismissalsLeft; this.seed = snapshot.seed;
    this.nextAt = { ...snapshot.nextAt }; this.events = snapshot.events.map(event => ({ ...event }));
    this.cooldownUntil = snapshot.cooldownUntil; this.chances = { ...snapshot.chances };
  }

  get speedMultiplier(): number {
    if (this.current?.kind === 'emergency' && this.current.phase === 'active') return EVENT_BALANCE.emergency.speedMultiplier;
    // A smoothstep eases both ends and depends only on paused-safe game time.
    const progress = Math.min(1, Math.max(0, this.speedReturnRemainingMs / EVENT_BALANCE.emergency.returnMs));
    return 1 + (EVENT_BALANCE.emergency.speedMultiplier - 1) * progress * progress * (3 - 2 * progress);
  }

  get canDismissCrew(): boolean {
    const current = this.current;
    return this.crewDismissalsLeft > 0 && current?.kind === 'crew'
      && (current.phase === 'warning' || current.elapsedMs < EVENT_BALANCE.crew.dismissWindowMs);
  }

  reset(seed = Date.now()): void {
    this.seed = seed >>> 0 || 1;
    this.current = null;
    this.gameTimeMs = 0;
    this.cooldownUntil = 0;
    this.speedReturnRemainingMs = 0;
    this.crewDismissalsLeft = EVENT_BALANCE.crew.dismissalsPerRun;
    this.events = [];
    for (const kind of this.kinds) this.nextAt[kind] = this.interval(kind);
  }

  private random(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 0x100000000;
  }

  private interval(kind: EventKind): number {
    const [min, max] = EVENT_BALANCE[kind].intervalMs;
    return min + this.random() * (max - min);
  }

  private start(kind: EventKind): void {
    const column = Math.floor(this.random() * 9);
    const warningMs = EVENT_BALANCE[kind].warningMs;
    this.current = {
      kind, phase: warningMs > 0 ? 'warning' : 'active', remainingMs: warningMs || EVENT_BALANCE[kind].durationMs,
      elapsedMs: 0, columns: kind === 'scheduled' ? [column, column + 1] : [],
    };
    this.events.push({ type: warningMs > 0 ? 'warning' : 'begin', kind });
  }

  /** Explicit QA trigger, ignored if an event is already running. */
  force(kind: EventKind): boolean {
    if (this.current || this.speedReturnRemainingMs > 0) return false;
    this.start(kind);
    return true;
  }

  update(deltaMs: number, allowNewEvent = true): void {
    if (!Number.isFinite(deltaMs) || deltaMs <= 0) return;
    // A tab wake-up is never a source of accumulated penalties.
    const step = Math.min(deltaMs, 250);
    this.gameTimeMs += step;
    if (this.current) {
      // Carry a small frame's remainder across warning -> active transitions.
      // This keeps durations exact without ever replaying time from a hidden tab.
      let remainingStep = step;
      while (this.current && remainingStep > 0) {
        const current = this.current;
        const used = Math.min(remainingStep, current.remainingMs);
        current.remainingMs -= used;
        current.elapsedMs += used;
        remainingStep -= used;
        if (current.remainingMs > 0) break;
        if (current.phase === 'warning') {
          current.phase = 'active';
          current.remainingMs = EVENT_BALANCE[current.kind].durationMs;
          current.elapsedMs = 0;
          this.events.push({ type: 'begin', kind: current.kind });
        } else this.finishCurrent();
      }
      if (remainingStep > 0) this.updateSpeedReturn(remainingStep);
      return;
    }
    this.updateSpeedReturn(step);
    if (!allowNewEvent || this.gameTimeMs < EVENT_BALANCE.graceMs || this.gameTimeMs < this.cooldownUntil || this.speedReturnRemainingMs > 0) return;
    const due = this.kinds
      .filter(kind => this.gameTimeMs >= this.nextAt[kind])
      .sort((a, b) => this.nextAt[a] - this.nextAt[b]);
    for (const kind of due) {
      if (eventChanceAllowed(this.chances[kind] ?? EVENT_BALANCE[kind].chance, this.random())) {
        this.start(kind);
        break;
      }
      this.nextAt[kind] = this.gameTimeMs + this.interval(kind);
    }
  }

  private updateSpeedReturn(deltaMs: number): void {
    this.speedReturnRemainingMs = Math.max(0, this.speedReturnRemainingMs - deltaMs);
  }

  private finishCurrent(dismissed = false): void {
    const current = this.current;
    if (!current) return;
    if (dismissed) this.events.push({ type: 'dismissed', kind: current.kind });
    else if (current.kind === 'crew') this.events.push({ type: 'garbage', kind: 'crew' });
    if (current.kind === 'emergency') this.speedReturnRemainingMs = EVENT_BALANCE.emergency.returnMs;
    this.events.push({ type: 'end', kind: current.kind });
    this.current = null;
    this.cooldownUntil = this.gameTimeMs + EVENT_BALANCE.cooldownMs;
    // Preserve future deadlines so short events cannot starve rare ones. Missed
    // deadlines are resampled, never collected into a delayed punishment queue.
    for (const kind of this.kinds) {
      if (kind === current.kind || this.nextAt[kind] <= this.gameTimeMs) this.nextAt[kind] = this.gameTimeMs + this.interval(kind);
    }
  }

  resolveForecast(): boolean {
    if (this.current?.kind !== 'forecast') return false;
    this.finishCurrent();
    return true;
  }

  dismissCrew(): boolean {
    if (!this.canDismissCrew) return false;
    this.crewDismissalsLeft--;
    this.finishCurrent(true);
    return true;
  }

  drainEvents(): OutageEvent[] {
    const pending = this.events;
    this.events = [];
    return pending;
  }
}
