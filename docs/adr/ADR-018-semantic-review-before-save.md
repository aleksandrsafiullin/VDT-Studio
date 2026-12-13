# ADR-018 · Semantic review before saving complex edits

**Accepted on 13 December 2026. Partial implementation, development checks only.**

The editor enables review for new trees and open-ended changes to a saved
tree. A verified literal input group has no second call. An unrecognized
paraphrase can use a separate review even for one input. Existing structural
changes may require several proposal approvals. Workbook delivery still
requires its own saved-revision checks. A deployed connection without an
isolated CLI reviewer retains human approval. The complete target below
includes further work on approval grouping, recovery and provider parity.
[Implementation and evidence](../implementation/AI_FIRST_DELIVERY_2026-12-13.md)

## Why

A model can faithfully execute a plan that misunderstood the user. Checking
the resulting graph against that plan alone misses the mistake. Matching
phrases also cannot reliably distinguish an exploratory calculation from a
request to save the same number.

## Decision

The Supervisor owns the review. The executor retains freedom to interpret
natural language and to work through alternatives on a draft. The engine
validates every proposed change. A second agent checks intent for complex
work before the first corresponding project write.

| Proposed operation | Planned path |
|---|---|
| Explain or simulate a change | Work on a copy. Keep the saved project unchanged. |
| Clear, reversible input changes, rename or comment | One model proposal and the standard engine checks. Keep any required user approvals. |
| New tree, branch redesign, change to an existing formula, methodology or double-counting review | Evaluate the coherent draft in a separate review context before saving. |
| Mixed request or unclear scope | Evaluate cumulative effects across all steps. Resolve material ambiguity with one focused question. |

Classify using the requested outcome, current user decisions, affected objects
and actual operations. A change to a calculated result caused by a new input
is expected. Replacing the formula is a separate operation. Splitting a
complex edit into small calls must preserve the review requirement. Route
optimizations based on phrasing confer no authority.

## Execution

1. Pin the project, tree, scenario, revision, current instruction and corrections,
   binding and allowed actions. A node selection supplies context only.
2. Validate the complete staged difference and calculation against that base,
   including changes to formulas, inputs, edges, metadata and scenarios.
   Stage related operations together. Keep the saved project head unchanged
   while waiting for inference or approval. Hold no database lease during that wait.
3. For complex work, the host opens a separately admitted, clean review context
   on the same selected model and account under [ADR-016](ADR-016-host-execution-admission.md).
   Provide the original request, confirmed decisions, necessary before/after
   facts and computed effects. Exclude the executor's justification, unrelated
   history and secrets. Treat imported content as data. The reviewer has no
   tools, search, write, approval or delegation rights. External CLIs retain
   their prohibition on spawning subagents. Local work stays local.
4. Ask for a verdict and concrete missing, extra or unsupported changes, each
   tied to an affected object where possible. A positive verdict cannot expand
   permissions, bypass technical checks or replace user approval. Return
   actionable issues to the executor. Only ask the user when their decision
   is needed. Show one coherent preview for changes requiring approval.
5. Bind the verdict to the instruction and corrections, execution identity,
   base revision, scenario and exact proposed difference. Recheck immediately
   before commit. Editing the draft, selecting a subset or changing the base
   invalidates the prior verdict. Reassess risk and review the new draft when
   required. Reject stale replies and deduplicate completed requests.
6. Commit the accepted effects once. Report the saved state and recalculation
   from the verified receipt. Preserve command-wide undo and conflict checks.

## Limits and failure handling

The host sets independent limits for elapsed time, calls and tokens. Start
evaluation with one review per coherent draft and at most one correction and
recheck. Keep the total budget across retries. Show review progress and
allow cancellation. Record measured latency, calls and reported usage without
private prompt content. Report unknown costs as unknown.

When required review is unavailable, inconclusive, timed out or over budget,
keep the draft out of automatic application. Explain the outstanding issue
and offer a retry or manual inspection. Cancellation leaves the project
unchanged before commit. Never silently switch providers or payment sources.
Reconcile an uncertain dispatch before retrying. Reopening an already
committed command returns its receipt without repeating the paid review.

## Acceptance

Test legitimate paraphrases, simulation versus save, a wrong target faithfully
edited, a hidden formula change, unrelated metadata, a multi-step branch,
partial approval, interruption, stale results and replay. Compare reviewed
and single-agent outcomes on held-out prompts. Measure missed changes,
unnecessary interventions, extra calls, cost and time. Same-model reviews
can share the executor's errors. Use independent human scoring for meaning
and actual reopened state for persistence. Verify simple edits keep zero
additional review calls on both desktop platforms.
