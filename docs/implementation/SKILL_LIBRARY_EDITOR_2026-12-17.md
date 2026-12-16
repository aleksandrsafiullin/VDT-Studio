# Local skill editor and Context verification

Implemented in `codex/vdt-skills` on 2026-12-17 for the library and access
parts of the [Skills task](VDT_SKILLS_TASK_2026-12-17.md). The interaction,
API paths and versioning decisions are recorded in
[ADR-019](../adr/ADR-019-local-skill-markdown-editor.md).

## Verification with an isolated data root

On Node 24.15.0 the following command passed 147 tests across eight suites. Every
library fixture used a temporary SSD directory. The supplied mining method
was edited only inside the test library.

```sh
node node_modules/vitest/vitest.mjs run \
  apps/web/app/api/skills/markdown/route.test.ts \
  apps/web/app/api/skills/route.test.ts \
  apps/web/components/vdt/skill-markdown-dialog.test.tsx \
  apps/web/components/vdt/skill-workflow-dialog.test.tsx \
  apps/web/components/vdt/setup-rail.test.tsx \
  packages/vdt-agent/src/managed-skills.test.ts \
  packages/vdt-storage/src/skill-files.test.ts \
  packages/vdt-storage/src/skill-library.test.ts
```

| Check | Evidence |
| --- | --- |
| Import, edit and reopen | A Russian excavation file retained its original content after import. The managed working file and the immutable v2 record both contained the reviewed maintenance rule. |
| Independent tree selections | Two stored VDTs selected v1. Saving v2 left both on v1. Explicitly selecting v2 on the first left the other tree's exact original Markdown readable. |
| Supplied method | Reading and revising `mining/excavation/SKILL.md` preserved its identity and earlier version. |
| External editors | A changed file produced another library version. Stale version, content or file hashes failed without overwriting the external edit. Invalid, moved, duplicate and removed files retained their protected versions. |
| Input and path validation | Cases covered invalid UTF-8, NUL, invalid identifiers, duplicate fields, missing or unclosed metadata, oversize input, short instructions, links and path injection. |
| Request boundary | In-process requests exercised `http://localhost:3456/api/skills/markdown`, including a direct `127.0.0.1:3456` Host reconstructed by Next. Both trusted local modes worked. Hosted mode, cross-site requests and missing Origin were rejected. |
| Component rendering | Static React rendering covered the picker, raw Markdown, inert HTML, search, stale versions, suggestions and selection recovery. |

## Mounted interaction check

A separate run mounted the production `SkillsPanel` and
`SkillContextControl` components with React DOM in JSDOM. The window fixture
used `http://localhost:3456/projects/mine?vdt=first`. A test VDT store supplied
the current project. Fetch calls reached the real route handlers in process
and used the local SQLite database, version repository and working files.

The run created a skill, corrected short instructions, imported a plain
Russian Markdown file and found it with a case-insensitive search using
`объем` for `объём`. It exercised Keep editing and Discard and close, read
instructions and full Markdown, saved a revision, re-read v1, then selected
v2 explicitly. A disk edit triggered a conflict. The dialog preserved local
text, offered draft download and required discard confirmation to load v3.
Corrupting the file left v2 readable and surfaced the file issue in Settings.
The folder and file actions reached the OS opener with the expected absolute
paths.
The 11-checkpoint receipt is retained locally at
`output/skill-library-proof.lpEdei/mounted-library.json`.

## Remaining checks

The mounted test supplied dialog open and close methods and replaced the OS
opener with a spy. No browser server, physical file chooser, installed desktop
application or external editor was launched. Layout, native focus behavior,
browser downloads, file associations and installed macOS and Windows
behavior still require checking in those environments. Manual editing and
import do not depend on a provider. This verification makes no claim about
live model selection, adherence to formulas or generated revisions.
