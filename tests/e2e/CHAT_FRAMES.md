# Time from a chat action to a visible saved edit

This local benchmark measures the browser and revision store with a controlled response. It contributes to [pre-release steps 2.1 and 2.2](../../docs/implementation/AI_FIRST_PRE_RELEASE_2026-12-13.md). A passing series covers this fixture only. Installed applications, provider latency, tool decisions and recovery remain separate gates.

## Run

Use a workspace with Node 24, installed workspace dependencies and Chrome. Choose an unused output filename. Put temporary files, the isolated browser profile and output on the test volume. The example runs a single browser without a Next build or a running application server.

```sh
export VDT_FRAME_OUTPUT="$QA_REPORT/enter.json"
node --import tsx tests/e2e/chat-frame-benchmark.mjs
node --import tsx --test --test-concurrency=1 tests/e2e/chat-frame-fixture.test.mjs
```

- Each default run alternates 100 and 500 nodes for 30 attempts per size. Set `VDT_FRAME_SAMPLES=1` for a quick check.
- Use `VDT_FRAME_TRIGGER=click` for a separate click series. The default is `enter`. Use `VDT_FRAME_STYLE=natural` to change the synthetic request from an explicit assignment to a sentence. Both cases have a fixed answer. This does not test understanding.
- Set `VDT_SCALE_LOAD=1` in a separate run for the serializer workload from [quick-edit-scale](../../scripts/quick-edit-scale.test.ts). A worker hashes twelve serializations of a 500-node fixture every 10 ms. Avoid concurrent builds and live-provider tests unless deliberately measuring contention.
- The default browser channel is `chrome`. Set `VDT_FRAME_BROWSER=chromium` to use a preinstalled Playwright Chromium. Use the same browser and viewport when comparing series.
- `VDT_FRAME_INSPECT=1` writes a screenshot alongside the report on a failed attempt. Only use it for synthetic data. The JSON report contains measurements, coarse error codes and run configuration. It contains no chat text, credentials, project data, revision IDs or browser traces. No measurements are uploaded.

## What the benchmark exercises

The runner bundles the real chat, store and React Flow canvas in production React mode. Each tree has its own temporary SQLite database. The browser starts with 203 synthetic transcript messages and a four-way additive tree. The saved layout places the root in view. A new measurement starts after the project is open, the expected baseline and all nodes are present, and the prompt has been filled.

A private loopback server accepts the application's binding and start requests. It verifies the expected input, scope, revision and full draft before proceeding. A simulated event stream waits 130 ms, then the server edits one deep input by one unit. It validates the calculated baseline, commits through the SQLite revision API, reads back the saved revision and verifies the whole project and the new total. A notification causes the client to fetch the full snapshot. The runner rejects a duplicate start. The final assistant line is fixed and accompanies the saved result. The controlled response bypasses model calls, Supervisor work, conversation retrieval and production snapshot sanitization.

## Reading the report

Times are milliseconds. Each sample has one numeric index. The browser uses the trusted keydown or click event timestamp as zero. Its User Timing entries identify admission, the start POST and adoption of the saved project. Resource Timing measures receipt of the final snapshot. Node intervals for validation, SQLite commit plus readback and JSON serialization are durations only. No wall-clock offset is applied across processes.

- `feedbackMs` requires a visible status and an enabled visible Stop button. `savedFrameMs` requires the next committed generation, the exact input change, the recalculated baseline and delta in the saved card, and the same new baseline on the visible canvas root.
- Each check tests CSS visibility, a positive rectangle within the viewport, and an unobscured center point. Two consecutive animation frames must pass. The earlier sample is recorded with the suffix `Before`. The later sample is the reported conservative observation after a paint opportunity. Neither timestamp establishes physical display latency.
- `renderMs` is the interval from accepting the committed update in the store to the visible result. `afterTransferMs` also includes response processing and adoption. `commentMs` measures the visible fixture line when available. There is no model usage, proposal, human wait, or independent review timing in this fixture.
- Nearest-rank percentiles use the observed values shown for each interval. The deadline counts use all attempts, including failures, missing observations and timeouts. The fixture target requires at least 30 attempts per size, every edit correct, and at least 95% within 150 ms for feedback and 10 seconds for a correct visible saved edit. The runner returns a failure code for a failed attempt. Inspect `meetsFixtureTargets` separately for the timing targets.
- Memory fields sample end-of-attempt renderer JS heap and Node process RSS, in bytes. Browser process counts include the main browser. Peak and whole-system memory are outside the measurement.
- The separate `stopChecks` entries hold admission open, click Stop and time the return of the enabled Send button. Set `VDT_FRAME_STOP_SAMPLES=20` to repeat this check 20 times per size. The server checks that the client aborted admission, submitted no run and left the stored tree intact. The browser verifies that the draft remains available. This probe covers the period before a run ID exists. `abortedAtCheck` records whether Node had observed the socket close when the browser reported the restored button. `aborted` allows up to two additional seconds for that notification, outside the browser timer.

## Canvas regression check

React Flow forwards `onNodeClick` to each memoized node wrapper. A fresh callback on each canvas render invalidates every wrapper while the graph stays unchanged. The canvas now keeps this callback stable until `selectNode` changes.

For a local diagnostic, compare otherwise identical builds with the old inline callback and the stable callback. Count entries into `VdtNodeCard` in a temporary test bundle from arming the probe to collecting the result. Use the same browser and data. The December 13 diagnostic ran four edits per size per variant. The 500-node tree dropped from 3,000 to 1,000 card renders per edit and the 100-node tree from 600 to 200. The small diagnostic isolates unnecessary work. Use separate runs of at least 30 edits per size for latency conclusions.
