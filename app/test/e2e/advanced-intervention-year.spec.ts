import { expect, test, type Page } from "@playwright/test";

/**
 * Issue #226: the Advanced editor's "Intervention year" control must keep the
 * edited scenario on the standard-run trajectory until that year, then diverge.
 */

function encodeState(state: object): string {
  return Buffer.from(JSON.stringify(state)).toString("base64url");
}

type Point = { x: number; y: number };

async function popDatasets(page: Page): Promise<{ standard: Point[]; edited: Point[]; annotationYears: number[] } | null> {
  return page.evaluate(() => {
    const canvas = document.getElementById("adv-chart-pop") as HTMLCanvasElement | null;
    const chart = canvas ? (globalThis as any).Chart?.getChart(canvas) : null;
    if (!chart || chart.data.datasets.length < 2) return null;
    // renderCompare pushes [var1 standard, var1 edited, var2 standard, var2 edited]
    const toPoints = (ds: { data: Point[] }) => ds.data.map((p) => ({ x: p.x, y: p.y }));
    return {
      standard: toPoints(chart.data.datasets[0]),
      edited: toPoints(chart.data.datasets[1]),
      annotationYears: chart.options.plugins.annotationLines.lines.map((line: { year: number }) => line.year),
    };
  });
}

async function openSectorView(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await page.waitForSelector("#advanced-charts canvas");
  const sectorBtn = page.getByRole("button", { name: /sector/i });
  if (await sectorBtn.isVisible()) {
    await sectorBtn.click();
  }
  await page.waitForSelector("#adv-chart-pop");
}

test("pyear and intervention year controls explain their semantics", async ({ page }) => {
  await openSectorView(page, "/advanced");
  await expect(page.locator("#control-diverge_year")).toHaveValue("1900");
  // pyear, intervention year, and the technology control (its note stays hidden while off).
  await expect(page.locator(".input-desc--hint:visible")).toHaveCount(3);
  await expect(page.locator("#control-technology")).toHaveValue("0");
  await expect(page.locator("#control-technology-note")).toBeHidden();
});

test("technology at intervention switches the curves on at the intervention year", async ({ page }) => {
  const state = encodeState({ constants: { lyf2: 10 }, controls: { diverge_year: 2026 } });
  await openSectorView(page, `/advanced?state=${state}`);

  // A tenfold yield step runs land yield past the land life tables.
  await expect(page.locator("#advanced-status")).toContainText("land life tables in 2027");

  await page.selectOption("#control-technology", "2");
  await expect(page.locator("#control-technology-note")).toContainText("switch on in 2026");
  await expect.poll(() => {
    const encoded = new URL(page.url()).searchParams.get("state");
    return encoded ? JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")).controls : null;
  }).toEqual({ diverge_year: 2026, technology: 2 });
});

test("intervention year keeps standard history until that year, then diverges", async ({ page }) => {
  // Halve life expectancy normal: without an intervention year this changes
  // population from the very start of the run.
  const state = encodeState({ constants: { len: 14 } });
  await openSectorView(page, `/advanced?state=${state}`);

  await expect
    .poll(async () => {
      const ds = await popDatasets(page);
      if (!ds) return null;
      const at1950 = (series: Point[]) => series.find((p) => p.x === 1950)?.y;
      return at1950(ds.edited) !== at1950(ds.standard);
    })
    .toBe(true);

  const input = page.locator("#control-diverge_year");
  await input.fill("2030");
  await input.dispatchEvent("change");

  // The shared scenario state now carries the intervention year.
  await expect.poll(() => {
    const state = new URL(page.url()).searchParams.get("state");
    return state ? JSON.parse(Buffer.from(state, "base64url").toString("utf8")).controls : null;
  }).toEqual({ diverge_year: 2030 });
  const sharedUrl = page.url();
  const encoded = new URL(sharedUrl).searchParams.get("state")!;
  const decoded = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  expect(decoded.controls).toEqual({ diverge_year: 2030 });
  expect(decoded.constants).toEqual({ len: 14 });

  await openSectorView(page, sharedUrl);
  await expect(page.locator("#control-diverge_year")).toHaveValue("2030");
  await expect.poll(async () => (await popDatasets(page))?.annotationYears).toContain(2030);

  await expect
    .poll(async () => {
      const ds = await popDatasets(page);
      if (!ds) return "no chart";
      const standardByYear = new Map(ds.standard.map((p) => [p.x, p.y]));
      const before = ds.edited.filter((p) => p.x <= 2030);
      const after = ds.edited.filter((p) => p.x > 2030);
      if (before.length === 0 || after.length === 0) return "no points";
      const historyMatches = before.every((p) => p.y === standardByYear.get(p.x));
      const futureDiffers = after.some((p) => p.y !== standardByYear.get(p.x));
      return historyMatches && futureDiffers ? "ok" : `history=${historyMatches} future=${futureDiffers}`;
    }, { timeout: 10000 })
    .toBe("ok");
});
