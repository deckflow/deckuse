# DeckUse CLI and JavaScript API

Create or edit a PowerPoint presentation or Word document on your machine. Work in a versioned directory, validate the changes and export an editable PPTX or DOCX copy.

[Repository guide](https://github.com/deckflow/deckuse#readme) · [Agent skills](https://github.com/deckflow/deckuse/tree/main/skills) · [Issues](https://github.com/deckflow/deckuse/issues)

## Install

Use Node.js 20.19 or later, Git and a writable directory. Install `deckuse` for the CLI or [use the same package in JavaScript](#javascript-api).

```sh
npm install -g deckuse
deckuse --version
deckuse --help
deckuse skill-path --json
```

Package installation requires network access. The structural edits below run locally without a browser or API key. Use fresh workspace and output paths. For an existing file, replace the `new` step with `deckuse init input.pptx ./slides --json` or `deckuse init input.docx ./word --json`. Inspect its current revision and adjust the expected counts before continuing.

## Create and verify a presentation

Run these commands in order. The blank template has one slide. The second command appends a slide named `Results`.

```sh
deckuse new ./slides --blank --json
deckuse add slide --workspace ./slides --name Results --expect-revision 1 --json
deckuse list slides --workspace ./slides --json
deckuse validate --workspace ./slides --expect-revision 2 --expect-slides 2 --json
deckuse export ./results.pptx --workspace ./slides --json
```

Verify that the exported presentation contains both slides by opening it in a fresh workspace.

```sh
deckuse init ./results.pptx ./check-slides --json
deckuse validate --workspace ./check-slides --expect-slides 2 --json
```

## Create and verify a Word document

```sh
deckuse new ./word --format docx --json
deckuse add paragraph --workspace ./word --text "Quarterly results" --expect-revision 1 --json
deckuse validate --workspace ./word --json
deckuse export ./results.docx --workspace ./word --json
deckuse init ./results.docx ./check-word --json
deckuse validate --workspace ./check-word --json
```

## JavaScript API

For Node.js projects, install the package in your project directory with `npm install deckuse`. It includes the CLI, JavaScript API, TypeScript declarations and the JSON command schema. The CLI and API share a version and work on the same local workspace.

Save this as `create.mjs` and run `node create.mjs` from a writable directory where `js-slides` does not yet exist.

```js
import { createPresentation } from 'deckuse';

const result = await createPresentation('./js-slides');
if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
```

Run `npx deckuse validate --workspace ./js-slides --expect-slides 1 --json`. Expect `ok: true` and `data.valid: true`. To use the same command protocol in an application, import `runCommand` from `deckuse` and resolve the schema at `deckuse/schema/command.json`.

## Check results in automation

- Stop on a nonzero exit or `ok: false`. Check `error.code` before trying again.
- For validation and export, also require `data.valid` to be true. Inspect `data.diagnostics` on failure. Stop if the revision changes between validation and export.
- Confirm that `data.output` points to a nonempty file. Reopen the copy and check the intended content. Structural validation cannot verify visual layout.
- If a preview is required, check browser and converter support with `deckuse render --preflight --json` before rendering.

## Use with an agent

Read the file in `data.nextAction.path` returned by `deckuse skill-path --json`. It contains the general skill that matches your installed CLI. For a final handoff, use the [export skill](https://github.com/deckflow/deckuse/blob/main/skills/deckuse-export-document/SKILL.md).

```sh
npx skills add deckflow/deckuse --list
npx skills add deckflow/deckuse --skill deckuse-export-document
```

For selectors, JSON batches and supported editing operations, see the [repository guide](https://github.com/deckflow/deckuse#cli-workflow).

## Report a conversion problem

For [`@deckflow/deck2html`](https://www.npmjs.com/package/@deckflow/deck2html) issues encountered in DeckUse, use the [conversion issue form](https://github.com/deckflow/deckuse/issues/new?template=deck2html.yml). Include the versions, file type and steps. Keep licenses, keys and private documents out of the report.
