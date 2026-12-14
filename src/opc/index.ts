import { requireDefined } from '../required.js';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, posix, resolve } from 'node:path';
import { DOMParser, XMLSerializer, type Document, type Element, type Node } from '@xmldom/xmldom';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';

export interface OpcLimits {
  readonly maxEntries: number;
  readonly maxEntrySize: number;
  readonly maxTotalSize: number;
}
export const DEFAULT_OPC_LIMITS: OpcLimits = {
  maxEntries: 10_000,
  maxEntrySize: 1024 * 1024 * 1024,
  maxTotalSize: 4 * 1024 * 1024 * 1024,
};
export interface OpcPart {
  readonly name: string;
  mediaType: string;
  data: Uint8Array;
}
export interface OpcRelationship {
  readonly id: string;
  readonly type: string;
  readonly target: string;
  readonly external: boolean;
  readonly resolvedTarget?: string;
}
export interface ContentTypes {
  readonly defaults: Map<string, string>;
  readonly overrides: Map<string, string>;
}

const decoder = new TextDecoder();
const encoder = new TextEncoder();
const XML_DANGEROUS = /<!DOCTYPE|<!ENTITY/i;

/**
 * Decode OPC XML part bytes. OOXML allows UTF-8 or UTF-16; many real-world
 * PPTX files ship almost every part as UTF-16 BE/LE with a BOM.
 */
export const decodeXmlBytes = (data: Uint8Array): string => {
  if (data.length >= 2) {
    const b0 = requireDefined(data[0]);
    const b1 = requireDefined(data[1]);
    // UTF-16 BE BOM
    if (b0 === 0xfe && b1 === 0xff) return new TextDecoder('utf-16be').decode(data);
    // UTF-16 LE BOM (UTF-32 LE also starts FF FE, but OOXML does not use it)
    if (b0 === 0xff && b1 === 0xfe) return new TextDecoder('utf-16le').decode(data);
  }
  return decoder.decode(data);
};

/** After decoding to a JS string, drop a leading U+FEFF so parsers see the decl. */
const stripBomChar = (xml: string): string => (xml.charCodeAt(0) === 0xfeff ? xml.slice(1) : xml);

/**
 * Bytes we emit are always UTF-8; rewrite a stale encoding= in the XML decl.
 */
const withUtf8EncodingDecl = (xml: string): string =>
  xml.replace(/^(\s*<\?xml\b[^?]*?)\bencoding\s*=\s*(['"])[^'"]*\2/i, `$1encoding=$2UTF-8$2`);

export const normalizePartName = (name: string): string => {
  if (name.includes('\0')) throw new Error('OPC part name contains NUL');
  const slash = name.replaceAll(/\\+/g, '/');
  const segments = slash.split('/');
  if (segments.some((segment) => segment === '..'))
    throw new Error('OPC part name cannot escape package root');
  return `/${segments.filter((segment) => segment && segment !== '.').join('/')}`;
};

/**
 * True if any part path in `parts` matches `name` ignoring case.
 * Prefer this free function over `archive.hasPartIgnoreCase` when allocating
 * media names — it only needs a `parts` map, so it stays safe across opc
 * package versions that predate the instance method (npm pptx@1.2.x + opc@1.1.0).
 */
export const partExistsIgnoreCase = (
  parts: ReadonlyMap<string, unknown> | { keys(): IterableIterator<string> },
  name: string,
): boolean => {
  const needle = normalizePartName(name).toLowerCase();
  for (const key of parts.keys()) {
    if (key.toLowerCase() === needle) return true;
  }
  return false;
};
export type XmlDocument = Document & { documentElement: Element };
export const parseXml = (input: string | Uint8Array): XmlDocument => {
  const xml = stripBomChar(typeof input === 'string' ? input : decodeXmlBytes(input));
  if (XML_DANGEROUS.test(xml)) throw new Error('XML DTD and entities are not allowed');
  let error = '';
  const document = new DOMParser({
    errorHandler: (level: string, message: string) => {
      if (level !== 'warning') error ||= message;
    },
  }).parseFromString(xml, 'application/xml');
  if (error || document.getElementsByTagName('parsererror').length)
    throw new Error(`Invalid XML: ${error || 'parser error'}`);
  if (!document.documentElement) throw new Error('Invalid XML: missing document element');
  return document as XmlDocument;
};
/**
 * True for OPC parts that are XML text and safe to pretty-print.
 *
 * IMPORTANT: do not use `mediaType.includes('xml')` — every
 * `application/vnd.openxmlformats-...` type contains that substring, including
 * binary containers like `.xlsx` embeddings (`spreadsheetml.sheet`). Pretty-
 * printing those corrupts the ZIP and makes PowerPoint demand a repair.
 */
const isXmlPart = (part: OpcPart): boolean => {
  const name = part.name.toLowerCase();
  if (name.endsWith('.xml') || name.endsWith('.rels')) return true;
  // Nested Office packages and other binaries under embeddings/media.
  if (
    name.endsWith('.xlsx') ||
    name.endsWith('.xlsm') ||
    name.endsWith('.docx') ||
    name.endsWith('.pptx') ||
    name.endsWith('.bin') ||
    name.includes('/embeddings/') ||
    name.includes('/media/')
  )
    return false;
  const mt = part.mediaType.toLowerCase();
  return mt === 'application/xml' || mt === 'text/xml' || mt.endsWith('+xml');
};

/**
 * Pretty-print XML for readable git diffs without changing the infoset.
 *
 * Rules:
 * - Never inject or strip character data inside text nodes (e.g. `a:t`).
 * - Elements with direct text / mixed content stay on one line (exact join).
 * - Empty or whitespace-only text elements stay inline (`<a:t> </a:t>` preserved).
 * - Only element-only children get newline + indent; inter-element whitespace is dropped.
 */
export const prettyPrintXml = (source: string): string => {
  const trimmed = source.trim();
  if (!trimmed) return '\n';

  const tokens = trimmed.match(/<[^>]+>|[^<]+/g);
  if (!tokens) return `${trimmed}\n`;

  const isClose = (t: string) => t.startsWith('</');
  const isPiOrDecl = (t: string) => t.startsWith('<?') || t.startsWith('<!');
  const isSelfClosing = (t: string) => /^<[^!?/][^>]*\/>$/.test(t);
  const isOpen = (t: string) =>
    t.startsWith('<') && !isClose(t) && !isPiOrDecl(t) && !isSelfClosing(t);
  const isText = (t: string) => !t.startsWith('<');
  const isWsText = (t: string) => isText(t) && /^\s*$/.test(t);

  const findClose = (openIdx: number): number => {
    let depth = 0;
    for (let j = openIdx; j < tokens.length; j++) {
      const t = requireDefined(tokens[j]);
      if (isOpen(t)) depth += 1;
      else if (isClose(t)) {
        depth -= 1;
        if (depth === 0) return j;
      }
    }
    return -1;
  };

  /** Classify direct content of tokens[openIdx..closeIdx]. */
  const classify = (openIdx: number, closeIdx: number): 'elements' | 'preserve' => {
    let depth = 0;
    let hasElement = false;
    let hasSignificantText = false;
    let hasWsOnlyText = false;
    for (let j = openIdx + 1; j < closeIdx; j++) {
      const t = requireDefined(tokens[j]);
      if (isOpen(t)) {
        if (depth === 0) hasElement = true;
        depth += 1;
      } else if (isSelfClosing(t)) {
        if (depth === 0) hasElement = true;
      } else if (isClose(t)) {
        depth -= 1;
      } else if (isText(t) && depth === 0) {
        if (isWsText(t)) hasWsOnlyText = true;
        else hasSignificantText = true;
      }
    }
    // Mixed content, leaf text, or ws-only text leaf: keep exact character data.
    if (hasSignificantText || hasWsOnlyText) return 'preserve';
    if (hasElement) return 'elements';
    // Truly empty `<tag></tag>` — keep inline so we don't invent a text node.
    return 'preserve';
  };

  const lines: string[] = [];

  const emitElement = (openIdx: number, closeIdx: number, indent: number): void => {
    const pad = '  '.repeat(indent);
    const open = requireDefined(tokens[openIdx]);
    const close = requireDefined(tokens[closeIdx]);
    if (classify(openIdx, closeIdx) === 'preserve') {
      lines.push(`${pad}${tokens.slice(openIdx, closeIdx + 1).join('')}`);
      return;
    }
    lines.push(`${pad}${open}`);
    let j = openIdx + 1;
    while (j < closeIdx) {
      const t = requireDefined(tokens[j]);
      if (isWsText(t)) {
        j += 1;
        continue;
      }
      if (isPiOrDecl(t) || isSelfClosing(t)) {
        lines.push(`${'  '.repeat(indent + 1)}${t}`);
        j += 1;
        continue;
      }
      if (isOpen(t)) {
        const childClose = findClose(j);
        if (childClose === -1 || childClose > closeIdx) {
          lines.push(`${'  '.repeat(indent + 1)}${t}`);
          j += 1;
          continue;
        }
        emitElement(j, childClose, indent + 1);
        j = childClose + 1;
        continue;
      }
      // Unexpected token inside element-only content — preserve without indent injection.
      if (isText(t)) {
        lines.push(t);
        j += 1;
        continue;
      }
      j += 1;
    }
    lines.push(`${pad}${close}`);
  };

  let i = 0;
  while (i < tokens.length) {
    const token = requireDefined(tokens[i]);
    if (isPiOrDecl(token) || isSelfClosing(token)) {
      lines.push(token);
      i += 1;
      continue;
    }
    if (isOpen(token)) {
      const closeIdx = findClose(i);
      if (closeIdx === -1) {
        lines.push(token);
        i += 1;
        continue;
      }
      emitElement(i, closeIdx, 0);
      i = closeIdx + 1;
      continue;
    }
    if (isText(token)) {
      if (!isWsText(token)) lines.push(token);
      i += 1;
      continue;
    }
    if (isClose(token)) {
      lines.push(token);
      i += 1;
      continue;
    }
    i += 1;
  }

  return `${lines.join('\n')}\n`;
};

export const formatXmlBytes = (data: Uint8Array): Uint8Array => {
  try {
    return encoder.encode(withUtf8EncodingDecl(prettyPrintXml(stripBomChar(decodeXmlBytes(data)))));
  } catch {
    return data;
  }
};

export const serializeXml = (document: Node): Uint8Array =>
  formatXmlBytes(encoder.encode(new XMLSerializer().serializeToString(document)));

export const relationshipPartName = (source: string): string => {
  if (source === '/') return '/_rels/.rels';
  const normalized = normalizePartName(source);
  return `${posix.dirname(normalized)}/_rels/${posix.basename(normalized)}.rels`;
};
export const resolveRelationshipTarget = (source: string, target: string): string => {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return target;
  const decoded = decodeURIComponent(target.split('#')[0] ?? target);
  const base = source === '/' ? '/' : `${posix.dirname(normalizePartName(source))}/`;
  return normalizePartName(posix.resolve(base, decoded));
};
const attr = (element: Element, name: string): string => element.getAttribute(name) ?? '';

export class OpcArchive {
  readonly parts = new Map<string, OpcPart>();
  readonly relationships = new Map<string, OpcRelationship[]>();
  readonly contentTypes: ContentTypes = { defaults: new Map(), overrides: new Map() };
  readonly originalDigests = new Map<string, string>();
  private readonly dirtyParts = new Set<string>();

  /** Clear the set of parts mutated since the last markClean (used for changedParts). */
  markClean(): void {
    this.dirtyParts.clear();
  }

  /** Part names touched by setPart / deletePart / setRelationships since markClean. */
  getDirtyParts(): string[] {
    return [...this.dirtyParts].sort();
  }

  private touch(name: string): void {
    this.dirtyParts.add(normalizePartName(name));
  }

  static async openDirectory(
    path: string,
    limitsInput: Partial<OpcLimits> = {},
  ): Promise<OpcArchive> {
    const limits = { ...DEFAULT_OPC_LIMITS, ...limitsInput };
    const archive = new OpcArchive();
    let total = 0;
    const walk = async (dir: string, prefix = ''): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        const absolute = resolve(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(absolute, relative);
          continue;
        }
        if (!entry.isFile()) continue;
        if (archive.parts.size >= limits.maxEntries)
          throw new Error(`OPC entry limit exceeded: ${String(archive.parts.size)}`);
        const name = normalizePartName(`/${relative.replaceAll('\\', '/')}`);
        if (archive.parts.has(name)) throw new Error(`Duplicate OPC entry: ${name}`);
        const data = await readFile(absolute);
        if (data.length > limits.maxEntrySize) throw new Error(`OPC entry too large: ${name}`);
        total += data.length;
        if (total > limits.maxTotalSize)
          throw new Error('OPC total uncompressed size limit exceeded');
        archive.parts.set(name, { name, mediaType: 'application/octet-stream', data });
        archive.originalDigests.set(name, createHash('sha256').update(data).digest('hex'));
      }
    };
    await walk(resolve(path));
    if (!archive.parts.size) throw new Error('OPC directory is empty');
    archive.loadMetadata();
    return archive;
  }
  static async openFile(path: string, limits: Partial<OpcLimits> = {}): Promise<OpcArchive> {
    return OpcArchive.open(await readFile(path), limits);
  }
  static async open(bytes: Uint8Array, limitsInput: Partial<OpcLimits> = {}): Promise<OpcArchive> {
    const limits = { ...DEFAULT_OPC_LIMITS, ...limitsInput };
    const archive = new OpcArchive();
    const reader = new ZipReader(new Uint8ArrayReader(bytes));
    try {
      const entries = await reader.getEntries();
      if (entries.length > limits.maxEntries)
        throw new Error(`ZIP entry limit exceeded: ${String(entries.length)}`);
      let total = 0;
      for (const entry of entries) {
        if (entry.directory) continue;
        const name = normalizePartName(entry.filename);
        if (name.slice(1) !== entry.filename.replaceAll('\\', '/'))
          throw new Error(`Unsafe ZIP entry path: ${entry.filename}`);
        if (archive.parts.has(name)) throw new Error(`Duplicate ZIP entry: ${name}`);
        if (entry.uncompressedSize > limits.maxEntrySize)
          throw new Error(`ZIP entry too large: ${name}`);
        total += entry.uncompressedSize;
        if (total > limits.maxTotalSize)
          throw new Error('ZIP total uncompressed size limit exceeded');
        const data = await entry.getData(new Uint8ArrayWriter());
        if (data.length > limits.maxEntrySize) throw new Error(`ZIP entry too large: ${name}`);
        archive.parts.set(name, { name, mediaType: 'application/octet-stream', data });
        archive.originalDigests.set(name, createHash('sha256').update(data).digest('hex'));
      }
    } finally {
      await reader.close();
    }
    archive.loadMetadata();
    return archive;
  }
  private loadMetadata(): void {
    const ct = this.parts.get('/[Content_Types].xml');
    if (!ct) throw new Error('OPC package is missing [Content_Types].xml');
    const ctDoc = parseXml(ct.data);
    for (const node of Array.from(ctDoc.documentElement.childNodes)) {
      if (node.nodeType !== 1) continue;
      const element = node as Element;
      if (element.localName === 'Default')
        this.contentTypes.defaults.set(
          attr(element, 'Extension').toLowerCase(),
          attr(element, 'ContentType'),
        );
      if (element.localName === 'Override')
        this.contentTypes.overrides.set(
          normalizePartName(attr(element, 'PartName')),
          attr(element, 'ContentType'),
        );
    }
    for (const part of this.parts.values()) {
      part.mediaType =
        this.contentTypes.overrides.get(part.name) ??
        this.contentTypes.defaults.get(posix.extname(part.name).slice(1).toLowerCase()) ??
        'application/octet-stream';
      if (!part.name.endsWith('.rels')) continue;
      const source =
        part.name === '/_rels/.rels'
          ? '/'
          : normalizePartName(part.name.replace('/_rels/', '/').replace(/\.rels$/, ''));
      const doc = parseXml(part.data);
      const rels: OpcRelationship[] = [];
      for (const node of Array.from(doc.documentElement.childNodes))
        if (node.nodeType === 1) {
          const element = node as Element;
          const external = attr(element, 'TargetMode').toLowerCase() === 'external';
          const target = attr(element, 'Target');
          rels.push({
            id: attr(element, 'Id'),
            type: attr(element, 'Type'),
            target,
            external,
            ...(external ? {} : { resolvedTarget: resolveRelationshipTarget(source, target) }),
          });
        }
      this.relationships.set(source, rels);
    }
  }
  getPart(name: string): OpcPart | undefined {
    return this.parts.get(normalizePartName(name));
  }
  /**
   * True if any part path matches `name` ignoring case.
   * PPTX packages must stay portable to case-insensitive filesystems (macOS
   * default); allocating `media1.mp4` beside `media1.MP4` makes PowerPoint
   * prompt to repair when the ZIP entries collide on extract.
   */
  hasPartIgnoreCase(name: string): boolean {
    return partExistsIgnoreCase(this.parts, name);
  }
  readXml(name: string): Document {
    const part = this.getPart(name);
    if (!part) throw new Error(`OPC part not found: ${name}`);
    return parseXml(part.data);
  }
  writeXml(name: string, document: Node, mediaType?: string): void {
    const normalized = normalizePartName(name);
    // Prefer an explicit type, then a recorded Override — never promote the
    // extension Default (e.g. application/xml) into an Override via getPart().
    const resolved =
      mediaType ?? this.contentTypes.overrides.get(normalized) ?? 'application/octet-stream';
    this.setPart(normalized, serializeXml(document), resolved);
  }
  setPart(name: string, data: Uint8Array, mediaType = 'application/octet-stream'): void {
    const normalized = normalizePartName(name);
    const beforeOverride = this.contentTypes.overrides.get(normalized);
    this.parts.set(normalized, { name: normalized, mediaType, data });
    // Prefer Default Extension over per-part Override when they already match
    // (e.g. .rels). Promoting Defaults into Overrides makes some Office builds
    // treat the package as damaged.
    const ext = posix.extname(normalized).slice(1).toLowerCase();
    const byDefault = ext ? this.contentTypes.defaults.get(ext) : undefined;
    if (mediaType === 'application/octet-stream') {
      this.contentTypes.overrides.delete(normalized);
    } else if (byDefault === mediaType) {
      this.contentTypes.overrides.delete(normalized);
    } else {
      this.contentTypes.overrides.set(normalized, mediaType);
    }
    this.touch(normalized);
    const afterOverride = this.contentTypes.overrides.get(normalized);
    if (beforeOverride !== afterOverride) this.touch('/[Content_Types].xml');
  }
  deletePart(name: string): boolean {
    const normalized = normalizePartName(name);
    const hadOverride = this.contentTypes.overrides.has(normalized);
    const relsName = relationshipPartName(normalized);
    const hadRels = this.parts.has(relsName);
    this.contentTypes.overrides.delete(normalized);
    this.relationships.delete(normalized);
    this.parts.delete(relsName);
    const removed = this.parts.delete(normalized);
    if (removed) this.touch(normalized);
    if (hadRels) this.touch(relsName);
    if (hadOverride) this.touch('/[Content_Types].xml');
    return removed;
  }
  originalDigest(name: string): string | undefined {
    return this.originalDigests.get(normalizePartName(name));
  }
  isUnmodified(name: string): boolean {
    const normalized = normalizePartName(name);
    const original = this.originalDigests.get(normalized);
    const part = this.parts.get(normalized);
    return (
      original !== undefined &&
      part !== undefined &&
      createHash('sha256').update(part.data).digest('hex') === original
    );
  }
  getRelationships(source = '/'): readonly OpcRelationship[] {
    return this.relationships.get(normalizePartName(source)) ?? [];
  }
  setRelationships(source: string, relationships: readonly OpcRelationship[]): void {
    const normalized = source === '/' ? '/' : normalizePartName(source);
    this.relationships.set(normalized, [...relationships]);
    const doc = parseXml(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>',
    );
    for (const relationship of relationships) {
      const element = doc.createElementNS(doc.documentElement.namespaceURI, 'Relationship');
      element.setAttribute('Id', relationship.id);
      element.setAttribute('Type', relationship.type);
      element.setAttribute('Target', relationship.target);
      if (relationship.external) element.setAttribute('TargetMode', 'External');
      doc.documentElement.appendChild(element);
    }
    this.setPart(
      relationshipPartName(normalized),
      serializeXml(doc),
      'application/vnd.openxmlformats-package.relationships+xml',
    );
  }
  contentTypeNormalizationReport() {
    return [...this.contentTypes.overrides].flatMap(([partName, contentType]) => {
      const reason = !this.parts.has(partName)
        ? 'missing-part'
        : this.contentTypes.defaults.get(posix.extname(partName).slice(1).toLowerCase()) ===
            contentType
          ? 'redundant-default'
          : undefined;
      return reason ? [{ partName, contentType, reason }] : [];
    });
  }
  private syncContentTypes(): void {
    const doc = parseXml(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    );
    for (const [extension, contentType] of [...this.contentTypes.defaults].sort()) {
      const element = doc.createElementNS(doc.documentElement.namespaceURI, 'Default');
      element.setAttribute('Extension', extension);
      element.setAttribute('ContentType', contentType);
      doc.documentElement.appendChild(element);
    }
    for (const [partName, contentType] of [...this.contentTypes.overrides].sort()) {
      if (!this.parts.has(partName)) continue;
      // Drop Overrides that duplicate an extension Default (common for .rels /
      // .xml after relationship rewrites).
      const ext = posix.extname(partName).slice(1).toLowerCase();
      const byDefault = ext ? this.contentTypes.defaults.get(ext) : undefined;
      if (byDefault === contentType) {
        this.contentTypes.overrides.delete(partName);
        continue;
      }
      const element = doc.createElementNS(doc.documentElement.namespaceURI, 'Override');
      element.setAttribute('PartName', partName);
      element.setAttribute('ContentType', contentType);
      doc.documentElement.appendChild(element);
    }
    this.parts.set('/[Content_Types].xml', {
      name: '/[Content_Types].xml',
      mediaType: 'application/xml',
      data: serializeXml(doc),
    });
  }
  async toUint8Array(): Promise<Uint8Array> {
    this.syncContentTypes();
    const writer = new Uint8ArrayWriter();
    const zip = new ZipWriter(writer, { bufferedWrite: true, keepOrder: true });
    for (const part of this.parts.values())
      await zip.add(part.name.slice(1), new Uint8ArrayReader(part.data), {
        level: isXmlPart(part) && !part.mediaType.toLowerCase().startsWith('image/') ? 5 : 0,
      });
    return zip.close();
  }
  async writeDirectory(path: string, overwrite = false): Promise<void> {
    const destination = resolve(path);
    if (!overwrite) {
      try {
        await stat(destination);
        throw new Error(`Destination exists: ${destination}`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    const temporary = `${destination}.${randomUUID()}.tmp`;
    try {
      await this.writeDirectoryContents(temporary);
      await rm(destination, { recursive: true, force: true });
      await rename(temporary, destination);
    } catch (error) {
      await rm(temporary, { recursive: true, force: true });
      throw error;
    }
  }
  /** Write in place. The caller must own this directory and handle failure cleanup. */
  async writeDirectoryContents(path: string): Promise<void> {
    // Keep source/[Content_Types].xml in sync with in-memory overrides so the
    // next openDirectory() does not fall back to Default Extension="xml".
    this.syncContentTypes();
    const paths = new Map<string, { spelling: string; isPart: boolean }>();
    for (const part of this.parts.values()) {
      const segments = part.name.slice(1).split('/');
      for (let depth = 1; depth <= segments.length; depth++) {
        const spelling = segments.slice(0, depth).join('/');
        const key = spelling.normalize('NFC').toLowerCase();
        const isPart = depth === segments.length;
        const previous = paths.get(key);
        if (previous && (previous.spelling !== spelling || previous.isPart !== isPart))
          throw new Error(`OPC extraction paths collide: ${previous.spelling} and ${spelling}`);
        paths.set(key, { spelling, isPart });
      }
    }
    for (const part of this.parts.values()) {
      const file = resolve(path, part.name.slice(1));
      await mkdir(dirname(file), { recursive: true });
      const data = isXmlPart(part) ? formatXmlBytes(part.data) : part.data;
      await writeFile(file, data);
    }
  }
  async writeFile(
    path: string,
    overwrite = false,
    cleanup: (staging: string) => Promise<unknown> = (staging) => rm(staging, { force: true }),
  ): Promise<void> {
    const destination = resolve(path);
    await mkdir(dirname(destination), { recursive: true });
    if (!overwrite) {
      try {
        await readFile(destination);
        throw new Error(`Destination exists: ${destination}`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    const temporary = `${destination}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, await this.toUint8Array(), { flag: 'wx' });
      await rename(temporary, destination);
    } catch (error) {
      await cleanup(temporary);
      throw error;
    }
  }
}

export async function snapshotArchive(
  archive: OpcArchive,
  outputPath: string,
  cleanup?: (staging: string) => Promise<unknown>,
): Promise<{ checksum: string }> {
  await archive.writeFile(outputPath, true, cleanup);
  const bytes = await readFile(resolve(outputPath));
  return { checksum: createHash('sha256').update(bytes).digest('hex') };
}
