import { describe, expect, it } from 'vitest';
import { CHARACTER_BALANCE, EVENT_BALANCE } from '../src/game/config';
import { CharacterInteractions, DISPATCHER_SECRET_LINE } from '../src/systems/characters';
import { eventChanceAllowed, EventDirector, type EventKind } from '../src/systems/events';
import { GameEngine } from '../src/game/engine';

function advance(clock: { update(dt: number): void }, milliseconds: number): void {
  for (let remaining = milliseconds; remaining > 0; remaining -= 100) clock.update(Math.min(remaining, 100));
}

describe('updated outage director', () => {
  it('defers new hazards until the crew garbage is applied at a piece boundary',()=>{
    const director=new EventDirector(12,{scheduled:1,emergency:1,crew:1,forecast:1});
    const engine=new GameEngine(12);engine.queueGarbage(4);
    for(let i=0;i<1000;i++)director.update(100,!engine.hasPendingGarbage);
    expect(director.gameTimeMs).toBe(100000);expect(director.current).toBeNull();expect(director.drainEvents()).toEqual([]);
    engine.hardDrop();expect(engine.hasPendingGarbage).toBe(false);
    director.update(100,!engine.hasPendingGarbage);
    expect(director.current).not.toBeNull();expect(director.drainEvents()).toHaveLength(1);
  });
  it('honours configured chance bounds and bypasses them only for explicit QA force', () => {
    expect(eventChanceAllowed(0, 0)).toBe(false);
    expect(eventChanceAllowed(1, 0.99999)).toBe(true);
    expect(eventChanceAllowed(0.7, 0.69)).toBe(true);
    expect(eventChanceAllowed(0.7, 0.7)).toBe(false);
    expect(eventChanceAllowed(Number.NaN, 0)).toBe(false);
    const director = new EventDirector(23, { scheduled: 0, emergency: 0, crew: 0, forecast: 0 });
    advance(director, 600_000);
    expect(director.drainEvents()).toEqual([]);
    expect(director.current).toBeNull();
    expect(director.force('emergency')).toBe(true);
    expect(director.drainEvents()).toEqual([{ type: 'begin', kind: 'emergency' }]);
  });

  it('naturally starts guaranteed due events while zero chance types stay disabled', () => {
    const director = new EventDirector(23, { scheduled: 1, emergency: 0, crew: 0, forecast: 0 });
    advance(director, EVENT_BALANCE.scheduled.intervalMs[1] + 500);
    const events = director.drainEvents();
    expect(events.some(event => event.type === 'warning' && event.kind === 'scheduled')).toBe(true);
    expect(events.every(event => event.kind === 'scheduled')).toBe(true);
  });

  it('emergency begins with no warning and eases to normal without another penalty', () => {
    const director = new EventDirector(12);
    director.force('emergency');
    expect(director.current).toMatchObject({ kind: 'emergency', phase: 'active', remainingMs: 6000 });
    expect(director.drainEvents()).toEqual([{ type: 'begin', kind: 'emergency' }]);
    expect(director.speedMultiplier).toBe(2);
    advance(director, 6000);
    expect(director.current).toBeNull();
    expect(director.speedReturnRemainingMs).toBe(1500);
    expect(director.force('scheduled')).toBe(false);
    advance(director, 750);
    expect(director.speedMultiplier).toBeCloseTo(1.5);
    const frozen = director.speedMultiplier;
    expect(director.speedMultiplier).toBe(frozen);
    advance(director, 750);
    expect(director.speedMultiplier).toBe(1);
    expect(director.speedReturnRemainingMs).toBe(0);
    expect(director.drainEvents()).toEqual([{ type: 'end', kind: 'emergency' }]);
  });

  it('does not lose fractional warning time at a phase boundary', () => {
    const director = new EventDirector(9);
    director.force('scheduled');
    advance(director, EVENT_BALANCE.scheduled.warningMs - 50);
    director.update(100);
    expect(director.current).toMatchObject({ phase: 'active', elapsedMs: 50, remainingMs: EVENT_BALANCE.scheduled.durationMs - 50 });
  });

  it('forecast resolves only once on the next piece and resamples without queued events', () => {
    const director = new EventDirector(21);
    director.force('forecast');
    expect(director.current).toMatchObject({ kind: 'forecast', phase: 'active' });
    expect(director.drainEvents()).toEqual([{ type: 'begin', kind: 'forecast' }]);
    expect(director.force('crew')).toBe(false);
    expect(director.resolveForecast()).toBe(true);
    expect(director.resolveForecast()).toBe(false);
    expect(director.drainEvents()).toEqual([{ type: 'end', kind: 'forecast' }]);
    advance(director, EVENT_BALANCE.cooldownMs);
    expect(director.current).toBeNull();
    expect(director.drainEvents()).toEqual([]);
  });

  it('times out an unused forecast and never changes emergency speed', () => {
    const director = new EventDirector(21);
    director.force('forecast');
    advance(director, EVENT_BALANCE.forecast.durationMs);
    expect(director.current).toBeNull();
    expect(director.speedMultiplier).toBe(1);
    expect(director.drainEvents()).toEqual([{ type: 'begin', kind: 'forecast' }, { type: 'end', kind: 'forecast' }]);
  });

  it('allows one prompt crew dismissal per run and emits no garbage', () => {
    const director = new EventDirector(7);
    expect(director.dismissCrew()).toBe(false);
    director.force('crew');
    expect(director.canDismissCrew).toBe(true);
    expect(director.dismissCrew()).toBe(true);
    expect(director.crewDismissalsLeft).toBe(0);
    expect(director.drainEvents()).toEqual([
      { type: 'warning', kind: 'crew' }, { type: 'dismissed', kind: 'crew' }, { type: 'end', kind: 'crew' },
    ]);
    advance(director, 10_000);
    expect(director.drainEvents()).toEqual([]);
    director.force('crew');
    expect(director.canDismissCrew).toBe(false);
    expect(director.dismissCrew()).toBe(false);
    advance(director, EVENT_BALANCE.crew.warningMs + EVENT_BALANCE.crew.durationMs);
    expect(director.drainEvents().filter(event => event.type === 'garbage')).toHaveLength(1);
    director.reset(7);
    expect(director.crewDismissalsLeft).toBe(1);
  });

  it('closes the dismissal window after repair has begun without cancelling its one row', () => {
    const director = new EventDirector(7);
    director.force('crew');
    advance(director, EVENT_BALANCE.crew.warningMs + EVENT_BALANCE.crew.dismissWindowMs - 1);
    expect(director.canDismissCrew).toBe(true);
    director.update(1);
    expect(director.canDismissCrew).toBe(false);
    expect(director.dismissCrew()).toBe(false);
    advance(director, EVENT_BALANCE.crew.durationMs);
    expect(director.drainEvents().filter(event => event.type === 'garbage')).toHaveLength(1);
  });

  it('reset clears recovery, pending endings, dismissed quota and old triggers', () => {
    const director = new EventDirector(77);
    director.force('emergency');
    advance(director, 6500);
    expect(director.speedMultiplier).toBeGreaterThan(1);
    director.reset(77);
    expect(director.speedMultiplier).toBe(1);
    expect(director.gameTimeMs).toBe(0);
    expect(director.current).toBeNull();
    expect(director.drainEvents()).toEqual([]);
    director.force('forecast');director.reset(77);
    expect(director.resolveForecast()).toBe(false);
  });

  it('keeps all four natural event types reachable without overlapping or returning-time hazards', () => {
    const director = new EventDirector(31415);
    const seen = new Set<EventKind>();
    let duringReturn = false;
    for (let i = 0; i < 24_000; i++) {
      director.update(100);
      if (director.speedReturnRemainingMs > 0 && director.current) duringReturn = true;
      for (const event of director.drainEvents()) if (event.type === 'begin') seen.add(event.kind);
    }
    expect(duringReturn).toBe(false);
    expect([...seen].sort()).toEqual(['crew', 'emergency', 'forecast', 'scheduled']);
  });
});

describe('interactive characters', () => {
  it('uses contextual reactions, limits rapid clicks and becomes irritated at repeat presses', () => {
    const character = new CharacterInteractions(1);
    const first = character.dispatcher('emergency');
    expect(first?.animation).toBe('dispatcher_monitor');
    expect(character.dispatcher('emergency')).toBeNull();
    advance(character, CHARACTER_BALANCE.dispatcherCooldownMs);
    const irritated = character.dispatcher('emergency');
    expect(irritated?.animation).toBe('dispatcher_shrug');
    expect(irritated?.secret).toBe(false);
    expect(irritated?.text).not.toBe(first?.text);
  });

  it('lets irritation expire and chooses a new nonrepeating crew response', () => {
    const character = new CharacterInteractions(15);
    character.dispatcher(null);character.dispatcher(null);
    advance(character, CHARACTER_BALANCE.repeatedWindowMs + 1);
    expect(character.dispatcher('crew')?.animation).toBe('dispatcher_button');
    const first = character.crew();
    expect(first?.text.length).toBeGreaterThan(10);
    expect(character.crew()).toBeNull();
    advance(character, CHARACTER_BALANCE.crewCooldownMs);
    expect(character.crew()?.text).not.toBe(first?.text);
  });

  it('keeps interaction clocks paused and resets reproducibly', () => {
    const character = new CharacterInteractions(15);
    const first = character.dispatcher('forecast');
    character.update(Number.NaN);character.update(-10);
    expect(character.dispatcher('forecast')).toBeNull();
    character.reset(15);
    expect(character.dispatcher('forecast')).toEqual(first);
  });

  it('exposes a rare deterministic secret, rather than an unconditional interaction', () => {
    let secretCount = 0;
    for (let seed = 1; seed <= 1000; seed++) {
      const result = new CharacterInteractions(seed).dispatcher(null);
      if (result?.secret) {
        secretCount++;
        expect(result.text).toBe(DISPATCHER_SECRET_LINE);
        expect(result.animation).toBe('dispatcher_button');
      }
    }
    expect(secretCount).toBeGreaterThan(0);
    expect(secretCount).toBeLessThan(100);
  });
});
