# Template inspection and delivery integrity

The December issue cleanup adds the following compatible inspection fields and explicit operations:

- `deckuse init template.potx workspace --from-template --json`: instantiate a macro-free template without modifying its bytes. PPTM/POTM and extension/main-type mismatches are rejected. The workspace and exported main part are PPTX; template relationships and content are preserved.
- `deckuse add slide --layout "Title Slide" --instantiate-placeholders --json`: opt in to empty page placeholders. Existing add behavior stays the default. Generated shapes inherit style/geometry; sample text and footer/date/slide-number slots are excluded.
- `deckuse set slide-layout --slide 1 --layout Blank --dry-run --json`: inspect `data.diagnostics` (`SLIDE_LAYOUT_IMPACT`) before rebinding. The report lists matched/unmatched/type-mismatched/conflicting objects and new slots. No automatic content migration is performed. `--expect-revision` still protects the eventual mutation.
- `list theme` returns `theme:<basename>` targets, owner parts and role-keyed `colorScheme`. The old `colors` list is retained. `get theme` accepts shorthand for a single theme; multiple themes require an explicit target.
- Shape `get` resolves uniquely associated inherited geometry and layout list-level font attributes. `font.scripts` gives per-run declared Latin/East Asian/complex-script tokens and language-based theme candidates. Physical-font selection remains unverified without native/rendered evidence.
- `export` adds `contentTypeNormalization`: omitted-count and original part/type/reason records. Missing parts and Overrides redundant with Defaults are distinct. The source is not rewritten by this report.
- `status --storage --read-only` reports logical byte sizes for source, package, history, retirement and transactions, available filesystem bytes, and a conservative next-write estimate. This is a snapshot, not a reservation: other writers can consume capacity afterward. Symlinks are not followed. Reports do not authorize deletion of backups or unknown retired files.

Writes check available capacity before transaction staging. Insufficient capacity returns `INSUFFICIENT_WORKSPACE_SPACE` with `state:not-started` and `committed:false`. Estimates include new source, package copies, metadata/history overhead and a 16 MiB margin; they cannot guarantee against concurrent filesystem consumption or quotas invisible to statfs.

Delivery validation rejects dangling animation/build targets, duplicate shape IDs, invalid standard placeholder types/transition speeds, and undeclared or wrongly typed embedded sound relationships. Delete refuses animated targets and group descendants instead of silently removing timing dependencies. Compatibility Choice/Fallback branches are not counted together. Structural success does not establish animation playback, sound playback or native Office visual fidelity.

Render uses exactly one selector: `--page`, `--pages`, `--all`, or `--since-revision`. Incremental mode reuses verified PNGs in the output directory of a prior batch render; it must not be combined with another selector. Selector conflicts are command errors before converter/browser setup.
