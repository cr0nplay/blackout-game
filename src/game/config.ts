/** Shared, deterministic balance. All durations are milliseconds of game time. */
export const BALANCE = {
  columns: 10,
  rows: 24,
  hiddenRows: 2,
  lockDelayMs: 450,
  maxLockResets: 15,
  initialGravityMs: 950,
  minimumGravityMs: 120,
  gravityFactor: 0.84,
  linesPerLevel: 10,
  lineScores: [0, 100, 350, 650, 1000],
  comboStep: 0.15,
  maximumComboMultiplier: 1.75,
  backToBackBonus: 250,
  outageCellValue: 9,
  outageDepth: 3,
  outageColumns: 2,
  outageMinimumRowGaps: 2,
  outageActiveClearance: 2,
  outageSafetyRows: 6,
  softDropScore: 1,
  hardDropScore: 2,
  repeatDelayMs: 160,
  repeatIntervalMs: 55,
  softRepeatMs: 40,
  cutsceneMs: 5000,
  reducedCutsceneMs: 2300,
  cutsceneSkipAfterMs: 1000,
} as const;

export const EVENT_BALANCE = {
  graceMs: 30_000,
  cooldownMs: 14_000,
  scheduled: { intervalMs: [45_000, 65_000], warningMs: 5000, durationMs: 8000, chance: 1 },
  emergency: { intervalMs: [85_000, 120_000], warningMs: 0, durationMs: 6000, speedMultiplier: 2, minimumGravityMs: 100, returnMs: 1500, chance: 0.9 },
  crew: { intervalMs: [95_000, 130_000], warningMs: 2200, durationMs: 5000, dismissWindowMs: 1200, dismissalsPerRun: 1, chance: 0.9 },
  forecast: { intervalMs: [140_000, 190_000], warningMs: 0, durationMs: 30_000, chance: 0.7 },
} as const;

export const CHARACTER_BALANCE = {
  dispatcherCooldownMs: 1800,
  crewCooldownMs: 2200,
  repeatedWindowMs: 12_000,
  irritatedAfter: 3,
  secretChance: 0.035,
} as const;

export const UI_BALANCE = {
  textSpeedDefault: 22,
  textSpeedMin: 10,
  textSpeedMax: 60,
  textReadHoldMs: 3000,
  textReadCharsPerSecond: 18,
  historyLimit: 100,
  galleryCaptionHoldMs: 3000,
  sceneMediaWaitMs: 10000,
  sceneMediaStallMs: 5000,
} as const;

export const CLEAR_EFFECTS = {
  durationMs: [0, 420, 720, 1050, 650],
  flashAlpha: [0, 0.045, 0.085, 0.13, 0.08],
  sparks: [0, 6, 18, 32, 24],
  shakeMs: 180,
  shakePixels: 1.8,
  reducedIntensity: 0.2,
} as const;

export function gravityInterval(level: number): number {
  return Math.max(BALANCE.minimumGravityMs, BALANCE.initialGravityMs * BALANCE.gravityFactor ** (Math.max(1, level) - 1));
}
