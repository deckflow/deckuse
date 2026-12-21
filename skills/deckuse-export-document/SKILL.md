---
name: deckuse-export-document
description: Validate a local DeckUse workspace and export a new editable PPTX or DOCX copy after changes. Use for final handoff or a validation failure. Use the general deckuse skill to create or edit content first.
compatibility: Requires a local deckuse CLI, Git and permission to read the workspace and write the destination.
---

# Export an editable document

1. Identify the requested workspace, format and a new output path. Keep the source untouched. Do not overwrite a file that already exists. If the user supplied a document rather than a workspace, use the general DeckUse workflow to initialize one.
2. Check `deckuse --version` and `deckuse status --workspace ./workspace --json`. Replace the paths below with the confirmed workspace and destination. Confirm the requested changes are in the intended revision.
3. Run validation. Continue only on a successful exit with `ok` true and no unresolved blocking validation issue.

```sh
deckuse validate --workspace ./workspace --json
```

4. Confirm the workspace has not changed since validation. Export to a new destination using the source format. For a Word workspace use a `.docx` destination.

```sh
deckuse export ./reviewed.pptx --workspace ./workspace --json
```

5. Check the exit status, `ok` and output path. Verify the file exists and is nonempty. When practical, reopen the copy in a fresh workspace and compare the requested content. Report the destination and the checks actually run. Structural validation alone cannot confirm visual layout.

On a revision mismatch, inspect the new revision and revalidate. For write failures, check the output directory and choose an approved writable path. Keep the workspace for recovery. Do not send the file to a cloud converter or run an automatic repair on a failed export.
