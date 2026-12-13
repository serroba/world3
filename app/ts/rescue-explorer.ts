/**
 * Rescue explorer (issue #227): when does a rescue package started in a given
 * year still work? Pure logic here; the page lives in js/views/rescue.js.
 *
 * Judging rules, all visible in the UI:
 * - Runs end in 2100, the model's normal horizon.
 * - A run "holds" if life expectancy stays at or above the collapse threshold
 *   from the intervention year to 2100; it "recovers after collapse" if it drops
 *   below and ends above; otherwise it "fails".
 * - After the baseline's industrial output peak, results are outside the range
 *   the model was calibrated on (Nebel et al. 2023, section 4.3).
 */

import type { ConstantMap, SimulationRequest } from "./simulation-contracts.js";
import type { World3VariableKey } from "./core/world3-keys.js";

export const RESCUE_PACKAGES = {
  // Adrian Hardwick's strongest package (P0) from issue #227.
  strongest: { nruf2: 0, ppgf2: 0, lyf2: 10, alic2: 28, iopcd: 300 },
  // His moderate package (P2).
  moderate: { nruf2: 0.05, ppgf2: 0.05, lyf2: 2, alic2: 28, iopcd: 300 },
} as const satisfies Record<string, ConstantMap>;

export type RescuePackage = keyof typeof RESCUE_PACKAGES;
export type RescueBaseline = "standard-run" | "recalibration-2023";
export type RescueOutcome = "holds" | "recovers_after_collapse" | "fails";

export type RescueSettings = {
  baseline: RescueBaseline;
  package: RescuePackage;
  /** 0 off, 1 land life, 2 land life + resources (as the Advanced view's control). */
  technology: 0 | 1 | 2;
  /** Force births = deaths from the intervention year (World3's `pet`). */
  zeroGrowth: boolean;
};

export const RESCUE_DEFAULTS: RescueSettings = {
  baseline: "standard-run",
  package: "strongest",
  technology: 1,
  zeroGrowth: true,
};

export const RESCUE_HORIZON = 2100;
export const RESCUE_FIRST_YEAR = 2000;
export const RESCUE_LAST_YEAR = 2090;
/** Life expectancy below this counts as collapse. */
export const COLLAPSE_LIFE_EXPECTANCY = 60;
export const RESCUE_OUTPUTS: World3VariableKey[] = ["le", "pop", "fpc", "iopc", "io"];

/** The request for one rescue started in `year`, on top of `baselineConstants`. */
export function buildRescueRequest(
  settings: RescueSettings,
  baselineConstants: ConstantMap,
  year: number,
): SimulationRequest {
  const constants: ConstantMap = {
    ...baselineConstants,
    ...RESCUE_PACKAGES[settings.package],
    iet: year,
    fcest: year,
    zpgt: year,
    pet: settings.zeroGrowth ? year : 4000,
  };
  if (settings.technology >= 1) constants.llmytm = year;
  if (settings.technology >= 2) constants.fcaortm = year;
  return {
    year_max: RESCUE_HORIZON,
    diverge_year: year,
    base_constants: { ...baselineConstants },
    constants,
    output_variables: RESCUE_OUTPUTS,
  };
}

/** Judge one run by life expectancy from the intervention year to the end. */
export function classifyRescue(
  time: ArrayLike<number>,
  lifeExpectancy: ArrayLike<number>,
  year: number,
  threshold = COLLAPSE_LIFE_EXPECTANCY,
): { outcome: RescueOutcome; lowest: number; final: number } {
  let lowest = Infinity;
  let final = NaN;
  for (let i = 0; i < time.length; i++) {
    const t = time[i] ?? NaN;
    const le = lifeExpectancy[i] ?? NaN;
    if (t >= year && le < lowest) lowest = le;
    final = le;
  }
  let outcome: RescueOutcome = "fails";
  if (lowest >= threshold) outcome = "holds";
  else if (final >= threshold) outcome = "recovers_after_collapse";
  return { outcome, lowest, final };
}

export type BaselineMarkers = {
  /** Year industrial output peaks: the model's calibrated range ends here. */
  outputPeak: number | null;
  /** First year after its peak that life expectancy falls below the threshold. */
  collapseStart: number | null;
};

export function findBaselineMarkers(
  time: ArrayLike<number>,
  industrialOutput: ArrayLike<number>,
  lifeExpectancy: ArrayLike<number>,
  threshold = COLLAPSE_LIFE_EXPECTANCY,
): BaselineMarkers {
  let peakIndex = -1;
  let peakValue = -Infinity;
  let lePeakIndex = 0;
  for (let i = 0; i < time.length; i++) {
    const io = industrialOutput[i] ?? -Infinity;
    if (io > peakValue) {
      peakValue = io;
      peakIndex = i;
    }
    if ((lifeExpectancy[i] ?? -Infinity) > (lifeExpectancy[lePeakIndex] ?? -Infinity)) lePeakIndex = i;
  }
  // A peak at the last point is no peak: output is still rising.
  const outputPeak = peakIndex >= 0 && peakIndex < time.length - 1 ? (time[peakIndex] ?? null) : null;
  let collapseStart: number | null = null;
  for (let i = lePeakIndex; i < time.length; i++) {
    if ((lifeExpectancy[i] ?? Infinity) < threshold) {
      collapseStart = time[i] ?? null;
      break;
    }
  }
  return { outputPeak, collapseStart };
}

/** The last year whose rescue holds, or null if none does. */
export function latestHoldingYear(results: Array<{ year: number; outcome: RescueOutcome }>): number | null {
  let latest: number | null = null;
  for (const r of results) if (r.outcome === "holds") latest = r.year;
  return latest;
}

/** The last year whose rescue ends above the threshold (holds or recovers), or null. */
export function latestRecoveringYear(results: Array<{ year: number; outcome: RescueOutcome }>): number | null {
  let latest: number | null = null;
  for (const r of results) if (r.outcome !== "fails") latest = r.year;
  return latest;
}

/**
 * Which limit ends the "holds" range. A rescue cannot hold once the baseline
 * is already below the threshold at the start year, so if the range runs up to
 * the baseline's collapse, the baseline binds, not the rescue.
 */
export function holdingLimit(latestHolding: number | null, collapseStart: number | null): "baseline" | "rescue" | "none" {
  if (latestHolding === null) return "none";
  if (collapseStart !== null && latestHolding >= Math.floor(collapseStart)) return "baseline";
  return "rescue";
}

/** Read settings from URL query parameters, falling back to the defaults. */
export function parseRescueSettings(params: Record<string, string | undefined>): RescueSettings & { year: number | null } {
  const baseline: RescueBaseline = params.baseline === "recalibration-2023" ? "recalibration-2023" : RESCUE_DEFAULTS.baseline;
  const pkg: RescuePackage = params.package === "moderate" ? "moderate" : RESCUE_DEFAULTS.package;
  const techParam = Number(params.technology);
  const technology = techParam === 0 || techParam === 1 || techParam === 2 ? techParam : RESCUE_DEFAULTS.technology;
  const zeroGrowth = params.zero_growth === undefined ? RESCUE_DEFAULTS.zeroGrowth : params.zero_growth !== "0";
  const yearParam = Number(params.year);
  const year = Number.isInteger(yearParam) && yearParam >= RESCUE_FIRST_YEAR && yearParam <= RESCUE_LAST_YEAR ? yearParam : null;
  return { baseline, package: pkg, technology, zeroGrowth, year };
}

/** The share URL for these settings. */
export function buildRescueHash(settings: RescueSettings, year: number | null): string {
  const params = new URLSearchParams({
    baseline: settings.baseline,
    package: settings.package,
    technology: String(settings.technology),
    zero_growth: settings.zeroGrowth ? "1" : "0",
  });
  if (year !== null) params.set("year", String(year));
  return `/rescue?${params.toString()}`;
}

declare global {
  interface Window {
    RescueExplorer: {
      RESCUE_DEFAULTS: typeof RESCUE_DEFAULTS;
      RESCUE_FIRST_YEAR: typeof RESCUE_FIRST_YEAR;
      RESCUE_LAST_YEAR: typeof RESCUE_LAST_YEAR;
      RESCUE_HORIZON: typeof RESCUE_HORIZON;
      COLLAPSE_LIFE_EXPECTANCY: typeof COLLAPSE_LIFE_EXPECTANCY;
      buildRescueRequest: typeof buildRescueRequest;
      classifyRescue: typeof classifyRescue;
      findBaselineMarkers: typeof findBaselineMarkers;
      latestHoldingYear: typeof latestHoldingYear;
      latestRecoveringYear: typeof latestRecoveringYear;
      holdingLimit: typeof holdingLimit;
      parseRescueSettings: typeof parseRescueSettings;
      buildRescueHash: typeof buildRescueHash;
    };
  }
}

if (typeof window !== "undefined") {
  window.RescueExplorer = {
    RESCUE_DEFAULTS,
    RESCUE_FIRST_YEAR,
    RESCUE_LAST_YEAR,
    RESCUE_HORIZON,
    COLLAPSE_LIFE_EXPECTANCY,
    buildRescueRequest,
    classifyRescue,
    findBaselineMarkers,
    latestHoldingYear,
    latestRecoveringYear,
    holdingLimit,
    parseRescueSettings,
    buildRescueHash,
  };
}
