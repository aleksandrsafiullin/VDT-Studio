# Greenfield driver-tree checks

The base suite uses five ordinary Russian and English requests. Two businesses
use the same root KPI. One request deliberately lacks a price. The other four
provide the measurements for an actual calculation. The initial Studio draft
contains a single empty root, with no formulas, data, assumptions about
quantities, or prior conversation.

## Reproduce on the QA Mac

Use Node 24 in the repository root and an existing authenticated Claude Code
or Codex CLI development binding. Each live command sends the synthetic
requests to the named provider and consumes its normal usage allowance.
Use a fresh output path on the mounted Corsair SSD. The launcher checks
free space, isolates the database and temporary files, then releases the
CLI and cleans that run's temporary files. If the directory is busy, the
launcher prints the retained path.

```zsh
out=$(mktemp -d /Volumes/Corsair-SSD/VDT-Studio-QA/evidence/greenfield.XXXXXXXX)
zsh scripts/live-greenfield.zsh claude "$out/baseline"
VDT_GREENFIELD_REVIEW=true zsh scripts/live-greenfield.zsh claude "$out/reviewed"
TMPDIR="$out" node --import tsx scripts/evaluate-greenfield.mjs "$out/baseline" > "$out/baseline-grade.json"
TMPDIR="$out" node --import tsx scripts/evaluate-greenfield.mjs "$out/reviewed" > "$out/reviewed-grade.json"
```

Replace `claude` with `codex` for a separate provider series. Append case
IDs after the output directory to run a subset. Grade the folders for one
series together. Keep retries in new folders so every failed attempt remains
visible. The report lists missing cases. The grade command only reads saved
files, computes checks and prints JSON. The tests in
`scripts/evaluate-greenfield.test.ts` use local fixtures.

### Additional cases with shared inputs and exclusions

The optional `extended` set tests two more industries without changing the hashes
of the original five cases. Retail combines two sales channels with different
return reporting and a third party collecting delivery fees. Customer support
requires an average across populations of unequal size. Both contact counts
must affect the numerator and denominator. The test independently recomputes
all eight substitutions in the extended answer key. Run and grade each provider
separately, with the same suite selected for both commands.

```zsh
out=$(mktemp -d /Volumes/Corsair-SSD/VDT-Studio-QA/evidence/greenfield.XXXXXXXX)
VDT_GREENFIELD_SUITE=extended VDT_GREENFIELD_REVIEW=true zsh scripts/live-greenfield.zsh claude "$out/extended"
VDT_GREENFIELD_SUITE=extended TMPDIR="$out" node --import tsx scripts/evaluate-greenfield.mjs "$out/extended" > "$out/grade.json"
```

### Follow-up answers and unfamiliar processes

The `dialogue` suite repeats the original laundry request and adds a sound
archive with separate processing and acceptance records. To cover all eight
industries with one attempt per case, select `studio-ru assembly-en hotel-ru
freight-en` in the base suite, then run `extended` and `dialogue`. The
laundry pause remains visible in `beforeAnswer`. The runner submits a rate
only when there is one relevant question, the original revision is intact
and no result has been reported. It uses the normal messages route once.
Inspect both the question and the reloaded answer. The archive case tests
whether repeated operations create additional accepted items.

```zsh
out=$(mktemp -d /Volumes/Corsair-SSD/VDT-Studio-QA/evidence/greenfield.XXXXXXXX)
VDT_GREENFIELD_SUITE=dialogue VDT_GREENFIELD_REVIEW=true zsh scripts/live-greenfield.zsh claude "$out/dialogue"
VDT_GREENFIELD_SUITE=dialogue TMPDIR="$out" node --import tsx scripts/evaluate-greenfield.mjs "$out/dialogue" > "$out/dialogue-grade.json"
```

The separate `scope` command tests only the isolated reviewer. It creates
two alternative changes to the same synthetic example in memory. Each
reviewer sees the ordinary request and a projection of one proposed change.
Only the evaluator knows the expected verdicts. This command creates no VDT
revision. The route tests cover rejection, correction and persistence.

```zsh
out=$(mktemp -d /Volumes/Corsair-SSD/VDT-Studio-QA/evidence/greenfield.XXXXXXXX)
VDT_GREENFIELD_SUITE=scope zsh scripts/live-greenfield.zsh codex "$out/scope"
cat "$out/scope/review.json"
```

## Evidence and limits

The launcher freezes SHA-256 digests of both versioned files before inference.
Only the generation script reads the public requests. It passes the normal
brief and an empty root through the actual web route, Supervisor, Gateway and
SQLite. It sets automatic outcome selection, disables research and estimates,
and supplies no manual corrections. Only the laundry dialogue includes a
predeclared user reply. Other questions are recorded before cleanup. A saved
revision without a valid final report remains an incomplete run. In this case,
compare the public run's verified state and active revision against the
reopened tree before taking further action. The reopened snapshot comes
from the same VDT load route used by the editor. This covers the development
host and route logic. Browser rendering and packaged apps need separate checks.

The offline evaluator compares the reopened root with the receipt, checks
hierarchy and sources, and applies each proposed value in memory. Probe tuples
hold the original input, a replacement and the expected new root. Each input
value is unique within its case. If a model converts units or uses an
alternative grouping, review its node mapping before drawing a conclusion.
Both machines must be capable of becoming the bottleneck in the packaging
case. The breakfast charge already included in room rates must have no
additional effect. For a reviewed run, check that a recorded pass precedes
the only saved revision and that a question leaves the initial revision intact.

Read the actual saved nodes and messages independently. Check the meaning
of the KPI, period, units per entity, relationship between parent and child,
skill applicability, missing data and reported subtotals. Check that a
clarification addresses the missing decision without inventing a value.
A numeric pass alone cannot establish semantic acceptance. Record uncertainty
and failed cases with the report. These runs do not certify a provider or
cover the separate Excel, Suggested KPI and workspace journeys.
