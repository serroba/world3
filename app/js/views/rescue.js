/**
 * Rescue explorer (issue #227). For each year a rescue package could start,
 * run the model to 2100 and judge whether the world avoids collapse.
 * Logic lives in ts/rescue-explorer.ts (window.RescueExplorer).
 */

const RescueView = (() => {
  let settings = null;
  let selectedYear = null;
  let sweep = null; // { baselineResult, markers, results: [{ year, outcome, lowest, final }] }
  let runSequence = 0;
  let detailTimer = null;

  const OUTCOME_COLOR = {
    holds: "--color-primary",
    recovers_after_collapse: "--color-accent",
    fails: "--color-danger",
  };

  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function baselineConstants() {
    const preset = State.presets.find((p) => p.name === settings.baseline);
    return { ...(preset?.constants || {}) };
  }

  function packageDescription() {
    const req = RescueExplorer.buildRescueRequest(settings, {}, 2030);
    return ["nruf2", "ppgf2", "lyf2", "alic2", "iopcd"].map((k) => `${k} = ${req.constants[k]}`).join(", ");
  }

  function readControls() {
    settings = {
      baseline: document.getElementById("rescue-baseline").value,
      package: document.getElementById("rescue-package").value,
      technology: Number(document.getElementById("rescue-technology").value),
      zeroGrowth: document.getElementById("rescue-zero-growth").checked,
    };
  }

  function writeControls() {
    document.getElementById("rescue-baseline").value = settings.baseline;
    document.getElementById("rescue-package").value = settings.package;
    document.getElementById("rescue-technology").value = String(settings.technology);
    document.getElementById("rescue-zero-growth").checked = settings.zeroGrowth;
    document.getElementById("rescue-package-desc").textContent = packageDescription();
  }

  function shareHash() {
    return RescueExplorer.buildRescueHash(settings, selectedYear);
  }

  function syncUrl() {
    Router.replace(shareHash());
  }

  // ── Sweep ──────────────────────────────────────────────────────────

  async function runSweep() {
    const runId = ++runSequence;
    const statusEl = document.getElementById("rescue-status");
    const base = baselineConstants();
    statusEl.innerHTML = `<div class="card text-muted">${UI.escapeHtml(I18n.t("rescue.running"))}</div>`;
    try {
      const baselineResult = await SimulationProvider.simulate({
        year_max: RescueExplorer.RESCUE_HORIZON,
        constants: base,
        output_variables: ["le", "pop", "fpc", "iopc", "io"],
      });
      const markers = RescueExplorer.findBaselineMarkers(
        baselineResult.time, baselineResult.series.io.values, baselineResult.series.le.values,
      );
      const results = [];
      for (let year = RescueExplorer.RESCUE_FIRST_YEAR; year <= RescueExplorer.RESCUE_LAST_YEAR; year++) {
        const r = await SimulationProvider.simulate(RescueExplorer.buildRescueRequest(settings, base, year));
        if (runId !== runSequence) return;
        results.push({ year, ...RescueExplorer.classifyRescue(r.time, r.series.le.values, year) });
      }
      if (runId !== runSequence) return;
      sweep = { baselineResult, markers, results };
      statusEl.innerHTML = "";
      renderSummary();
      renderSweepChart();
      await renderDetail();
    } catch (err) {
      if (runId === runSequence) UI.showError(statusEl, err.message);
    }
  }

  function renderSummary() {
    const el = document.getElementById("rescue-summary");
    const latest = RescueExplorer.latestHoldingYear(sweep.results);
    const recovering = RescueExplorer.latestRecoveringYear(sweep.results);
    const { outputPeak, collapseStart } = sweep.markers;
    const limit = RescueExplorer.holdingLimit(latest, collapseStart);
    const lines = [
      limit === "none"
        ? I18n.t("rescue.summary.none_hold")
        : I18n.t(limit === "baseline" ? "rescue.summary.holds_until_baseline" : "rescue.summary.latest", { year: latest }),
    ];
    if (recovering !== null && (latest === null || recovering > latest)) {
      lines.push(I18n.t("rescue.summary.latest_recovery", { year: recovering }));
    }
    if (outputPeak !== null) lines.push(I18n.t("rescue.summary.output_peak", { year: Math.round(outputPeak) }));
    if (collapseStart !== null) lines.push(I18n.t("rescue.summary.collapse_start", { year: Math.floor(collapseStart) }));
    el.replaceChildren(...lines.map((text, i) => UI.el(i === 0 ? "strong" : "p", i === 0 ? "" : "text-muted", text)));
  }

  /** Washes out years after the output peak and marks where the baseline collapses. */
  const rangePlugin = {
    id: "rescueRange",
    afterDatasetsDraw(chart) {
      const markers = chart.options.plugins.rescueRange?.markers;
      if (!markers) return;
      const { ctx, chartArea, scales } = chart;
      const x = scales.x;
      ctx.save();
      if (markers.outputPeak !== null) {
        const from = Math.max(x.getPixelForValue(markers.outputPeak), chartArea.left);
        ctx.fillStyle = cssVar("--color-overlay") || "rgba(255,255,255,0.55)";
        ctx.fillRect(from, chartArea.top, chartArea.right - from, chartArea.bottom - chartArea.top);
        ctx.fillStyle = cssVar("--color-text-muted");
        ctx.font = "11px sans-serif";
        ctx.textAlign = "right";
        ctx.fillText(I18n.t("rescue.chart.outside_range"), chartArea.right - 6, chartArea.top + 12);
      }
      if (markers.collapseStart !== null) {
        const px = x.getPixelForValue(markers.collapseStart);
        if (px >= chartArea.left && px <= chartArea.right) {
          ctx.strokeStyle = cssVar("--color-danger");
          ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.moveTo(px, chartArea.top);
          ctx.lineTo(px, chartArea.bottom);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = cssVar("--color-danger");
          ctx.font = "11px sans-serif";
          ctx.textAlign = "left";
          ctx.fillText(I18n.t("rescue.chart.collapse_start"), px + 4, chartArea.top + 12);
        }
      }
      ctx.restore();
    },
  };

  function renderSweepChart() {
    const canvas = document.getElementById("rescue-sweep");
    Chart.getChart(canvas)?.destroy();
    const colors = sweep.results.map((r) => cssVar(OUTCOME_COLOR[r.outcome]));
    const threshold = RescueExplorer.COLLAPSE_LIFE_EXPECTANCY;
    const outcomeLabel = (o) => I18n.t(`rescue.outcome.${o}`);
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", I18n.t("rescue.sweep_title"));
    new Chart(canvas, {
      type: "bar",
      data: {
        datasets: [
          {
            type: "bar",
            label: I18n.t("rescue.chart.final_le"),
            data: sweep.results.map((r) => ({ x: r.year, y: r.final })),
            backgroundColor: colors,
            borderWidth: 0,
            barPercentage: 1,
            categoryPercentage: 1,
            order: 2,
          },
          {
            type: "line",
            label: I18n.t("rescue.chart.lowest_le"),
            data: sweep.results.map((r) => ({ x: r.year, y: r.lowest })),
            borderColor: cssVar("--color-text"),
            borderWidth: 1.5,
            pointRadius: 0,
            order: 1,
          },
          {
            type: "line",
            label: I18n.t("rescue.chart.threshold", { value: threshold }),
            data: [
              { x: RescueExplorer.RESCUE_FIRST_YEAR - 0.5, y: threshold },
              { x: RescueExplorer.RESCUE_LAST_YEAR + 0.5, y: threshold },
            ],
            borderColor: cssVar("--color-danger"),
            borderDash: [3, 3],
            borderWidth: 1,
            pointRadius: 0,
            order: 0,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: "index", intersect: false },
        onClick: (_event, elements) => {
          const el = elements.find((e) => e.datasetIndex === 0);
          if (el) selectYear(sweep.results[el.index].year);
        },
        plugins: {
          rescueRange: { markers: sweep.markers },
          annotationLines: { lines: [] },
          legend: { position: "bottom", labels: { boxWidth: 12, font: { size: 11 } } },
          tooltip: {
            callbacks: {
              title: (items) => I18n.t("rescue.chart.tooltip_title", { year: items[0]?.parsed.x }),
              afterBody: (items) => {
                const r = sweep.results[items[0]?.dataIndex];
                return r ? outcomeLabel(r.outcome) : "";
              },
              label: (ctx) => `${ctx.dataset.label}: ${UI.formatNumber(ctx.parsed.y)}`,
            },
          },
        },
        scales: {
          x: {
            type: "linear",
            min: RescueExplorer.RESCUE_FIRST_YEAR - 0.5,
            max: RescueExplorer.RESCUE_LAST_YEAR + 0.5,
            afterBuildTicks: (axis) => {
              axis.ticks = [];
              for (let v = RescueExplorer.RESCUE_FIRST_YEAR; v <= RescueExplorer.RESCUE_LAST_YEAR; v += 10) axis.ticks.push({ value: v });
            },
            ticks: { callback: (v) => String(v) },
            title: { display: true, text: I18n.t("rescue.chart.x_axis") },
          },
          y: {
            min: 0,
            max: 100,
            title: { display: true, text: I18n.t("rescue.chart.y_axis") },
          },
        },
      },
      plugins: [rangePlugin],
    });
  }

  // ── Detail for one year ────────────────────────────────────────────

  function selectYear(year) {
    selectedYear = year;
    document.getElementById("rescue-year").value = String(year);
    syncUrl();
    clearTimeout(detailTimer);
    detailTimer = setTimeout(renderDetail, 120);
  }

  async function renderDetail() {
    if (!sweep) return;
    const year = selectedYear ?? defaultYear();
    document.getElementById("rescue-year").value = String(year);
    document.getElementById("rescue-year-value").textContent = String(year);
    const r = sweep.results.find((x) => x.year === year);
    const verdictEl = document.getElementById("rescue-year-verdict");
    const outside = sweep.markers.outputPeak !== null && year > sweep.markers.outputPeak;
    verdictEl.textContent = [
      r ? I18n.t(`rescue.outcome.${r.outcome}`) : "",
      outside ? I18n.t("rescue.verdict.outside_range") : "",
    ].filter(Boolean).join(" ");

    const result = await SimulationProvider.simulate(RescueExplorer.buildRescueRequest(settings, baselineConstants(), year));
    if ((selectedYear ?? defaultYear()) !== year) return;
    const baselineLabel = I18n.labelForPreset(settings.baseline, settings.baseline);
    const rescueLabel = I18n.t("rescue.chart.rescue_label", { year });
    const opts = { divergeYear: year };
    Charts.renderCompare(document.getElementById("rescue-detail-people"), sweep.baselineResult, result, ["pop", "le"], baselineLabel, rescueLabel, opts);
    Charts.renderCompare(document.getElementById("rescue-detail-economy"), sweep.baselineResult, result, ["fpc", "iopc"], baselineLabel, rescueLabel, opts);
    updateAdvancedLink(year);
  }

  function defaultYear() {
    return RescueExplorer.latestHoldingYear(sweep.results) ?? 2026;
  }

  /** Advanced diverges from the model defaults, so only the standard-run baseline transfers exactly. */
  function updateAdvancedLink(year) {
    const link = document.getElementById("rescue-open-advanced");
    if (settings.baseline !== "standard-run") {
      link.hidden = true;
      return;
    }
    link.hidden = false;
    const req = RescueExplorer.buildRescueRequest(settings, {}, year);
    const constants = { ...req.constants };
    delete constants.llmytm;
    delete constants.fcaortm;
    const controls = { diverge_year: year };
    if (settings.technology > 0) controls.technology = settings.technology;
    link.setAttribute("href", ScenarioState.buildAdvancedScenarioHash({ preset: "standard-run", constants, controls }));
  }

  function copyLink() {
    const statusEl = document.getElementById("rescue-status");
    const url = new URL(shareHash(), location.origin).toString();
    navigator.clipboard.writeText(url)
      .then(() => {
        statusEl.innerHTML = `<div class="card">${UI.escapeHtml(I18n.t("advanced.copy_link_success"))}</div>`;
      })
      .catch((err) => UI.showError(statusEl, err.message));
  }

  // ── Entry point ────────────────────────────────────────────────────

  function render(params = {}) {
    const container = document.getElementById("view-rescue");
    if (!container) return;
    I18n.applyDocument(container);
    const parsed = RescueExplorer.parseRescueSettings(params);
    selectedYear = parsed.year;
    settings = { baseline: parsed.baseline, package: parsed.package, technology: parsed.technology, zeroGrowth: parsed.zeroGrowth };
    writeControls();

    ["rescue-baseline", "rescue-package", "rescue-technology", "rescue-zero-growth"].forEach((id) => {
      document.getElementById(id).onchange = () => {
        readControls();
        writeControls();
        syncUrl();
        runSweep();
      };
    });
    const slider = document.getElementById("rescue-year");
    slider.min = String(RescueExplorer.RESCUE_FIRST_YEAR);
    slider.max = String(RescueExplorer.RESCUE_LAST_YEAR);
    slider.oninput = () => {
      document.getElementById("rescue-year-value").textContent = slider.value;
      selectYear(Number(slider.value));
    };
    document.getElementById("rescue-copy-link").onclick = copyLink;
    runSweep();
  }

  return { render };
})();
