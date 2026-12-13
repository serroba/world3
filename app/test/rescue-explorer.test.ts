import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { createWorld3Core } from "../ts/core/world3-core.ts";
import type { RawLookupTable } from "../ts/core/world3-tables.ts";
import { ModelData } from "../ts/model-data.ts";
import {
  buildRescueHash,
  buildRescueRequest,
  classifyRescue,
  findBaselineMarkers,
  holdingLimit,
  latestHoldingYear,
  latestRecoveringYear,
  parseRescueSettings,
  RESCUE_DEFAULTS,
  RESCUE_PACKAGES,
} from "../ts/rescue-explorer.ts";

const tables = JSON.parse(
  readFileSync(resolve(__dirname, "../data/functions-table-world3.json"), "utf-8"),
) as RawLookupTable[];
const core = createWorld3Core(ModelData, async () => tables);

describe("rescue explorer logic", () => {
  test("builds the rescue request on top of the baseline", () => {
    const req = buildRescueRequest(RESCUE_DEFAULTS, { nri: 2e12 }, 2030);
    expect(req.diverge_year).toBe(2030);
    expect(req.base_constants).toEqual({ nri: 2e12 });
    expect(req.constants).toMatchObject({ nri: 2e12, ...RESCUE_PACKAGES.strongest, iet: 2030, pet: 2030, llmytm: 2030 });
    expect(req.constants).not.toHaveProperty("fcaortm");
  });

  test("zero growth off and technology off leave those switches alone", () => {
    const req = buildRescueRequest({ ...RESCUE_DEFAULTS, technology: 0, zeroGrowth: false }, {}, 2030);
    expect(req.constants!.pet).toBe(4000);
    expect(req.constants).not.toHaveProperty("llmytm");
  });

  test("classifies holds, recovery after collapse, and failure", () => {
    const time = [2020, 2030, 2040, 2050];
    expect(classifyRescue(time, [70, 65, 62, 75], 2030).outcome).toBe("holds");
    expect(classifyRescue(time, [70, 50, 55, 75], 2030).outcome).toBe("recovers_after_collapse");
    expect(classifyRescue(time, [70, 50, 40, 30], 2030)).toEqual({ outcome: "fails", lowest: 30, final: 30 });
    // Life expectancy before the intervention year does not count.
    expect(classifyRescue(time, [40, 65, 70, 75], 2030).outcome).toBe("holds");
  });

  test("finds the output peak and when life expectancy falls below the threshold", () => {
    const time = [2000, 2010, 2020, 2030, 2040];
    expect(findBaselineMarkers(time, [1, 3, 2, 1, 0.5], [70, 72, 65, 55, 40])).toEqual({ outputPeak: 2010, collapseStart: 2030 });
    expect(findBaselineMarkers(time, [1, 2, 3, 4, 5], [70, 71, 72, 73, 74])).toEqual({ outputPeak: null, collapseStart: null });
  });

  test("latest holding and recovering years", () => {
    const results = [
      { year: 2000, outcome: "holds" },
      { year: 2001, outcome: "holds" },
      { year: 2002, outcome: "recovers_after_collapse" },
      { year: 2003, outcome: "fails" },
    ] as const;
    expect(latestHoldingYear([...results])).toBe(2001);
    expect(latestRecoveringYear([...results])).toBe(2002);
    expect(latestHoldingYear([{ year: 2000, outcome: "fails" }])).toBeNull();
  });

  test("says whether the baseline or the rescue ends the holding range", () => {
    // Baseline below the threshold from 2034.6: holding up to 2034 is the most possible.
    expect(holdingLimit(2034, 2034.6)).toBe("baseline");
    expect(holdingLimit(2020, 2034.6)).toBe("rescue");
    expect(holdingLimit(2020, null)).toBe("rescue");
    expect(holdingLimit(null, 2034.6)).toBe("none");
  });

  test("settings round-trip through the share link and reject bad input", () => {
    const settings = { baseline: "recalibration-2023", package: "moderate", technology: 2, zeroGrowth: false } as const;
    const params = Object.fromEntries(new URL(`https://x${buildRescueHash(settings, 2031)}`).searchParams);
    expect(parseRescueSettings(params)).toEqual({ ...settings, year: 2031 });
    expect(parseRescueSettings({ baseline: "x", technology: "7", year: "1800" })).toEqual({ ...RESCUE_DEFAULTS, year: null });
  });
});

describe("rescue explorer on the real model", () => {
  test("standard run: output peaks in 2017, collapse starts in 2034, the strongest package holds until 2034", async () => {
    const baseline = await core.runtime.simulate({ year_max: 2100, output_variables: ["io", "le"] });
    const markers = findBaselineMarkers(baseline.time, baseline.series.io!.values, baseline.series.le!.values);
    expect(markers.outputPeak).toBe(2017);
    expect(Math.floor(markers.collapseStart!)).toBe(2034);

    const judge = async (year: number) => {
      const r = await core.runtime.simulate(buildRescueRequest(RESCUE_DEFAULTS, {}, year));
      return classifyRescue(r.time, r.series.le!.values, year).outcome;
    };
    expect(await judge(2034)).toBe("holds");
    expect(await judge(2035)).toBe("recovers_after_collapse");
    // So the baseline, not the rescue, ends the holding range.
    expect(holdingLimit(2034, markers.collapseStart)).toBe("baseline");
  });
});
