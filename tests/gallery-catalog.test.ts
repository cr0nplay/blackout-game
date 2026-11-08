import { describe, expect, it } from 'vitest';
import { galleryCatalog, formatDuration } from '../src/ui/library';
import { DISPATCHER_LINES, RESIDENT_LINES, RESTORATION_LINE } from '../src/systems/dialogue';
import { CONTEXT_LINES, CREW_LINES, DISPATCHER_SECRET_LINE, IRRITATED_LINES } from '../src/systems/characters';

describe('complete replay catalogue', () => {
  it('includes all twelve unique animations without duplicating aliases', () => {
    const catalog = galleryCatalog();
    expect(catalog.filter(entry => entry.category === 'scene')).toHaveLength(12);
    expect(new Set(catalog.map(entry => entry.id)).size).toBe(catalog.length);
    for (const id of ['blackout_city', 'repair_crew', 'angry_resident_gamer', 'angry_resident_man', 'angry_resident_woman', 'dispatcher_coffee', 'dispatcher_shrug', 'dispatcher_button', 'dispatcher_monitor', 'scheduled_outage', 'emergency_outage_transition', 'emergency_outage_loop']) {
      expect(catalog.find(entry => entry.id === id)?.mediaId).toBe(id);
    }
  });

  it('retains every approved dialogue and every new character interaction', () => {
    const quotes = galleryCatalog().flatMap(entry => entry.quote ? [entry.quote] : []);
    const required = [...RESIDENT_LINES, ...DISPATCHER_LINES, RESTORATION_LINE, ...Object.values(CONTEXT_LINES).flat(), ...IRRITATED_LINES, ...CREW_LINES, DISPATCHER_SECRET_LINE];
    for (const quote of required) expect(quotes).toContain(quote);
    expect(quotes).toHaveLength(40);
    expect(galleryCatalog().find(entry => entry.id === 'dispatcher-secret')?.quote).toBe(DISPATCHER_SECRET_LINE);
  });

  it('provides separate procedural previews for one, two, three rows and the changed forecast', () => {
    const effects = galleryCatalog().filter(entry => entry.category === 'effect');
    expect(effects.map(entry => entry.effect)).toEqual(['clear-1', 'clear-2', 'clear-3', 'forecast']);
    expect(formatDuration(65000)).toBe('01:05');
    expect(formatDuration(3601000)).toBe('01:00:01');
  });
});
