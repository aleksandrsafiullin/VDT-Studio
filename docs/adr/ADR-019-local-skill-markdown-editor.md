# ADR-019 — Editing local Markdown skills from Context and Settings

Accepted and implemented for the local V1 library on 2026-12-17.
This amends the working-file interaction in
[ADR-010](ADR-010-local-skill-library-and-context-selection.md).
The generated proposal workflow in
[ADR-014](ADR-014-tree-to-skill-review-and-updates.md) remains available.

## Decision

Analysts can inspect the exact method available to a tree and edit its library
file in the application. These can be different documents. A tree stores a
numbered version and content hash. The editable file can be newer, have a
different header, or be missing. Opening an earlier tree must preserve that
distinction.

- Context shows the method, version and source. **Read skill** loads the
  immutable version and verifies its ID, version and content hash. The reader
  shows the instructions with an option to inspect the full Markdown. A
  preliminary Root KPI suggestion is labelled separately.
- **Edit Markdown** opens the current working file. Tabs identify which
  version belongs to the tree and which belongs to the library. After a save,
  the analyst can explicitly choose **Use v… for this tree** in Context. Each
  tree retains its own selection until a separate selection action.
- Settings → Skills lists the active folder and working files. Search matches
  words across title, description, domain, ID and path. A card opens the
  editor. **Open folder** and the external editor action remain available.
  Refresh and automatic scans show path-specific issues above the list.
- **New skill** collects the name, description and Markdown instructions.
  **Import Markdown** reads one chosen UTF-8 `.md` or `.markdown` document into
  a review buffer. A plain Markdown document gets a suggested display name
  from its heading or filename. The analyst supplies the description. A
  document with a YAML header can be reviewed directly. Import creates a
  separate package. The original file remains untouched, and any companion
  resources must be managed separately in the file system.
- **Work with skills** handles generated changes. Manual editing and import
  make no model calls. The Settings **From this VDT** entry still supports
  creating and opening a generated draft in an external editor.

## Local API and storage

The existing library owner resolves the active `<VDT_DATA_DIR>/skills` root.
Immutable records remain under `<VDT_DATA_DIR>/skill-library-v1`. No database
migration or bundled skill change is required.

| Request | Purpose |
| --- | --- |
| `GET /api/skills` | Current cards, working root and scan issues |
| `GET /api/skills?id=…&version=…` | Immutable Markdown for the exact version |
| `POST /api/skills/markdown` with `action=read`, `id` | Validated current working file, library version, runtime hash, working-file hash and location |
| `POST /api/skills/markdown` with `action=create`, `raw` | Publish a reviewed new document to its own package |
| `POST /api/skills/markdown` with `action=edit`, `raw`, `target` | Publish a revision only if the current ID, version, content hash and exact working-file hash match the open document |
| `POST /api/skills` | Existing authoring publication, now including the active `rootPath` in its response |
| `POST /api/skills/selection` | Explicitly select a version for one project and VDT using its expected selection revision |
| `POST /api/skills/files` | Open a library-owned file or folder using the host's existing OS opener |

The Markdown endpoint requires trusted `desktop` or `development_web` mode,
bounded JSON, and the application's own local origin. It accepts no path,
command, application, or external URL from the picker. It resolves the skill
by ID under the existing storage guards. The implicit identity for a portable
file derives from its name. Legacy explicit IDs remain valid. Duplicate IDs,
oversized documents, malformed or unsupported headers, incomplete instructions
and invalid declarative topology are rejected before publication. A skill is
limited to 128 KiB including generated metadata. VDT supports a subset of
YAML. The application displays Markdown as text, so embedded HTML and remote
resources stay inert.

Edits pass through the existing locked file swap and immutable publisher.
External changes remain on disk. A conflict keeps the local draft available
for copying or download. Closing or reloading after editing requires an
explicit discard decision. Unsaved drafts live in the active dialog and do
not survive a process restart. The application has no general filesystem
management or historical rollback interface. File path guards and
single-user assumptions from ADR-010 continue to apply.

See the [implementation and verification record](../implementation/SKILL_LIBRARY_EDITOR_2026-12-17.md)
for test coverage and remaining desktop checks.
