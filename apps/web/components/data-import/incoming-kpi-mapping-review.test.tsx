import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DataDiscoveryRunSnapshot, IncomingKpiOptions } from "@vdt-studio/data-harness";
import { IncomingKpiMappingReview } from "./incoming-kpi-mapping-review";

function snapshotFixture(): DataDiscoveryRunSnapshot {
  const options: IncomingKpiOptions = { tableId: "events", categoryColumns: ["Group", "Reason"], duration: { mode: "column", column: "Minutes", unit: "minutes" }, normalization: { mode: "period_total" } };
  return {
    runId: "run_file", datasetId: "dataset_file", projectId: "vdt_file", status: "waiting_review", phase: "user_review", events: [],
    file: { fileName: "downtime.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", sizeBytes: 1234, contentHash: "sha256:original", storageRef: "project-source", uploadedAt: "2026-10-16T00:00:00Z" },
    tables: [{ tableId: "events", name: "Downtime events", rowCount: 12, columnCount: 13, columns: ["Group", "Reason", "Minutes", ...Array.from({ length: 10 }, (_item, i) => `Column ${i}`)], truncated: false }],
    warnings: [], observations: [], auditLog: [], cacheKeys: [], validationResults: [],
    createdAt: "2026-10-16T00:00:00Z", updatedAt: "2026-10-16T00:00:00Z",
    incomingKpi: {
      targetNodeId: "downtime", options,
      questions: [{ id: "confirm", field: "confirmed", message: "Confirm the calculation before staging.", required: true }, { id: "provider_0", field: "clarificationAnswers.provider_0", message: "Does the extract cover all equipment?", required: true }],
      hierarchy: Array.from({ length: 12 }, (_item, i) => ({ nodeId: `category_${i}`, parentNodeId: "downtime", name: `Category ${i}`, depth: i === 11 ? 2 : 1, path: [{ column: "Reason", value: `Category ${i}` }], baselineValue: i + 1, unit: "h", description: `Source: downtime.xlsx; sha256:original; Reason=Category ${i}; 1/12 rows` })),
      coverage: { totalRows: 12, includedRows: 12, excludedRows: 0, categoryCount: 12, complete: true },
      calculation: "sum(Minutes) / 60", blockingReasons: []
    }
  };
}

function render(snapshot = snapshotFixture(), extra: { mappingChanged?: boolean; options?: IncomingKpiOptions } = {}) {
  return renderToStaticMarkup(<IncomingKpiMappingReview snapshot={snapshot} options={extra.options ?? snapshot.incomingKpi!.options} running={false} mappingChanged={extra.mappingChanged ?? false} onOptionsChange={vi.fn()} onCalculate={vi.fn()} />);
}

describe("incoming KPI mapping review", () => {
  it("previews the calendar divisor, source date filter and prefiltered-extract warning before confirmation", () => {
    const snapshot = snapshotFixture(), review = snapshot.incomingKpi!;
    review.options.period = { start: "2026-12-01", end: "2026-12-02" };
    review.options.normalization = { mode: "per_day", basis: "calendar_days" };
    expect(render(snapshot)).toContain("Confirm that the extract already covers this period.");
    review.dateCandidates = ["Date", "Posting date"];
    snapshot.tables[0]!.columns.push(...review.dateCandidates);
    const unresolved = render(snapshot);
    expect(unresolved).toContain("Select the date used to include rows in this period.");
    expect(unresolved).toMatch(/<input[^>]*disabled=""[^>]*data-testid="data-import-confirm-mapping"/);
    review.options.dateColumn = "Date";
    const withDates = render(snapshot);
    expect(withDates).toContain("Only rows whose Date falls within the selected dates");
    expect(withDates).toContain("Use 2 calendar days");
    expect(withDates).toContain("Use entity-days for an average per machine.");
  });

  it("exposes an editable parent classification and explicitly labels unknowns", () => {
    const snapshot = snapshotFixture(), review = snapshot.incomingKpi!;
    review.suggestedClassification = { column: "Reason", entries: [{ value: "ППР", group: "Плановые" }, { value: "Unknown", group: "" }] };
    expect(render(snapshot)).toContain("Review suggested groups");
    review.options.classification = { column: "Reason", entries: [review.suggestedClassification.entries[0]!] };
    const html = render(snapshot);
    expect(html).toContain('aria-label="Type for ППР"');
    expect(html).toContain('aria-label="Type for Unknown"');
    expect(html).toContain('value="Плановые"');
    expect(html).toContain('placeholder="Не классифицировано"');
    expect(html).toContain("Remove groups");
  });

  it("requires a scope decision on mixed accounts and explains negative entries and exclusions", () => {
    const snapshot = snapshotFixture(), review = snapshot.incomingKpi!;
    review.suggestedRowFilter = { column: "Group", value: "Выручка" };
    const undecided = render(snapshot);
    expect(undecided).toContain("Only Group = Выручка");
    expect(undecided).toContain("Include all transactions");
    expect(undecided).toMatch(/<input[^>]*disabled=""[^>]*data-testid="data-import-confirm-mapping"/);
    review.options.rowFilter = review.suggestedRowFilter;
    review.summary = { total: 230, unit: "₸", negativeRows: 1, negativeTotal: -20 };
    review.negativePreview = [{ dataRow: 4, operation: "Возврат", amount: -20 }];
    review.excludedPreview = [{ dataRow: 2, reason: "filter", column: "Group", value: "Расход", operation: "Аренда", amount: "-70" }];
    const html = render(snapshot);
    expect(html).toContain("Total 230 ₸");
    expect(html).toContain("Negative entries included in this total · 1 (-20 ₸)");
    expect(html).toContain("Data row 4 · Возврат · -20 ₸");
    expect(html).toContain("Data row 2 · Group = Расход · Аренда · -70 · Does not match filter");
  });

  it("shows the reviewed row subset and requires a value before confirmation", () => {
    const snapshot = snapshotFixture();
    const review = snapshot.incomingKpi!;
    expect(render(snapshot)).toContain('value="" selected="">All rows');
    review.options.rowFilter = { column: "Group", value: "Unplanned" };
    review.coverage = { ...review.coverage, includedRows: 5, excludedRows: 7 };
    const html = render(snapshot);
    expect(html).toContain('value="Group" selected="">Only where Group equals');
    expect(html).toContain('value="Unplanned"');
    expect(html).toContain("5 of 12 rows included · 7 excluded");
    expect(html).toContain("all matching rows covered");
    expect(html).not.toContain("complete source coverage");
    const incomplete = render(snapshot, { options: { ...review.options, rowFilter: { column: "Group", value: " " } }, mappingChanged: true });
    expect(incomplete).toContain("Enter an exact value");
    expect(incomplete).toMatch(/<input[^>]*disabled=""[^>]*data-testid="data-import-confirm-mapping"/);
  });
  it("offers explicit numeric unit choices for an unresolved Apple mapping", () => {
    const snapshot = snapshotFixture();
    snapshot.incomingKpi!.requiresExplicitDuration = true;
    delete snapshot.incomingKpi!.options.duration;
    const html = render(snapshot);
    expect(html).toContain('value="column:minutes"');
    expect(html).toContain('value="column:target"');
    expect(html).not.toContain('value="column"');
    expect(html).toContain('value="" selected="">Choose the value calculation');
  });

  it("shows the bounded parser failure when the analysis has no mapping", () => {
    const snapshot = snapshotFixture();
    const message = "Workbook could not be parsed: Workbook dimensions exceed the 25000 row / 80 column limit. Upload a smaller table extract.";
    snapshot.status = "failed";
    snapshot.phase = "change_set_validation";
    delete snapshot.incomingKpi;
    snapshot.tables = [];
    snapshot.warnings = [{ id: "dimensions", severity: "error", type: "data_discovery_validation_failed", message }];
    snapshot.validationResults = [{ id: "dimensions", status: "error", message }];
    const html = render(snapshot, { options: {} });
    expect(html).toContain(message);
    expect(html).not.toContain("Analyze the source again.");
    expect(html).not.toContain("data-import-calculate-preview");
  });

  it("renders every legacy warning and validation occurrence even when their stored IDs collide", () => {
    const snapshot = snapshotFixture();
    const first = "Legacy warning about the full reporting period.";
    const second = "Legacy warning about the selected equipment.";
    snapshot.warnings = [first, second, first].map((message) => ({ id: "legacy_collision", severity: "warning", type: "data_discovery_low_confidence", message }));
    snapshot.validationResults = ["Legacy validation one.", "Legacy validation two."].map((message) => ({ id: "legacy_collision", status: "warning", message }));
    const html = render(snapshot);
    const notices = html.slice(html.indexOf('data-testid="data-import-warnings"'));
    expect(notices.split(first)).toHaveLength(3);
    expect(notices.split(second)).toHaveLength(2);
    expect(notices).toContain("Legacy validation one.");
    expect(notices).toContain("Legacy validation two.");
    expect(notices.match(/<li>/g)).toHaveLength(5);
  });

  it("shows every hierarchy category and column, coverage, values and source provenance", () => {
    const html = render();
    expect(html.match(/data-testid="data-import-hierarchy-row"/g)).toHaveLength(12);
    expect(html).toContain("Category 11");
    expect(html).toContain("Column 9");
    expect(html).toContain("12 of 12 rows included");
    expect(html).toContain("complete source coverage");
    expect(html).toContain("sha256:original");
    expect(html).toContain("sum(Minutes) / 60");
  });
  it("shows mandatory questions and unconfirmed results without making the calculate action available", () => {
    const html = render();
    expect(html).toContain("Confirm the calculation before staging.");
    expect(html).toContain("Does the extract cover all equipment?");
    expect(html).toContain("Update the mapping controls above if an answer changes the calculation.");
    expect(html).toContain("Values below are unconfirmed");
    expect(html).toMatch(/disabled=""[^>]*data-testid="data-import-calculate-preview"|data-testid="data-import-calculate-preview"[^>]*disabled=""/);
  });
  it("exposes timestamp, timezone and per-day denominator decisions and marks old preview values stale", () => {
    const snapshot = snapshotFixture();
    const options: IncomingKpiOptions = { ...snapshot.incomingKpi!.options, duration: { mode: "timestamps", startColumn: "Start", endColumn: "End" }, normalization: { mode: "per_day", basis: "entity_days" }, confirmed: true };
    const html = render(snapshot, { options, mappingChanged: true });
    for (const label of ["Timestamp format", "Timezone UTC offset, minutes", "Inclusive period start", "Denominator, including zero-event days", "Entity-days"]) expect(html).toContain(label);
    expect(html).toContain("Mapping changed. Calculate the preview before staging.");
    expect(html).toContain("Values below are unconfirmed");
  });
  it("supports additive non-time numeric values in the KPI's existing unit", () => {
    const snapshot = snapshotFixture();
    const options: IncomingKpiOptions = { ...snapshot.incomingKpi!.options, duration: { mode: "column", column: "Cost", unit: "target" }, normalization: { mode: "period_total" } };
    const html = render(snapshot, { options });
    expect(html).toContain("Numeric value / duration column");
    expect(html).toContain("KPI base unit (no conversion)");
    expect(html).toContain("Total value for the period");
  });
  it("explains authoritative Excel duration encoding and shows mixed-encoding blockers", () => {
    const snapshot = snapshotFixture();
    snapshot.incomingKpi!.calculation = "Excel duration encoding: serialized days across all relevant cells";
    snapshot.incomingKpi!.blockingReasons = ["The selected value column mixes Excel time/duration encodings with ordinary numeric or text cells."];
    const html = render(snapshot);
    expect(html).toContain("Excel stores formatted durations as fractions of a day.");
    expect(html).toContain("mixes Excel time/duration encodings");
  });
});
