/**
 * Characterization and fidelity tests for the standard run.
 *
 * The standard run is the model's reference behaviour: every view, preset and
 * share link is read against it. These tests make any change to it explicit:
 * a failure here means the default trajectory moved and the new numbers must be
 * reviewed (and the site's copy checked) before updating the expectations.
 */
import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { World3VariableKey } from "../ts/core/world3-keys.ts";
import { simulateWorld3 } from "../ts/core/world3-simulation.ts";
import { createLookupLibrary, type RawLookupTable } from "../ts/core/world3-tables.ts";
import { createOwidDataProvider } from "../ts/core/owid-data.ts";
import { validateSimulationResult } from "../ts/core/validation-core.ts";
import { ModelData } from "../ts/model-data.ts";

const tables = JSON.parse(
  readFileSync(resolve(__dirname, "../data/functions-table-world3.json"), "utf-8"),
) as RawLookupTable[];

const standard = simulateWorld3({
  yearMin: 1900,
  yearMax: 2100,
  dt: 0.5,
  constants: { ...ModelData.constantDefaults },
  rawTables: tables,
});

function series(key: World3VariableKey): number[] {
  return standard.series[key]!.values;
}

function valueAt(key: World3VariableKey, year: number): number {
  return series(key)[standard.time.indexOf(year)]!;
}

function peak(key: World3VariableKey): { value: number; year: number } {
  const values = series(key);
  let index = 0;
  values.forEach((value, i) => {
    if (value > values[index]!) index = i;
  });
  return { value: values[index]!, year: standard.time[index]! };
}

function expectWithin(actual: number, expected: number, relTol = 0.005): void {
  expect(Math.abs(actual - expected) / Math.abs(expected)).toBeLessThan(relTol);
}

describe("standard run characterization", () => {
  // Values after decoupling the FCAOR/LLMY technology tables from pyear (#226).
  test.each([
    ["pop", 7.609e9, 2027.5],
    ["iopc", 360.7, 2016],
    ["fpc", 464.2, 1995],
    ["ppolx", 10.92, 2038],
    ["le", 77.13, 2012.5],
  ] as const)("%s peaks at %d in %d", (key, value, year) => {
    const p = peak(key);
    expect(p.year).toBe(year);
    expectWithin(p.value, value);
  });

  test.each([
    ["pop", 3.502e9],
    ["iopc", 16.54],
    ["fpc", 208.1],
    ["le", 27.85],
    ["nrfr", 0.1581],
  ] as const)("%s in 2100 is %d", (key, value) => {
    expectWithin(valueAt(key, 2100), value);
  });
});

describe("bau-technology preset", () => {
  const preset = ModelData.presets.find((p) => p.name === "bau-technology")!;
  const bauTech = simulateWorld3({
    yearMin: 1900,
    yearMax: 2100,
    dt: 0.5,
    constants: { ...ModelData.constantDefaults, ...preset.constants },
    rawTables: tables,
  });

  test("only switches on the technology tables", () => {
    expect(preset.constants).toEqual({ fcaortm: 1975, llmytm: 1975 });
  });

  test("matches the standard run until the tables switch, then reproduces the pre-#226 default", () => {
    const pop = bauTech.series.pop!.values;
    const firstDiff = pop.findIndex((v, i) => v !== series("pop")[i]);
    expect(bauTech.time[firstDiff]).toBe(1976.5);

    const values = bauTech.series.pop!.values;
    const peakIndex = values.indexOf(Math.max(...values));
    expect(bauTech.time[peakIndex]).toBe(2034.5);
    expectWithin(values[peakIndex]!, 8.231e9);
    expectWithin(bauTech.series.nrfr!.values.at(-1)!, 0.003787);
  });
});

describe("standard run fidelity", () => {
  const lookups = createLookupLibrary(tables);
  const evaluate = (name: string, x: number) => lookups.get(name)!.evaluate(x);

  test("never uses the resource technology table (FCAOR2)", () => {
    const nrfr = series("nrfr");
    series("fcaor").forEach((fcaor, i) => {
      expect(fcaor).toBe(evaluate("FCAOR1", nrfr[i]!));
    });
  });

  test("matches the 1974 DGFW definition: technology tables identical to the base tables", () => {
    // In the DGFW DYNAMO listing the standard run sets FCAOR2T = FCAOR1T and
    // LLMY2T = LLMY1T. Doing the same to our tables must not change anything.
    const byName = new Map(tables.map((table) => [table["y.name"], table]));
    const dgfwTables = tables.map((table) => {
      const name = table["y.name"];
      if (name === "FCAOR2" || name === "LLMY2") {
        const base = byName.get(name.replace("2", "1"))!;
        return { ...base, "y.name": name };
      }
      return table;
    });
    const dgfw = simulateWorld3({
      yearMin: 1900,
      yearMax: 2100,
      dt: 0.5,
      constants: { ...ModelData.constantDefaults },
      rawTables: dgfwTables,
    });
    for (const [key, values] of Object.entries(standard.series)) {
      expect(dgfw.series[key as World3VariableKey]!.values, key).toEqual(values.values);
    }
  });
});

describe("standard run against observed data (OWID, 1960-2020)", () => {
  // Guardrails, not targets: World3's standard run is a 1972 scenario, not a
  // fit. They catch accidental regressions in the historical period.
  const owid = JSON.parse(
    readFileSync(resolve(__dirname, "../data/owid-world-data.json"), "utf-8"),
  );

  test.each([
    ["pop", 0.05],
    ["le", 0.1],
    ["cbr", 0.07],
    ["cdr", 0.15],
  ] as const)("%s stays within MAPE %d and tracks the observed trend", async (key, maxMape) => {
    const data = await createOwidDataProvider(async () => owid).getValidationData({});
    const metric = validateSimulationResult(standard, data).metrics[key]!;
    expect(metric.n_points).toBeGreaterThanOrEqual(7); // decadal points, 1960-2020
    expect(metric.mape).toBeLessThan(maxMape);
    expect(metric.correlation).toBeGreaterThan(0.95);
  });
});
