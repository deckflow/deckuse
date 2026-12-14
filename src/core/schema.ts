import { commentWrites, revisionWrites, reviewReads } from '../review/schema.js';
import { z } from 'zod';

export const PROTOCOL_VERSION = '2.0' as const;
export const protocolVersionSchema = z.literal(PROTOCOL_VERSION);

export const errorCodeSchema = z.enum([
  'INVALID_COMMAND',
  'UNSUPPORTED_VERSION',
  'WORKSPACE_NOT_FOUND',
  'DOCUMENT_NOT_FOUND',
  'ELEMENT_NOT_FOUND',
  'TARGET_NOT_FOUND',
  'AMBIGUOUS_REFERENCE',
  'AMBIGUOUS_NAME',
  'FORMAT_NOT_SUPPORTED',
  'FORMAT_NOT_IMPLEMENTED',
  'VALIDATION_FAILED',
  'TRANSACTION_CONFLICT',
  'UNSUPPORTED_CAPABILITY',
  'UNSUPPORTED_PROPERTY',
  'IO_ERROR',
  'WORKSPACE_NOT_EMPTY',
  'RECOVERY_REQUIRED',
  'UPSTREAM_ERROR',
  'INTERNAL_ERROR',
]);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

export const diagnosticSchema = z
  .object({
    severity: z.enum(['info', 'warning', 'error']),
    code: z.string().min(1),
    message: z.string().min(1),
    path: z.array(z.union([z.string(), z.number().int().nonnegative()])).optional(),
    details: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type Diagnostic = z.infer<typeof diagnosticSchema>;

export const elementRefSchema = z
  .object({
    documentId: z.string().min(1),
    elementId: z.string().min(1).optional(),
    path: z.string().min(1).optional(),
    revision: z.string().min(1).optional(),
  })
  .strict()
  .refine((value) => value.elementId !== undefined || value.path !== undefined, {
    message: 'elementId or path is required',
  });
export type ElementRef = z.infer<typeof elementRefSchema>;

/** Phase-1 semantic address, e.g. slide:6/shape:7 or slide:6/shape:title/text */
export const targetPathSchema = z.string().min(1);
export type TargetPath = z.infer<typeof targetPathSchema>;

/** EMU number, or unit string (`120px`, `5%`, `1.5in`, …). Bare numbers are EMU. */
export const lengthValueSchema = z.union([z.number(), z.string().min(1)]);
export type LengthValue = z.infer<typeof lengthValueSchema>;

export const transformSchema = z
  .object({
    x: lengthValueSchema.optional(),
    y: lengthValueSchema.optional(),
    width: lengthValueSchema.optional(),
    height: lengthValueSchema.optional(),
    rotation: z.number().optional(),
    flipHorizontal: z.boolean().optional(),
    flipVertical: z.boolean().optional(),
  })
  .strict();
export type Transform = z.infer<typeof transformSchema>;

export const textRunSchema = z
  .object({
    text: z.string(),
    fontSize: z.number().positive().optional(),
    fontFamily: z.string().min(1).optional(),
    textColor: z.string().min(1).optional(),
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
    underline: z.boolean().optional(),
    /** Superscript / subscript (OOXML baseline ±30000/±25000). */
    baseline: z.enum(['super', 'sub']).optional(),
  })
  .strict();
export type TextRun = z.infer<typeof textRunSchema>;

/** Paragraph spacing: bare number = pt, or unit string (`6pt`). */
export const spacingValueSchema = z.union([z.number(), z.string().min(1)]);
export type SpacingValue = z.infer<typeof spacingValueSchema>;

export const textBlockSchema = z
  .object({
    /** Plain paragraph text (single run). Ignored when `runs` is set. */
    text: z.string().optional(),
    /** Intra-paragraph runs with per-run styling. When set, preferred over `text`. */
    runs: z.array(textRunSchema).min(1).optional(),
    fontSize: z.number().positive().optional(),
    fontFamily: z.string().min(1).optional(),
    textColor: z.string().min(1).optional(),
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
    underline: z.boolean().optional(),
    align: z.enum(['l', 'ctr', 'r', 'just', 'left', 'center', 'right', 'justify']).optional(),
    /** Line spacing multiplier (1 = single, 1.1 = 110%). */
    lineSpacing: z.number().positive().optional(),
    /** Space before paragraph (pt number or unit string). */
    spaceBefore: spacingValueSchema.optional(),
    /** Space after paragraph (pt number or unit string). */
    spaceAfter: spacingValueSchema.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.runs === undefined && value.text === undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'blocks[] entry requires text or runs',
        path: ['text'],
      });
    }
  });
export type TextBlock = z.infer<typeof textBlockSchema>;

export const resolveModeSchema = z.enum(['effective', 'direct', 'both']);
export type ResolveMode = z.infer<typeof resolveModeSchema>;

export const writeScopeSchema = z.enum(['local', 'placeholder', 'layout', 'master', 'theme']);
export type WriteScope = z.infer<typeof writeScopeSchema>;

const commandBase = {
  version: protocolVersionSchema,
  requestId: z.string().min(1).optional(),
} as const;
const mutationBase = {
  workspaceId: z.string().min(1),
  transactionId: z.string().min(1),
  dryRun: z.boolean().optional(),
  expectRevision: z.union([z.string().min(1), z.number().int().positive()]).optional(),
  reason: z.string().min(1).optional(),
} as const;

const initCommandSchema = z
  .object({
    ...commandBase,
    type: z.literal('init'),
    workspaceId: z.string().min(1),
    format: z.string().min(1),
    source: z.string().min(1),
    pageSize: z.object({ width: lengthValueSchema, height: lengthValueSchema }).strict().optional(),
    options: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
const selectorObjectSchema = z
  .object({
    kind: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    text: z.string().min(1).optional(),
    textRegex: z.string().min(1).optional(),
    id: z.string().min(1).optional(),
    slide: z.string().min(1).optional(),
    page: z.number().int().positive().optional(),
    hasText: z.boolean().optional(),
  })
  .strict();
export const selectorSchema = z.union([z.string().min(1), selectorObjectSchema]);
export type Selector = z.infer<typeof selectorSchema>;

const statusCommandSchema = z
  .object({
    ...commandBase,
    type: z.literal('status'),
    storage: z.boolean().optional(),
    workspaceId: z.string().min(1),
  })
  .strict();

const listCommandSchema = z
  .object({
    ...commandBase,
    type: z.literal('list'),
    workspaceId: z.string().min(1),
    resource: z.enum([
      'slides',
      'shapes',
      'layouts',
      'masters',
      'theme',
      'paragraphs',
      'tables',
      'sections',
      'styles',
      'bookmarks',
    ]),
    slide: z.number().int().positive().optional(),
    master: z.string().min(1).optional(),
    layout: z.string().min(1).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.resource !== 'shapes') return;
    const specified = [
      value.slide !== undefined,
      value.master !== undefined,
      value.layout !== undefined,
    ].filter(Boolean).length;
    if (specified !== 1) {
      ctx.addIssue({
        code: 'custom',
        message:
          'list shapes requires exactly one of slide, master, or layout (example: deckuse list shapes --slide 1 --json)',
        path: ['slide'],
      });
    }
  });

const getCommandSchema = z
  .object({
    ...commandBase,
    type: z.literal('get'),
    workspaceId: z.string().min(1),
    target: z.string().min(1),
    resolve: resolveModeSchema.default('both'),
    props: z.array(z.string().min(1)).optional(),
    provenance: z.boolean().optional(),
  })
  .strict();

const searchCommandSchema = z
  .object({
    ...commandBase,
    type: z.literal('search'),
    workspaceId: z.string().min(1),
    kind: z.enum(['text', 'shape']),
    query: z.string().optional(),
    name: z.string().min(1).optional(),
    scope: z.string().min(1).optional(),
    limit: z.number().int().positive().max(10000).default(100),
  })
  .strict();

/** Default TypeSafe model for the read-only `find` command. */
export const DEFAULT_FIND_MODEL = 'jev-latest';

const findCommandSchema = z
  .object({
    ...commandBase,
    type: z.literal('find'),
    workspaceId: z.string().min(1),
    query: z.string().min(1),
    slide: z.number().int().positive().optional(),
    kind: z.array(z.string().min(1)).min(1).optional(),
    limit: z.number().int().positive().max(10000).default(8),
    model: z.string().min(1).default(DEFAULT_FIND_MODEL),
  })
  .strict();

const inspectCommandSchema = z
  .object({
    ...commandBase,
    type: z.literal('inspect'),
    workspaceId: z.string().min(1),
    target: z.string().min(1).optional(),
    ref: elementRefSchema.optional(),
    depth: z.number().int().min(0).max(100).default(1),
    visualTree: z.boolean().optional(),
  })
  .strict();

const queryCommandSchema = z
  .object({
    ...commandBase,
    type: z.literal('query'),
    workspaceId: z.string().min(1),
    selector: selectorSchema,
    limit: z.number().int().positive().max(10000).default(100),
  })
  .strict();

const getTextCommandSchema = z
  .object({
    ...commandBase,
    type: z.literal('getText'),
    workspaceId: z.string().min(1),
    ref: elementRefSchema,
  })
  .strict();

const setTextCommandSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('setText'),
    ref: elementRefSchema.optional(),
    target: z.string().min(1).optional(),
    text: z.string().optional(),
    value: z.string().optional(),
    /** Rich paragraphs: each block becomes one `a:p` with its own run style. */
    blocks: z.array(textBlockSchema).min(1).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.blocks === undefined && value.text === undefined && value.value === undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'setText requires text, value, or blocks',
        path: ['text'],
      });
    }
  });

const replaceTextCommandSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('replaceText'),
    formatPolicy: z.enum(['safe', 'firstRun']).optional(),
    find: z.string().min(1),
    replace: z.string(),
    regex: z.boolean().optional(),
    selector: selectorSchema.optional(),
    limit: z.number().int().positive().max(10000).optional(),
  })
  .strict();

const setPropertiesCommandSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('setProperties'),
    ref: elementRefSchema.optional(),
    target: z.string().min(1).optional(),
    properties: z.record(z.string(), z.unknown()),
    scope: writeScopeSchema.optional(),
  })
  .strict();

const setCommandSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('set'),
    target: z.string().min(1),
    properties: z.record(z.string(), z.unknown()),
    scope: writeScopeSchema.default('local'),
  })
  .strict();

const setTransformCommandSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('setTransform'),
    ref: elementRefSchema.optional(),
    target: z.string().min(1).optional(),
    transform: transformSchema,
  })
  .strict();

const xfrmSetCommandSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('xfrmSet'),
    target: z.string().min(1).optional(),
    slide: z.number().int().positive().optional(),
    shape: z.union([z.number().int().positive(), z.string().min(1)]).optional(),
    x: lengthValueSchema.optional(),
    y: lengthValueSchema.optional(),
    width: lengthValueSchema.optional(),
    height: lengthValueSchema.optional(),
    rotation: z.number().optional(),
    flipX: z.boolean().optional(),
    flipY: z.boolean().optional(),
  })
  .strict();

const setTableLayoutCommandSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('setTableLayout'),
    target: targetPathSchema,
    /** Frame height: `"auto"` uses content heuristics, or an absolute length. */
    height: z.union([z.literal('auto'), lengthValueSchema]).optional(),
    /** `content` = measure cells; `equal` = split frame height evenly across rows. */
    redistribute: z.enum(['equal', 'content']).optional(),
    rowHeights: z.array(lengthValueSchema).min(1).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.rowHeights && (value.height !== undefined || value.redistribute !== undefined))
      ctx.addIssue({
        code: 'custom',
        message: 'rowHeights cannot be combined with height or redistribute',
        path: ['rowHeights'],
      });
    if (
      value.height === undefined &&
      value.redistribute === undefined &&
      value.rowHeights === undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'setTableLayout requires height and/or redistribute',
        path: ['height'],
      });
    }
  });

const zMoveCommandSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('zMove'),
    target: z.string().min(1),
    above: z.string().min(1).optional(),
    below: z.string().min(1).optional(),
    toFront: z.boolean().optional(),
    toBack: z.boolean().optional(),
  })
  .strict();

const alignElementsCommandSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('alignElements'),
    slide: z.number().int().positive(),
    targets: z.array(z.string().min(1)).min(1),
    mode: z.enum([
      'left',
      'right',
      'top',
      'bottom',
      'center-h',
      'center-v',
      'distribute-h',
      'distribute-v',
    ]),
    gap: lengthValueSchema.optional(),
  })
  .strict();

const addCommandSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('add'),
    parent: elementRefSchema.optional(),
    target: z.string().min(1).optional(),
    element: z.record(z.string(), z.unknown()),
  })
  .strict();

const addSlideCommandSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('addSlide'),
    instantiatePlaceholders: z.boolean().optional(),
    after: z.number().int().nonnegative().optional(),
    /** Layout ref: index, layout:N, slide:N, display name, or basename. */
    layout: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
  })
  .strict();

const setSlideLayoutCommandSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('setSlideLayout'),
    slide: z.number().int().positive(),
    /** Layout ref: index, layout:N, slide:N, display name, or basename. */
    layout: z.string().min(1),
  })
  .strict();

const chartAxisSchema = z
  .object({
    visible: z.boolean().optional(),
    min: z.number().optional(),
    max: z.number().optional(),
  })
  .strict();

const chartDataSchema = z
  .object({
    title: z.string().optional(),
    categories: z.array(z.string()).default([]),
    series: z
      .array(
        z
          .object({
            name: z.string().min(1),
            values: z.array(z.number()),
            color: z.string().min(1).optional(),
            /** For combo charts: primary (left) or secondary (right) value axis. */
            axis: z.enum(['primary', 'secondary']).optional(),
            /** For combo charts: render this series as bar/column or line. */
            chart: z.enum(['bar', 'column', 'line']).optional(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

const tableMergeSchema = z
  .object({
    from: z.string().min(1),
    to: z.string().min(1),
  })
  .strict();

const insetsSchema = z
  .object({
    left: lengthValueSchema.optional(),
    right: lengthValueSchema.optional(),
    top: lengthValueSchema.optional(),
    bottom: lengthValueSchema.optional(),
  })
  .strict();

export const pathGeometrySchema = z
  .object({
    viewBox: z.object({ width: z.number().positive(), height: z.number().positive() }).strict(),
    paths: z
      .array(
        z
          .array(
            z.discriminatedUnion('type', [
              z.object({ type: z.literal('move'), x: z.number(), y: z.number() }).strict(),
              z.object({ type: z.literal('line'), x: z.number(), y: z.number() }).strict(),
              z
                .object({
                  type: z.literal('cubic'),
                  x1: z.number(),
                  y1: z.number(),
                  x2: z.number(),
                  y2: z.number(),
                  x: z.number(),
                  y: z.number(),
                })
                .strict(),
              z.object({ type: z.literal('close') }).strict(),
            ]),
          )
          .min(1),
      )
      .min(1),
    connectionPoints: z
      .array(
        z
          .object({
            x: z.number(),
            y: z.number(),
            angle: z.number().default(0),
          })
          .strict(),
      )
      .optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    v.paths.forEach((p, i) => {
      if (p[0]?.type !== 'move')
        ctx.addIssue({
          code: 'custom',
          message: 'Path must start with move',
          path: ['paths', i, 0],
        });
    });
  });
export const gradientFillSchema = z
  .object({
    type: z.literal('linearGradient'),
    angle: z.number(),
    stops: z
      .array(
        z
          .object({
            position: z.number().min(0).max(1),
            color: z.string().regex(/^#?[0-9a-fA-F]{6}$/),
            transparency: z.number().min(0).max(100).optional(),
          })
          .strict(),
      )
      .min(2),
  })
  .strict()
  .superRefine((v, ctx) => {
    v.stops.forEach((s, i) => {
      if (i && s.position < (v.stops[i - 1]?.position ?? 0))
        ctx.addIssue({
          code: 'custom',
          message: 'Stops must be in nondecreasing order',
          path: ['stops', i],
        });
    });
  });
const connectorEndpointSchema = z
  .object({ target: targetPathSchema, site: z.number().int().nonnegative() })
  .strict();
const addShapeCommandSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('addShape'),
    slide: z
      .union([z.number().int().positive(), z.string().min(1)])
      .describe('1-based slide index or exact unique slide name'),
    shapeType: z.enum([
      'text',
      'rect',
      'rounded-rect',
      'ellipse',
      'line',
      'connector',
      'elbow',
      'elbow-connector',
      'curved-connector',
      'arrow',
      'right-arrow',
      'left-arrow',
      'up-arrow',
      'down-arrow',
      'chevron',
      'pentagon',
      'trapezoid',
      'triangle',
      'rt-triangle',
      'circular-arrow',
      'curved-right-arrow',
      'curved-left-arrow',
      'image',
      'group',
      'path',
      'table',
      'chart',
      'video',
      'audio',
      /** Pass-through OOXML ST_ShapeType via `preset`. */
      'preset',
      /** Consulting Harvey ball: ellipse + pie; set `value` 0|0.25|0.5|0.75|1. */
      'harvey-ball',
    ]),
    name: z.string().min(1).optional(),
    role: z.string().min(1).optional(),
    x: lengthValueSchema.optional(),
    y: lengthValueSchema.optional(),
    width: lengthValueSchema.optional(),
    height: lengthValueSchema.optional(),
    /** Rounded-rect corner radius: 0–1 fraction of half the shorter side (OOXML adj). */
    cornerRadius: z.number().min(0).max(1).optional(),
    /** OOXML ST_ShapeType when shapeType is `preset`. */
    preset: z.string().min(1).optional(),
    /** Preset geometry adjust guides (name → 0–1 fraction, written as OOXML val*50000 or raw). */
    adjust: z.record(z.string(), z.number()).optional(),
    /** Harvey-ball fill fraction. */
    value: z
      .union([z.literal(0), z.literal(0.25), z.literal(0.5), z.literal(0.75), z.literal(1)])
      .optional(),
    file: z.string().min(1).optional(),
    text: z.string().optional(),
    /** Rich paragraphs; when set, preferred over `text`. */
    blocks: z.array(textBlockSchema).min(1).optional(),
    /** Vertical text anchor: t|ctr|b (or top|middle|bottom). */
    anchor: z.enum(['t', 'ctr', 'b', 'top', 'middle', 'bottom']).optional(),
    /** Text wrapping: square (default) or none. */
    wrap: z.enum(['square', 'none']).optional(),
    /** Text body insets (lIns/rIns/tIns/bIns). */
    insets: insetsSchema.optional(),
    /** Text autofit: none | shrink | resize. */
    autofit: z.enum(['none', 'shrink', 'resize']).optional(),
    start: connectorEndpointSchema.optional(),
    end: connectorEndpointSchema.optional(),
    routing: z.enum(['auto', 'preserve']).optional(),
    geometry: pathGeometrySchema.optional(),
    fill: z
      .union([
        gradientFillSchema,
        z.string().min(1),
        z
          .object({
            color: z.string().min(1),
            transparency: z.number().optional(),
            type: z.literal('solid').optional(),
          })
          .strict(),
      ])
      .optional(),
    stroke: z
      .union([
        z.string().min(1),
        z
          .object({
            color: z.string().min(1).optional(),
            width: z.number().optional(),
            dash: z.string().min(1).optional(),
            headEnd: z.string().min(1).optional(),
            tailEnd: z.string().min(1).optional(),
          })
          .strict(),
      ])
      .optional(),
    rows: z.array(z.array(z.string())).optional(),
    /** Table visual preset. */
    theme: z.enum(['minimal', 'zebra']).optional(),
    /** Column alignments by index: l|ctr|r (or left|center|right). */
    alignColumns: z.array(z.enum(['l', 'ctr', 'r', 'left', 'center', 'right'])).optional(),
    /** Column widths: % of table, unit string, or EMU number. */
    columnWidths: z.array(lengthValueSchema).optional(),
    /** Cell merges as { from: "r:c", to: "r:c" }. */
    merges: z.array(tableMergeSchema).optional(),
    rowHeights: z.array(lengthValueSchema).min(1).optional(),
    /** Table default font size (pt). */
    fontSize: z.number().positive().optional(),
    /** Table default font family. */
    fontFamily: z.string().min(1).optional(),
    chartType: z.enum(['bar', 'column', 'line', 'pie', 'combo']).optional(),
    data: chartDataSchema.optional(),
    embeddedWorkbook: z.boolean().optional(),
    showDataLabels: z.boolean().optional(),
    /** Chart legend: false hides; string sets position. */
    legend: z.union([z.boolean(), z.enum(['b', 't', 'r', 'l'])]).optional(),
    /** Value (Y) axis options. */
    valueAxis: chartAxisSchema.optional(),
    /** Category (X) axis options. */
    categoryAxis: chartAxisSchema.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      (value.shapeType === 'image' || value.shapeType === 'video' || value.shapeType === 'audio') &&
      !value.file
    ) {
      ctx.addIssue({
        code: 'custom',
        message: `--type ${value.shapeType} requires --file <path> (example: deckuse add shape --slide 1 --type ${value.shapeType} --file ./media)`,
        path: ['file'],
      });
    }
    if (value.shapeType === 'table' && !value.rows) {
      ctx.addIssue({
        code: 'custom',
        message:
          '--type table requires --rows \'<json>\' (example: --rows \'[["A","B"],["1","2"]]\')',
        path: ['rows'],
      });
    }
    if (value.shapeType === 'preset' && !value.preset) {
      ctx.addIssue({
        code: 'custom',
        message: 'shapeType "preset" requires preset (OOXML ST_ShapeType, e.g. "pie")',
        path: ['preset'],
      });
    }
    if (value.shapeType === 'harvey-ball' && value.value === undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'shapeType "harvey-ball" requires value: 0 | 0.25 | 0.5 | 0.75 | 1',
        path: ['value'],
      });
    }
    if (value.rowHeights && (value.shapeType !== 'table' || value.height !== undefined))
      ctx.addIssue({
        code: 'custom',
        message: 'rowHeights requires a table without explicit height',
        path: ['rowHeights'],
      });
    if ((value.shapeType === 'path') !== (value.geometry !== undefined))
      ctx.addIssue({
        code: 'custom',
        message: 'Path requires geometry; geometry requires path',
        path: ['geometry'],
      });
    if (value.shapeType === 'chart') {
      if (!value.chartType) {
        ctx.addIssue({
          code: 'custom',
          message:
            '--type chart requires --chart-type <bar|column|line|pie|combo> (example: --chart-type column --data \'{"categories":["Q1"],"series":[{"name":"S1","values":[1]}]}\')',
          path: ['chartType'],
        });
      }
      if (!value.data) {
        ctx.addIssue({
          code: 'custom',
          message:
            '--type chart requires --data \'<json>\' with categories + series (example: --data \'{"categories":["Q1","Q2"],"series":[{"name":"2024","values":[10,20]}]}\')',
          path: ['data'],
        });
      }
      if (value.chartType === 'combo' && value.data) {
        const charts = new Set(value.data.series.map((s) => s.chart ?? 'column'));
        if (!charts.has('line') || ![...charts].some((c) => c === 'bar' || c === 'column')) {
          ctx.addIssue({
            code: 'custom',
            message:
              'combo charts require at least one bar/column series and one line series (set series[].chart)',
            path: ['data', 'series'],
          });
        }
      }
    }
  });

const addParagraphCommandSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('addParagraph'),
    /** Insert after this target. Omit to append before the final sectPr. */
    after: z.string().min(1).optional(),
    /** Paragraph style id (for example Heading1). Wins over `level` when both are set. */
    style: z.string().min(1).optional(),
    /** Heading level 1–9, or 0 for Normal. Ignored when `style` is set. */
    level: z.number().int().min(0).max(9).optional(),
    /** Bookmark name so later commands in the same batch can target bookmark:<name>. */
    name: z.string().min(1).optional(),
    text: z.string().optional(),
    /** Rich paragraphs; when set, preferred over `text`. The first block fills this paragraph. */
    blocks: z.array(textBlockSchema).min(1).optional(),
  })
  .strict();

const addTableCommandSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('addTable'),
    after: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    rows: z.array(z.array(z.string())).min(1),
  })
  .strict();

const insertBreakCommandSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('insertBreak'),
    kind: z.enum(['page']).default('page'),
    after: z.string().min(1).optional(),
  })
  .strict();

const removeCommandSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('remove'),
    connections: z.enum(['detach', 'reject']).optional(),
    commentsPolicy: z.literal('delete').optional(),
    ref: elementRefSchema.optional(),
    target: z.string().min(1).optional(),
  })
  .strict();

const replacePictureCommandSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('replacePicture'),
    ref: elementRefSchema.optional(),
    target: z.string().min(1).optional(),
    path: z.string().min(1).optional(),
    base64: z.string().min(1).optional(),
  })
  .strict();

const duplicateCommandSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('duplicate'),
    commentsPolicy: z.enum(['copy', 'omit']).optional(),
    ref: elementRefSchema.optional(),
    target: z.string().min(1).optional(),
    parent: elementRefSchema.optional(),
    index: z.number().int().nonnegative().optional(),
  })
  .strict();

const applyTransactionCommandSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('applyTransaction'),
    operations: z.array(z.record(z.string(), z.unknown())).min(1).max(1000),
  })
  .strict();

const exportCommandSchema = z
  .object({
    ...commandBase,
    type: z.literal('export'),
    profile: z.enum(['structure', 'delivery']).optional(),
    workspaceId: z.string().min(1),
    output: z.string().min(1),
    revision: z.union([z.string().min(1), z.number().int().positive()]).optional(),
    /** When true, copy existing package.pptx without rebuilding from source/. */
    fromPackage: z.boolean().optional(),
  })
  .strict();

const undoCommandSchema = z
  .object({
    ...commandBase,
    type: z.literal('undo'),
    workspaceId: z.string().min(1),
    steps: z.number().int().positive().max(1000).default(1),
  })
  .strict();

const repairCommandSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('repair'),
  })
  .strict();

const historyCommandSchema = z
  .object({
    ...commandBase,
    type: z.literal('history'),
    workspaceId: z.string().min(1),
    limit: z.number().int().positive().max(10000).default(100),
    offset: z.number().int().nonnegative().max(1000000).default(0),
    slide: z.number().int().positive().optional(),
  })
  .strict();

const validateCommandSchema = z
  .object({
    ...commandBase,
    type: z.literal('validate'),
    profile: z.enum(['structure', 'delivery']).optional(),
    workspaceId: z.string().min(1),
    level: z.enum(['fast', 'full']).default('full'),
    package: z.boolean().optional(),
    relationships: z.boolean().optional(),
    ids: z.boolean().optional(),
    render: z.boolean().optional(),
    expectRevision: z.string().min(1).optional(),
    summary: z.boolean().optional(),
    expectedSlides: z.number().int().positive().optional(),
    expectedSlideNames: z.array(z.string().min(1)).min(1).optional(),
    slide: z.number().int().positive().optional(),
  })
  .strict();

const groupShapesSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('groupShapes'),
    slide: z.number().int().positive(),
    targets: z.array(targetPathSchema).min(2),
    name: z.string().optional(),
    zOrder: z.enum(['preserve', 'front', 'back']).default('preserve'),
  })
  .strict();
const ungroupShapesSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('ungroupShapes'),
    target: targetPathSchema,
  })
  .strict();
const mergeTableCellsSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('mergeTableCells'),
    target: targetPathSchema,
    from: z.string(),
    to: z.string(),
    content: z.enum(['requireEmpty', 'append']).default('requireEmpty'),
  })
  .strict();
const unmergeTableCellsSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('unmergeTableCells'),
    target: targetPathSchema,
    from: z.string(),
    to: z.string(),
  })
  .strict();
export const atomicCommandSchema = z.discriminatedUnion('type', [
  ...commentWrites,
  ...revisionWrites,
  setTextCommandSchema,
  replaceTextCommandSchema,
  setTransformCommandSchema,
  setPropertiesCommandSchema,
  setCommandSchema,
  xfrmSetCommandSchema,
  setTableLayoutCommandSchema,
  groupShapesSchema,
  ungroupShapesSchema,
  mergeTableCellsSchema,
  unmergeTableCellsSchema,
  zMoveCommandSchema,
  alignElementsCommandSchema,
  addCommandSchema,
  addSlideCommandSchema,
  setSlideLayoutCommandSchema,
  addShapeCommandSchema,
  addParagraphCommandSchema,
  addTableCommandSchema,
  insertBreakCommandSchema,
  removeCommandSchema,
  replacePictureCommandSchema,
  duplicateCommandSchema,
]);
export type AtomicCommand = z.infer<typeof atomicCommandSchema>;

const batchCommandSchema = z
  .object({
    ...commandBase,
    ...mutationBase,
    type: z.literal('batch'),
    atomic: z.boolean().default(true),
    commands: z.array(atomicCommandSchema).min(1).max(1000),
  })
  .strict();

const listRevisionsCommandSchema = z
  .object({
    ...commandBase,
    type: z.literal('listRevisions'),
    workspaceId: z.string().min(1),
    partUri: z.string().min(1).optional(),
  })
  .strict();
const getRevisionCommandSchema = z
  .object({
    ...commandBase,
    type: z.literal('getRevision'),
    workspaceId: z.string().min(1),
    id: z.string().min(1),
  })
  .strict();

const preflightChartDataSchema = z
  .object({
    ...commandBase,
    type: z.literal('preflightChartData'),
    workspaceId: z.string().min(1),
    target: targetPathSchema,
    properties: z.record(z.string(), z.unknown()),
  })
  .strict();
export const commandSchema = z.discriminatedUnion('type', [
  ...commentWrites,
  ...revisionWrites,
  ...reviewReads,
  initCommandSchema,
  preflightChartDataSchema,
  listRevisionsCommandSchema,
  getRevisionCommandSchema,
  statusCommandSchema,
  listCommandSchema,
  getCommandSchema,
  searchCommandSchema,
  findCommandSchema,
  inspectCommandSchema,
  queryCommandSchema,
  getTextCommandSchema,
  setTextCommandSchema,
  replaceTextCommandSchema,
  setTransformCommandSchema,
  setPropertiesCommandSchema,
  setCommandSchema,
  xfrmSetCommandSchema,
  setTableLayoutCommandSchema,
  groupShapesSchema,
  ungroupShapesSchema,
  mergeTableCellsSchema,
  unmergeTableCellsSchema,
  zMoveCommandSchema,
  alignElementsCommandSchema,
  addCommandSchema,
  addSlideCommandSchema,
  setSlideLayoutCommandSchema,
  addShapeCommandSchema,
  addParagraphCommandSchema,
  addTableCommandSchema,
  insertBreakCommandSchema,
  removeCommandSchema,
  replacePictureCommandSchema,
  duplicateCommandSchema,
  applyTransactionCommandSchema,
  batchCommandSchema,
  exportCommandSchema,
  undoCommandSchema,
  repairCommandSchema,
  historyCommandSchema,
  validateCommandSchema,
]);
export type Command = z.infer<typeof commandSchema>;

export const commandJsonSchema = z.toJSONSchema(commandSchema, {
  target: 'draft-2020-12',
  reused: 'ref',
});

export const propertyValueSchema = z
  .object({
    effective: z.unknown().nullable(),
    direct: z.unknown().nullable(),
    inherited: z.boolean(),
    source: z
      .object({
        scope: z.enum(['local', 'placeholder', 'layout', 'master', 'theme', 'default']),
        target: z.string().min(1).optional(),
        path: z.string().min(1).optional(),
      })
      .strict()
      .optional(),
    unit: z.string().min(1).optional(),
  })
  .strict();
export type PropertyValue = z.infer<typeof propertyValueSchema>;

export const commandEnvelopeSchema = z
  .object({
    ok: z.boolean(),
    command: z.string().min(1),
    revision: z
      .number()
      .int()
      .nonnegative()
      .describe(
        'Protocol numeric projection of data.revision; workspace and history revisions retain their string type. Compare using revisionAsNumber; pass the original string to expectRevision.',
      )
      .optional(),
    commit: z.string().min(1).optional(),
    branch: z.string().min(1).optional(),
    affectedSlides: z.array(z.number().int().positive()).optional(),
    changedTargets: z.array(z.string().min(1)).optional(),
    changedParts: z.array(z.string().min(1)).optional(),
    warnings: z.array(z.string()).optional(),
    data: z.unknown().optional(),
    error: z
      .object({
        code: z.string().min(1),
        message: z.string().min(1),
        target: z.string().min(1).optional(),
        hint: z.string().min(1).optional(),
        details: z.record(z.string(), z.unknown()).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type CommandEnvelope = z.infer<typeof commandEnvelopeSchema>;

export const initResultSchema = z
  .object({
    workspaceId: z.string().min(1),
    format: z.string().min(1),
    source: z.string().min(1),
    revision: z.union([z.string().min(1), z.number().int().positive()]),
    elementCount: z.number().int().nonnegative(),
  })
  .strict();
export type InitResult = z.infer<typeof initResultSchema>;

export const workspaceManifestSchema = z
  .object({
    schemaVersion: protocolVersionSchema,
    workspaceId: z.string().min(1),
    format: z.string().min(1),
    source: z.string().min(1),
    revision: z.string().min(1),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    adapterVersion: z.string().min(1),
    files: z.array(
      z
        .object({
          path: z.string().min(1),
          mediaType: z.string().min(1).optional(),
          checksum: z.string().min(1),
        })
        .strict(),
    ),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type WorkspaceManifest = z.infer<typeof workspaceManifestSchema>;

export interface DeckuseError {
  code: ErrorCode;
  message: string;
  diagnostics?: Diagnostic[];
  retryable?: boolean;
  cause?: unknown;
  details?: Record<string, unknown>;
  target?: string;
  hint?: string;
}
export type Result<T> =
  | { ok: true; value: T; diagnostics: Diagnostic[] }
  | { ok: false; error: DeckuseError; diagnostics: Diagnostic[] };
export const ok = <T>(value: T, diagnostics: Diagnostic[] = []): Result<T> => ({
  ok: true,
  value,
  diagnostics,
});
export const err = <T = never>(
  code: ErrorCode,
  message: string,
  diagnostics: Diagnostic[] = [],
  extra: { target?: string; hint?: string; details?: Record<string, unknown> } = {},
): Result<T> => ({
  ok: false,
  error: {
    code,
    message,
    ...(diagnostics.length > 0 ? { diagnostics } : {}),
    ...(extra.target ? { target: extra.target } : {}),
    ...(extra.hint ? { hint: extra.hint } : {}),
    ...(extra.details ? { details: extra.details } : {}),
  },
  diagnostics,
});

export const revisionAsNumber = (revision: string | number | undefined): number | undefined => {
  if (revision === undefined) return undefined;
  if (typeof revision === 'string' && !/^(0|[1-9]\d*)$/.test(revision)) return undefined;
  const n = Number(revision);
  return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
};
