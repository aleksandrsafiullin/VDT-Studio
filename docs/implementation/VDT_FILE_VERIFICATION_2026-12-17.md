# Source verification in an Excel copy

Implementation evidence for [file workflows, §3.5](VDT_FILES_TASK_2026-12-17.md), 17 December 2026.

## User contract

Open the attached file in the saved tree and download its verification copy. The original remains in project storage with its original bytes and SHA-256. A separate `.xlsx` copy contains the original tabs and one additional **Сверка VDT** tab. A name collision creates **Сверка VDT 2** or the next free name. The heading identifies the source hash, tree and saved revision. In each KPI row:

| Columns | Meaning |
| --- | --- |
| A–C | KPI, unit, source sheet, coverage and first physical row numbers |
| D | Editable Excel calculation linked to source cells or other verified KPI rows |
| E | Saved baseline held constant for comparison |
| F | D minus E, with absolute differences below 1e-12 displayed as zero |
| G–H | Calculation, scope, conversions and stable KPI ID |

Change a value on an original tab in this copy. Recalculation updates D and F. Edits to the copy stay outside the project. Use the file page to inspect every included and excluded record from the saved version.

## Reproducibility

`GET /api/data/files/[datasetId]/verification` requires a local request with `projectId`, `vdtId`, `revisionId` and the source `hash`. The handler reads the active saved revision, checks attachment and file integrity, then rechecks the attachment and revision before returning an uncached download. No client-supplied graph, formula, row list or source bytes are accepted.

The source page and download share `parseProofTables` and `buildFileProof`. They replay typed incoming mappings against the complete retained table and apply the recorded conversion and denominator. Agent query results require a matching source hash, query digest, group, metric and row counts. Dependent calculations use the saved VDT expressions with replayed measurements substituted. Other independent inputs stay at their saved values. Retained inactive branches contribute zero. A missing or incompatible recipe cannot produce a verified number.

Before a nested import can produce a change preview, the compiler compares the selected rows against active sibling inputs in the same additive calculation. The comparison follows formula references within this tree, matching the file hash, table and measured column or timestamp pair. Rows already counted by a sibling require a corrected selection. Separate measures or calculations can reuse the same source. A revised branch invalidates the previous aggregate recipes above it. When replaying an older revision that still contains these recipes, the page and workbook follow the current child formulas and keep evidence for unaffected siblings.

Excel calculations on contiguous numeric measurements use case-sensitive scope and classification tests against source text. ISO days are compared as local calendar days. Serial-date filtering uses the workbook calendar. Where the exact row set is known but the filter cannot be reproduced by a compatible range expression, the sheet labels the selection as fixed at import and uses addresses of the individually selected cells. This includes gapped data, localized text numbers and timestamp intervals. Large selections are divided into visible helper formulas. Timestamp text must keep its original layout and time zone. The sheet is intended to check the imported rows, with no automatic expansion to newly inserted rows or categories.

The bounded parser subprocess handles ZIP inflation and recomposition. The existing worksheet XML, formulas, tables, drawings and unrelated package parts are copied unchanged. The worker extends the workbook, relationships, content types and compatible style collections. A pre-existing manual calculation policy is changed to automatic in the copy. User labels are inline strings. Source names and criteria are escaped, and saved tree formulas use the core expression translator. Input/expanded/output byte limits, concurrency, cancellation and deadlines apply.

## Evidence

The scoped Vitest run passed all 20 cases in these suites on Node 24:

- `apps/web/app/api/data/files/[datasetId]/verification/route.test.ts`
- `packages/data-harness/src/verification-archive.test.ts`
- `packages/data-harness/src/parser-isolation.test.ts`

These cover the persisted tree and GET round trip, origin and version checks, stale mappings, duplicate sheet names, original formula preservation, offset ranges, blank rows, confirmed classification, period filtering, returns, changed saved values, materialized agent inputs, zero-retained inputs, inert labels, checksum failure and unsupported archives.

Three additional cases in `apps/web/app/api/data/file-partition.test.ts` cover the nested import guard and replay. Importing the entire five-hour journal under an unplanned downtime branch would count the three planned hours twice. Both initial and replacement previews reject this selection. The corrected two-hour subset preserves the five-hour total after replacement or retention at zero. A deeper revision that removes 30 minutes from one cause recomputes the enclosing subtotal at 1.5 hours and the total at 4.5 hours, including when replaying a stale saved parent recipe.

The retained-journal case in `packages/data-harness/src/incoming-kpi-breakdown.test.ts` checks two production lines in one sum. Assigning line A's rows to both KPIs blocks the second import even after confirmation. Selecting line B's rows and confirming again preserves line A's three hours and adds two hours for line B. Both mappings point to the same saved file.

The two original audit fixtures were separately run through discovery, change-set application, saved revision reload and the GET route. The downloaded workbooks were reopened with SheetJS. Nine independent LibreOffice Calc runs on disposable copies removed cached formula values before recalculation. The saved column E remained unchanged in every case.

| Input and counterfactual | Calculated D | Saved E | Difference F |
| --- | ---: | ---: | ---: |
| Two days, working hours per day | 21.5 | 21.5 | 0 |
| First downtime event from 90 to 150 min | 21 | 21.5 | −0.5 |
| First event moved beyond 2 December | 22.25 | 21.5 | 0.75 |
| 1 December only | 20.75 | 20.75 | 0 |
| 1 December only, first event 150 min | 19.75 | 20.75 | −1 |
| 1 December only, first event moved beyond the period | 22.25 | 20.75 | 1.5 |
| Revenue, four of six transactions | 230 | 230 | 0 |
| First sale from 120 to 150 | 260 | 230 | 30 |
| First sale reclassified as expense | 110 | 230 | −120 |

Local run evidence is retained under `output/verification-20261217.yFvTgDWv/` as three verification copies, API traces and `recalculation.json`. The recalculation engine was LibreOffice Calc. Native Microsoft Excel and installed desktop builds remain unqualified by this test.

## Limits

The verification copy supports standard unprotected `.xlsx` reports with complete readable tables. The exporter rejects unsupported layouts, signed or macro-enabled workbooks, external workbook links, ambiguous addresses, unverified legacy transformations, unsupported back-calculations and oversized calculations. A distinct count is capped at 2,500 rows. Missing saved values stay blank. A comparison requiring missing inputs produces no valid numeric difference. Source viewing and original download are independent of Excel verification support.
