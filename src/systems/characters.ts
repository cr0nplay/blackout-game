import { CHARACTER_BALANCE } from '../game/config';
import { DISPATCHER_LINES } from './dialogue';
import type { EventKind } from './events';

export interface CharacterReaction {
  text: string;
  animation: string;
  secret: boolean;
}

export const CONTEXT_LINES: Record<EventKind, readonly string[]> = {
  scheduled: ['Групу відключено. За документами вона світиться.', 'Це планове. План був вимкнути ще трохи.'],
  emergency: ['Зберігайте спокій. Я вже натиснула ще одну кнопку.', 'Екстрено — це коли попередити вже не встигли.'],
  crew: ['Це не поломка. Це технічне покращення.', 'За документами дверцята й мали відпасти.'],
  forecast: ['Наступна фігура погоджена. Попередня відповідь скасована.', 'Планували квадрат. Обставини змінили геометрію.'],
};
export const IRRITATED_LINES = [
  'Кнопка працює. Терпіння закінчується.',
  'Не натискайте на диспетчера. Натискайте на чайник.',
  'Від частих натискань світло швидше не з’явиться.',
] as const;
export const CREW_LINES = [
  'Ми лише подивитися. Де тут рубильник?',
  'Не заважайте. Ми вже майже погіршили.',
  'Техніка безпеки пішла по інструмент.',
  'Воно так і було. Особливо дверцята.',
] as const;
export const DISPATCHER_SECRET_LINE = 'Секретний графік: світло з’явиться, коли ви відійдете.';

/** Small deterministic interactions; updates follow the same paused game clock. */
export class CharacterInteractions {
  private seed = 1;
  private timeMs = 0;
  private dispatcherReadyAt = 0;
  private crewReadyAt = 0;
  private clicks: number[] = [];
  private dispatcherLast = '';
  private crewLast = '';

  constructor(seed = Date.now()) { this.reset(seed); }

  reset(seed = Date.now()): void {
    this.seed = seed >>> 0 || 1;
    this.timeMs = 0;
    this.dispatcherReadyAt = 0;
    this.crewReadyAt = 0;
    this.clicks = [];
    this.dispatcherLast = '';
    this.crewLast = '';
  }

  update(deltaMs: number): void {
    if (Number.isFinite(deltaMs) && deltaMs > 0) this.timeMs += Math.min(deltaMs, 250);
  }

  private random(): number {
    // Mix adjacent test seeds as well as later samples; rare reactions should
    // remain reachable in short sessions, not require a long RNG warm-up.
    this.seed = (this.seed + 0x6d2b79f5) >>> 0;
    let value = Math.imul(this.seed ^ this.seed >>> 15, this.seed | 1);
    value ^= value + Math.imul(value ^ value >>> 7, value | 61);
    return ((value ^ value >>> 14) >>> 0) / 0x100000000;
  }

  private choose(lines: readonly string[], previous: string): string {
    let index = Math.floor(this.random() * lines.length);
    if (lines[index] === previous) index = (index + 1) % lines.length;
    return lines[index]!;
  }

  dispatcher(kind: EventKind | null): CharacterReaction | null {
    this.clicks = this.clicks.filter(at => this.timeMs - at <= CHARACTER_BALANCE.repeatedWindowMs);
    this.clicks.push(this.timeMs);
    this.clicks = this.clicks.slice(-CHARACTER_BALANCE.irritatedAfter - 2);
    if (this.timeMs < this.dispatcherReadyAt) return null;
    this.dispatcherReadyAt = this.timeMs + CHARACTER_BALANCE.dispatcherCooldownMs;
    const irritated = this.clicks.length >= CHARACTER_BALANCE.irritatedAfter;
    const secret = !irritated && this.random() < CHARACTER_BALANCE.secretChance;
    const text = secret ? DISPATCHER_SECRET_LINE
      : this.choose(irritated ? IRRITATED_LINES : kind ? CONTEXT_LINES[kind] : DISPATCHER_LINES, this.dispatcherLast);
    this.dispatcherLast = text;
    const animation = secret ? 'dispatcher_button' : irritated ? 'dispatcher_shrug'
      : kind === 'emergency' ? 'dispatcher_monitor' : kind === 'crew' || kind === 'forecast' ? 'dispatcher_button' : 'dispatcher_coffee';
    return { text, animation, secret };
  }

  crew(): CharacterReaction | null {
    if (this.timeMs < this.crewReadyAt) return null;
    this.crewReadyAt = this.timeMs + CHARACTER_BALANCE.crewCooldownMs;
    const text = this.choose(CREW_LINES, this.crewLast);
    this.crewLast = text;
    return { text, animation: 'repair_crew', secret: false };
  }
}
