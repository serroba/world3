import { describe, expect, test } from "vitest";

import {
  buildAdvancedScenarioHash,
  buildCompareScenarioHash,
  decodeSavedScenarioState,
  encodeSavedScenarioState,
  normalizeSavedScenarioState,
  savedScenarioStateToRequest,
  findYieldBeyondTables,
  LLMY_TABLE_MAX_RATIO,
  technologyConstants,
  technologySwitchYear,
} from "../ts/scenario-state.ts";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("scenario state", () => {
  test("encodes and decodes saved scenario state", () => {
    const original = {
      preset: "standard-run",
      view: "combined" as const,
      constants: { dcfsn: 2, len: 40 },
      controls: { dt: 1, pyear: 2000 },
    };

    const encoded = encodeSavedScenarioState(original);
    expect(decodeSavedScenarioState(encoded)).toEqual(original);
  });

  test("normalizes empty records away", () => {
    expect(
      normalizeSavedScenarioState({
        preset: "standard-run",
        constants: {},
        controls: {},
      }),
    ).toEqual({
      preset: "standard-run",
    });
  });

  test("builds an advanced hash with serialized state", () => {
    const hash = buildAdvancedScenarioHash({
      preset: "standard-run",
      view: "combined",
      constants: { len: 40 },
      controls: { pyear: 2000 },
    });

    expect(hash).toContain("/advanced?");
    expect(hash).toContain("preset=standard-run");
    expect(hash).toContain("view=combined");
    expect(hash).toContain("state=");
  });

  test("builds a compare hash for a shared scenario", () => {
    const hash = buildCompareScenarioHash({
      leftPreset: "standard-run",
      rightPreset: "standard-run",
      rightState: {
        preset: "standard-run",
        controls: { pyear: 2000 },
        constants: { len: 35 },
      },
    });

    expect(hash).toContain("#compare?");
    expect(hash).toContain("a=standard-run");
    expect(hash).toContain("bpreset=standard-run");
    expect(hash).toContain("bscenario=");
  });

  test("converts saved state into a simulation request", () => {
    expect(
      savedScenarioStateToRequest({
        controls: {
          year_min: 1900,
          year_max: 2050,
          dt: 0.5,
          pyear: 1975,
          iphst: 1940,
          diverge_year: 2026,
        },
        constants: { len: 32 },
      }),
    ).toEqual({
      year_min: 1900,
      year_max: 2050,
      dt: 0.5,
      pyear: 1975,
      iphst: 1940,
      diverge_year: 2026,
      constants: { len: 32 },
    });
  });

  test("filters out non-finite constant values when normalizing state", () => {
    const normalized = normalizeSavedScenarioState({
      constants: {
        len: 32,
        dcfsn: Number.NaN,
        ler: Infinity,
        amti: -Infinity,
      },
    });

    expect(normalized.constants).toEqual({ len: 32 });
  });

  test("strips proto-pollution keys when normalizing state", () => {
    const normalized = normalizeSavedScenarioState({
      constants: {
        len: 32,
        __proto__: 1,
        constructor: 2,
        prototype: 3,
      } as Record<string, number>,
    });

    expect(normalized.constants).toEqual({ len: 32 });
    expect(Object.prototype.hasOwnProperty.call(normalized.constants, "__proto__")).toBe(false);
  });

  test("returns null from decodeSavedScenarioState for invalid base64 or JSON", () => {
    expect(decodeSavedScenarioState("!!!not-valid-base64!!!")).toBeNull();
    expect(decodeSavedScenarioState("")).toBeNull();

    // Valid base64 but not valid JSON
    const invalidJson = btoa("not json").replace(/=/g, "");
    expect(decodeSavedScenarioState(invalidJson)).toBeNull();
  });

  test("builds a compare hash without a right state", () => {
    const hash = buildCompareScenarioHash({
      leftPreset: "standard-run",
      rightPreset: "doubled-resources",
    });

    expect(hash).toContain("#compare?");
    expect(hash).toContain("a=standard-run");
    expect(hash).toContain("b=doubled-resources");
    expect(hash).not.toContain("bscenario=");
  });

  test("technology at intervention is off by default and adds nothing", () => {
    expect(savedScenarioStateToRequest({ controls: { diverge_year: 2026 } }).constants).toBeUndefined();
    expect(technologyConstants({ technology: 0 }, { dcfsn: 2 })).toEqual({ dcfsn: 2 });
  });

  test("technology switches on at the intervention year", () => {
    const land = savedScenarioStateToRequest({ controls: { diverge_year: 2026, technology: 1 } });
    expect(land.constants).toEqual({ llmytm: 2026 });
    expect(land).not.toHaveProperty("technology");
    const both = savedScenarioStateToRequest({ controls: { diverge_year: 2026, technology: 2 }, constants: { lyf2: 10 } });
    expect(both.constants).toEqual({ lyf2: 10, llmytm: 2026, fcaortm: 2026 });
  });

  test("without an intervention year, technology switches at the policy year", () => {
    expect(technologySwitchYear({})).toBe(1975);
    expect(technologySwitchYear({ diverge_year: 1900, pyear: 2000 })).toBe(2000);
    expect(technologySwitchYear({ diverge_year: 2050, pyear: 2000 })).toBe(2050);
  });

  test("a switch year set by hand wins over the technology control", () => {
    expect(technologyConstants({ diverge_year: 2026, technology: 2 }, { fcaortm: 2100 })).toEqual({ fcaortm: 2100, llmytm: 2026 });
  });

  test("finds when land yield passes the end of the land life tables", () => {
    expect(findYieldBeyondTables([2000, 2001, 2002], [600, 6000, 3000], 600)).toEqual({ year: 2001, peakRatio: 10 });
    expect(findYieldBeyondTables([2000, 2001], [600, 5400], 600)).toBeNull();
  });

  test("LLMY_TABLE_MAX_RATIO matches the LLMY tables", () => {
    const tables = JSON.parse(readFileSync(resolve(__dirname, "../data/functions-table-world3.json"), "utf-8")) as Array<Record<string, unknown>>;
    for (const name of ["LLMY1", "LLMY2"]) {
      const table = tables.find((t) => t["y.name"] === name)!;
      expect(Math.max(...(table["x.values"] as number[]))).toBe(LLMY_TABLE_MAX_RATIO);
    }
  });
});
