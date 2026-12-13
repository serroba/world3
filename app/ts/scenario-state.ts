export type SavedScenarioState = {
  preset?: string;
  view?: "split" | "combined";
  constants?: Record<string, number>;
  controls?: Record<string, number>;
};

export type CompareScenarioParams = {
  leftPreset?: string;
  rightPreset?: string;
  rightState?: SavedScenarioState;
};

function toBase64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function fromBase64Url(value: string): string {
  const padding = (4 - (value.length % 4 || 4)) % 4;
  const padded = `${value}${"=".repeat(padding)}`
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function isSafeScenarioKey(key: string): boolean {
  return key !== "__proto__" && key !== "constructor" && key !== "prototype";
}

function sortNumericRecord(
  record: Record<string, number> | undefined,
): Record<string, number> | undefined {
  if (!record || Object.keys(record).length === 0) {
    return undefined;
  }
  return Object.fromEntries(
    Object.entries(record)
      .filter(([key, value]) => isSafeScenarioKey(key) && Number.isFinite(value))
      .sort(([left], [right]) => left.localeCompare(right)),
  );
}

export function normalizeSavedScenarioState(
  state: SavedScenarioState,
): SavedScenarioState {
  const normalized: SavedScenarioState = {};
  const constants = sortNumericRecord(state.constants);
  const controls = sortNumericRecord(state.controls);

  if (state.preset) {
    normalized.preset = state.preset;
  }
  if (state.view) {
    normalized.view = state.view;
  }
  if (constants) {
    normalized.constants = constants;
  }
  if (controls) {
    normalized.controls = controls;
  }

  return normalized;
}

export function encodeSavedScenarioState(state: SavedScenarioState): string {
  return toBase64Url(JSON.stringify(normalizeSavedScenarioState(state)));
}

export function decodeSavedScenarioState(value: string): SavedScenarioState | null {
  if (!value) {
    return null;
  }
  try {
    const parsed = JSON.parse(fromBase64Url(value)) as SavedScenarioState;
    return normalizeSavedScenarioState(parsed);
  } catch {
    return null;
  }
}

export function buildAdvancedScenarioHash(state: SavedScenarioState): string {
  const normalized = normalizeSavedScenarioState(state);
  const params = new URLSearchParams();
  if (normalized.preset) {
    params.set("preset", normalized.preset);
  }
  if (normalized.view) {
    params.set("view", normalized.view);
  }
  if (normalized.constants || normalized.controls) {
    params.set("state", encodeSavedScenarioState(normalized));
  }
  const query = params.toString();
  return query ? `/advanced?${query}` : "/advanced";
}

/**
 * "Technology at intervention" (issue #227). Switches World3-03's technology
 * curves on (LLMY2 for land life, FCAOR2 for resources) at the intervention
 * year. Stored as a numeric control so it round-trips in saved state and URLs.
 * Off by default: the standard run keeps both curves off.
 */
export const TECHNOLOGY_CONTROL = "technology";
export const TECHNOLOGY_OFF = 0;
export const TECHNOLOGY_LAND_LIFE = 1;
export const TECHNOLOGY_LAND_LIFE_AND_RESOURCES = 2;

/** First simulated year: an intervention year at or before it diverges nothing. */
const FIRST_YEAR = 1900;
const DEFAULT_POLICY_YEAR = 1975;

/**
 * The year the technology curves switch on: the intervention year when one is
 * set, otherwise the policy year (as in the technology presets).
 */
export function technologySwitchYear(controls: Record<string, number>): number {
  const divergeYear = controls.diverge_year;
  if (divergeYear !== undefined && divergeYear > FIRST_YEAR) {
    return divergeYear;
  }
  return controls.pyear ?? DEFAULT_POLICY_YEAR;
}

/**
 * Turn the technology control into the switch-year constants it stands for.
 * A switch year the user set by hand in the constants wins.
 */
export function technologyConstants(
  controls: Record<string, number>,
  constants: Record<string, number> = {},
): Record<string, number> {
  const level = controls[TECHNOLOGY_CONTROL] ?? TECHNOLOGY_OFF;
  if (level === TECHNOLOGY_OFF) {
    return constants;
  }
  const year = technologySwitchYear(controls);
  const result = { ...constants };
  result.llmytm ??= year;
  if (level === TECHNOLOGY_LAND_LIFE_AND_RESOURCES) {
    result.fcaortm ??= year;
  }
  return result;
}

/**
 * Largest x of the LLMY lookup tables (land yield / inherent land fertility),
 * from data/functions-table-world3.json. Beyond it the tables repeat their
 * last value, so the model no longer says how land erodes.
 */
export const LLMY_TABLE_MAX_RATIO = 9;

export type YieldBeyondTables = {
  /** First year land yield passes the end of the LLMY tables. */
  year: number;
  /** Highest land yield, as a multiple of inherent land fertility. */
  peakRatio: number;
};

/** Find when land yield runs past the LLMY tables, or null if it never does. */
export function findYieldBeyondTables(
  time: ArrayLike<number>,
  landYield: ArrayLike<number>,
  inherentLandFertility: number,
): YieldBeyondTables | null {
  let year: number | null = null;
  let peakRatio = 0;
  const count = Math.min(time.length, landYield.length);
  for (let i = 0; i < count; i++) {
    const ratio = (landYield[i] ?? 0) / inherentLandFertility;
    if (ratio > peakRatio) peakRatio = ratio;
    if (year === null && ratio > LLMY_TABLE_MAX_RATIO) year = time[i] ?? null;
  }
  return year === null ? null : { year, peakRatio };
}

export function savedScenarioStateToRequest(
  state: SavedScenarioState,
): {
  year_min?: number;
  year_max?: number;
  dt?: number;
  pyear?: number;
  iphst?: number;
  diverge_year?: number;
  constants?: Record<string, number>;
} {
  const request: {
    year_min?: number;
    year_max?: number;
    dt?: number;
    pyear?: number;
    iphst?: number;
    diverge_year?: number;
    constants?: Record<string, number>;
  } = {};

  const controls = state.controls ?? {};
  if (controls.year_min !== undefined) {
    request.year_min = controls.year_min;
  }
  if (controls.year_max !== undefined) {
    request.year_max = controls.year_max;
  }
  if (controls.dt !== undefined) {
    request.dt = controls.dt;
  }
  if (controls.pyear !== undefined) {
    request.pyear = controls.pyear;
  }
  if (controls.iphst !== undefined) {
    request.iphst = controls.iphst;
  }
  if (controls.diverge_year !== undefined) {
    request.diverge_year = controls.diverge_year;
  }
  const constants = technologyConstants(controls, state.constants);
  if (Object.keys(constants).length > 0) {
    request.constants = { ...constants };
  }

  return request;
}

export function buildCompareScenarioHash(params: CompareScenarioParams): string {
  const query = new URLSearchParams();
  query.set("a", params.leftPreset || "standard-run");

  if (params.rightState) {
    query.set("bpreset", params.rightPreset || params.rightState.preset || "standard-run");
    query.set("bscenario", encodeSavedScenarioState(params.rightState));
  } else {
    query.set("b", params.rightPreset || "standard-run");
  }

  return `#compare?${query.toString()}`;
}

declare global {
  interface Window {
    ScenarioState: {
      encodeSavedScenarioState: typeof encodeSavedScenarioState;
      decodeSavedScenarioState: typeof decodeSavedScenarioState;
      buildAdvancedScenarioHash: typeof buildAdvancedScenarioHash;
      buildCompareScenarioHash: typeof buildCompareScenarioHash;
      normalizeSavedScenarioState: typeof normalizeSavedScenarioState;
      savedScenarioStateToRequest: typeof savedScenarioStateToRequest;
      technologySwitchYear: typeof technologySwitchYear;
      findYieldBeyondTables: typeof findYieldBeyondTables;
      TECHNOLOGY_CONTROL: typeof TECHNOLOGY_CONTROL;
      LLMY_TABLE_MAX_RATIO: typeof LLMY_TABLE_MAX_RATIO;
    };
  }
}

window.ScenarioState = {
  encodeSavedScenarioState,
  decodeSavedScenarioState,
  buildAdvancedScenarioHash,
  buildCompareScenarioHash,
  normalizeSavedScenarioState,
  savedScenarioStateToRequest,
  technologySwitchYear,
  findYieldBeyondTables,
  TECHNOLOGY_CONTROL,
  LLMY_TABLE_MAX_RATIO,
};
