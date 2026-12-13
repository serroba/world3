import { expect, test } from "@playwright/test";

/**
 * Issue #227: the Rescue explorer runs a rescue package for every start year,
 * marks years past the baseline's output peak as outside the calibrated range,
 * and keeps its settings in a shareable URL.
 */

test("rescue explorer sweeps start years and reports the latest that holds", async ({ page }) => {
  await page.goto("/rescue");
  await expect(page.locator("#rescue-summary")).toContainText("2034", { timeout: 30_000 });
  await expect(page.locator("#rescue-summary")).toContainText("2017");

  const bars = await page.evaluate(() => {
    const canvas = document.getElementById("rescue-sweep") as HTMLCanvasElement;
    const chart = (globalThis as any).Chart.getChart(canvas);
    return { count: chart.data.datasets[0].data.length, peak: chart.options.plugins.rescueRange.markers.outputPeak };
  });
  expect(bars).toEqual({ count: 91, peak: 2017 });
  await expect(page.locator("#rescue-year-value")).toHaveText("2034");
});

test("rescue explorer reads and writes its share link", async ({ page }) => {
  await page.goto("/rescue?baseline=standard-run&package=moderate&technology=0&zero_growth=0&year=2025");
  await expect(page.locator("#rescue-package")).toHaveValue("moderate");
  await expect(page.locator("#rescue-technology")).toHaveValue("0");
  await expect(page.locator("#rescue-zero-growth")).not.toBeChecked();
  await expect(page.locator("#rescue-year-value")).toHaveText("2025", { timeout: 30_000 });

  await page.locator("#rescue-technology").selectOption("2");
  await expect(page).toHaveURL(/technology=2/);
});
