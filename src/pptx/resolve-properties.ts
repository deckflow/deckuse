import { fontDeclarations } from './font-declarations.js';
import { readCustomGeometry } from './geometry.js';
import { connectionSites } from './connectors.js';
import { err, ok, type PropertyValue, type ResolveMode, type Result } from '../core/index.js';
import type { OpcArchive } from '../opc/index.js';
import type { Document, Element } from '@xmldom/xmldom';
import type { ResolvedTarget } from './addressing.js';
import { nodeFor } from './node-for.js';
import { readBackgroundFill } from './properties.js';
import { REL, attr, children, cNvPr, descendants, first, notesBodyText, textOf } from './xml.js';

const EMU_PER_PT = 12700;
const SHAPE_LOCAL_NAMES = new Set(['sp', 'pic', 'graphicFrame', 'cxnSp', 'grpSp']);

const directChild = (node: Element, localName: string): Element | undefined =>
  children(node).find((child) => child.localName === localName);

const TABLE_CELL_GET_KEYS = new Set([
  'text',
  'text.value',
  'paragraph.align',
  'fill',
  'fill.color',
  'fill.kind',
  'font.size',
  'font.family',
  'font.color',
  'font.weight',
  'font.italic',
  'line.color',
  'line.width',
  'line.kind',
  'padding.left',
  'padding.right',
  'padding.top',
  'padding.bottom',
]);

const TABLE_CELL_BORDER_SIDES = ['lnL', 'lnR', 'lnT', 'lnB'] as const;

const prop = (
  effective: unknown,
  direct: unknown,
  source?: PropertyValue['source'],
  unit?: string,
): PropertyValue => {
  const inherited = direct === null || direct === undefined;
  return {
    effective: effective ?? null,
    direct: direct ?? null,
    inherited,
    ...(source ? { source } : inherited ? { source: { scope: 'default' as const } } : {}),
    ...(unit ? { unit } : {}),
  };
};

const readSrgb = (node: Element | undefined): string | undefined => {
  if (!node) return undefined;
  const srgb = first(node, 'srgbClr');
  const val = attr(srgb, 'val');
  if (val) return `#${val.toUpperCase()}`;
  return undefined;
};

const readSchemeColor = (
  node: Element | undefined,
  themeColors: Map<string, string>,
): string | undefined => {
  if (!node) return undefined;
  const scheme = first(node, 'schemeClr');
  const name = attr(scheme, 'val');
  if (!name) return undefined;
  const mapped = themeColors.get(name) ?? themeColors.get(name.toLowerCase());
  return mapped ? `#${mapped.replace(/^#/, '').toUpperCase()}` : undefined;
};

const readFillColor = (
  container: Element | undefined,
  themeColors: Map<string, string>,
): { kind: string; color: string | null; transparency: number | null } | undefined => {
  if (!container) return undefined;
  if (directChild(container, 'noFill')) return { kind: 'none', color: null, transparency: null };
  const solid = directChild(container, 'solidFill');
  if (solid) {
    const color = readSrgb(solid) ?? readSchemeColor(solid, themeColors) ?? null;
    // alpha on srgbClr child
    const alphaNode = descendants(solid, 'alpha')[0];
    const alphaVal = attr(alphaNode, 'val');
    let transparency: number | null = null;
    if (alphaVal !== undefined) {
      const n = Number(alphaVal);
      if (Number.isFinite(n)) transparency = Math.round((1 - n / 100000) * 100);
    }
    return { kind: 'solid', color, transparency };
  }
  return undefined;
};

const loadThemeColors = (
  archive: OpcArchive,
  themePart: string | undefined,
): Map<string, string> => {
  const map = new Map<string, string>();
  if (!themePart || !archive.getPart(themePart)) return map;
  const doc = archive.readXml(themePart);
  const scheme = first(doc, 'clrScheme');
  if (!scheme) return map;
  for (const child of children(scheme)) {
    const name = child.localName;
    if (!name) continue;
    const srgb = attr(first(child, 'srgbClr'), 'val');
    const sys = attr(first(child, 'sysClr'), 'lastClr');
    const val = srgb ?? sys;
    if (val) {
      map.set(name, val.toUpperCase());
      map.set(name.toLowerCase(), val.toUpperCase());
    }
  }
  return map;
};

const loadThemeFonts = (
  archive: OpcArchive,
  themePart: string | undefined,
): { major?: string; minor?: string } => {
  if (!themePart || !archive.getPart(themePart)) return {};
  const doc = archive.readXml(themePart);
  const major = attr(first(first(doc, 'majorFont') ?? doc, 'latin'), 'typeface');
  const minor = attr(first(first(doc, 'minorFont') ?? doc, 'latin'), 'typeface');
  return { ...(major ? { major } : {}), ...(minor ? { minor } : {}) };
};

interface StyleChain {
  layoutPart?: string;
  masterPart?: string;
  themePart?: string;
  layoutTarget?: string;
  masterTarget?: string;
}

const resolveStyleChain = (archive: OpcArchive, slidePart: string): StyleChain => {
  const slideRels = archive.getRelationships(slidePart);
  const layoutRel = slideRels.find((r) => r.type === REL.layout);
  const layoutPart = layoutRel?.resolvedTarget;
  let masterPart: string | undefined;
  let themePart: string | undefined;
  if (layoutPart) {
    const layoutRels = archive.getRelationships(layoutPart);
    const masterRel = layoutRels.find((r) => r.type === REL.slideMaster);
    masterPart = masterRel?.resolvedTarget;
  }
  if (masterPart) {
    const masterRels = archive.getRelationships(masterPart);
    const themeRel = masterRels.find((r) => r.type === REL.theme);
    themePart = themeRel?.resolvedTarget;
  }
  if (!themePart) {
    const theme = [...archive.parts.keys()].find(
      (name) => name.startsWith('/ppt/theme/') && name.endsWith('.xml'),
    );
    themePart = theme;
  }
  return {
    ...(layoutPart
      ? {
          layoutPart,
          layoutTarget: `layout:${
            layoutPart
              .split('/')
              .pop()
              ?.replace(/\.xml$/, '') ?? layoutPart
          }`,
        }
      : {}),
    ...(masterPart
      ? {
          masterPart,
          masterTarget: `master:${
            masterPart
              .split('/')
              .pop()
              ?.replace(/\.xml$/, '') ?? masterPart
          }`,
        }
      : {}),
    ...(themePart ? { themePart } : {}),
  };
};

const placeholderOf = (node: Element): { type?: string; idx?: string } | undefined => {
  const ph = first(node, 'ph');
  if (!ph) return undefined;
  const type = attr(ph, 'type') ?? 'obj';
  const idx = attr(ph, 'idx');
  return { type, ...(idx !== undefined ? { idx } : {}) };
};

const findPlaceholderShape = (
  doc: Document,
  type: string | undefined,
  idx: string | undefined,
): Element | undefined => {
  const matches = descendants(doc).filter((node) => {
    if (!node.localName || !SHAPE_LOCAL_NAMES.has(node.localName)) return false;
    const ph = placeholderOf(node);
    return ph && (ph.idx ?? '0') === (idx ?? '0');
  });
  const typed = matches.filter((node) => placeholderOf(node)?.type === type);
  return typed.length === 1 ? typed[0] : matches.length === 1 ? matches[0] : undefined;
};

const txStyleLevel = (
  masterDoc: Document,
  styleKind: 'title' | 'body' | 'other',
  level: number,
): Element | undefined => {
  const styles = first(masterDoc, 'txStyles');
  if (!styles) return undefined;
  const blockName =
    styleKind === 'title' ? 'titleStyle' : styleKind === 'body' ? 'bodyStyle' : 'otherStyle';
  const block = directChild(styles, blockName) ?? first(styles, blockName);
  if (!block) return undefined;
  if (level === 0)
    return (
      directChild(block, 'defPPr') ??
      first(block, 'defPPr') ??
      directChild(block, 'lvl1pPr') ??
      first(block, 'lvl1pPr')
    );
  const name = `lvl${String(level + 1)}pPr`;
  return directChild(block, name) ?? first(block, name);
};

const styleKindForPlaceholder = (type: string | undefined): 'title' | 'body' | 'other' => {
  if (!type) return 'body';
  if (type === 'title' || type === 'ctrTitle') return 'title';
  if (type === 'body' || type === 'obj' || type === 'subTitle') return 'body';
  return 'other';
};

const readFontFromRPr = (
  rPr: Element | undefined,
  themeFonts: { major?: string; minor?: string },
  themeColors: Map<string, string>,
): {
  family?: string;
  size?: number;
  weight?: string;
  italic?: boolean;
  underline?: boolean;
  color?: string;
} => {
  if (!rPr) return {};
  const sz = attr(rPr, 'sz');
  const size = sz !== undefined ? Number(sz) / 100 : undefined;
  const latin = attr(directChild(rPr, 'latin'), 'typeface');
  let family = latin;
  if (family?.startsWith('+mj-')) family = themeFonts.major;
  if (family?.startsWith('+mn-')) family = themeFonts.minor;
  const bold = attr(rPr, 'b');
  const italic = attr(rPr, 'i');
  const underline = attr(rPr, 'u');
  const solid = directChild(rPr, 'solidFill');
  const color = solid ? (readSrgb(solid) ?? readSchemeColor(solid, themeColors)) : undefined;
  return {
    ...(family ? { family } : {}),
    ...(size !== undefined && Number.isFinite(size) ? { size } : {}),
    ...(bold === '1' || bold === 'true'
      ? { weight: 'bold' }
      : bold === '0'
        ? { weight: 'regular' }
        : {}),
    ...(italic === '1' || italic === 'true'
      ? { italic: true }
      : italic === '0'
        ? { italic: false }
        : {}),
    ...(underline && underline !== 'none' ? { underline: true } : {}),
    ...(color ? { color } : {}),
  };
};

const firstRunRPr = (node: Element): Element | undefined => {
  const run = descendants(node, 'r')[0];
  return run ? directChild(run, 'rPr') : undefined;
};

const defRPrFromLevel = (level: Element | undefined): Element | undefined => {
  if (!level) return undefined;
  return directChild(level, 'defRPr') ?? first(level, 'defRPr');
};

const readTransform = (node: Element): Record<string, number | boolean | null> => {
  const xfrm = first(node, 'xfrm');
  const off = xfrm ? first(xfrm, 'off') : undefined;
  const ext = xfrm ? first(xfrm, 'ext') : undefined;
  const rot = attr(xfrm, 'rot');
  return {
    x: attr(off, 'x') !== undefined ? Number(attr(off, 'x')) : null,
    y: attr(off, 'y') !== undefined ? Number(attr(off, 'y')) : null,
    width: attr(ext, 'cx') !== undefined ? Number(attr(ext, 'cx')) : null,
    height: attr(ext, 'cy') !== undefined ? Number(attr(ext, 'cy')) : null,
    rotation: rot !== undefined ? Number(rot) / 60000 : null,
    'flip.x': attr(xfrm, 'flipH') === '1',
    'flip.y': attr(xfrm, 'flipV') === '1',
  };
};

const filterProps = (
  all: Record<string, PropertyValue>,
  props: string[] | undefined,
  mode: ResolveMode,
  includeProvenance: boolean,
): Record<string, unknown> => {
  const keys = props?.length ? props : Object.keys(all);
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const value = all[key];
    if (!value) continue;
    if (mode === 'effective') {
      out[key] = includeProvenance
        ? {
            effective: value.effective,
            inherited: value.inherited,
            ...(value.source ? { source: value.source } : {}),
            ...(value.unit ? { unit: value.unit } : {}),
          }
        : value.effective;
    } else if (mode === 'direct') {
      out[key] = includeProvenance
        ? {
            direct: value.direct,
            inherited: value.inherited,
            ...(value.unit ? { unit: value.unit } : {}),
          }
        : value.direct;
    } else {
      out[key] = includeProvenance
        ? value
        : { effective: value.effective, direct: value.direct, inherited: value.inherited };
    }
  }
  return out;
};

interface ResolvedProperties {
  target: string;
  uid: string;
  name?: string;
  properties: Record<string, unknown>;
  warnings: string[];
}

const resolveTableCellProperties = (
  archive: OpcArchive,
  resolved: ResolvedTarget,
  node: Element,
  options: {
    resolve?: ResolveMode;
    props?: string[];
    provenance?: boolean;
  },
  mode: ResolveMode,
  includeProvenance: boolean,
): Result<ResolvedProperties> => {
  const unexpected = (options.props ?? []).filter((key) => !TABLE_CELL_GET_KEYS.has(key));
  if (unexpected.length) {
    return err(
      'UNSUPPORTED_PROPERTY',
      `Unsupported tableCell properties: ${unexpected.join(', ')}`,
      [],
      {
        target: resolved.target,
        hint: 'Table cells support text, paragraph.align, fill, font.*, line.*, and padding.*.',
      },
    );
  }

  const text = textOf(node).replace(/\s+/g, ' ').trim();
  const textValue = prop(
    text || null,
    text || null,
    text
      ? { scope: 'local', target: resolved.target, path: 'text.value' }
      : { scope: 'default', target: resolved.target, path: 'text.value' },
  );
  const pPr = first(descendants(node, 'p')[0] ?? node, 'pPr');
  const align = attr(pPr, 'algn') ?? null;
  const alignValue = prop(
    align,
    align,
    align
      ? { scope: 'local', target: resolved.target, path: 'paragraph.align' }
      : { scope: 'default', target: resolved.target, path: 'paragraph.align' },
  );
  const chain = resolveStyleChain(archive, resolved.item.partUri);
  const themeColors = loadThemeColors(archive, chain.themePart);
  const themeFonts = loadThemeFonts(archive, chain.themePart);
  const tcPr = children(node).find((child) => child.localName === 'tcPr') ?? first(node, 'tcPr');
  const fill = readFillColor(tcPr, themeColors);
  const fillKind = prop(
    fill?.kind ?? null,
    fill?.kind ?? null,
    fill
      ? { scope: 'local', target: resolved.target, path: 'fill.kind' }
      : { scope: 'default', target: resolved.target, path: 'fill.kind' },
  );
  const fillColor = prop(
    fill?.color ?? null,
    fill?.color ?? null,
    fill?.color
      ? { scope: 'local', target: resolved.target, path: 'fill.color' }
      : { scope: 'default', target: resolved.target, path: 'fill.color' },
  );
  const fillAlias = prop(
    fill?.kind === 'none' ? 'none' : (fill?.color ?? null),
    fill?.kind === 'none' ? 'none' : (fill?.color ?? null),
    fill
      ? { scope: 'local', target: resolved.target, path: 'fill' }
      : { scope: 'default', target: resolved.target, path: 'fill' },
  );

  const directRPr = firstRunRPr(node);
  const directFont = readFontFromRPr(directRPr, themeFonts, themeColors);
  const fontProp = (
    key: keyof typeof directFont,
    propName: string,
    unit?: string,
  ): PropertyValue => {
    const value = directFont[key] ?? null;
    return prop(
      value,
      value,
      value !== null
        ? { scope: 'local', target: resolved.target, path: propName }
        : { scope: 'default', target: resolved.target, path: propName },
      unit,
    );
  };

  const borderSides = TABLE_CELL_BORDER_SIDES.map((side) =>
    tcPr ? children(tcPr).find((child) => child.localName === side) : undefined,
  );
  const presentBorders = borderSides.filter((side): side is Element => side !== undefined);
  let lineKind: string | null = null;
  let lineColor: string | null = null;
  let lineWidth: number | null = null;
  let lineScope: 'local' | 'default' = 'default';
  if (presentBorders.length > 0) {
    lineScope = 'local';
    const fills = presentBorders.map((ln) => readFillColor(ln, themeColors));
    const widths = presentBorders.map((ln) => {
      const w = attr(ln, 'w');
      return w !== undefined ? Number(w) / EMU_PER_PT : null;
    });
    const allNone = fills.every((f) => f?.kind === 'none');
    const colors = fills.map((f) => f?.color ?? null);
    const sameColor = colors.every((c) => c === colors[0]);
    const sameWidth = widths.every((w) => w === widths[0]);
    if (allNone) {
      lineKind = 'none';
      lineColor = null;
      lineWidth = null;
    } else {
      lineKind = 'solid';
      lineColor = sameColor ? (colors[0] ?? null) : null;
      lineWidth = sameWidth ? (widths[0] ?? null) : null;
    }
  }
  const lineSource = (path: string): PropertyValue['source'] =>
    lineScope === 'local'
      ? { scope: 'local', target: resolved.target, path }
      : { scope: 'default', target: resolved.target, path };

  const readPadding = (attrName: string, path: string): PropertyValue => {
    const raw = attr(tcPr, attrName);
    if (raw === undefined)
      return prop(null, null, { scope: 'default', target: resolved.target, path }, 'pt');
    const pt = Number(raw) / EMU_PER_PT;
    return prop(pt, pt, { scope: 'local', target: resolved.target, path }, 'pt');
  };

  const all: Record<string, PropertyValue> = {
    text: textValue,
    'text.value': textValue,
    'paragraph.align': alignValue,
    fill: fillAlias,
    'fill.kind': fillKind,
    'fill.color': fillColor,
    'font.size': fontProp('size', 'font.size', 'pt'),
    'font.family': fontProp('family', 'font.family'),
    'font.color': fontProp('color', 'font.color'),
    'font.weight': fontProp('weight', 'font.weight'),
    'font.italic': fontProp('italic', 'font.italic'),
    'line.kind': prop(lineKind, lineKind, lineSource('line.kind')),
    'line.color': prop(lineColor, lineColor, lineSource('line.color')),
    'line.width': prop(lineWidth, lineWidth, lineSource('line.width'), 'pt'),
    'padding.left': readPadding('marL', 'padding.left'),
    'padding.right': readPadding('marR', 'padding.right'),
    'padding.top': readPadding('marT', 'padding.top'),
    'padding.bottom': readPadding('marB', 'padding.bottom'),
  };
  return ok({
    target: resolved.target,
    uid: resolved.uid,
    ...(resolved.item.name ? { name: resolved.item.name } : {}),
    properties: filterProps(all, options.props, mode, includeProvenance),
    warnings: [],
  });
};

export function resolveProperties(
  archive: OpcArchive,
  resolved: ResolvedTarget,
  options: {
    resolve?: ResolveMode;
    props?: string[];
    provenance?: boolean;
  } = {},
): Result<ResolvedProperties> {
  const mode = options.resolve ?? 'both';
  const includeProvenance = options.provenance !== false;
  const warnings: string[] = [];
  const item = resolved.item;

  // Synthetic notes (no part yet): return empty text without reading an empty path.
  if (item.kind === 'notes' && (!item.partUri || !archive.getPart(item.partUri))) {
    const properties: Record<string, PropertyValue> = {
      'text.value': prop(null, null, {
        scope: 'default',
        target: resolved.target,
        path: 'text.value',
      }),
    };
    return ok({
      target: resolved.target,
      uid: resolved.uid,
      ...(item.name ? { name: item.name } : {}),
      properties: filterProps(properties, options.props, mode, includeProvenance),
      warnings,
    });
  }

  const doc = archive.readXml(item.partUri);
  const node = nodeFor(doc, item);

  if (item.kind === 'tableCell') {
    if (!node) {
      return err('ELEMENT_NOT_FOUND', 'Element XML node was not found', [], {
        target: resolved.target,
        hint: 'The indexed table cell has no matching tc in the slide XML.',
      });
    }
    return resolveTableCellProperties(archive, resolved, node, options, mode, includeProvenance);
  }

  if (!node) {
    if (item.kind === 'notes') {
      const properties: Record<string, PropertyValue> = {
        'text.value': prop(null, null, {
          scope: 'default',
          target: resolved.target,
          path: 'text.value',
        }),
      };
      return ok({
        target: resolved.target,
        uid: resolved.uid,
        ...(item.name ? { name: item.name } : {}),
        properties: filterProps(properties, options.props, mode, includeProvenance),
        warnings,
      });
    }
    warnings.push('Element XML node was not found; returning empty properties');
    return ok({
      target: resolved.target,
      uid: resolved.uid,
      ...(item.name ? { name: item.name } : {}),
      properties: {},
      warnings,
    });
  }

  if (
    item.kind === 'slide' ||
    item.kind === 'master' ||
    item.kind === 'layout' ||
    item.kind === 'theme'
  ) {
    const properties: Record<string, PropertyValue> = {
      name: prop(item.name ?? null, item.name ?? null, { scope: 'local', target: resolved.target }),
    };
    if (item.kind === 'theme')
      for (const key of ['colorScheme', 'owners', 'colors'])
        properties[key] = prop(item.payload?.[key] ?? null, item.payload?.[key] ?? null, {
          scope: 'local',
          path: item.partUri,
        });
    if (item.kind === 'master' || item.kind === 'layout') {
      const bg = readBackgroundFill(node);
      properties['fill.kind'] = prop(
        bg?.kind ?? null,
        bg?.kind ?? null,
        bg ? { scope: 'local', target: resolved.target, path: 'fill.kind' } : { scope: 'default' },
      );
      properties['fill.color'] = prop(
        bg?.color ?? null,
        bg?.color ?? null,
        bg?.color
          ? { scope: 'local', target: resolved.target, path: 'fill.color' }
          : { scope: 'default' },
      );
    }
    return ok({
      target: resolved.target,
      uid: resolved.uid,
      ...(item.name ? { name: item.name } : {}),
      properties: filterProps(properties, options.props, mode, includeProvenance),
      warnings,
    });
  }

  if (item.kind === 'notes') {
    const text = notesBodyText(doc).replace(/\s+/g, ' ').trim();
    const properties: Record<string, PropertyValue> = {
      'text.value': prop(text || null, text || null, {
        scope: 'local',
        target: resolved.target,
        path: 'text.value',
      }),
    };
    return ok({
      target: resolved.target,
      uid: resolved.uid,
      ...(item.name ? { name: item.name } : {}),
      properties: filterProps(properties, options.props, mode, includeProvenance),
      warnings,
    });
  }

  const chain = resolveStyleChain(archive, item.partUri);
  const themeColors = loadThemeColors(archive, chain.themePart);
  const themeFonts = loadThemeFonts(archive, chain.themePart);
  const all: Record<string, PropertyValue> = {};

  const name = attr(cNvPr(node), 'name') ?? null;
  all['name'] = prop(name, name, { scope: 'local', target: resolved.target, path: 'name' });

  const nvPr = first(node, 'nvPr');
  const hidden = attr(nvPr, 'hidden') === '1';
  all['visible'] = prop(!hidden, !hidden, {
    scope: 'local',
    target: resolved.target,
    path: 'visible',
  });

  const xfrm = readTransform(node);
  const placeholder = placeholderOf(node);
  const geometrySources: { shape: Element; scope: 'layout' | 'master'; target?: string }[] = [];
  if (placeholder)
    for (const [part, scope, target] of [
      [chain.layoutPart, 'layout', chain.layoutTarget],
      [chain.masterPart, 'master', chain.masterTarget],
    ] as const) {
      if (!part || !archive.getPart(part)) continue;
      const shape = findPlaceholderShape(archive.readXml(part), placeholder.type, placeholder.idx);
      if (shape) geometrySources.push({ shape, scope, ...(target ? { target } : {}) });
    }
  for (const [key, value] of Object.entries(xfrm)) {
    const unit = ['x', 'y', 'width', 'height'].includes(key)
      ? 'emu'
      : key === 'rotation'
        ? 'deg'
        : undefined;
    const inherited =
      value === null
        ? geometrySources.find((source) => readTransform(source.shape)[key] !== null)
        : undefined;
    all[key] = prop(
      inherited ? readTransform(inherited.shape)[key] : value,
      value,
      inherited
        ? {
            scope: inherited.scope,
            target: inherited.target,
            path: `placeholder:${placeholder?.idx ?? '0'}.${key}`,
          }
        : value === null
          ? { scope: 'default', path: 'unresolved-placeholder-geometry' }
          : { scope: 'local', target: resolved.target, path: key },
      unit,
    );
  }

  const spPr = directChild(node, 'spPr') ?? first(node, 'spPr');
  const directFill = readFillColor(spPr, themeColors);
  all['fill.kind'] = prop(
    directFill?.kind ?? null,
    directFill?.kind ?? null,
    directFill
      ? { scope: 'local', target: resolved.target, path: 'fill.kind' }
      : { scope: 'default' },
  );
  all['fill.color'] = prop(
    directFill?.color ?? null,
    directFill?.color ?? null,
    directFill?.color
      ? { scope: 'local', target: resolved.target, path: 'fill.color' }
      : { scope: 'default' },
  );
  all['fill.transparency'] = prop(
    directFill?.transparency ?? null,
    directFill?.transparency ?? null,
    directFill?.transparency !== null && directFill?.transparency !== undefined
      ? { scope: 'local', target: resolved.target, path: 'fill.transparency' }
      : { scope: 'default' },
  );

  const ln = spPr ? directChild(spPr, 'ln') : undefined;
  if (ln && directChild(ln, 'noFill')) {
    all['line.kind'] = prop('none', 'none', {
      scope: 'local',
      target: resolved.target,
      path: 'line.kind',
    });
    all['line.color'] = prop(null, null, {
      scope: 'local',
      target: resolved.target,
      path: 'line.color',
    });
    all['line.width'] = prop(
      null,
      null,
      { scope: 'local', target: resolved.target, path: 'line.width' },
      'pt',
    );
  } else if (ln) {
    const lineFill = readFillColor(ln, themeColors);
    const w = attr(ln, 'w');
    all['line.kind'] = prop('solid', 'solid', {
      scope: 'local',
      target: resolved.target,
      path: 'line.kind',
    });
    all['line.color'] = prop(lineFill?.color ?? null, lineFill?.color ?? null, {
      scope: 'local',
      target: resolved.target,
      path: 'line.color',
    });
    all['line.width'] = prop(
      w !== undefined ? Number(w) / EMU_PER_PT : null,
      w !== undefined ? Number(w) / EMU_PER_PT : null,
      { scope: 'local', target: resolved.target, path: 'line.width' },
      'pt',
    );
  } else {
    all['line.kind'] = prop(null, null, { scope: 'default' });
    all['line.color'] = prop(null, null, { scope: 'default' });
    all['line.width'] = prop(null, null, { scope: 'default' }, 'pt');
  }

  const text = textOf(node).replace(/\s+/g, ' ').trim();
  all['text.value'] = prop(text || null, text || null, {
    scope: 'local',
    target: resolved.target,
    path: 'text.value',
  });

  const directRPr = firstRunRPr(node);
  const directFont = readFontFromRPr(directRPr, themeFonts, themeColors);

  const ph = placeholderOf(node);
  let inheritedFont: ReturnType<typeof readFontFromRPr> = {};
  const inheritedSources: Partial<Record<keyof typeof directFont, PropertyValue['source']>> = {};
  const inherit = (font: typeof directFont, source: PropertyValue['source']) => {
    for (const key of Object.keys(font) as (keyof typeof directFont)[])
      if (inheritedFont[key] === undefined) inheritedSources[key] = source;
    inheritedFont = { ...font, ...inheritedFont };
  };

  if (!directFont.size || !directFont.family || !directFont.color) {
    // Try layout placeholder shape defRPr / list style, then master txStyles.
    if (ph && chain.layoutPart && archive.getPart(chain.layoutPart)) {
      const layoutDoc = archive.readXml(chain.layoutPart);
      const layoutShape = findPlaceholderShape(layoutDoc, ph.type, ph.idx);
      if (layoutShape) {
        const list = first(layoutShape, 'lstStyle');
        const paragraph = descendants(node, 'p')[0];
        const level = Number(attr(paragraph ? first(paragraph, 'pPr') : undefined, 'lvl') ?? 0);
        const candidates = [
          firstRunRPr(layoutShape),
          defRPrFromLevel(list ? directChild(list, `lvl${String(level + 1)}pPr`) : undefined),
          defRPrFromLevel(list ? directChild(list, 'defPPr') : undefined),
        ];
        for (const candidate of candidates) {
          const fromLayout = readFontFromRPr(candidate, themeFonts, themeColors);
          inherit(fromLayout, {
            scope: 'layout',
            target: chain.layoutTarget,
            path: `placeholder.lstStyle.level.${String(level)}.font`,
          });
        }
      }
    }
    if (chain.masterPart && archive.getPart(chain.masterPart)) {
      const masterDoc = archive.readXml(chain.masterPart);
      const styleKind = styleKindForPlaceholder(ph?.type);
      const level = txStyleLevel(masterDoc, styleKind, 0);
      const fromMaster = readFontFromRPr(defRPrFromLevel(level), themeFonts, themeColors);
      inherit(fromMaster, {
        scope: 'master',
        target: chain.masterTarget,
        path: `textStyles.${styleKind}.level.0.font`,
      });
      // Also match placeholder shape on master.
      if (ph) {
        const masterShape = findPlaceholderShape(masterDoc, ph.type, ph.idx);
        if (masterShape) {
          const masterRPr = firstRunRPr(masterShape);
          const fromMasterShape = readFontFromRPr(masterRPr, themeFonts, themeColors);
          inherit(fromMasterShape, {
            scope: 'master',
            target: chain.masterTarget,
            path: 'placeholder.font',
          });
        }
      }
    }
    if (!inheritedFont.family && themeFonts.minor) {
      inherit(
        { family: themeFonts.minor },
        { scope: 'theme', target: 'theme', path: 'fontScheme.minorFont' },
      );
    }
  }

  const mergeFont = (key: keyof typeof directFont, propName: string, unit?: string): void => {
    const direct = directFont[key] ?? null;
    const effective = (directFont[key] ?? inheritedFont[key] ?? null) as unknown;
    const source: PropertyValue['source'] | undefined =
      direct !== null
        ? { scope: 'local', target: resolved.target, path: propName }
        : inheritedFont[key] !== undefined
          ? (inheritedSources[key] ?? { scope: 'default' })
          : { scope: 'default' };
    // Refine path for master font.size
    const refined =
      source.scope === 'master' && propName.startsWith('font.')
        ? {
            ...source,
            path: `${source.path?.replace(/\.font$/, '') ?? 'textStyles.body.level.0'}.${propName}`,
          }
        : source;
    all[propName] = prop(effective, direct, refined, unit);
  };

  all['font.scripts'] = prop(fontDeclarations(archive, node, chain.themePart), null, {
    scope: 'theme',
    path: chain.themePart,
  });
  mergeFont('family', 'font.family');
  mergeFont('size', 'font.size', 'pt');
  mergeFont('weight', 'font.weight');
  mergeFont('italic', 'font.italic');
  mergeFont('underline', 'font.underline');
  mergeFont('color', 'font.color');

  const pPr = first(descendants(node, 'p')[0] ?? node, 'pPr');
  const align = attr(pPr, 'algn');
  const lvl = attr(pPr, 'lvl');
  all['paragraph.align'] = prop(
    align ?? null,
    align ?? null,
    align
      ? { scope: 'local', target: resolved.target, path: 'paragraph.align' }
      : { scope: 'default' },
  );
  all['paragraph.level'] = prop(
    lvl !== undefined ? Number(lvl) : 0,
    lvl !== undefined ? Number(lvl) : null,
    lvl !== undefined
      ? { scope: 'local', target: resolved.target, path: 'paragraph.level' }
      : { scope: 'default' },
  );

  const hlink = typeof item.payload?.['hyperlink'] === 'string' ? item.payload['hyperlink'] : null;
  all['hyperlink'] = prop(
    hlink,
    hlink,
    hlink ? { scope: 'local', target: resolved.target, path: 'hyperlink' } : { scope: 'default' },
  );

  const phType =
    typeof item.payload?.['placeholder'] === 'string' ? item.payload['placeholder'] : null;
  all['placeholder'] = prop(
    phType,
    phType,
    phType
      ? { scope: 'local', target: resolved.target, path: 'placeholder' }
      : { scope: 'default' },
  );

  if (item.kind === 'table') {
    const table = first(node, 'tbl');
    if (table) {
      const heights = children(table)
        .filter((n) => n.localName === 'tr')
        .map((row) => Number(row.getAttribute('h')));
      all['rowHeights'] = prop(
        heights,
        heights,
        { scope: 'local', target: resolved.target },
        'emu',
      );
    }
  }
  const geometry = readCustomGeometry(node);
  if (geometry)
    all['geometry'] = prop(geometry, geometry, { scope: 'local', target: resolved.target });
  if (item.kind === 'connector') {
    const routing =
      descendants(node, 'routing')
        .find((n) => n.namespaceURI === 'https://deckuse.dev/connector/1')
        ?.getAttribute('val') ?? 'preserve';
    all['routing'] = prop(routing, routing, { scope: 'local', target: resolved.target });
  }
  if (item.kind === 'connector')
    for (const [key, tag] of [
      ['start', 'stCxn'],
      ['end', 'endCxn'],
    ] as const) {
      const ref = first(node, tag);
      const value = ref
        ? {
            target: `slide:${String(resolved.slidePage)}/shape:${ref.getAttribute('id') ?? ''}`,
            site: Number(ref.getAttribute('idx')),
          }
        : null;
      all[key] = prop(value, value, { scope: 'local', target: resolved.target });
    }
  if (node.localName === 'sp')
    try {
      const sites = connectionSites(node);
      all['connectionPoints'] = prop(sites, sites, { scope: 'local', target: resolved.target });
    } catch {
      /* Unsupported geometry has no validated sites. */
    }
  const grad = first(node, 'gradFill');
  if (grad) {
    const value = {
      type: 'linearGradient',
      angle: Number(first(grad, 'lin')?.getAttribute('ang') ?? 0) / 60000,
      stops: descendants(grad, 'gs').map((gs) => ({
        position: Number(gs.getAttribute('pos')) / 100000,
        color: first(gs, 'srgbClr')?.getAttribute('val') ?? null,
        transparency: 100 - Number(first(gs, 'alpha')?.getAttribute('val') ?? 100000) / 1000,
      })),
    };
    all['fill'] = prop(value, value, { scope: 'local', target: resolved.target });
  }
  return ok({
    target: resolved.target,
    uid: resolved.uid,
    ...(name ? { name } : {}),
    properties: filterProps(all, options.props, mode, includeProvenance),
    warnings,
  });
}

/** Map Phase-1 dotted property names to legacy setProperties keys. */
export const mapDottedProperties = (
  properties: Record<string, unknown>,
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    switch (key) {
      case 'font.family':
        out['fontFamily'] = value;
        break;
      case 'font.size':
        out['fontSize'] = value;
        break;
      case 'font.weight':
        out['bold'] = value === 'bold' || value === true;
        break;
      case 'font.italic':
        out['italic'] = value;
        break;
      case 'font.underline':
        out['underline'] = value;
        break;
      case 'font.color':
        out['textColor'] = typeof value === 'string' ? value.replace(/^#/, '') : value;
        break;
      case 'fill.color':
        out['fill'] = typeof value === 'string' ? value.replace(/^#/, '') : value;
        break;
      case 'fill.kind':
        if (value === 'none') out['fill'] = 'none';
        break;
      case 'fill.transparency':
        // Stored via fill object when combined; ignore alone for now.
        break;
      case 'line.color':
      case 'line.kind':
      case 'line.width':
      case 'line.dash': {
        const line = (out['line'] as Record<string, unknown> | undefined) ?? {};
        if (key === 'line.color' && typeof value === 'string')
          line['color'] = value.replace(/^#/, '');
        else if (key === 'line.kind' && value === 'none') out['line'] = 'none';
        else if (key === 'line.width') line['width'] = value;
        else if (key === 'line.dash') line['dash'] = value;
        if (out['line'] !== 'none') out['line'] = { ...line };
        break;
      }
      case 'text.value':
        out['text'] = value;
        break;
      case 'name':
        out['name'] = value;
        break;
      case 'visible':
        out['hidden'] = value === false;
        break;
      case 'paragraph.align':
        out['paragraph.align'] = value;
        break;
      case 'paragraph.level':
        out['paragraph.level'] = typeof value === 'string' ? Number(value) : value;
        break;
      case 'bullet':
        out['bullet'] = value;
        break;
      case 'hyperlink':
        out['hyperlink'] = value === '' ? null : value;
        break;
      default:
        out[key] = value;
    }
  }
  // Combine fill.color + transparency
  if ('fill.color' in properties || 'fill.transparency' in properties) {
    const color = properties['fill.color'];
    const transparency = properties['fill.transparency'];
    if (typeof color === 'string') {
      out['fill'] =
        transparency !== undefined
          ? { type: 'solid', color: color.replace(/^#/, ''), transparency }
          : color.replace(/^#/, '');
    }
  }
  return out;
};
