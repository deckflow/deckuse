import { basename } from 'node:path';
import type { ElementRef } from '../core/index.js';
import type { OpcArchive } from '../opc/index.js';
import type { Element } from '@xmldom/xmldom';
import { classifyChartPart } from './chart-classify.js';
import { readSeriesColor } from './chart.js';
import type { ElementKind, IndexFile, IndexedElement } from './types.js';
import { mediaHref } from './workspace.js';
import {
  NS,
  PRESENTATION_PART_TYPES,
  REL,
  attr,
  cNvPr,
  children,
  descendants,
  first,
  notesBodyText,
  root,
  textOf,
} from './xml.js';

export const PPTX_INDEX_VERSION = 2;

const directChild = (node: Element, localName: string): Element | undefined =>
  children(node).find((child) => child.localName === localName);

const classify = (node: Element): ElementKind | undefined => {
  if (node.localName === 'sp') return first(node, 'txBody') ? 'textbox' : 'shape';
  if (node.localName === 'pic')
    return first(node, 'videoFile') ? 'video' : first(node, 'audioFile') ? 'audio' : 'picture';
  if (node.localName === 'cxnSp') return 'connector';
  if (node.localName === 'grpSp') return 'group';
  if (node.localName === 'graphicFrame') {
    if (first(node, 'tbl')) return 'table';
    if (first(node, 'chart')) return 'chart';
  }
  return undefined;
};

const readPlaceholder = (node: Element): { type: string; idx?: string } | undefined => {
  const nv =
    directChild(node, 'nvSpPr') ??
    directChild(node, 'nvPicPr') ??
    directChild(node, 'nvCxnSpPr') ??
    directChild(node, 'nvGraphicFramePr') ??
    directChild(node, 'nvGrpSpPr');
  const nvPr = nv ? directChild(nv, 'nvPr') : undefined;
  const ph = nvPr ? directChild(nvPr, 'ph') : undefined;
  if (!ph) return undefined;
  const type = attr(ph, 'type') ?? 'body';
  const idx = attr(ph, 'idx');
  return { type, ...(idx !== undefined ? { idx } : {}) };
};
const transformOf = (node: Element): Record<string, number | boolean> | undefined => {
  const x = first(node, 'xfrm');
  if (!x) return;
  const off = first(x, 'off'),
    ext = first(x, 'ext'),
    result: Record<string, number | boolean> = {};
  for (const [key, n, a] of [
    ['x', off, 'x'],
    ['y', off, 'y'],
    ['width', ext, 'cx'],
    ['height', ext, 'cy'],
  ] as const) {
    const v = attr(n, a);
    if (v !== undefined) result[key] = Number(v);
  }
  const rot = attr(x, 'rot');
  if (rot !== undefined) result['rotation'] = Number(rot) / 60000;
  return result;
};
export function buildIndex(
  archive: OpcArchive,
  documentId: string,
  rev: string,
  reuse?: { index: IndexFile; dirty: ReadonlySet<string> },
): IndexFile {
  const elements: IndexedElement[] = [];
  const bySlide = new Map<string, IndexedElement[]>();
  const shared: IndexedElement[] = [];
  for (const item of reuse?.index.elements ?? []) {
    if (item.slideId === undefined) shared.push(item);
    else {
      const items = bySlide.get(item.slideId) ?? [];
      items.push(item);
      bySlide.set(item.slideId, items);
    }
  }
  const presentation = archive.readXml('/ppt/presentation.xml'),
    rels = archive.getRelationships('/ppt/presentation.xml');
  for (const sld of descendants(presentation, 'sldId')) {
    if (sld.namespaceURI && sld.namespaceURI !== NS.p) continue;
    const rid = sld.getAttributeNS(NS.r, 'id') ?? attr(sld, 'r:id'),
      rel = rels.find((r) => r.id === rid);
    if (!rel?.resolvedTarget) continue;
    const partUri = rel.resolvedTarget,
      slideId = attr(sld, 'id') ?? rid ?? basename(partUri),
      slideRef: ElementRef = {
        documentId,
        elementId: `slide:${slideId}`,
        path: partUri,
        revision: rev,
      };
    const cached = bySlide.get(slideId);
    if (
      cached?.[0]?.partUri === partUri &&
      !reuse?.dirty.has(partUri) &&
      !cached.some((item) => reuse?.dirty.has(item.partUri))
    ) {
      elements.push(...cached);
      continue;
    }
    const slideName = archive
      .readXml(partUri)
      .getElementsByTagNameNS(NS.p, 'cSld')
      .item(0)
      ?.getAttribute('name');
    elements.push({
      ref: slideRef,
      kind: 'slide',
      partUri,
      slideId,
      name: slideName?.length ? slideName : `Slide ${slideId}`,
      location: { slideId, partUri },
    });
    const walkSpTree = (
      treePartUri: string,
      ownerId: string,
      treeSlideId: string | undefined,
      parentRoot: string,
    ): void => {
      const treeDoc = archive.readXml(treePartUri);
      const walk = (node: Element, ancestors: string[], parentId: string): void => {
        for (const child of children(node)) {
          const kind = classify(child);
          if (!kind) {
            walk(child, ancestors, parentId);
            continue;
          }
          const own = attr(cNvPr(child), 'id') ?? child.nodeName,
            id = `${ownerId}:${own}`,
            transform = transformOf(child),
            name = attr(cNvPr(child), 'name'),
            text = textOf(child);
          const ph = readPlaceholder(child);
          const placeholderType = ph?.type;
          const placeholderIdx = ph?.idx;
          const pr = cNvPr(child);
          const hlink = pr ? children(pr).find((c) => c.localName === 'hlinkClick') : undefined;
          const hlinkRid =
            hlink?.getAttributeNS(NS.r, 'id') ?? (hlink ? attr(hlink, 'r:id') : undefined);
          const hlinkRel = hlinkRid
            ? archive.getRelationships(treePartUri).find((r) => r.id === hlinkRid)
            : undefined;
          const indexed: IndexedElement = {
            ref: { documentId, elementId: id, path: `${treePartUri}#${id}`, revision: rev },
            kind,
            partUri: treePartUri,
            parentId,
            location: {
              ...(treeSlideId ? { slideId: treeSlideId } : {}),
              partUri: treePartUri,
              ancestorIds: ancestors,
              cNvPrId: own,
            },
            ...(treeSlideId ? { slideId: treeSlideId } : {}),
            ...(name ? { name } : {}),
            ...(text ? { text } : {}),
            ...(transform ? { transform } : {}),
          };
          if (placeholderType || hlinkRel) {
            indexed.payload = {
              ...(placeholderType ? { placeholder: placeholderType } : {}),
              ...(placeholderIdx !== undefined ? { placeholderIdx } : {}),
              ...(hlinkRel ? { hyperlink: hlinkRel.target } : {}),
            };
          }
          elements.push(indexed);
          if (kind === 'table') {
            const rows = descendants(child, 'tr');
            rows.forEach((row, rowIndex) => {
              children(row)
                .filter((n) => n.localName === 'tc')
                .forEach((cell, columnIndex) =>
                  elements.push({
                    ref: {
                      documentId,
                      elementId: `${id}:cell:${String(rowIndex)}:${String(columnIndex)}`,
                      path: `${treePartUri}#${id}:cell:${String(rowIndex)}:${String(columnIndex)}`,
                      revision: rev,
                    },
                    kind: 'tableCell',
                    partUri: treePartUri,
                    parentId: id,
                    text: textOf(cell),
                    location: {
                      ...(treeSlideId ? { slideId: treeSlideId } : {}),
                      partUri: treePartUri,
                      tableId: id,
                      row: rowIndex,
                      column: columnIndex,
                    },
                    ...(treeSlideId ? { slideId: treeSlideId } : {}),
                  }),
                );
            });
          }
          if (kind === 'picture' || kind === 'video' || kind === 'audio') {
            const blip = first(child, 'blip');
            const embed = blip?.getAttributeNS(NS.r, 'embed') ?? attr(blip, 'r:embed');
            const link = blip?.getAttributeNS(NS.r, 'link') ?? attr(blip, 'r:link');
            const video = first(child, 'videoFile');
            const audio = first(child, 'audioFile');
            const mediaLink =
              (video ?? audio)?.getAttributeNS(NS.r, 'link') ??
              attr(video ?? audio, 'r:link') ??
              undefined;
            const rid = mediaLink ?? embed ?? link;
            const rel = rid
              ? archive.getRelationships(treePartUri).find((r) => r.id === rid)
              : undefined;
            if (rel) {
              const mediaPart = rel.resolvedTarget ?? rel.target;
              const external = Boolean(rel.external || (!embed && link && !mediaLink));
              indexed.payload = {
                ...(indexed.payload ?? {}),
                mediaPart,
                href: external ? rel.target : mediaHref(documentId, mediaPart),
                ...(kind !== 'picture' ? { mediaKind: kind } : {}),
                ...(external ? { external: true } : {}),
                ...(!external && rel.resolvedTarget
                  ? {
                      mediaType: archive.getPart(rel.resolvedTarget)?.mediaType,
                      fileName: basename(rel.resolvedTarget),
                    }
                  : {}),
              };
            }
          }
          if (kind === 'chart') {
            const crid =
                first(child, 'chart')?.getAttributeNS(NS.r, 'id') ??
                attr(first(child, 'chart'), 'r:id'),
              cr = archive.getRelationships(treePartUri).find((r) => r.id === crid);
            if (cr?.resolvedTarget) {
              const chart = archive.readXml(cr.resolvedTarget);
              indexed.payload = {
                ...(indexed.payload ?? {}),
                chartPart: cr.resolvedTarget,
                chartVariant: classifyChartPart(archive, cr.resolvedTarget),
                title: textOf(first(chart, 'title') ?? chart),
                series: descendants(chart, 'ser').map((ser) => {
                  const color = readSeriesColor(ser);
                  return {
                    name:
                      first(first(ser, 'tx') ?? ser, 'v')?.textContent ??
                      textOf(first(ser, 'tx') ?? ser),
                    values: descendants(first(ser, 'val') ?? ser, 'v').map(
                      (v) => v.textContent ?? '',
                    ),
                    ...(color ? { color } : {}),
                  };
                }),
                embeddedWorkbook: archive
                  .getRelationships(cr.resolvedTarget)
                  .some((r) => r.type === REL.package),
              };
            } else {
              indexed.payload = { ...(indexed.payload ?? {}), chartVariant: 'advanced' };
            }
          }
          if (kind === 'group') walk(child, [...ancestors, own], id);
        }
      };
      walk(root(treeDoc), [], parentRoot);
    };
    walkSpTree(partUri, slideId, slideId, `slide:${slideId}`);
    const notes = archive.getRelationships(partUri).find((r) => r.type === REL.notes);
    if (notes?.resolvedTarget) {
      const nd = archive.readXml(notes.resolvedTarget);
      const bodyText = notesBodyText(nd);
      elements.push({
        ref: {
          documentId,
          elementId: `notes:${slideId}`,
          path: notes.resolvedTarget,
          revision: rev,
        },
        kind: 'notes',
        partUri: notes.resolvedTarget,
        slideId,
        ...(bodyText ? { text: bodyText } : {}),
        location: { slideId, partUri: notes.resolvedTarget, region: 'speakerNotes' },
      });
    }
  }
  if (reuse)
    return { version: PPTX_INDEX_VERSION, revision: rev, elements: [...elements, ...shared] };
  for (const kind of ['master', 'layout', 'theme'] as const)
    for (const part of archive.parts.values())
      if (part.mediaType === PRESENTATION_PART_TYPES[kind]) {
        const doc = archive.readXml(part.name);
        elements.push({
          ref: { documentId, elementId: `${kind}:${part.name}`, path: part.name, revision: rev },
          kind,
          partUri: part.name,
          text: textOf(doc),
          payload: {
            ...(kind === 'theme'
              ? {
                  owners: [...archive.relationships].flatMap(([source, rels]) =>
                    rels
                      .filter((r) => r.type === REL.theme && r.resolvedTarget === part.name)
                      .map(() => ({
                        partUri: source,
                        contentType: archive.getPart(source)?.mediaType,
                      })),
                  ),
                  colorScheme: Object.fromEntries(
                    children(
                      descendants(doc, 'clrScheme').find((n) => n.namespaceURI === NS.a) ?? doc,
                    )
                      .filter((n) => n.namespaceURI === NS.a)
                      .map((role) => {
                        const color = children(role)[0];
                        return [
                          role.localName,
                          {
                            kind: color?.localName,
                            value: attr(color, 'val'),
                            ...(attr(color, 'lastClr') ? { lastClr: attr(color, 'lastClr') } : {}),
                          },
                        ];
                      }),
                  ),
                }
              : {}),
            colors: descendants(doc, 'srgbClr')
              .map((n) => attr(n, 'val'))
              .filter((v): v is string => v !== undefined),
          },
        });
        if (kind === 'master' || kind === 'layout') {
          const ownerId = `${kind}:${basename(part.name).replace(/\.xml$/i, '')}`;
          for (const child of descendants(doc)) {
            const shapeKind = classify(child);
            if (!shapeKind) continue;
            const own = attr(cNvPr(child), 'id');
            if (!own) continue;
            const id = `${ownerId}:${own}`;
            const name = attr(cNvPr(child), 'name');
            const text = textOf(child);
            const transform = transformOf(child);
            const ph = readPlaceholder(child);
            const indexed: IndexedElement = {
              ref: { documentId, elementId: id, path: `${part.name}#${id}`, revision: rev },
              kind: shapeKind,
              partUri: part.name,
              parentId: ownerId,
              location: { partUri: part.name, cNvPrId: own },
              ...(name ? { name } : {}),
              ...(text ? { text } : {}),
              ...(transform ? { transform } : {}),
            };
            if (ph?.type) {
              indexed.payload = {
                placeholder: ph.type,
                ...(ph.idx !== undefined ? { placeholderIdx: ph.idx } : {}),
              };
            }
            elements.push(indexed);
          }
        }
      }
  return { version: PPTX_INDEX_VERSION, revision: rev, elements };
}
export const slidePageMap = (index: IndexFile): Map<string, number> => {
  const map = new Map<string, number>();
  let page = 1;
  for (const item of index.elements) {
    if (item.kind !== 'slide') continue;
    map.set(item.partUri, page);
    if (item.slideId) map.set(item.slideId, page);
    page += 1;
  }
  return map;
};
export const slidesForItem = (index: IndexFile, item: IndexedElement): number[] => {
  const pages = slidePageMap(index);
  if (item.kind === 'slide') {
    const page = pages.get(item.partUri) ?? (item.slideId ? pages.get(item.slideId) : undefined);
    return page ? [page] : [];
  }
  if (item.slideId) {
    const page = pages.get(item.slideId);
    return page ? [page] : [];
  }
  return [];
};
export const slidesForRef = (index: IndexFile, ref: ElementRef): number[] => {
  const item = findIndexed(index, ref);
  return item ? slidesForItem(index, item) : [];
};
export const mergeSlides = (...groups: number[][]): number[] =>
  [...new Set(groups.flat())].sort((a, b) => a - b);
export const findIndexed = (index: IndexFile, ref: ElementRef): IndexedElement | undefined => {
  const byPath =
    ref.path === undefined
      ? undefined
      : index.elements.find(
          (item) => item.ref.documentId === ref.documentId && item.ref.path === ref.path,
        );
  if (byPath)
    return ref.elementId === undefined || byPath.ref.elementId === ref.elementId
      ? byPath
      : undefined;
  const [part, localPath] = ref.path?.split('#') ?? [];
  const id = localPath?.split(':').at(-1)?.split('.').at(-1);
  return index.elements.find(
    (item) =>
      item.ref.documentId === ref.documentId &&
      (ref.elementId === undefined || item.ref.elementId === ref.elementId) &&
      (ref.path === undefined ||
        (id !== undefined && part === item.partUri && item.location?.['cNvPrId'] === id)),
  );
};
const selectorKeys = new Set([
  'kind',
  'name',
  'text',
  'textRegex',
  'text~',
  'id',
  'slide',
  'page',
  'hasText',
]);

export function pptxSelector(
  selector: import('../core/schema.js').Selector,
  index: IndexFile,
): (item: IndexedElement) => boolean {
  const spec =
    typeof selector === 'string' && selector.includes('=')
      ? Object.fromEntries(
          selector
            .trim()
            .split(/\s+/)
            .map((entry) => {
              const [, key, value] = /^([^=]+)=(.+)$/.exec(entry) ?? [];
              if (!key || value === undefined || !selectorKeys.has(key))
                throw new Error(`Invalid PPTX selector term: ${entry}`);
              return [key, value];
            }),
        )
      : selector;
  if (typeof spec !== 'object' || !('page' in spec) || spec.page === undefined)
    return (item) => matchesSelector(item, spec);
  const page = String(spec.page);
  const slide = /^[1-9]\d*$/.test(page)
    ? index.elements.filter((item) => item.kind === 'slide')[Number(page) - 1]
    : undefined;
  if (!slide?.slideId) throw new Error(`Invalid PPTX page: ${page}`);
  return (item) => item.slideId === slide.slideId && matchesSelector(item, spec);
}

export function matchesSelector(
  item: IndexedElement,
  selector:
    | string
    | {
        kind?: string | undefined;
        name?: string | undefined;
        text?: string | undefined;
        textRegex?: string | undefined;
        id?: string | undefined;
        slide?: string | undefined;
        hasText?: boolean | string | undefined;
      },
): boolean {
  if (typeof selector === 'string' && (selector === '*' || selector === 'all')) return true;
  const spec: Record<string, string | boolean | undefined> =
    typeof selector === 'string'
      ? selector.includes('=')
        ? Object.fromEntries(
            selector.split(/\s+/).map((part) => {
              const index = part.indexOf('=');
              return [part.slice(0, index), part.slice(index + 1)];
            }),
          )
        : { any: selector }
      : selector;
  if (spec['any'] === '*' || spec['any'] === 'all') return true;
  const contains = (actual: string | undefined, expected: string | undefined): boolean =>
    expected === undefined || (actual?.toLowerCase().includes(expected.toLowerCase()) ?? false);
  const hasTextSpec = spec['hasText'];
  if (hasTextSpec !== undefined) {
    const want =
      typeof hasTextSpec === 'boolean'
        ? hasTextSpec
        : !['0', 'false', 'no'].includes(hasTextSpec.toLowerCase());
    if (Boolean(item.text?.length) !== want) return false;
  }
  const textRegex =
    typeof spec['textRegex'] === 'string'
      ? spec['textRegex']
      : typeof spec['text~'] === 'string'
        ? spec['text~']
        : undefined;
  if (typeof textRegex === 'string') {
    try {
      if (!new RegExp(textRegex, 'u').test(item.text ?? '')) return false;
    } catch {
      return false;
    }
  }
  return (
    contains(item.kind, typeof spec['kind'] === 'string' ? spec['kind'] : undefined) &&
    contains(item.name, typeof spec['name'] === 'string' ? spec['name'] : undefined) &&
    contains(item.text, typeof spec['text'] === 'string' ? spec['text'] : undefined) &&
    contains(item.ref.elementId, typeof spec['id'] === 'string' ? spec['id'] : undefined) &&
    contains(item.slideId, typeof spec['slide'] === 'string' ? spec['slide'] : undefined) &&
    contains(
      [item.kind, item.name, item.text, item.ref.elementId, item.slideId]
        .filter((value): value is string => value !== undefined)
        .join(' '),
      typeof spec['any'] === 'string' ? spec['any'] : undefined,
    )
  );
}
