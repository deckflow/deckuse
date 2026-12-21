<div align="center">

# Deckuse

[![Node.js 20.19.0+](https://img.shields.io/badge/Node.js-20.19.0%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![pnpm 10](https://img.shields.io/badge/pnpm-10-F69220?logo=pnpm&logoColor=white)](https://pnpm.io/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![PPTX and DOCX](https://img.shields.io/badge/Formats-PPTX%20%2F%20DOCX-B7472A?logo=microsoftpowerpoint&logoColor=white)](#pptx-capabilities)

[English](https://github.com/deckflow/deckuse/blob/main/README.md) · [简体中文](https://github.com/deckflow/deckuse/blob/main/README.zh-CN.md) · [Français](https://github.com/deckflow/deckuse/blob/main/README.fr.md) · [日本語](https://github.com/deckflow/deckuse/blob/main/README.ja.md) · [한국어](https://github.com/deckflow/deckuse/blob/main/README.ko.md) · [Русский](https://github.com/deckflow/deckuse/blob/main/README.ru.md) · [Español](https://github.com/deckflow/deckuse/blob/main/README.es.md) · [Português](https://github.com/deckflow/deckuse/blob/main/README.pt-BR.md)

</div>

[CLI and JavaScript guide](packages/cli/README.md) · [Agent quick start](#agent-quick-start) · [Task skills](https://github.com/deckflow/deckuse/tree/main/skills) · [npm releases](https://www.npmjs.com/package/deckuse?activeTab=versions) · [Issues](https://github.com/deckflow/deckuse/issues)

Update a slide title, replace text in a Word document or fill a template locally. Keep the original file, validate structured changes and export an editable copy. For a page count alone, use [DeckProbe](https://github.com/deckflow/deckprobe).

Use Node.js 20.19+ and Git in a writable directory. Install `deckuse` for the CLI, JavaScript API, TypeScript declarations and command schema. Package downloads need network access. Structural edits run locally. Check preview dependencies separately with `deckuse render --preflight --json`.

Deckuse is a local-first, schema-driven Office document automation engine for coding agents. It turns document editing into an explicit, reviewable workflow: open a versioned workspace, inspect and target its structure, apply JSON commands, validate the result, and export a new document.

PPTX and DOCX are implemented (**protocol 2.0**). See the [community capabilities](https://github.com/deckflow/deckuse/blob/main/docs/edition.md). XLSX, Keynote, and Numbers adapters deliberately return `FORMAT_NOT_IMPLEMENTED`; they are not supported editing targets yet.

## Why Deckuse

Deckuse lets an agent modify an existing presentation without recreating it from scratch. When you have no source file, `deckuse new` bootstraps a workspace from the bundled blank template. Its workflow is deliberately structural rather than visual:

```text
existing.pptx → init ─┐
                      ├→ list / get → set / add → validate → export
blank template → new ─┘
```

Every successful write automatically commits a Git revision, updates `operations.jsonl`, rebuilds `package.pptx`, and refreshes `.deckuse/index.json`. Use `undo` to revert writes and `history` to inspect the operation log.

It preserves untouched XML and unknown package parts where possible. It is not a full PowerPoint rendering or layout engine and cannot reliably judge whether a slide is visually attractive or whether a layout is visually correct. Use `monitor` for live HTML preview and `render` to screenshot one or more slides to PNG for agent visual review.

## Where it creates value

Deckuse is designed for document changes that need to be precise, repeatable,
and auditable:

- **Recurring content updates** — refresh dates, metrics, names, pricing, and
  disclaimers without rebuilding a presentation.
- **Customer and market variants** — create controlled versions with explicit
  selectors and reviewable operations.
- **Content governance** — query sensitive or outdated content, inspect every
  match, and validate before export.
- **Agent-driven automation** — use structured JSON, revision checks, dry runs,
  atomic batches, and operation logs in larger workflows.

![Example PowerPoint slide from the Deckuse chart verification fixture](https://raw.githubusercontent.com/deckflow/deckuse/main/test/fixtures/visual/native/powerpoint-1.png)

## Agent quick start

Install the canonical package, then read the bundled Skill from the CLI you
will actually run.

```sh
npm install --cache ./.npm-cache deckuse
./node_modules/.bin/deckuse skill-path --json
```

You should get `ok: true` and the path to the installed skill. Use `--version` and `--help` with the same binary. On failure, check the package name and Node version before retrying. For a complete file example, [create and export a presentation](#create-an-editable-pptx-from-the-installed-example).

Read the absolute file in `data.nextAction.path`. For an existing installation,
run the same command with that installed binary. Managed jobs can use the
bootstrap below with `--handoff-json`.

## Install in a managed agent job

From a reviewed checkout, run the [managed bootstrap](https://github.com/deckflow/deckuse/blob/main/scripts/managed-bootstrap.sh)
with `latest` or an exact published version, an unused job directory, and an existing cache
root approved by the host. The script prints the verified local CLI path.

```sh
sh scripts/managed-bootstrap.sh latest ./deckuse-job /path/to/approved-cache
```

The script allocates an empty cache per job and stops with npm's failure code if
lookup or installation fails. If the host cannot provide an approved cache or
install location, stop and report that prerequisite. Use the returned binary for
the example below.

## Create an editable PPTX from the installed example

Run this in a fresh directory with a writable npm cache. The installed binary and example come from the same package version.

```sh
npm install --cache ./.npm-cache deckuse
set -e
deckuse_cli=./node_modules/.bin/deckuse
"$deckuse_cli" agent-context --format pptx --scenario create --json
"$deckuse_cli" new ./example-workspace --blank --json
"$deckuse_cli" apply --workspace ./example-workspace --input ./node_modules/deckuse/skills/deckuse/examples/create-blank-pptx.json --request-id create-1 --expect-revision 1 --json
"$deckuse_cli" validate --workspace ./example-workspace --json
"$deckuse_cli" export ./example.pptx --workspace ./example-workspace --json
```

The example contains CLI apply operations. For first drafts, `data.applyContract` gives units, common enum values and directly usable operations. Request `--include-schema` when you need the protocol contract. Export and structural validation work without a browser. For structural-only installs, use `npm install --omit=optional deckuse`. Install with optional dependencies enabled to add preview support. For optional preview, use `render --preflight --json` to check converter and browser setup.

## Use Deckuse with a coding agent

The [Deckuse skill](https://github.com/deckflow/deckuse/blob/main/skills/deckuse/SKILL.md) guides your agent through editing presentations and Word documents. The CLI performs the document operations.

Run this from the project where you use your agent:

```sh
npx skills add deckflow/deckuse
```

Select your agent and installation scope when prompted. Use project scope for the current project or user scope to make the skill available across projects. For manual installation, copy the full `skills/deckuse/` directory into your agent's skills directory. See the [agent directory reference](https://github.com/vercel-labs/skills/blob/main/docs/agents.md).

If you installed the skill first, run `deckuse --version` to check whether the CLI is available. If it is missing, follow [Installation](#installation). If you already installed the CLI, use the command above when you want your agent to use Deckuse. For a version-pinned setup, locate the Skill bundled with the installed CLI using `deckuse skill-path --json`.

Once both are available, ask your agent for a concrete task, such as “Use Deckuse to update the figures in `report.pptx` and export a revised copy.”

## Installation

Requires Node.js 20.19.0 or later.

```sh
npm install -g deckuse
```

This installs the `deckuse` CLI globally.

For PNG previews, `deckuse render` uses Playwright's matching Chromium Headless
Shell when available and otherwise looks for an installed Chrome, Edge, or
Chromium in standard locations. If none is available, run:

```sh
deckuse render --install-browser
deckuse render --preflight --probe-browser --json
```

## CLI workflow

```sh
# Create a workspace from an existing presentation (revision starts at 1).
deckuse init input.pptx ./workspace --json

# Or use the default 16:9 template with title placeholders. --blank has no title shape.
deckuse new ./workspace --json

# Inventory and read live properties with provenance.
deckuse status --workspace ./workspace --json
deckuse list slides --workspace ./workspace --json
deckuse list shapes --workspace ./workspace --slide 1 --json
deckuse get slide:1/shape:2 --workspace ./workspace --resolve both --json

# Mutate with semantic targets (one write = one revision).
deckuse set text slide:1/shape:2 --workspace ./workspace --value 'Hello' --json
deckuse set slide:1/shape:2 --workspace ./workspace --font.size 42 --fill.color '#0A2930' --json
deckuse add shape --workspace ./workspace --slide 1 --type text --name Title --x 0 --y 0 --width 914400 --height 457200 --json

# Validate, history, undo, export.
deckuse validate --workspace ./workspace --json
deckuse history --workspace ./workspace --json
deckuse undo --workspace ./workspace --steps 1 --json
deckuse export ./out.pptx --workspace ./workspace --json
# Default export rebuilds package.pptx from source/ (use --from-package to copy the snapshot only).

# Live HTML preview; conversion starts when a browser subscribes.
deckuse monitor --workspace ./workspace --port 4173
# Background daemon: start / status (lists all when --workspace omitted) / stop [--all]
deckuse monitor start --workspace ./workspace --port 0
deckuse monitor status --json
deckuse monitor stop --workspace ./workspace

# Screenshot one slide to PNG for visual review.
deckuse render --page 1 --workspace ./workspace --json
```

Global options include `--workspace`, `--json`, `--dry-run`, `--expect-revision`, and `--reason`. Run `deckuse --help` or `deckuse <command> --help` for the full CLI contract.

Workspace layout:

```text
workspace/
  source/           # unpacked OPC package; writes modify this directory
  package.pptx      # live Office snapshot rebuilt from source (not in Git)
  .deckuse/         # manifest, index, operations.jsonl, ignored monitor output
  .git/             # workspace version history
  .gitignore        # ignores package.* and other generated files
```

`apply` accepts a transaction file (`{ "operations": [...] }`), a single JSON mutation, a JSON array, or JSON Lines. One invocation can apply many write commands; multiple commands run as one atomic batch. Use `--input -` (the default) to read from standard input. Legacy ElementRef mutations remain supported. When invoked without a subcommand, the CLI accepts one complete protocol `2.0` JSON command on standard input.

Command results use a JSON envelope (`ok`, `command`, `revision`, `data` / `error`). Exit status `0` means success, `1` means that a command failed, and `2` means CLI usage or parsing failure.

### Selectors

The optional `deckuse find` command uses `TYPESAFE_API_KEY` to call TypeSafe at `api.typesafe.ai`. It sends the query and candidate names, visible text excerpts, and layout context for ranking. Use `search` and `list` for offline inspection.

Prefer `search text` / `search shape` and `list` for Phase 1a inventory. `query` remains available for back-compat and accepts either a selector string or a structured selector in a command. Space-separated terms are combined with AND.

| Syntax                                 | Meaning                                              |
| -------------------------------------- | ---------------------------------------------------- |
| `*` or `all`                           | Match every indexed element.                         |
| `kind=textbox`                         | Match an element kind by case-insensitive substring. |
| `text=Quarter`                         | Match text that contains the literal value.          |
| `text~=pattern`                        | Match text with a Unicode regular expression.        |
| `hasText=true`                         | Match elements that contain text.                    |
| `slide=256`, `id=256:10`, `name=Title` | Filter by slide ID, element ID, or name.             |

Use query results as the source of stable element references. A reference includes a document ID and an element ID or structural path; array positions are not stable identifiers.

## Common agent workflows

These examples use only the current PPTX capabilities. They describe workflows that an agent can compose from Deckuse primitives, rather than claiming that Deckuse independently performs reasoning, copywriting, or visual review.

### 1. Update an outdated year across a presentation

**Request:** “Change every `FY2025` reference to `FY2026`, and do not change anything else.”

Use `query` first to review the affected elements, then perform a literal `replaceText` and validate before exporting.

```sh
deckuse init master.pptx ./year-update --json
deckuse query ./year-update 'text=FY2025' --limit 1000 --json
cat > year-update.json <<'EOF'
{
  "type": "replaceText",
  "find": "FY2025",
  "replace": "FY2026"
}
EOF
deckuse apply ./year-update --input year-update.json --json
deckuse validate ./year-update --json
```

After the write completes, `./year-update/package.pptx` is rebuilt automatically as the latest snapshot.

The review query limits the change to known occurrences; `replaceText` performs the approved bulk mutation while leaving unrelated objects intact. Without a selector, it updates the most specific indexed text nodes rather than ancestor containers that aggregate descendant text.

### 2. Rename a company or product

**Request:** “Replace the old product name with the new product name everywhere.”

This is the same safe review-and-replace pattern. Search the exact old name first, then use `replaceText` with a literal value. For variations such as punctuation or spacing, use a regular-expression replacement only after checking the query output.

```json
{
  "type": "replaceText",
  "find": "Legacy Platform",
  "replace": "Unified Platform"
}
```

For a more constrained change, include a selector in the command, for example `"selector": "slide=256"`, so only one slide is eligible.

### 3. Extract a presentation outline for an agent

**Request:** “List the slide titles and summarize what this deck covers.”

Run `inspect` to retrieve the indexed presentation structure, then query text-bearing objects. The calling agent can group the returned objects by slide ID, identify title-like objects by their names, positions, or text, and generate a summary from the extracted text.

```sh
deckuse init briefing.pptx ./outline --json
deckuse inspect ./outline --depth 2 --json
deckuse query ./outline 'hasText=true' --limit 10000 --json
```

Deckuse supplies the structured source data. The agent, not Deckuse, is responsible for deciding which text is a title and for writing the summary.

### 4. Run pre-delivery content QA

**Request:** “Find old customer names, dates, product names, URLs, and required disclaimer text before this deck is sent.”

Query for each known risk and inspect the returned references. Absence checks work the same way: query for the required text and flag an empty result. An agent can produce a QA report without modifying the presentation, or prepare narrowly targeted `setText` / `replaceText` commands for approved fixes.

```sh
deckuse query ./workspace 'text=Customer A' --limit 1000 --json
deckuse query ./workspace 'text~=https?://' --limit 1000 --json
deckuse query ./workspace 'text=Required disclaimer' --limit 1000 --json
```

This is content and structural QA, not visual QA. Use `render` / `monitor` only as a human or agent review aid; Deckuse does not detect overlap or judge layout quality.

### 5. Change exactly one item on one slide

**Request:** “On slide 7, change the title to `Enterprise Strategy`; change nothing else.”

First query that slide and title text, then take the returned `ref` and send a `setText` command. The `ref` prevents an ambiguous global replacement.

```json
{
  "type": "setText",
  "ref": {
    "documentId": "./workspace",
    "elementId": "256:10"
  },
  "text": "Enterprise Strategy"
}
```

Element IDs are presentation-specific examples. Always use an ID returned by the current workspace rather than copying this value.

### 6. Standardize title typography

**Request:** “Make every approved title 28 pt and use the approved typeface.”

Use a query to identify title objects, have the agent review or filter the returned references, and apply `setProperties` once for each approved reference. `setProperties` targets one reference at a time; it does not accept a selector itself.

```json
{
  "type": "setProperties",
  "ref": {
    "documentId": "./workspace",
    "elementId": "256:8"
  },
  "properties": {
    "fontSize": 28,
    "fontFamily": "Approved Sans",
    "bold": true
  }
}
```

The same command can set `fill`, `stroke` (also `border`, `outline`, or `line`), `textColor`, `italic`, `underline`, `name`, and `hidden`. Unknown property keys fail with `INVALID_COMMAND`.

### 7. Adjust an object’s geometry precisely

**Request:** “Move every approved title slightly lower.”

Query and select the intended title references, inspect their current geometry, and issue one `setTransform` command per object with explicit coordinates. This is a structural geometry operation; do not market it as automatic layout correction without visual validation.

```json
{
  "type": "setTransform",
  "ref": {
    "documentId": "./workspace",
    "elementId": "256:8"
  },
  "transform": {
    "x": 914400,
    "y": 731520,
    "width": 8229600,
    "height": 685800
  }
}
```

Transform coordinates are OOXML EMUs. Preserve `x`, `width`, and `height` from the inspected object when only changing its vertical position.

### 8. Personalize an approved sales deck

**Request:** “Create a version for a prospective customer. Update the customer name and approved account-specific copy, but preserve the design.”

Create a separate workspace for each output from the approved master. Query the placeholders or existing customer text, apply only reviewed replacements, validate, and use the automatically updated `package.pptx`.

```sh
deckuse init approved-master.pptx ./customer-a --json
deckuse query ./customer-a 'text=Customer Name' --json
# Apply reviewed replacements for this customer only.
deckuse apply ./customer-a --input customer-a.jsonl --json
deckuse validate ./customer-a --json
```

Separate workspaces prevent one customer’s edits from leaking into another output. Replace only the objects the approval process allows the agent to modify.

### 9. Produce regional or audience variants from one master

**Request:** “Generate regional and enterprise variants from the approved presentation.”

Initialize a fresh workspace from the same master for every variant. Each variant receives its own command file and output path. Prefer `apply` with a JSON array, JSONL, or `{ "operations": [...] }`: multiple write commands in one invocation run as one atomic batch (if one fails, none persist). The protocol `batch` command form remains supported.

```json
[
  {
    "type": "replaceText",
    "find": "Default Message",
    "replace": "Regional Message"
  },
  {
    "type": "replaceText",
    "find": "Default Offer",
    "replace": "Enterprise Offer"
  }
]
```

```sh
deckuse apply ./regional --input regional.json --json
```

This preserves a single approved source deck while making every variant reproducible from an explicit change set.

### 10. Let a coding agent operate an existing presentation

**Request:** “Inspect this deck, identify the requested edits, make them, and export a revised PPTX.”

Give the agent this loop: initialize a workspace, inspect or query before every targeted change, generate explicit JSON commands, apply them, validate the package, and use the rebuilt `package.pptx` as the export. Store the command file and command results alongside the task when auditability matters.

Deckuse gives the agent stable references, selectors, transactions, validation, and a deterministic export path. The agent provides task interpretation and decides which operations are appropriate.

## PPTX capabilities

- Persistent workspaces, revision-conflict detection, dry runs, atomic batches, and an operation log.
- `inspect`, `list`, `get`, `search`, and back-compat `query` / `getText`; stable references include slide ID, part URI, cNvPr ID, and ancestor path when available.
- `setText` and `replaceText`, including literal or regular-expression replacement in an optional selector scope. Without a selector, `replaceText` prefers leaf text nodes over ancestor containers that aggregate descendant text. Newlines in `setText` become separate paragraphs. CLI `--value` unescapes `\n`/`\t` unless `--text-raw`; use `--blocks` / protocol `blocks` (optional per-block `runs[]` for intra-paragraph styling) for multi-style KPI paragraphs. `addShape` accepts inline `blocks`, `fill`, and `stroke` in one command.
- Geometry accepts **EMU numbers or unit strings** (`px` @ 96 DPI, `pt`, `cm`, `mm`, `in`, `%` of slide). `alignElements` / `deckuse align` distributes or aligns targets into absolute EMU writes. Same-batch forward refs by shape `name` work after `addShape` inside one `apply`.
- `setTransform` for explicit object position, size, rotation, and flip changes.
- `setProperties` for common shape and text properties, including `paragraph.align` (aliases `center`/`left`/…), `paragraph.level`, `bullet`, `fill` transparency, `hyperlink`, `wrap`, `anchor`/`valign`, and `cornerRadius`.
- Add, duplicate, remove, and rebind slides to another layout (`setSlideLayout` / `deckuse set slide-layout`); layout refs accept index, `layout:N`, `slide:N`, display name, or basename. Rebind updates the relationship only (does not edit layout parts). Duplicated slides clone mutable notes and chart parts while layouts and media can be shared safely.
- Add shapes/text boxes (optional `role` writes a `p:ph` placeholder), straight connectors (`line`/`connector`), elbow/curved connectors, arrow presets, groups, pictures (from a file path or base64), tables, basic charts, and embedded video/audio; duplicate or remove elements.
- `role` must be an OOXML placeholder type (`title`, `body`, `subTitle`, `ctrTitle`, …). Common aliases like `subtitle`→`subTitle` are normalized; non-OOXML labels (for example `card`) are rejected so PowerPoint does not prompt to repair.
- Address placeholders with `slide:N/placeholder:<type>` (for example `title`, `body`, `subTitle`, `ctrTitle`). Target `slide:N/shape:X/run:K` to style a single run.
- `replacePicture` replaces a picture’s embedded media in place while retaining its element reference and layer order.
- Table-cell addressing by table ID, row, and column; table row/column insert and delete via `setProperties`; cell `fill`; speaker-note reading and text editing (notes parts are created automatically when writing `slide:N/notes` if missing). Tables support `height: "auto"`, themes `minimal`/`zebra`, and `alignColumns`.
- Create charts (`bar` / `column` / `line` / `pie` / limited `combo` dual-axis) and edit chart title, series-name, cached values, data labels, series colors, and value format codes. Supported embedded workbooks can be synchronized with chart values. Validation reports whether workbook data was synchronized or needs review. Advanced charts (other families, ChartEx) are preserve-only in the community edition. Community `render` may not show custom series colors faithfully — verify chart XML or PowerPoint.
- List and resolve master, layout, and theme parts; community edition rejects writes to those parts (`UNSUPPORTED_CAPABILITY`).
- `monitor` for live HTML preview (`monitor start|status|stop`; use `--port 0` for an ephemeral port) and `render` for single-slide PNG screenshots (`--scale` supported; deck2html + Playwright). `deckuse schema` prints command JSON Schema; `deckuse measure` estimates text box size heuristically.
- Preservation of unknown parts and untouched nodes. ZIP files are recompressed, so fidelity is defined by uncompressed data for untouched entries rather than ZIP byte identity.

[Report a DeckUse conversion issue](https://github.com/deckflow/deckuse/issues/new?template=deck2html.yml). Include your OS, versions and a sanitized example. Omit license keys and private files.

Agent quick reference: [docs/agent-cookbook.md](https://github.com/deckflow/deckuse/blob/main/docs/agent-cookbook.md).

## DOCX capabilities

Word uses the same workspace loop as PPTX (`new` / `init`, `list`, `apply`, `validate`, `export`, `undo`) but not the slide canvas. `deckuse new ./workspace --format docx` starts from a blank document. `init report.docx` unpacks an existing file. Snapshot file is `package.docx`.

- Addresses: `body/p:3` (1-based; tables are not paragraphs), `body/p:3/run:0` (0-based run), `para:<w14:paraId>`, `bookmark:<name>`, `body/table:1/row:2/cell:1/p:1`. `style:Heading1` is readable; applying a style uses `paragraph.style` and does not edit `styles.xml`.
- `setText`, `replaceText` (matches across runs inside one paragraph, including text split by `w:proofErr`), `setProperties` (`fontSize`, `bold`, `italic`, `underline`, `textColor`, `fontFamily`, `paragraph.align`, `paragraph.style`).
- `addParagraph` (`name` writes a bookmark for same-batch `bookmark:` refs), `addTable`, `insertBreak` (`page`). CLI: `deckuse add paragraph|table|break`.
- Slide commands (`addShape`, `xfrmSet`, `alignElements`, …) return `UNSUPPORTED_CAPABILITY`.
- Native comment threads and tracked-change proposals support review with atomic accept/reject. Ordinary edits preserve protected content such as fields, content controls, and equations.
- Community edition does not write style definitions, numbering definitions, theme, or settings parts.
- `render` supports PPTX and DOCX through deck2html → HTML → Playwright screenshots. DOCX page numbers follow HTML pagination and may differ from Word.

## PPTX `setProperties` example

```json
{
  "type": "setProperties",
  "ref": { "documentId": "./workspace", "elementId": "256:8" },
  "properties": {
    "stroke": { "color": "0000FF", "width": 1.5 },
    "fill": "none",
    "textColor": "111111",
    "fontSize": 18,
    "fontFamily": "Approved Sans",
    "bold": true
  }
}
```

`stroke` and `fill` accept a hexadecimal color string. Use `none`, `false`, or `null` for no stroke or fill. `stroke.width` is in points and defaults to `1`.

The complete command schema is at `schema/command.schema.json`. Use `deckuse/schema/command.json` to resolve it in an installed project.

## JavaScript API

Run `npm install deckuse` in the project. Save the following example as `create.mjs` and run `node create.mjs` in a writable directory with no existing `js-slides` workspace.

```js
import { createPresentation } from 'deckuse';

const result = await createPresentation('./js-slides');
if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
```

Check the workspace with `npx deckuse validate --workspace ./js-slides --expect-slides 1 --json`. Look for `ok: true` and `data.valid: true`. The [package guide](packages/cli/README.md#javascript-api) covers the shared CLI and API package.

## Limitations

- Deckuse does not implement the full PowerPoint DrawingML surface, animation editing, SmartArt editing, OLE editing, or macro editing.
- It is not a full PowerPoint rendering or layout engine. `monitor` and `render` provide HTML/PNG review aids only; browser-measured warnings describe the HTML preview and can differ from native Office layout.
- Embedded chart workbook synchronization is limited to supported workbook and chart structures. Check validation diagnostics before treating cached chart data and workbook cells as consistent.
- Embedded video/audio use a generated poster frame; playback timing and advanced media options are not edited.
- Duplicated slides clone notes and chart parts and reuse layouts, themes, and media. Complex custom XML extensions are retained but not edited semantically.
- Text replacement can preserve formatting across runs. Unsupported protected ranges are rejected. Use rich-text blocks when explicitly setting multiple styles.

## Publishing deckuse

The CLI, JavaScript API, schema and skills ship in one public npm package. Run `pnpm release` for a local check. It does not publish. Set the npm trusted publisher for `deckuse` to `deckflow/deckuse` and `npm-publish.yml`, leaving the environment blank. After checking the version and changelog, push the matching `vX.Y.Z` tag at the reviewed commit. The [release workflow](.github/workflows/npm-publish.yml) verifies the archive and publishes it with OIDC. Ordinary commits only run checks.

## Development checks

Run `pnpm build` followed by `pnpm pack:cli` to create the npm archive. The packer copies the [CLI guide](packages/cli/README.md) to `README.md` in a temporary package directory. Run `pnpm test:agent-package` to check the installed archive. Both paths leave the repository README and Git index unchanged.

```sh
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Integration write smoke (curated fixtures, default `--batch`, semantic gate):

```sh
pnpm build
pnpm test:integration-writes:smoke
```

Large corpus scans (optional / nightly):

```sh
pnpm test:integration-writes:corpus -- /path/to/pptx-docx-dir
pnpm test:openability -- ./path/to/package.pptx   # LibreOffice; or --osascript on macOS
```

### Agent reliability and batch rendering

See [agent reliability](https://github.com/deckflow/deckuse/blob/main/docs/agent-reliability.md) for JSON error handling,
transaction recovery, nonempty-directory protection, and snapshot-consistent
`render --pages 1,3-5` / `render --all` workflows. Use `schema --list --json`
to discover batchable commands, including `addSlide`.
