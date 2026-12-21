#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const cliReadme = join(root, 'packages/cli/README.md');

// npm always adds the README from its working directory, even with --ignore-scripts.
// Assemble only the package files in an isolated directory. Never swap checkout files.
export async function packCli(destination) {
  const output = resolve(destination);
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  assert.equal(manifest.name, 'deckuse');
  assert.equal(manifest.publishConfig?.registry, 'https://registry.npmjs.org/');
  assert.equal(manifest.publishConfig?.access, 'public');
  assert.equal(manifest.bin?.deckuse, './dist/bin.js');
  assert.equal(manifest.exports?.['.']?.import, './dist/index.js');
  assert.equal(manifest.exports?.['./bin']?.import, manifest.bin.deckuse);
  assert.equal(manifest.exports?.['./schema/command.json'], './schema/command.schema.json');
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    for (const name of Object.keys(manifest[field] ?? {})) {
      assert.doesNotMatch(name, /^(?:@[^/]+\/)?deckuse$/, 'Do not ship a forwarding dependency');
    }
  }
  const stage = await mkdtemp(join(tmpdir(), 'deckuse-cli-pack-'));
  try {
    // The checkout-only guard prevents publishing the long repository README by mistake.
    delete manifest.scripts.prepack;
    await writeFile(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
    // npm can select a translated repository README over the CLI guide on its package page.
    for (const name of ['LICENSE', ...manifest.files]) {
      await cp(join(root, name), join(stage, name), { recursive: true });
    }
    await cp(cliReadme, join(stage, 'README.md'));
    await mkdir(output, { recursive: true });
    const [packed] = JSON.parse(
      execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', output], {
        cwd: stage,
        encoding: 'utf8',
      }),
    );
    assert.equal(packed.name, manifest.name);
    assert.equal(packed.version, manifest.version);
    assert.equal(packed.filename, `deckuse-${manifest.version}.tgz`);
    assert.deepEqual(
      packed.files.map((file) => file.path).filter((path) => /^readme(?:\.[^/]+)?$/i.test(path)),
      ['README.md'],
      'Only the CLI guide may appear as a root README in the npm archive',
    );
    const bytes = execFileSync('tar', [
      '-xOzf',
      join(output, packed.filename),
      'package/README.md',
    ]);
    assert.deepEqual(bytes, await readFile(cliReadme), 'Archive must contain the CLI guide');
    return packed;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: { 'pack-destination': { type: 'string', default: process.cwd() } },
  });
  console.log(JSON.stringify(await packCli(values['pack-destination'])));
}
