import { describe, expect, it } from 'vitest';
import { OpcArchive } from '../../src/opc/index.js';
import { buildIndex } from '../../src/pptx/indexer.js';
import { resolveTarget } from '../../src/pptx/addressing.js';
import { resolveProperties } from '../../src/pptx/resolve-properties.js';
import { addSlide } from '../../src/pptx/slides.js';
import { instantiatePlaceholders, layoutImpact } from '../../src/pptx/placeholders.js';
import { presentationIntegrity } from '../../src/pptx/integrity.js';
import { NS, first, descendants } from '../../src/pptx/xml.js';
import { fontDeclarations } from '../../src/pptx/font-declarations.js';
const template = () => OpcArchive.openFile('assets/default.pptx');
describe('template inspection and instantiation', () => {
  it('resolves inherited geometry and layout list-style size without mutating source', async () => {
    const a = await template();
    const before = a.getPart('/ppt/slides/slide1.xml')!.data.slice();
    const target = resolveTarget(buildIndex(a, 'test', '1'), 'slide:1/shape:2');
    expect(target.ok).toBe(true);
    if (!target.ok) return;
    const result = resolveProperties(a, target.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.properties).toMatchObject({
      x: { effective: 1524000, direct: null, source: { scope: 'layout' } },
      width: { effective: 9144000, direct: null },
      'font.size': { effective: 60, source: { scope: 'layout' } },
    });
    expect(a.getPart('/ppt/slides/slide1.xml')!.data).toEqual(before);
  });
  it('names theme roles and resolves unique themes independently of ZIP order', async () => {
    const a = await template();
    const firstTheme = a.getPart('/ppt/theme/theme1.xml')!;
    a.setPart('/ppt/theme/theme2.xml', firstTheme.data, firstTheme.mediaType);
    const index = buildIndex(a, 'test', '1');
    expect(resolveTarget(index, 'theme').ok).toBe(false);
    for (const name of ['theme1', 'theme2']) {
      const result = resolveTarget(index, `theme:${name}`);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value.item.partUri).toBe(`/ppt/theme/${name}.xml`);
    }
    const theme = index.elements.find((n) => n.partUri === '/ppt/theme/theme1.xml')!;
    expect(theme.payload?.['colorScheme']).toMatchObject({
      accent1: { kind: 'srgbClr', value: '4472C4' },
      lt1: { kind: 'sysClr', lastClr: 'FFFFFF' },
    });
    expect(Object.keys(theme.payload?.['colorScheme'] as object)).toHaveLength(12);
  });
  it('creates empty editable placeholders without copying layout text or geometry', async () => {
    const a = await template();
    const layout = '/ppt/slideLayouts/slideLayout1.xml';
    const before = a.getPart(layout)!.data.slice();
    const part = addSlide(a, undefined, layout);
    instantiatePlaceholders(a, part, layout);
    const shapes = descendants(a.readXml(part), 'sp');
    expect(shapes).toHaveLength(2);
    expect(descendants(a.readXml(part), 't')).toHaveLength(0);
    expect(shapes.flatMap((n) => descendants(n, 'xfrm'))).toHaveLength(0);
    expect(a.getPart(layout)!.data).toEqual(before);
    expect(layoutImpact(a, part, layout).objects.every((o) => o.status === 'matched')).toBe(true);
    expect(
      layoutImpact(a, part, '/ppt/slideLayouts/slideLayout7.xml').objects.every(
        (o) => o.status === 'unmatched',
      ),
    ).toBe(true);
    expect(presentationIntegrity(a).filter((d) => d.severity === 'error')).toEqual([]);
  });
  it('reports Hans theme candidates without promising a physical font', async () => {
    const a = await template();
    const doc = a.readXml('/ppt/slides/slide1.xml');
    const shape = descendants(doc, 'sp')[0]!;
    const paragraph = first(shape, 'p')!;
    const run = doc.createElementNS(NS.a, 'a:r');
    const rPr = doc.createElementNS(NS.a, 'a:rPr');
    rPr.setAttribute('lang', 'zh-CN');
    const ea = doc.createElementNS(NS.a, 'a:ea');
    ea.setAttribute('typeface', '+mj-ea');
    rPr.appendChild(ea);
    run.appendChild(rPr);
    paragraph.appendChild(run);
    expect(fontDeclarations(a, shape, '/ppt/theme/theme1.xml')[0]).toMatchObject({
      language: 'zh-CN',
      families: {
        ea: { themeToken: '+mj-ea', candidate: '等线 Light', physicalFont: 'unverified' },
      },
    });
  });
});

it('instantiates POTX without changing its bytes and exports presentation content', async () => {
  const { mkdtemp, readFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { pptxAdapter } = await import('../../src/pptx/adapter.js');
  const a = await template();
  const main = a.getPart('/ppt/presentation.xml')!;
  a.setPart(
    main.name,
    main.data,
    'application/vnd.openxmlformats-officedocument.presentationml.template.main+xml',
  );
  const root = await mkdtemp(join(tmpdir(), 'deckuse-potx-'));
  const source = join(root, 'input.potx');
  await a.writeFile(source);
  const before = await readFile(source);
  const workspace = join(root, 'workspace');
  const result = await pptxAdapter.init(
    {
      version: '2.0',
      type: 'init',
      workspaceId: workspace,
      format: 'potx',
      source,
      options: { fromTemplate: true },
    },
    {},
  );
  expect(result.ok).toBe(true);
  expect(await readFile(source)).toEqual(before);
  const created = await OpcArchive.openFile(join(workspace, 'package.pptx'));
  expect(created.getPart(main.name)?.mediaType).toBe(
    'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml',
  );
  for (const part of [
    '/ppt/slideMasters/slideMaster1.xml',
    '/ppt/theme/theme1.xml',
    '/ppt/slideLayouts/slideLayout1.xml',
  ])
    expect(created.getPart(part)?.data).toEqual(a.getPart(part)?.data);
});

it('reports missing and redundant overrides separately while preserving existing masters', async () => {
  const a = await template();
  a.contentTypes.overrides.set('/ppt/slideMasters/slideMaster99.xml', 'missing-master');
  a.contentTypes.overrides.set(
    '/ppt/theme/theme1.xml',
    a.contentTypes.defaults.get('xml') ?? 'application/xml',
  );
  const report = a.contentTypeNormalizationReport();
  expect(report).toContainEqual({
    partName: '/ppt/slideMasters/slideMaster99.xml',
    contentType: 'missing-master',
    reason: 'missing-part',
  });
  expect(report.some((r) => r.partName === '/ppt/slideMasters/slideMaster1.xml')).toBe(false);
  expect(
    report.some((r) => r.partName === '/ppt/theme/theme1.xml' && r.reason === 'redundant-default'),
  ).toBe(true);
});
