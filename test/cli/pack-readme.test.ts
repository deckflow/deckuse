import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('packs the CLI guide without changing the working or staged README', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckuse-pack-readme-'));
  const packageDir = join(root, 'package');
  const tarballs = join(root, 'tarballs');
  await mkdir(packageDir);
  await mkdir(tarballs);
  const manifest = await readFile('package.json', 'utf8');
  await writeFile(
    join(packageDir, 'package.json'),
    JSON.stringify({
      ...JSON.parse(manifest),
      files: ['dist'],
    }),
  );
  await mkdir(join(packageDir, 'dist'));
  await writeFile(join(packageDir, 'dist/bin.js'), '#!/usr/bin/env node\n');
  await copyFile('LICENSE', join(packageDir, 'LICENSE'));
  await mkdir(join(packageDir, 'scripts'));
  await copyFile('scripts/pack-cli.mjs', join(packageDir, 'scripts/pack-cli.mjs'));
  const guide = join('packages', 'cli', 'README.md');
  await mkdir(join(packageDir, 'packages/cli'), { recursive: true });
  await copyFile(guide, join(packageDir, guide));
  const staged = (await readFile('README.md', 'utf8')) + '\nStaged documentation marker\n';
  const readme = join(packageDir, 'README.md');
  await writeFile(readme, staged);
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: packageDir, encoding: 'utf8' });
  git('init', '-q');
  git('add', 'README.md');
  const working = staged + '\nUnstaged documentation marker\n';
  await writeFile(readme, working);
  const packed = JSON.parse(
    execFileSync(process.execPath, ['scripts/pack-cli.mjs', '--pack-destination', tarballs], {
      cwd: packageDir,
      encoding: 'utf8',
    }),
  );
  const published = JSON.parse(
    execFileSync('tar', ['-xOzf', join(tarballs, packed.filename), 'package/package.json'], {
      encoding: 'utf8',
    }),
  );
  expect(published.name).toBe('deckuse');
  expect(packed.filename).toBe(`deckuse-${published.version}.tgz`);
  expect(published.bin.deckuse).toBe('./dist/bin.js');
  expect(published.exports['.'].import).toBe('./dist/index.js');
  expect(published.exports['./schema/command.json']).toBe('./schema/command.schema.json');
  expect(published.scripts.prepack).toBeUndefined();
  const bytes = execFileSync(
    'tar',
    ['-xOf', join(tarballs, packed.filename), 'package/README.md'],
    {
      encoding: 'utf8',
    },
  );
  expect(bytes).toBe(await readFile(guide, 'utf8'));
  expect(bytes).not.toBe(working);
  expect(bytes).toContain('https://github.com/deckflow/deckuse#readme');
  expect(bytes).toContain('npm install -g deckuse');
  expect(bytes).toContain("import { createPresentation } from 'deckuse'");
  expect(bytes).not.toMatch(/@[^/\s]+\/deckuse\b/);
  expect(working).toContain('packages/cli/README.md');
  expect(working).toContain('https://github.com/deckflow/deckuse/blob/main/docs/edition.md');
  expect(await readFile(join(packageDir, guide), 'utf8')).toBe(bytes);
  expect(await readFile(readme, 'utf8')).toBe(working);
  expect(git('show', ':README.md')).toBe(staged);
  const minimum = JSON.parse(manifest).engines.node.replace(/^>=/, '');
  for (const path of (await readdir('.')).filter((name) => /^README(?:\..+)?\.md$/.test(name))) {
    const content = await readFile(path, 'utf8');
    expect(content).toContain(`[![Node.js ${minimum}+]`);
    expect(content).toContain('npm install -g deckuse');
    expect(content).not.toMatch(/@[^/\s]+\/deckuse\b/);
    expect(content.split('Node.js ' + minimum)).toHaveLength(3);
  }
}, 20000);
