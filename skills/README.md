# DeckUse skills

Use DeckUse to keep a presentation or Word file editable. It writes to a local workspace and exports a new file. Use [DeckProbe](https://github.com/deckflow/deckprobe) for a page count without creating a workspace.

| Task                                                      | Skill                                                       | Result                                                          |
| --------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------- |
| Create a file, fill a template or edit document structure | [deckuse](deckuse/SKILL.md)                                 | Versioned workspace and validated PPTX or DOCX                  |
| Check and export an existing workspace                    | [deckuse-export-document](deckuse-export-document/SKILL.md) | A new editable copy, with explicit validation and output checks |

## Install

Use Node.js 20.19+ and Git. In a writable project, install the [official package](https://www.npmjs.com/package/@deckflow/deckuse). The command is `deckuse`. The unscoped npm alias is deprecated.

```sh
npm install @deckflow/deckuse
./node_modules/.bin/deckuse skill-path --json
npx skills add deckflow/deckuse --list
npx skills add deckflow/deckuse --skill deckuse-export-document
```

Use `--skill deckuse` for the general workflow. For a manual install, copy the whole chosen directory, including the modules and examples it references. The general skill returned in `data.nextAction.path` matches the installed CLI. Prefer that copy when working with an older version.

Keep document processing local. Package installation may need the network. Optional visual review requires the supported browser and converter. [Quick start and troubleshooting](https://github.com/deckflow/deckuse#agent-quick-start) · [Report an issue](https://github.com/deckflow/deckuse/issues)
