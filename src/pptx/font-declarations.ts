import type { Element } from '@xmldom/xmldom';
import type { OpcArchive } from '../opc/index.js';
import { NS, children, descendants, first } from './xml.js';
/** Declarations and theme candidates only: never claims an installed/rendered font. */
export function fontDeclarations(archive: OpcArchive, node: Element, themePart?: string) {
  const theme = themePart && archive.getPart(themePart) ? archive.readXml(themePart) : undefined;
  return descendants(node, 'rPr')
    .filter((n) => n.namespaceURI === NS.a)
    .map((rPr, index) => {
      const language = rPr.getAttribute('lang') ?? undefined;
      const script =
        language?.startsWith('zh-TW') || language?.startsWith('zh-HK')
          ? 'Hant'
          : language?.startsWith('zh')
            ? 'Hans'
            : language?.startsWith('ja')
              ? 'Jpan'
              : language?.startsWith('ko')
                ? 'Hang'
                : undefined;
      const families = Object.fromEntries(
        ['latin', 'ea', 'cs'].map((kind) => {
          const declaration = children(rPr)
            .find((n) => n.namespaceURI === NS.a && n.localName === kind)
            ?.getAttribute('typeface');
          const token = declaration?.startsWith('+') ? declaration : undefined;
          const scheme = token?.startsWith('+mj-')
            ? 'majorFont'
            : token?.startsWith('+mn-')
              ? 'minorFont'
              : undefined;
          const block = theme && scheme ? first(theme, scheme) : undefined;
          const generic = block
            ? children(block)
                .find((n) => n.localName === kind)
                ?.getAttribute('typeface')
            : undefined;
          const supplemental =
            block && script
              ? children(block)
                  .find((n) => n.localName === 'font' && n.getAttribute('script') === script)
                  ?.getAttribute('typeface')
              : undefined;
          const candidate = token ? (generic?.length ? generic : supplemental) : declaration;
          return [
            kind,
            {
              declaration: declaration ?? null,
              themeToken: token ?? null,
              candidate: candidate?.length ? candidate : null,
              source: token ? 'theme-candidate' : declaration ? 'run-declaration' : 'unknown',
              ...(script ? { script } : {}),
              physicalFont: 'unverified',
            },
          ];
        }),
      );
      return { run: index, language: language ?? null, families };
    });
}
