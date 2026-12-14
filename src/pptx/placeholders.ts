import type { Document } from '@xmldom/xmldom';
import type { OpcArchive } from '../opc/index.js';
import { NS, REL, descendants, first, textOf } from './xml.js';
export function placeholderSlots(doc: Document) {
  return descendants(doc)
    .filter(
      (n) =>
        n.namespaceURI === NS.p &&
        ['sp', 'pic', 'graphicFrame', 'cxnSp'].includes(n.localName ?? ''),
    )
    .flatMap((shape) => {
      const ph = descendants(shape, 'ph').find((n) => n.namespaceURI === NS.p);
      if (!ph) return [];
      return [
        {
          shape,
          ph,
          idx: ph.getAttribute('idx') ?? '0',
          type: ph.getAttribute('type') ?? 'obj',
          id: first(shape, 'cNvPr')?.getAttribute('id'),
          hasContent: !!textOf(shape).trim(),
          localGeometry: !!first(shape, 'xfrm'),
        },
      ];
    });
}
export function layoutImpact(archive: OpcArchive, slidePart: string, layoutPart: string) {
  const source = placeholderSlots(archive.readXml(slidePart));
  const candidates = placeholderSlots(archive.readXml(layoutPart));
  const used = new Set<string>();
  const objects = source.map((slot) => {
    const matching = candidates.filter((c) => c.idx === slot.idx);
    if (matching.length === 1) used.add(slot.idx);
    return {
      shapeId: slot.id,
      idx: slot.idx,
      type: slot.type,
      hasContent: slot.hasContent,
      localGeometry: slot.localGeometry,
      status:
        matching.length === 0
          ? 'unmatched'
          : matching.length > 1
            ? 'conflict'
            : matching[0]?.type !== slot.type
              ? 'type-mismatch'
              : 'matched',
      candidates: matching.map((c) => ({ idx: c.idx, type: c.type })),
    };
  });
  return {
    originalLayout: archive.getRelationships(slidePart).find((r) => r.type === REL.layout)
      ?.resolvedTarget,
    targetLayout: layoutPart,
    objects,
    newSlots: candidates.filter((c) => !used.has(c.idx)).map((c) => ({ idx: c.idx, type: c.type })),
  };
}
export function instantiatePlaceholders(
  archive: OpcArchive,
  slidePart: string,
  layoutPart: string,
) {
  const doc = archive.readXml(slidePart);
  const tree = first(doc, 'spTree');
  if (!tree) throw new Error('Slide has no shape tree');
  let id = 2;
  for (const slot of placeholderSlots(archive.readXml(layoutPart))) {
    if (['dt', 'ftr', 'hdr', 'sldNum', 'sldImg'].includes(slot.type)) continue;
    const shape = doc.createElementNS(NS.p, 'p:sp');
    const nv = doc.createElementNS(NS.p, 'p:nvSpPr');
    const c = doc.createElementNS(NS.p, 'p:cNvPr');
    c.setAttribute('id', String(id++));
    c.setAttribute('name', `${slot.type} ${slot.idx}`);
    nv.appendChild(c);
    nv.appendChild(doc.createElementNS(NS.p, 'p:cNvSpPr'));
    const properties = doc.createElementNS(NS.p, 'p:nvPr');
    properties.appendChild(doc.importNode(slot.ph, true));
    nv.appendChild(properties);
    shape.appendChild(nv);
    shape.appendChild(doc.createElementNS(NS.p, 'p:spPr'));
    const text = doc.createElementNS(NS.p, 'p:txBody');
    for (const name of ['bodyPr', 'lstStyle', 'p'])
      text.appendChild(doc.createElementNS(NS.a, `a:${name}`));
    shape.appendChild(text);
    tree.appendChild(shape);
  }
  archive.writeXml(slidePart, doc);
}
