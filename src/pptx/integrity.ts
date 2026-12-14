import { layoutImpact } from './placeholders.js';
import type { Node, Element } from '@xmldom/xmldom';
import type { Diagnostic } from '../core/index.js';
import type { OpcArchive } from '../opc/index.js';
import { NS, REL, children, descendants } from './xml.js';

const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
/** Use one compatibility branch, so mutually exclusive fallback objects are not counted twice. */
function activeElements(node: Node): Element[] {
  const result: Element[] = [];
  for (const child of children(node)) {
    if (child.namespaceURI === MC && child.localName === 'AlternateContent') {
      const branches = children(child);
      const selected =
        branches.find((n) => n.localName === 'Choice') ??
        branches.find((n) => n.localName === 'Fallback');
      if (selected) result.push(...activeElements(selected));
    } else {
      result.push(child, ...activeElements(child));
    }
  }
  return result;
}
function path(node: Element): string {
  const parent = node.parentNode;
  const index = parent
    ? children(parent)
        .filter((n) => n.nodeName === node.nodeName)
        .indexOf(node) + 1
    : 1;
  return `${parent?.nodeType === 1 ? path(parent as Element) : ''}/${node.nodeName}[${String(index)}]`;
}
export function animationReferences(doc: Node, ids: Set<string>) {
  return activeElements(doc)
    .filter(
      (n) =>
        n.namespaceURI === NS.p &&
        ['spTgt', 'bldP', 'bldDgm', 'bldOleChart', 'bldGraphic'].includes(n.localName ?? '') &&
        ids.has(n.getAttribute('spid') ?? ''),
    )
    .map((n) => ({ spid: n.getAttribute('spid'), path: path(n) }));
}
const placeholderTypes = new Set([
  'title',
  'body',
  'ctrTitle',
  'subTitle',
  'dt',
  'sldNum',
  'ftr',
  'hdr',
  'obj',
  'chart',
  'tbl',
  'clipArt',
  'dgm',
  'media',
  'sldImg',
  'pic',
]);
export function presentationIntegrity(archive: OpcArchive): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const pages = new Map<string, number>();
  if (archive.getPart('/ppt/presentation.xml'))
    descendants(archive.readXml('/ppt/presentation.xml'), 'sldId')
      .filter((n) => n.namespaceURI === NS.p)
      .forEach((n, index) => {
        const rel = archive
          .getRelationships('/ppt/presentation.xml')
          .find((r) => r.id === n.getAttributeNS(NS.r, 'id'));
        if (rel?.resolvedTarget) pages.set(rel.resolvedTarget, index + 1);
      });
  for (const part of archive.parts.values()) {
    if (!part.name.startsWith('/ppt/') || !part.name.endsWith('.xml')) continue;
    const doc = archive.readXml(part.name);
    const nodes = activeElements(doc);
    if (doc.documentElement?.namespaceURI === NS.p && doc.documentElement.localName === 'sld') {
      const layout = archive
        .getRelationships(part.name)
        .find((r) => r.type === REL.layout)?.resolvedTarget;
      if (layout && archive.getPart(layout))
        for (const object of layoutImpact(archive, part.name, layout).objects) {
          if (
            object.status !== 'matched' &&
            !['dt', 'ftr', 'hdr', 'sldNum', 'sldImg'].includes(object.type)
          )
            diagnostics.push({
              severity: 'warning',
              code: 'PLACEHOLDER_LAYOUT_MISMATCH',
              message: 'Placeholder has no unique compatible layout slot',
              details: {
                partUri: part.name,
                page: pages.get(part.name),
                target: `slide:${String(pages.get(part.name))}/shape:${object.shapeId ?? ''}`,
                layoutPart: layout,
                ...object,
              },
            });
        }
    }
    const add = (code: string, node: Element, details: Record<string, unknown>) =>
      diagnostics.push({
        severity: 'error',
        code,
        message: `${code} in ${part.name} at ${path(node)}`,
        details: { partUri: part.name, page: pages.get(part.name), path: path(node), ...details },
      });
    const ids = new Map<string, Element>();
    for (const n of nodes.filter((n) => n.namespaceURI === NS.p && n.localName === 'cNvPr')) {
      const id = n.getAttribute('id');
      if (!id) continue;
      const previous = ids.get(id);
      if (previous)
        add('DUPLICATE_SHAPE_ID', n, {
          id,
          names: [previous.getAttribute('name'), n.getAttribute('name')],
          paths: [path(previous), path(n)],
        });
      else ids.set(id, n);
    }
    for (const n of nodes.filter((n) => n.namespaceURI === NS.p)) {
      const name = n.localName;
      if (['spTgt', 'bldP', 'bldDgm', 'bldOleChart', 'bldGraphic'].includes(name ?? '')) {
        const spid = n.getAttribute('spid');
        if (spid && !ids.has(spid))
          add('DANGLING_ANIMATION_TARGET', n, { spid, referenceKind: name });
      }
      if (
        name === 'ph' &&
        n.hasAttribute('type') &&
        !placeholderTypes.has(n.getAttribute('type') ?? '')
      )
        add('INVALID_PLACEHOLDER_TYPE', n, {
          value: n.getAttribute('type'),
          allowed: [...placeholderTypes],
        });
      if (
        name === 'transition' &&
        n.hasAttribute('spd') &&
        !['slow', 'med', 'fast'].includes(n.getAttribute('spd') ?? '')
      )
        add('INVALID_TRANSITION_SPEED', n, {
          value: n.getAttribute('spd'),
          allowed: ['slow', 'med', 'fast'],
        });
      if (name === 'snd' && n.hasAttributeNS(NS.r, 'embed')) {
        const id = n.getAttributeNS(NS.r, 'embed');
        const rel = archive.getRelationships(part.name).find((r) => r.id === id);
        if (!rel) add('UNDECLARED_SOUND_RELATIONSHIP', n, { relationshipId: id });
        else if (rel.type !== REL.audio || rel.external)
          add('INVALID_SOUND_RELATIONSHIP', n, { relationshipId: id, type: rel.type });
      }
    }
  }
  return diagnostics;
}
