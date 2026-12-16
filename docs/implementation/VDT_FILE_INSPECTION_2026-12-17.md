# Retained file inspection and KPI trace

**Implemented in the Files worktree on 17 December 2026.** This covers the file library and inspection surfaces in [section 3 of the Files task](VDT_FILES_TASK_2026-12-17.md). [Data ingestion](../DATA_INGESTION.md) describes the wider import workflow.

## User path

1. Open a project's **Files** tab. Upload a source before creating a tree or attach an existing project source to another tree. Each source keeps its original bytes and SHA-256 digest.
2. **New tree from file** creates the specified root and attaches the source for the next chat instruction. The existing tree's **Files** dialog offers **Ask about file** and **Use for KPIs**. Attachment alone never runs an agent or applies a mapping.
3. **Open file** displays the original structured tables and the related trees. Choose a tree to compare the current saved revision's values with a fresh replay. **Save tree & review** explicitly saves the open tree when recent edits need to be included.
4. Open a row count in **KPI summary** or **View source rows** in Node Inspector. Inspect included records, excluded records and reasons, or all rows on the sheet. **Show KPI** returns to the corresponding saved tree and node. Switching from another open editor uses the normal save-and-open workflow.
5. **Activity** lists the upload, recent file reviews, recorded agent operations and the selected revision's current calculations. The original download is separate from **Download verification copy**, available for linked XLSX sources with a replayable direct KPI.

## Ownership and scope

The local-only `GET /api/data/files/[datasetId]/inspect` route checks the owning project, source hash and retained bytes. A supplied `vdtId` must belong to the project and have a current or former association. Subsequent row requests pin the active saved `revisionId`. A changed head or source fails the request. There is no arbitrary historical graph selection. The summary intentionally excludes preview values and unsaved edits. Unverifiable inputs show an issue. Row tracing requires one unambiguous table.

The related `history` route requires the saved revision and source hash. It projects up to 25 retained import reviews and 100 completed file-tool events from the selected project and tree. These operations can predate that revision. Successful tool records include source identity, operation names, selected columns and counts where available. Additional event metadata excludes source rows, filter literals, prompts, explanations and model responses. Saved calculation details come from retained mappings. A preview is labelled separately from application to the draft and persistence of a revision. Historical runs without file activity metadata cannot be reconstructed from free-text messages.

For an existing branch, Activity shows the comparison, a pending decision or cancellation, and a separate user action when accepted. The action distinguishes replacement, retention at zero and filling matched values. It includes the original saved revision number, ID and time even after later saves. Each retained review uses one indexed lookup for its exact project, tree and server-issued `file-branch:` key. The committed parent revision and `file_branch_result.v1` identity must match the review, dataset, content hash and target. Older commits lacking that object require a matching saved checkpoint, operation summary and mapped source. Manual saves cannot use these reserved keys. No revision-chain scan is needed.

## Local evidence

The first focused Vitest run on 17 December passed 12 tests across three suites. After the Activity update, all 10 file-route tests passed, including pending, accepted, cancelled, superseded and reopened decisions. Tests also covered the earlier checkpoint format, inconsistent source hashes and cross-project lookup rejection.

- [File routes](../../apps/web/app/api/data/files/inspection.test.ts) exercise real multipart uploads, local SQLite, retained source reads after cache reset, actual import calculation and saved revisions. Two trees reuse one six-event source with different periods. Downtime is 2.5 or 3.25 hours per day. ППР resolves to E1 and E4 on rows 2 and 5 for the two-day period. The Excel fixture checks two sheets, four included revenue entries totaling 230 ₸, exclusion of rent and other income, a separate verification download and unchanged original bytes. Additional checks cover pagination, source and tree mismatches, detached and archived sources and activity isolation.
- [Inspection components](../../apps/web/components/vdt/file-inspection-view.test.tsx) exercise rendered summary, rows and activity, escaped source cells, linked formula inputs, navigation guards and attachment intent. These tests use server rendering and controlled workspace state.
- [Agent event projection](../../packages/vdt-agent-runtime/src/file-operation-metadata.test.ts) exercises completed aggregate and branch operations, withheld row content and identity rejection.
- [Manual revision parsing](../../apps/web/app/api/vdt/storage-write-adapter.test.ts) passed the two focused checks for ordinary manual requests and rejection of reserved branch keys.

This evidence covers the local routes and component logic. Browser interaction, desktop packaging, a live provider and recalculation by an external spreadsheet application require their own evidence.
