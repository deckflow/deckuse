import { layoutImpact, instantiatePlaceholders } from './placeholders.js';
import { animationReferences } from './integrity.js';
import { planTextReplacement } from './text-replacement.js';
import { bindConnector, refreshConnectors, affectedShapeIds } from './connectors.js';
import { structuralMutation } from './structure.js';
import { requireDefined } from '../required.js';
import { guardCommentMutation, deleteTargetComments } from './comments.js';
import {
  err,
  ok,
  parseLength,
  type AtomicCommand,
  type Diagnostic,
  type ElementRef,
  type LengthInput,
  type Result,
} from '../core/index.js';
import type { OpcArchive } from '../opc/index.js';
import type { Document, Element } from '@xmldom/xmldom';
import { resolveTarget, resolveToRef, targetPathForItem, type ParsedTarget } from './addressing.js';
import { nodeFor, shapeByCNvPrId, focusMutationNode } from './node-for.js';
import { computeAlignUpdates, readBBox, writeBBox } from './align.js';
import { editionGatedWriteKind, gatedWriteHardDeny } from './edition.js';
import { getPptxEditionExtension } from './edition-extension.js';
import {
  addElement,
  duplicateElement,
  resolveColumnWidthsEmu,
  resolveTableFrame,
  updateChart,
} from './elements.js';
import { harveyBallPieAdj, isStShapeType } from './shape-presets.js';
import { findIndexed, pptxSelector, mergeSlides, slidesForItem } from './indexer.js';
import { detachPictureAndCleanup, loadPictureBytes, replacePictureMedia } from './picture.js';
import { detachMediaAndCleanup } from './media.js';
import { applyShapeProperties, assertChartProperties, setSlideBackground } from './properties.js';
import { mapDottedProperties } from './resolve-properties.js';
import { addSlide, duplicateSlide, ensureNotes, removeSlide, setSlideLayout } from './slides.js';
import { resolveLayoutRef } from './layout-ref.js';
import { lengthContextFor } from './slide-size.js';
import { normalizePlaceholderRole } from './placeholder-role.js';
import {
  applyTableCellProperties,
  applyTableLayout,
  applyTableProperties,
  tableLayoutWarnings,
} from './table.js';
import { tableHeightMayClipDiagnostic, type TableFrameLayout } from './table-measure.js';
import type { IndexFile, IndexedElement, MutationOutcome } from './types.js';
import {
  REL,
  NS,
  attr,
  children,
  cNvPr,
  descendants,
  first,
  root,
  setNodeText,
  setNodeTextBlocks,
  type TextBlockStyle,
  type TextRunStyle,
} from './xml.js';

const mapTextRun = (run: {
  text: string;
  fontSize?: number;
  fontFamily?: string;
  textColor?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  baseline?: 'super' | 'sub';
}): TextRunStyle => {
  const styled: TextRunStyle = { text: run.text };
  if (run.fontSize !== undefined) (styled as { fontSize?: number }).fontSize = run.fontSize;
  if (run.fontFamily !== undefined) (styled as { fontFamily?: string }).fontFamily = run.fontFamily;
  if (run.textColor !== undefined) (styled as { textColor?: string }).textColor = run.textColor;
  if (run.bold !== undefined) (styled as { bold?: boolean }).bold = run.bold;
  if (run.italic !== undefined) (styled as { italic?: boolean }).italic = run.italic;
  if (run.underline !== undefined) (styled as { underline?: boolean }).underline = run.underline;
  if (run.baseline !== undefined)
    (styled as { baseline?: 'super' | 'sub' }).baseline = run.baseline;
  return styled;
};

const mapTextBlock = (block: Record<string, unknown>): TextBlockStyle => {
  const styled: TextBlockStyle = {};
  const runs = block['runs'];
  if (Array.isArray(runs)) {
    (styled as { runs?: TextRunStyle[] }).runs = runs.map((run) =>
      mapTextRun(run as Parameters<typeof mapTextRun>[0]),
    );
  } else if (typeof block['text'] === 'string') {
    (styled as { text?: string }).text = block['text'];
  }
  if (typeof block['fontSize'] === 'number')
    (styled as { fontSize?: number }).fontSize = block['fontSize'];
  if (typeof block['fontFamily'] === 'string')
    (styled as { fontFamily?: string }).fontFamily = block['fontFamily'];
  if (typeof block['textColor'] === 'string')
    (styled as { textColor?: string }).textColor = block['textColor'];
  if (typeof block['bold'] === 'boolean') (styled as { bold?: boolean }).bold = block['bold'];
  if (typeof block['italic'] === 'boolean')
    (styled as { italic?: boolean }).italic = block['italic'];
  if (typeof block['underline'] === 'boolean')
    (styled as { underline?: boolean }).underline = block['underline'];
  if (typeof block['align'] === 'string') (styled as { align?: string }).align = block['align'];
  if (typeof block['lineSpacing'] === 'number')
    (styled as { lineSpacing?: number }).lineSpacing = block['lineSpacing'];
  if (block['spaceBefore'] !== undefined)
    (styled as { spaceBefore?: number | string }).spaceBefore = block['spaceBefore'] as
      number | string;
  if (block['spaceAfter'] !== undefined)
    (styled as { spaceAfter?: number | string }).spaceAfter = block['spaceAfter'] as
      number | string;
  return styled;
};

const SHAPE_LOCAL_NAMES = new Set(['sp', 'pic', 'graphicFrame', 'cxnSp', 'grpSp']);
const directChild = (node: Element, localName: string): Element | undefined =>
  children(node).find((child) => child.localName === localName);

const resolveLengthField = (
  archive: OpcArchive,
  value: LengthInput | undefined,
  axis: 'x' | 'y',
): number | undefined => {
  if (value === undefined) return undefined;
  return parseLength(value, lengthContextFor(archive, axis));
};

const normalizeTransformFields = (
  archive: OpcArchive,
  fields: Record<string, unknown>,
): Record<string, unknown> => {
  const out = { ...fields };
  for (const key of ['x', 'width'] as const) {
    if (out[key] !== undefined)
      out[key] = resolveLengthField(archive, out[key] as LengthInput, 'x');
  }
  for (const key of ['y', 'height'] as const) {
    if (out[key] !== undefined && out[key] !== 'auto')
      out[key] = resolveLengthField(archive, out[key] as LengthInput, 'y');
  }
  return out;
};

export { nodeFor, shapeByCNvPrId };

const placeholderOf = (node: Element): { type: string; idx?: string } | undefined => {
  const ph = first(node, 'ph');
  if (!ph) return undefined;
  const type = attr(ph, 'type') ?? 'body';
  const idx = attr(ph, 'idx');
  return { type, ...(idx !== undefined ? { idx } : {}) };
};

const findPlaceholderXfrm = (
  doc: Document,
  type: string,
  idx: string | undefined,
): Element | undefined => {
  for (const shape of descendants(doc)) {
    if (!shape.localName || !SHAPE_LOCAL_NAMES.has(shape.localName)) continue;
    const ph = placeholderOf(shape);
    if (!ph) continue;
    if (idx !== undefined && ph.idx === idx) {
      const xfrm = first(shape, 'xfrm');
      if (xfrm) return xfrm;
      continue;
    }
    if (ph.type === type && (idx === undefined || ph.idx === undefined)) {
      const xfrm = first(shape, 'xfrm');
      if (xfrm) return xfrm;
    }
  }
  return undefined;
};

/** Layout/master xfrm for placeholders that omit a local transform. */
const inheritedXfrm = (
  archive: OpcArchive,
  slidePart: string,
  node: Element,
): Element | undefined => {
  const ph = placeholderOf(node);
  if (!ph) return undefined;
  const layoutPart = archive
    .getRelationships(slidePart)
    .find((rel) => rel.type === REL.layout)?.resolvedTarget;
  if (!layoutPart || !archive.getPart(layoutPart)) return undefined;
  const fromLayout = findPlaceholderXfrm(archive.readXml(layoutPart), ph.type, ph.idx);
  if (fromLayout) return fromLayout;
  const masterPart = archive
    .getRelationships(layoutPart)
    .find((rel) => rel.type === REL.slideMaster)?.resolvedTarget;
  if (!masterPart || !archive.getPart(masterPart)) return undefined;
  return findPlaceholderXfrm(archive.readXml(masterPart), ph.type, ph.idx);
};

const copyXfrmInto = (doc: Document, seed: Element, ns: string, qname: string): Element => {
  const x = doc.createElementNS(ns, qname);
  for (const name of ['rot', 'flipH', 'flipV'] as const) {
    const value = seed.getAttribute(name);
    if (value != null) x.setAttribute(name, value);
  }
  for (const [local, q] of [
    ['off', 'a:off'],
    ['ext', 'a:ext'],
    ['chOff', 'a:chOff'],
    ['chExt', 'a:chExt'],
  ] as const) {
    const src = directChild(seed, local) ?? first(seed, local);
    if (!src) continue;
    const child = doc.createElementNS(NS.a, q);
    for (const name of ['x', 'y', 'cx', 'cy'] as const) {
      const value = src.getAttribute(name);
      if (value != null) child.setAttribute(name, value);
    }
    x.appendChild(child);
  }
  return x;
};

const ensureSpPrForTransform = (node: Element): Element => {
  const existing = directChild(node, 'spPr');
  if (existing) return existing;
  const doc = node.ownerDocument;
  if (!doc) throw new Error('Element has no document');
  const prefix = node.prefix ? `${node.prefix}:` : 'p:';
  const spPr = doc.createElementNS(NS.p, `${prefix}spPr`);
  const after = children(node).find((child) => child.localName?.startsWith('nv'));
  if (after?.nextSibling) node.insertBefore(spPr, after.nextSibling);
  else if (after) node.appendChild(spPr);
  else if (node.firstChild) node.insertBefore(spPr, node.firstChild);
  else node.appendChild(spPr);
  return spPr;
};

const ensureGrpSpPr = (node: Element): Element => {
  const existing = directChild(node, 'grpSpPr');
  if (existing) return existing;
  const doc = node.ownerDocument;
  if (!doc) throw new Error('Element has no document');
  const prefix = node.prefix ? `${node.prefix}:` : 'p:';
  const grpSpPr = doc.createElementNS(NS.p, `${prefix}grpSpPr`);
  const after = children(node).find((child) => child.localName?.startsWith('nv'));
  if (after?.nextSibling) node.insertBefore(grpSpPr, after.nextSibling);
  else if (after) node.appendChild(grpSpPr);
  else if (node.firstChild) node.insertBefore(grpSpPr, node.firstChild);
  else node.appendChild(grpSpPr);
  return grpSpPr;
};

const ensureXfrm = (node: Element, archive?: OpcArchive, partUri?: string): Element => {
  const existing = (() => {
    if (node.localName === 'graphicFrame') return directChild(node, 'xfrm');
    if (node.localName === 'grpSp') {
      const grpSpPr = directChild(node, 'grpSpPr');
      return grpSpPr ? directChild(grpSpPr, 'xfrm') : undefined;
    }
    const spPr = directChild(node, 'spPr');
    return spPr ? directChild(spPr, 'xfrm') : undefined;
  })();
  if (existing) return existing;

  const doc = node.ownerDocument;
  if (!doc) throw new Error('Element has no document');
  const seed = archive && partUri ? inheritedXfrm(archive, partUri, node) : undefined;
  const usePresentationXfrm = node.localName === 'graphicFrame';
  const ns = usePresentationXfrm ? NS.p : NS.a;
  const qname = usePresentationXfrm ? 'p:xfrm' : 'a:xfrm';
  const x = seed ? copyXfrmInto(doc, seed, ns, qname) : doc.createElementNS(ns, qname);

  if (node.localName === 'graphicFrame') {
    const after = children(node).find((child) => child.localName?.startsWith('nv'));
    if (after?.nextSibling) node.insertBefore(x, after.nextSibling);
    else if (after) node.appendChild(x);
    else if (node.firstChild) node.insertBefore(x, node.firstChild);
    else node.appendChild(x);
    return x;
  }

  const container = node.localName === 'grpSp' ? ensureGrpSpPr(node) : ensureSpPrForTransform(node);
  if (container.firstChild) container.insertBefore(x, container.firstChild);
  else container.appendChild(x);
  return x;
};

const ensureChild = (
  parent: Element,
  localName: string,
  qname: string,
  beforeLocalNames: readonly string[],
): Element => {
  const existing = directChild(parent, localName);
  if (existing) return existing;
  const doc = parent.ownerDocument;
  if (!doc) throw new Error('Element has no document');
  const child = doc.createElementNS(NS.a, qname);
  const before = children(parent).find(
    (item) => item.localName != null && beforeLocalNames.includes(item.localName),
  );
  if (before) parent.insertBefore(child, before);
  else parent.appendChild(child);
  return child;
};

const transform = (
  node: Element,
  t: Record<string, unknown>,
  opts?: { archive?: OpcArchive; partUri?: string },
): void => {
  const x = ensureXfrm(node, opts?.archive, opts?.partUri);
  const needsOff = typeof t['x'] === 'number' || typeof t['y'] === 'number';
  const needsExt = typeof t['width'] === 'number' || typeof t['height'] === 'number';
  const off = needsOff
    ? ensureChild(x, 'off', 'a:off', ['ext', 'chOff', 'chExt'])
    : (directChild(x, 'off') ?? first(x, 'off'));
  const ext = needsExt
    ? ensureChild(x, 'ext', 'a:ext', ['chOff', 'chExt'])
    : (directChild(x, 'ext') ?? first(x, 'ext'));
  if (needsOff && off) {
    if (typeof t['x'] === 'number') off.setAttribute('x', String(Math.round(t['x'])));
    else if (!off.hasAttribute('x')) off.setAttribute('x', '0');
    if (typeof t['y'] === 'number') off.setAttribute('y', String(Math.round(t['y'])));
    else if (!off.hasAttribute('y')) off.setAttribute('y', '0');
  }
  if (needsExt && ext) {
    if (typeof t['width'] === 'number') ext.setAttribute('cx', String(Math.round(t['width'])));
    else if (!ext.hasAttribute('cx')) ext.setAttribute('cx', '0');
    if (typeof t['height'] === 'number') ext.setAttribute('cy', String(Math.round(t['height'])));
    else if (!ext.hasAttribute('cy')) ext.setAttribute('cy', '0');
  }
  if (typeof t['rotation'] === 'number')
    x.setAttribute('rot', String(Math.round(t['rotation'] * 60000)));
  if (typeof t['flipHorizontal'] === 'boolean' || typeof t['flipX'] === 'boolean') {
    const flip = Boolean(t['flipHorizontal'] ?? t['flipX']);
    if (flip) x.setAttribute('flipH', '1');
    else x.removeAttribute('flipH');
  }
  if (typeof t['flipVertical'] === 'boolean' || typeof t['flipY'] === 'boolean') {
    const flip = Boolean(t['flipVertical'] ?? t['flipY']);
    if (flip) x.setAttribute('flipV', '1');
    else x.removeAttribute('flipV');
  }
};

const indexSlidePartForNotes = (archive: OpcArchive, item: IndexedElement): string | undefined => {
  if (!item.slideId) return undefined;
  const presentation = archive.readXml('/ppt/presentation.xml');
  const rels = archive.getRelationships('/ppt/presentation.xml');
  for (const sld of descendants(presentation, 'sldId')) {
    if (sld.namespaceURI && sld.namespaceURI !== NS.p) continue;
    const id = attr(sld, 'id');
    if (id !== item.slideId) continue;
    const rid = sld.getAttributeNS(NS.r, 'id') ?? attr(sld, 'r:id');
    const rel = rels.find((r) => r.id === rid);
    return rel?.resolvedTarget;
  }
  return undefined;
};

const materializeNotes = (archive: OpcArchive, item: IndexedElement): Result<IndexedElement> => {
  if (item.kind !== 'notes') return ok(item);
  if (item.partUri && archive.getPart(item.partUri)) return ok(item);
  const slidePart =
    typeof item.location?.['slidePart'] === 'string'
      ? item.location['slidePart']
      : indexSlidePartForNotes(archive, item);
  if (!slidePart)
    return err('ELEMENT_NOT_FOUND', `Cannot locate slide for notes ${item.ref.elementId ?? ''}`);
  const partUri = ensureNotes(archive, slidePart);
  return ok({
    ...item,
    partUri,
    ref: { ...item.ref, path: partUri },
    location: { ...item.location, partUri, slidePart, region: 'speakerNotes' },
  });
};

const writeText = async (
  archive: OpcArchive,
  item: IndexedElement,
  text: string,
  diagnostics: Diagnostic[],
): Promise<Result<void>> => {
  try {
    guardCommentMutation(archive, item, 'setText');
  } catch (cause) {
    return err(
      'UNSUPPORTED_CAPABILITY',
      cause instanceof Error ? cause.message : 'Comment anchor conflict',
    );
  }
  const gatedKind = editionGatedWriteKind(item, archive);
  if (gatedKind) {
    const ext = getPptxEditionExtension();
    if (ext?.assertWritable) {
      const verdict = ext.assertWritable(item, archive);
      if (verdict !== undefined && !verdict.ok) return verdict;
    }
    if (ext?.writeGatedText) return ext.writeGatedText(archive, item, text, diagnostics);
    return gatedWriteHardDeny(item, archive);
  }
  if (item.kind === 'chart' && typeof item.payload?.['chartPart'] === 'string') {
    const ownerDoc = archive.readXml(item.partUri);
    const ownerNode = nodeFor(ownerDoc, item);
    if (!ownerNode) return err('ELEMENT_NOT_FOUND', 'Chart owner missing');
    const result = await updateChart(
      archive,
      item.payload['chartPart'],
      { title: text },
      { part: item.partUri, node: ownerNode },
    );
    archive.writeXml(item.partUri, ownerDoc);
    diagnostics.push({
      severity: 'info',
      code: 'CHART_DATA_UPDATE',
      message: 'Chart update planned',
      details: { ...result },
    });
    if (result.workbook)
      diagnostics.push({
        severity: 'warning',
        code: 'EMBEDDED_WORKBOOK_NOT_SYNCHRONIZED',
        message:
          'Chart cache changed; embedded workbook was not modified. PowerPoint Edit Data or a data refresh may restore previous values — review before delivery.',
      });
    return ok(undefined, diagnostics);
  }
  const notesItem = materializeNotes(archive, item);
  if (!notesItem.ok) return notesItem;
  const target = notesItem.value;
  const doc = archive.readXml(target.partUri),
    node = nodeFor(doc, target);
  if (!node)
    return err(
      'ELEMENT_NOT_FOUND',
      `Element XML node was not found: ${target.ref.elementId ?? target.ref.path ?? ''}`,
    );
  setNodeText(node, text);
  archive.writeXml(target.partUri, doc);
  return ok(undefined, diagnostics);
};

/** Suppress matching aggregate elements even when the selector excludes their leaves. */
const narrowReplaceTextCandidates = (
  candidates: IndexedElement[],
  index: IndexFile,
): IndexedElement[] => {
  const byId = new Map(index.elements.map((item) => [item.ref.elementId, item]));
  const ancestors = new Set<string>();
  for (const item of candidates) {
    let id = item.parentId;
    while (id && !ancestors.has(id)) {
      ancestors.add(id);
      id = byId.get(id)?.parentId;
    }
  }
  return candidates.filter((item) => !ancestors.has(item.ref.elementId ?? ''));
};

const applyReplaceText = async (
  command: Extract<AtomicCommand, { type: 'replaceText' }>,
  archive: OpcArchive,
  index: IndexFile,
): Promise<Result<MutationOutcome>> => {
  let pattern: RegExp;
  let matchesScope: (item: IndexedElement) => boolean;
  try {
    const find = command.regex ? command.find : command.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    pattern = new RegExp(find, 'gu');
    matchesScope = command.selector ? pptxSelector(command.selector, index) : () => true;
  } catch (cause) {
    return err('INVALID_COMMAND', String(cause));
  }
  const matches = index.elements.filter((item) => {
    pattern.lastIndex = 0;
    return Boolean(item.text?.length) && pattern.test(item.text ?? '');
  });
  const candidates = narrowReplaceTextCandidates(matches, index).filter(matchesScope);
  pattern.lastIndex = 0;
  const limit = command.limit ?? 1000;
  const selected = candidates.slice(0, limit);
  const diagnostics: Diagnostic[] = [];
  const refs: ElementRef[] = [];
  const slidePages: number[] = [];
  const documents = new Map<string, Document>();
  const edits: (() => void)[] = [];
  const legacy: { item: IndexedElement; text: string }[] = [];
  for (const item of selected) {
    const original = item.text ?? '';
    const next = command.regex
      ? original.replace(pattern, command.replace)
      : original.replace(pattern, () => command.replace);
    if (next === original) continue;
    try {
      guardCommentMutation(archive, item, 'replaceText');
      if (
        command.formatPolicy !== 'firstRun' &&
        (item.kind === 'chart' || editionGatedWriteKind(item, archive))
      )
        throw new Error('Use the native object editing interface for this target');
      const doc = documents.get(item.partUri) ?? archive.readXml(item.partUri);
      const node = nodeFor(doc, item);
      if (!node) throw new Error('Writable text node not found');
      if (command.formatPolicy === 'firstRun') {
        if (descendants(node, 'fld').length) throw new Error('Target contains a protected field');
        legacy.push({ item, text: next });
      } else {
        edits.push(
          planTextReplacement(node, original, pattern, command.replace, command.regex ?? false),
        );
        documents.set(item.partUri, doc);
      }
    } catch (cause) {
      return err(
        'UNSUPPORTED_CAPABILITY',
        `Cannot replace text in ${item.ref.elementId ?? item.partUri}: ${String(cause)}`,
      );
    }
    refs.push(item.ref);
    slidePages.push(...slidesForItem(index, item));
  }
  for (const edit of edits) edit();
  for (const [part, doc] of documents)
    archive.writeXml(part, doc, archive.getPart(part)?.mediaType);
  if (legacy.length)
    diagnostics.push({
      severity: 'warning',
      code: 'TEXT_FORMAT_INHERITED',
      message: 'firstRun rewrites each target using the first run formatting.',
    });
  for (const { item, text } of legacy) {
    const written = await writeText(archive, item, text, diagnostics);
    if (!written.ok) return written;
  }
  if (!selected.length)
    diagnostics.push({
      severity: 'warning',
      code: 'NO_TEXT_MATCH',
      message: 'No text matched the search within the selected scope.',
    });
  return ok(
    {
      changed: refs.length > 0,
      matched: refs.length,
      matchedTargets: selected.length,
      changedTargets: selected
        .filter((item) => refs.includes(item.ref))
        .map((item) => targetPathForItem(index, item)),
      refs,
      slides: mergeSlides(slidePages),
      diagnostics,
    },
    diagnostics,
  );
};

const resolveCommandRef = (
  command: AtomicCommand,
  index: IndexFile,
): Result<{ ref: ElementRef; item: IndexedElement; target?: string; parsed?: ParsedTarget }> => {
  if (command.type === 'replaceText')
    return err('INVALID_COMMAND', 'replaceText does not resolve a single ref');
  if (command.type === 'addSlide' || command.type === 'addShape')
    return err('INVALID_COMMAND', 'addSlide/addShape resolve separately');
  if (command.type === 'xfrmSet') {
    const target =
      command.target ??
      (command.slide !== undefined && command.shape !== undefined
        ? `slide:${String(command.slide)}/shape:${String(command.shape)}`
        : undefined);
    if (!target) return err('INVALID_COMMAND', 'xfrmSet requires target or slide+shape');
    const resolved = resolveTarget(index, target);
    if (!resolved.ok) return resolved;
    return {
      ok: true,
      value: {
        ref: resolved.value.item.ref,
        item: resolved.value.item,
        target: resolved.value.target,
        parsed: resolved.value.parsed,
      },
      diagnostics: [],
    };
  }
  if (command.type === 'zMove' || command.type === 'set' || command.type === 'setTableLayout') {
    const resolved = resolveTarget(index, command.target);
    if (!resolved.ok) return resolved;
    return {
      ok: true,
      value: {
        ref: resolved.value.item.ref,
        item: resolved.value.item,
        target: resolved.value.target,
        parsed: resolved.value.parsed,
      },
      diagnostics: [],
    };
  }
  if (command.type === 'add') {
    const got = resolveToRef(index, {
      ...(command.parent !== undefined ? { ref: command.parent } : {}),
      ...(command.target !== undefined ? { target: command.target } : {}),
    });
    if (!got.ok) return got;
    const item = got.value.resolved?.item ?? findIndexed(index, got.value.ref);
    if (!item) return err('ELEMENT_NOT_FOUND', 'Element reference was not found');
    return {
      ok: true,
      value: {
        ref: item.ref,
        item,
        ...(got.value.resolved?.target !== undefined ? { target: got.value.resolved.target } : {}),
        ...(got.value.resolved?.parsed !== undefined ? { parsed: got.value.resolved.parsed } : {}),
      },
      diagnostics: [],
    };
  }
  const got = resolveToRef(index, {
    ...('ref' in command && command.ref !== undefined ? { ref: command.ref } : {}),
    ...('target' in command && command.target !== undefined ? { target: command.target } : {}),
  });
  if (!got.ok) return got;
  // Prefer the item from target resolution so synthetic notes (not yet in the index) work.
  const item = got.value.resolved?.item ?? findIndexed(index, got.value.ref);
  if (!item) return err('ELEMENT_NOT_FOUND', 'Element reference was not found');
  return {
    ok: true,
    value: {
      ref: item.ref,
      item,
      ...(got.value.resolved?.target !== undefined ? { target: got.value.resolved.target } : {}),
      ...(got.value.resolved?.parsed !== undefined ? { parsed: got.value.resolved.parsed } : {}),
    },
    diagnostics: [],
  };
};

const shapeTypeToElement = (
  shapeType: Extract<AtomicCommand, { type: 'addShape' }>['shapeType'],
  fields: Record<string, unknown>,
): Record<string, unknown> => {
  const base = { ...fields };
  switch (shapeType) {
    case 'text':
      return {
        ...base,
        kind: 'textbox',
        type: 'textbox',
        preset: 'rect',
        text: typeof fields['text'] === 'string' ? fields['text'] : '',
      };
    case 'path':
      return { ...base, kind: 'shape', type: 'shape', geometry: fields['geometry'] };
    case 'rect':
      return { ...base, kind: 'shape', type: 'shape', preset: 'rect' };
    case 'rounded-rect':
      return {
        ...base,
        kind: 'shape',
        type: 'shape',
        preset: 'roundRect',
        ...(typeof fields['cornerRadius'] === 'number'
          ? { cornerRadius: fields['cornerRadius'] }
          : {}),
      };
    case 'ellipse':
      return { ...base, kind: 'shape', type: 'shape', preset: 'ellipse' };
    case 'line':
      return { ...base, kind: 'connector', type: 'connector', preset: 'line' };
    case 'connector':
      return { ...base, kind: 'connector', type: 'connector', preset: 'straightConnector1' };
    case 'elbow':
    case 'elbow-connector':
      return { ...base, kind: 'connector', type: 'connector', preset: 'bentConnector3' };
    case 'curved-connector':
      return { ...base, kind: 'connector', type: 'connector', preset: 'curvedConnector3' };
    case 'arrow':
    case 'right-arrow':
      return { ...base, kind: 'shape', type: 'shape', preset: 'rightArrow', txBox: false };
    case 'left-arrow':
      return { ...base, kind: 'shape', type: 'shape', preset: 'leftArrow', txBox: false };
    case 'up-arrow':
      return { ...base, kind: 'shape', type: 'shape', preset: 'upArrow', txBox: false };
    case 'down-arrow':
      return { ...base, kind: 'shape', type: 'shape', preset: 'downArrow', txBox: false };
    case 'chevron':
      return { ...base, kind: 'shape', type: 'shape', preset: 'chevron', txBox: false };
    case 'pentagon':
      return { ...base, kind: 'shape', type: 'shape', preset: 'homePlate', txBox: false };
    case 'trapezoid':
      return { ...base, kind: 'shape', type: 'shape', preset: 'trapezoid', txBox: false };
    case 'triangle':
      return { ...base, kind: 'shape', type: 'shape', preset: 'triangle', txBox: false };
    case 'rt-triangle':
      return { ...base, kind: 'shape', type: 'shape', preset: 'rtTriangle', txBox: false };
    case 'circular-arrow':
      return { ...base, kind: 'shape', type: 'shape', preset: 'circularArrow', txBox: false };
    case 'curved-right-arrow':
      return { ...base, kind: 'shape', type: 'shape', preset: 'curvedRightArrow', txBox: false };
    case 'curved-left-arrow':
      return { ...base, kind: 'shape', type: 'shape', preset: 'curvedLeftArrow', txBox: false };
    case 'image':
      return {
        ...base,
        kind: 'picture',
        type: 'picture',
        ...(typeof fields['file'] === 'string' ? { path: fields['file'] } : {}),
      };
    case 'group':
      return { ...base, kind: 'group', type: 'group' };
    case 'table':
      return {
        ...base,
        kind: 'table',
        type: 'table',
        rows: Array.isArray(fields['rows']) ? fields['rows'] : [['']],
      };
    case 'chart':
      return {
        ...base,
        kind: 'chart',
        type: 'chart',
        ...(typeof fields['chartType'] === 'string' ? { chartType: fields['chartType'] } : {}),
        ...(fields['data'] !== undefined ? { data: fields['data'] } : {}),
      };
    case 'video':
      return {
        ...base,
        kind: 'video',
        type: 'video',
        ...(typeof fields['file'] === 'string' ? { path: fields['file'] } : {}),
      };
    case 'audio':
      return {
        ...base,
        kind: 'audio',
        type: 'audio',
        ...(typeof fields['file'] === 'string' ? { path: fields['file'] } : {}),
      };
    case 'preset': {
      const preset = typeof fields['preset'] === 'string' ? fields['preset'] : '';
      if (!isStShapeType(preset))
        throw new Error(
          `Invalid preset "${preset}"; must be an OOXML ST_ShapeType (e.g. pie, blockArc, leftBrace)`,
        );
      return {
        ...base,
        kind: 'shape',
        type: 'shape',
        preset,
        txBox: false,
        ...(typeof fields['adjust'] === 'object' && fields['adjust'] !== null
          ? { adjust: fields['adjust'] }
          : {}),
      };
    }
    case 'harvey-ball': {
      const hbValue = fields['value'];
      if (hbValue !== 0 && hbValue !== 0.25 && hbValue !== 0.5 && hbValue !== 0.75 && hbValue !== 1)
        throw new Error('harvey-ball requires value: 0 | 0.25 | 0.5 | 0.75 | 1');
      if (hbValue === 0)
        return {
          ...base,
          kind: 'shape',
          type: 'shape',
          preset: 'ellipse',
          txBox: false,
          fill: 'none',
        };
      if (hbValue === 1)
        return {
          ...base,
          kind: 'shape',
          type: 'shape',
          preset: 'ellipse',
          txBox: false,
        };
      return {
        ...base,
        kind: 'shape',
        type: 'shape',
        preset: 'pie',
        txBox: false,
        adjust: { adj: harveyBallPieAdj(hbValue) },
      };
    }
  }
};

const applyZMove = (
  doc: Document,
  node: Element,
  command: Extract<AtomicCommand, { type: 'zMove' }>,
  index: IndexFile,
): Result<void> => {
  const parent = node.parentNode as Element | null;
  if (!parent) return err('INVALID_COMMAND', 'Shape has no parent for z-order move');
  const siblings = children(parent).filter(
    (child) => child.localName != null && SHAPE_LOCAL_NAMES.has(child.localName),
  );
  if (!siblings.includes(node))
    return err('INVALID_COMMAND', 'Shape is not a direct child of the shape tree');

  const findSibling = (target: string): Result<Element> => {
    const resolved = resolveTarget(index, target);
    if (!resolved.ok) return resolved;
    const other = nodeFor(doc, resolved.value.item);
    if (!other || !siblings.includes(other))
      return err('TARGET_NOT_FOUND', `z-order reference not on same parent: ${target}`, [], {
        target,
      });
    return { ok: true, value: other, diagnostics: [] };
  };

  parent.removeChild(node);
  if (command.toFront) {
    parent.appendChild(node);
    return ok(undefined);
  }
  if (command.toBack) {
    const firstShape = children(parent).find(
      (child) => child.localName != null && SHAPE_LOCAL_NAMES.has(child.localName),
    );
    if (firstShape) parent.insertBefore(node, firstShape);
    else parent.appendChild(node);
    return ok(undefined);
  }
  if (command.above) {
    const other = findSibling(command.above);
    if (!other.ok) return other;
    if (other.value.nextSibling) parent.insertBefore(node, other.value.nextSibling);
    else parent.appendChild(node);
    return ok(undefined);
  }
  if (command.below) {
    const other = findSibling(command.below);
    if (!other.ok) return other;
    parent.insertBefore(node, other.value);
    return ok(undefined);
  }
  return err('INVALID_COMMAND', 'zMove requires --above, --below, --to-front, or --to-back');
};

export async function mutate(
  command: AtomicCommand,
  archive: OpcArchive,
  index: IndexFile,
): Promise<
  Result<
    MutationOutcome & {
      changedTargets?: string[];
      changedParts?: string[];
      layout?: TableFrameLayout;
    }
  >
> {
  if (
    command.type === 'groupShapes' ||
    command.type === 'ungroupShapes' ||
    command.type === 'mergeTableCells' ||
    command.type === 'unmergeTableCells'
  )
    return structuralMutation(command, archive, index);
  let tableLayout: TableFrameLayout | undefined;
  if (command.type === 'replaceText') return applyReplaceText(command, archive, index);

  if (command.type === 'addSlide') {
    const slides = index.elements.filter((item) => item.kind === 'slide');
    let layout: string | undefined;
    if (command.layout) {
      const resolved = resolveLayoutRef(archive, index, command.layout, {
        allowBlankFallback: true,
      });
      if (!resolved.ok) return resolved;
      layout = resolved.value;
    }
    // Prefer an explicit layout; otherwise inherit the layout of the anchor slide
    // (or the first slide) so blank pages still bind to a slideLayout.
    if (!layout) {
      const anchor =
        command.after !== undefined && command.after > 0 ? slides[command.after - 1] : slides[0];
      if (anchor) {
        const rels = archive.getRelationships(anchor.partUri);
        const layoutRel = rels.find((r) => r.type === REL.layout);
        layout = layoutRel?.resolvedTarget;
      }
    }
    const partUri = addSlide(archive, undefined, layout, command.after);
    if (command.instantiatePlaceholders && layout)
      instantiatePlaceholders(archive, partUri, layout);
    if (command.name) {
      const slideDoc = archive.readXml(partUri);
      const content = slideDoc.getElementsByTagNameNS(NS.p, 'cSld').item(0);
      content?.setAttribute('name', command.name);
      archive.writeXml(partUri, slideDoc);
    }
    return ok({
      changed: true,
      partUri,
      slides: [
        command.after !== undefined && command.after > 0 && command.after <= slides.length
          ? command.after + 1
          : slides.length + 1,
      ],
      index:
        command.after !== undefined && command.after > 0 && command.after <= slides.length
          ? command.after + 1
          : slides.length + 1,
      changedParts: [partUri, '/ppt/presentation.xml'],
    });
  }

  if (command.type === 'setSlideLayout') {
    const slides = index.elements.filter((item) => item.kind === 'slide');
    const slide = slides[command.slide - 1];
    if (!slide)
      return err('TARGET_NOT_FOUND', `slide:${String(command.slide)} does not exist`, [], {
        target: `slide:${String(command.slide)}`,
        hint: 'Run deckuse list slides --json.',
      });
    const resolved = resolveLayoutRef(archive, index, command.layout);
    if (!resolved.ok) return resolved;
    const layoutPart = resolved.value;
    if (!layoutPart)
      return err('TARGET_NOT_FOUND', `Layout not found: ${command.layout}`, [], {
        target: command.layout,
      });
    const impact = layoutImpact(archive, slide.partUri, layoutPart);
    const diagnostics: Diagnostic[] = [
      {
        severity: impact.objects.some((o) => o.status !== 'matched') ? 'warning' : 'info',
        code: 'SLIDE_LAYOUT_IMPACT',
        message:
          'Layout relationship rebind does not migrate placeholder contents; use --dry-run to inspect before applying.',
        details: impact,
      },
    ];
    const changed = setSlideLayout(archive, slide.partUri, layoutPart);
    return ok({
      changed,
      slides: [command.slide],
      diagnostics,
      changedTargets: [`slide:${String(command.slide)}`],
      changedParts: changed ? [slide.partUri] : [],
    });
  }

  if (command.type === 'addShape') {
    const CREATE_CHART_TYPES = ['bar', 'column', 'line', 'pie', 'combo'] as const;
    if (command.shapeType === 'chart') {
      const chartType = command.chartType;
      if (
        typeof chartType !== 'string' ||
        !(CREATE_CHART_TYPES as readonly string[]).includes(chartType)
      ) {
        return err(
          'INVALID_COMMAND',
          'chartType must be bar, column, line, pie, or combo. Creating radar/area/scatter and other advanced families is not available; edit an existing advanced chart instead.',
        );
      }
    }
    const slides = index.elements.filter((item) => item.kind === 'slide');
    const requestedSlide = command.slide;
    const matches =
      typeof requestedSlide === 'string'
        ? slides.filter((item) => item.name === requestedSlide)
        : [];
    if (matches.length > 1)
      return err('INVALID_COMMAND', `Slide name is ambiguous: ${String(requestedSlide)}`);
    const slide = typeof requestedSlide === 'number' ? slides[requestedSlide - 1] : matches[0];
    const slideNumber = slide ? slides.indexOf(slide) + 1 : 0;
    if (!slide)
      return err('TARGET_NOT_FOUND', `slide:${String(command.slide)} does not exist`, [], {
        target: `slide:${String(command.slide)}`,
      });
    let role: string | undefined;
    if (command.role !== undefined) {
      const normalized = normalizePlaceholderRole(command.role);
      if (!normalized.ok) return err('INVALID_COMMAND', normalized.message);
      role = normalized.type;
    }
    const doc = archive.readXml(slide.partUri);
    const parent = first(doc, 'spTree') ?? root(doc);
    const geom = normalizeTransformFields(archive, {
      ...(command.x !== undefined ? { x: command.x } : {}),
      ...(command.y !== undefined ? { y: command.y } : {}),
      ...(command.width !== undefined ? { width: command.width } : {}),
      ...(command.height !== undefined ? { height: command.height } : {}),
    });
    let element: Record<string, unknown>;
    try {
      element = shapeTypeToElement(command.shapeType, {
        ...(command.name !== undefined ? { name: command.name } : {}),
        ...(role !== undefined ? { role } : {}),
        ...geom,
        ...(command.file !== undefined ? { file: command.file } : {}),
        ...(command.blocks === undefined && command.text !== undefined
          ? { text: command.text }
          : {}),
        ...(command.cornerRadius !== undefined ? { cornerRadius: command.cornerRadius } : {}),
        ...(command.geometry !== undefined ? { geometry: command.geometry } : {}),
        ...(command.preset !== undefined ? { preset: command.preset } : {}),
        ...(command.adjust !== undefined ? { adjust: command.adjust } : {}),
        ...(command.value !== undefined ? { value: command.value } : {}),
        ...(command.rows !== undefined ? { rows: command.rows } : {}),
        ...(command.theme !== undefined ? { theme: command.theme } : {}),
        ...(command.alignColumns !== undefined ? { alignColumns: command.alignColumns } : {}),
        ...(command.columnWidths !== undefined ? { columnWidths: command.columnWidths } : {}),
        ...(command.rowHeights !== undefined ? { rowHeights: command.rowHeights } : {}),
        ...(command.merges !== undefined ? { merges: command.merges } : {}),
        ...(command.fontSize !== undefined ? { fontSize: command.fontSize } : {}),
        ...(command.fontFamily !== undefined ? { fontFamily: command.fontFamily } : {}),
        ...(command.chartType !== undefined ? { chartType: command.chartType } : {}),
        ...(command.embeddedWorkbook !== undefined
          ? { embeddedWorkbook: command.embeddedWorkbook }
          : {}),
        ...(command.data !== undefined ? { data: command.data } : {}),
        ...(command.showDataLabels !== undefined ? { showDataLabels: command.showDataLabels } : {}),
        ...(command.legend !== undefined ? { legend: command.legend } : {}),
        ...(command.valueAxis !== undefined ? { valueAxis: command.valueAxis } : {}),
        ...(command.categoryAxis !== undefined ? { categoryAxis: command.categoryAxis } : {}),
        ...(command.insets !== undefined ? { insets: command.insets } : {}),
        ...(command.autofit !== undefined ? { autofit: command.autofit } : {}),
        ...(command.anchor !== undefined ? { anchor: command.anchor } : {}),
        ...(command.wrap !== undefined ? { wrap: command.wrap } : {}),
      });
    } catch (cause) {
      return err('INVALID_COMMAND', cause instanceof Error ? cause.message : 'Failed to add shape');
    }
    let created: Element;
    try {
      created = await addElement(archive, slide.partUri, doc, parent, element);
    } catch (cause) {
      return err('INVALID_COMMAND', cause instanceof Error ? cause.message : 'Failed to add shape');
    }
    const diagnostics: Diagnostic[] = [];
    if (command.shapeType === 'table' && command.rows) {
      tableLayout = resolveTableFrame(element, archive);
      if (tableLayout.status === 'overflow') {
        diagnostics.push(
          tableHeightMayClipDiagnostic({
            estimatedEmu: tableLayout.contentEmu,
            givenEmu: tableLayout.frameEmu,
            target: `slide:${String(slideNumber)}/shape:${attr(cNvPr(created), 'id') ?? '?'}`,
          }),
        );
      }
      if (command.columnWidths) {
        const cols = Math.max(1, ...command.rows.map((r) => r.length));
        const width = typeof element['width'] === 'number' ? element['width'] : 914400 * cols;
        const resolved = resolveColumnWidthsEmu(command.columnWidths, cols, width);
        if (resolved.normalized) {
          diagnostics.push({
            severity: 'warning',
            code: 'COLUMN_WIDTHS_NORMALIZED',
            message:
              'columnWidths sum did not match table width; widths were scaled proportionally',
          });
        }
      }
    }
    if (command.chartType === 'combo') {
      diagnostics.push({
        severity: 'warning',
        code: 'COMBO_CHART_RENDER_LIMITED',
        message:
          'combo charts write into PPTX, but community deckuse render may show an Advanced Chart placeholder; prefer column/bar/line/pie for visual QA',
      });
    }
    const fill = command.fill ?? element['fill'];
    const stroke = command.stroke;
    if (fill !== undefined || stroke !== undefined) {
      const styleProps: Record<string, unknown> = {};
      if (fill !== undefined) styleProps['fill'] = fill;
      if (stroke !== undefined) styleProps['stroke'] = stroke;
      const styled = applyShapeProperties(created, styleProps, {
        archive,
        partUri: slide.partUri,
      });
      if (!styled.ok) return styled;
      diagnostics.push(...styled.diagnostics);
    }
    if (
      command.anchor !== undefined ||
      command.wrap !== undefined ||
      command.insets !== undefined ||
      command.autofit !== undefined
    ) {
      const body = applyShapeProperties(
        created,
        {
          ...(command.anchor !== undefined ? { anchor: command.anchor } : {}),
          ...(command.wrap !== undefined ? { wrap: command.wrap } : {}),
          ...(command.insets !== undefined ? { insets: command.insets } : {}),
          ...(command.autofit !== undefined ? { autofit: command.autofit } : {}),
        },
        { archive, partUri: slide.partUri },
      );
      if (!body.ok) return body;
      diagnostics.push(...body.diagnostics);
    }
    if (command.blocks !== undefined) {
      setNodeTextBlocks(
        created,
        command.blocks.map((block) => mapTextBlock(block as Record<string, unknown>)),
      );
    }
    bindConnector(
      doc,
      created,
      {
        ...(command.start ? { start: command.start } : {}),
        ...(command.end ? { end: command.end } : {}),
        ...(command.routing ? { routing: command.routing } : {}),
      },
      index,
      slide.partUri,
    );
    refreshConnectors(doc, 'detach', affectedShapeIds(created));
    archive.writeXml(slide.partUri, doc);
    const id = attr(cNvPr(created), 'id') ?? '?';
    return ok(
      {
        changed: true,
        slides: [slideNumber],
        changedTargets: [`slide:${String(slideNumber)}/shape:${id}`],
        changedParts: [slide.partUri],
        diagnostics,
        ...(tableLayout ? { layout: tableLayout } : {}),
      },
      diagnostics,
    );
  }

  if (command.type === 'alignElements') {
    const slides = index.elements.filter((item) => item.kind === 'slide');
    const slide = slides[command.slide - 1];
    if (!slide)
      return err('TARGET_NOT_FOUND', `slide:${String(command.slide)} does not exist`, [], {
        target: `slide:${String(command.slide)}`,
      });
    const doc = archive.readXml(slide.partUri);
    const boxes = [];
    for (const target of command.targets) {
      const resolved = resolveTarget(index, target);
      if (!resolved.ok) return resolved;
      const node = nodeFor(doc, resolved.value.item);
      if (!node)
        return err('ELEMENT_NOT_FOUND', `Element XML node was not found: ${target}`, [], {
          target,
        });
      const box = readBBox(node);
      if (!box)
        return err('INVALID_COMMAND', `Target has no geometry (xfrm): ${target}`, [], { target });
      boxes.push(box);
    }
    const updates = computeAlignUpdates(
      boxes,
      command.mode,
      command.gap,
      lengthContextFor(archive, command.mode.includes('v') ? 'y' : 'x'),
    );
    for (const update of updates) writeBBox(update.node, update);
    refreshConnectors(
      doc,
      'detach',
      new Set(updates.flatMap((update) => [...affectedShapeIds(update.node)])),
    );
    archive.writeXml(slide.partUri, doc);
    return ok({
      changed: true,
      slides: [command.slide],
      changedTargets: [...command.targets],
      changedParts: [slide.partUri],
    });
  }

  const resolved = resolveCommandRef(command, index);
  if (!resolved.ok) return resolved;
  const { item, target, parsed } = resolved.value;
  try {
    if (command.type === 'remove' && command.commentsPolicy === 'delete')
      deleteTargetComments(archive, index, item);
    else if (!(command.type === 'duplicate' && command.commentsPolicy === 'omit'))
      guardCommentMutation(archive, item, command.type);
  } catch (cause) {
    return err(
      'UNSUPPORTED_CAPABILITY',
      cause instanceof Error ? cause.message : 'Comment anchor conflict',
    );
  }
  if (item.ref.revision && item.ref.revision !== index.revision)
    return err(
      'TRANSACTION_CONFLICT',
      `Expected revision ${item.ref.revision}, current ${index.revision}`,
    );

  const gatedKind = editionGatedWriteKind(item, archive);
  if (gatedKind) {
    const ext = getPptxEditionExtension();
    if (ext?.assertWritable) {
      const verdict = ext.assertWritable(item, archive);
      if (verdict !== undefined && !verdict.ok) return verdict;
    }
    if (ext?.applyGatedMutation) {
      return ext.applyGatedMutation({
        command,
        archive,
        index,
        item,
        ...(target !== undefined ? { target } : {}),
        ...(parsed !== undefined ? { parsed } : {}),
      });
    }
    return gatedWriteHardDeny(item, archive);
  }

  const diagnostics: Diagnostic[] = [];
  if (item.kind === 'slide') {
    if (command.type === 'remove') {
      removeSlide(archive, item.partUri);
      return ok({
        changed: true,
        slides: slidesForItem(index, item),
        ...(target ? { changedTargets: [target] } : {}),
        changedParts: ['/ppt/presentation.xml'],
      });
    }
    if (command.type === 'duplicate') {
      return ok({
        changed: true,
        partUri: duplicateSlide(archive, item.partUri, command.commentsPolicy !== 'omit'),
        slides: slidesForItem(index, item),
      });
    }
    if (command.type === 'add') {
      const rawKind = command.element['kind'] ?? command.element['type'];
      if (rawKind === 'slide') {
        const template =
            typeof command.element['templatePart'] === 'string'
              ? command.element['templatePart']
              : undefined,
          layout =
            typeof command.element['layoutPart'] === 'string'
              ? command.element['layoutPart']
              : undefined;
        return ok({ changed: true, partUri: addSlide(archive, template, layout), slides: [] });
      }
    }
    if (command.type === 'set' || command.type === 'setProperties') {
      if (Object.keys(command.properties).length === 1 && 'fill' in command.properties) {
        const slideDoc = archive.readXml(item.partUri);
        setSlideBackground(requireDefined(slideDoc.documentElement), command.properties['fill']);
        archive.writeXml(item.partUri, slideDoc);
        return ok({
          changed: true,
          slides: slidesForItem(index, item),
          changedParts: [item.partUri],
        });
      }
      // slide-level name/hidden not fully modeled; treat as unsupported for now except no-op properties
      return err(
        'UNSUPPORTED_CAPABILITY',
        'Slide property writes beyond add/remove are limited in Phase 1a',
        [],
        target !== undefined ? { target } : {},
      );
    }
  }

  const notesReady = materializeNotes(archive, item);
  if (!notesReady.ok) return notesReady;
  const liveItem = notesReady.value;

  const doc = archive.readXml(liveItem.partUri),
    shapeNode = nodeFor(doc, liveItem);
  if (!shapeNode)
    return err(
      'ELEMENT_NOT_FOUND',
      `Element XML node was not found: ${liveItem.ref.elementId ?? liveItem.ref.path ?? ''}`,
    );
  const focused = focusMutationNode(shapeNode, parsed);
  if (!focused.ok) return focused;
  const node = focused.value;

  const chartPart =
    liveItem.kind === 'chart' && typeof liveItem.payload?.['chartPart'] === 'string'
      ? liveItem.payload['chartPart']
      : undefined;
  let chartMutated = false;

  if (command.type === 'setText') {
    if (command.blocks !== undefined) {
      if (chartPart) return err('INVALID_COMMAND', 'Chart titles do not support rich text blocks');
      setNodeTextBlocks(
        node,
        command.blocks.map((block) => mapTextBlock(block as Record<string, unknown>)),
      );
    } else {
      const text = command.text ?? command.value;
      if (text === undefined)
        return err('INVALID_COMMAND', 'setText requires text, value, or blocks');
      if (chartPart) {
        const result = await updateChart(
          archive,
          chartPart,
          { title: text },
          { part: liveItem.partUri, node: shapeNode },
        );
        diagnostics.push({
          severity: 'info',
          code: 'CHART_DATA_UPDATE',
          message: 'Chart update planned',
          details: { ...result },
        });
        chartMutated = true;
        if (result.workbook)
          diagnostics.push({
            severity: 'warning',
            code: 'EMBEDDED_WORKBOOK_NOT_SYNCHRONIZED',
            message:
              'Chart cache changed; embedded workbook was not modified. PowerPoint Edit Data or a data refresh may restore previous values — review before delivery.',
          });
      } else setNodeText(node, text);
    }
  } else if (command.type === 'setTransform') {
    transform(shapeNode, normalizeTransformFields(archive, command.transform), {
      archive,
      partUri: liveItem.partUri,
    });
  } else if (command.type === 'xfrmSet') {
    const geom = normalizeTransformFields(archive, {
      ...(command.x !== undefined ? { x: command.x } : {}),
      ...(command.y !== undefined ? { y: command.y } : {}),
      ...(command.width !== undefined ? { width: command.width } : {}),
      ...(command.height !== undefined ? { height: command.height } : {}),
    });
    transform(
      shapeNode,
      {
        ...geom,
        ...(command.rotation !== undefined ? { rotation: command.rotation } : {}),
        ...(command.flipX !== undefined ? { flipX: command.flipX } : {}),
        ...(command.flipY !== undefined ? { flipY: command.flipY } : {}),
      },
      { archive, partUri: liveItem.partUri },
    );
  } else if (command.type === 'setTableLayout') {
    if (liveItem.kind !== 'table')
      return err('INVALID_COMMAND', 'setTableLayout requires a table target', [], {
        target: command.target,
      });
    const heightOpt =
      command.height === undefined
        ? undefined
        : command.height === 'auto'
          ? ('auto' as const)
          : resolveLengthField(archive, command.height, 'y');
    const laid = applyTableLayout(shapeNode, {
      ...(command.rowHeights
        ? {
            rowHeights: command.rowHeights.map((h) =>
              requireDefined(resolveLengthField(archive, h, 'y')),
            ),
          }
        : {}),
      ...(heightOpt !== undefined ? { height: heightOpt } : {}),
      ...(command.redistribute !== undefined ? { redistribute: command.redistribute } : {}),
    });
    if (!laid.ok) return laid;
    tableLayout = laid.value.layout;
    if (laid.value.layout.status === 'overflow') {
      diagnostics.push(
        tableHeightMayClipDiagnostic({
          estimatedEmu: laid.value.layout.contentEmu,
          givenEmu: laid.value.layout.frameEmu,
          target: command.target,
        }),
      );
    }
    diagnostics.push(
      ...tableLayoutWarnings(shapeNode, {
        archive,
        partUri: liveItem.partUri,
        target: command.target,
      }),
    );
  } else if (command.type === 'set' || command.type === 'setProperties') {
    if (command.type === 'set' && ((command as { scope?: string }).scope ?? 'local') !== 'local')
      return err(
        'UNSUPPORTED_CAPABILITY',
        `Write scope "${command.scope}" is not enabled in Phase 1a; use --scope local`,
        [],
        target !== undefined ? { target } : {},
      );
    const properties = mapDottedProperties(command.properties);
    const bindingChanged = ['start', 'end', 'routing'].some((k) => k in properties);
    bindConnector(doc, shapeNode, properties, index, liveItem.partUri);
    delete properties['start'];
    delete properties['end'];
    delete properties['routing'];
    if (chartPart) {
      const checked = assertChartProperties(properties);
      if (!checked.ok) return checked;
      const chartProps = { ...properties };
      if (typeof chartProps['text'] === 'string' && chartProps['title'] === undefined)
        chartProps['title'] = chartProps['text'];
      const result = await updateChart(archive, chartPart, chartProps, {
        part: liveItem.partUri,
        node: shapeNode,
      });
      diagnostics.push({
        severity: 'info',
        code: 'CHART_DATA_UPDATE',
        message: 'Chart update planned',
        details: { ...result },
      });
      chartMutated = true;
      if (result.workbook)
        diagnostics.push({
          severity: 'warning',
          code: 'EMBEDDED_WORKBOOK_NOT_SYNCHRONIZED',
          message:
            'Chart cache changed; embedded workbook was not modified. PowerPoint Edit Data or a data refresh may restore previous values — review before delivery.',
        });
    } else if (liveItem.kind === 'table') {
      const applied = applyTableProperties(shapeNode, properties, {
        archive,
        partUri: liveItem.partUri,
        ...(target !== undefined ? { target } : {}),
      });
      if (!applied.ok) return applied;
      if (applied.value.applied.length === 0 && !bindingChanged)
        return err('INVALID_COMMAND', 'set requires at least one supported property');
      diagnostics.push(...applied.value.diagnostics);
    } else if (liveItem.kind === 'tableCell') {
      const applied = applyTableCellProperties(node, properties);
      if (!applied.ok) return applied;
      if (applied.value.applied.length === 0 && !bindingChanged)
        return err('INVALID_COMMAND', 'set requires at least one supported property');
      diagnostics.push(...applied.value.diagnostics);
    } else {
      const applied = applyShapeProperties(node, properties, {
        archive,
        partUri: liveItem.partUri,
      });
      if (!applied.ok) return applied;
      if (applied.value.applied.length === 0 && !bindingChanged)
        return err('INVALID_COMMAND', 'set requires at least one supported property');
    }
  } else if (command.type === 'zMove') {
    const moved = applyZMove(doc, shapeNode, command, index);
    if (!moved.ok) return moved;
  } else if (command.type === 'replacePicture') {
    if (liveItem.kind !== 'picture')
      return err('INVALID_COMMAND', 'replacePicture requires a picture element');
    const loaded = await loadPictureBytes({
      ...(command.path !== undefined ? { path: command.path } : {}),
      ...(command.base64 !== undefined ? { base64: command.base64 } : {}),
    });
    if (!loaded.ok) return loaded;
    const replaced = replacePictureMedia(
      archive,
      liveItem.partUri,
      shapeNode,
      loaded.value.data,
      loaded.value.ext,
    );
    if (!replaced.ok) return replaced;
  } else if (command.type === 'remove') {
    const references = animationReferences(doc, new Set(affectedShapeIds(shapeNode)));
    if (references.length)
      return err(
        'INVALID_COMMAND',
        'Cannot remove shapes referenced by animation or build items',
        [],
        {
          details: { partUri: liveItem.partUri, references },
          hint: 'Remove or rebind animation dependencies before removing this shape.',
        },
      );
    if (liveItem.kind === 'picture')
      detachPictureAndCleanup(archive, liveItem.partUri, doc, shapeNode);
    else if (liveItem.kind === 'video' || liveItem.kind === 'audio')
      detachMediaAndCleanup(archive, liveItem.partUri, doc, shapeNode);
    else shapeNode.parentNode?.removeChild(shapeNode);
  } else if (command.type === 'duplicate') duplicateElement(doc, shapeNode);
  else if (command.type === 'add') {
    const parent = liveItem.kind === 'slide' ? (first(doc, 'spTree') ?? shapeNode) : shapeNode;
    await addElement(archive, liveItem.partUri, doc, parent, command.element);
  } else {
    return err('INVALID_COMMAND', `Unhandled mutation type`);
  }

  const detached = refreshConnectors(
    doc,
    command.type === 'remove' ? command.connections : undefined,
    affectedShapeIds(shapeNode),
  );
  if (detached.length)
    diagnostics.push({
      severity: 'warning',
      code: 'CONNECTOR_DETACHED',
      message: 'Deleted nodes detached connector endpoints',
      details: { connectors: detached },
    });
  archive.writeXml(liveItem.partUri, doc);
  const changedParts = [liveItem.partUri];
  if (chartMutated && chartPart) changedParts.push(chartPart);
  if (liveItem.kind === 'notes' && typeof liveItem.location?.['slidePart'] === 'string')
    changedParts.push(liveItem.location['slidePart']);
  return ok(
    {
      changed: true,
      slides: slidesForItem(index, liveItem),
      diagnostics,
      ...(target ? { changedTargets: [target] } : {}),
      changedParts,
      ...(tableLayout ? { layout: tableLayout } : {}),
    },
    diagnostics,
  );
}
