import { z } from 'zod'

// One glass = an ordered list of layers (docs/glass_single_table_planing.md
// §4). One sheet is a single glass; sheet, gap, sheet is a double; and so
// on. Layers hold VALUES (thickness, type, colour ref), never a reference
// to another glass row (D1), so a glass can't break when another one is
// edited or deleted. The API, the web dialog and the migration all build
// the name, thickness and weight with the functions below, so the three
// can never disagree.

// ---- constants (D7, D8) ----------------------------------------------

// Standard float sizes; a sheet's thickness is picked from this list.
export const SHEET_THICKNESSES_MM = [3, 4, 5, 6, 8, 10, 12, 15, 19] as const
// PVB interlayers come in multiples of 0.38 mm.
export const PVB_THICKNESSES_MM = [0.38, 0.76, 1.14, 1.52] as const
// Float glass, 2,500 kg/m³ (EN 572-1; Guardian, Vitro, Saint-Gobain, AGC).
export const GLASS_KG_PER_SQM_PER_MM = 2.5
// PVB, 1.07 g/cm³ (Eastman Saflex, Kuraray Trosifol). Air or gas in a
// spacer gap counts as 0.
export const PVB_KG_PER_SQM_PER_MM = 1.07
// What a laminated gap saved before PVB thickness existed becomes (D10).
export const DEFAULT_PVB_THICKNESS_MM = 0.76

export const GlassLayerKind = {
  SHEET: 'sheet',
  GAP: 'gap',
} as const
export type GlassLayerKind = (typeof GlassLayerKind)[keyof typeof GlassLayerKind]

export const GapType = {
  SPACER: 'spacer',
  LAMINATED: 'laminated',
} as const
export type GapType = (typeof GapType)[keyof typeof GapType]

export const SheetType = {
  CLEAR: 'clear',
  TEMPERED: 'tempered',
  FROSTED: 'frosted',
  REFLECTIVE: 'reflective',
  LOW_E: 'low_e',
} as const
export type SheetType = (typeof SheetType)[keyof typeof SheetType]

// The English word used in generated names (D2: names are stored in English).
export const SHEET_TYPE_LABELS: Record<SheetType, string> = {
  clear: 'Clear',
  tempered: 'Tempered',
  frosted: 'Frosted',
  reflective: 'Reflective',
  low_e: 'Low-E',
}

// ---- layer schemas (§4.2) --------------------------------------------

// Same pattern as company-lookups' scopedRefSchema. Kept here rather than
// imported so this file depends on nothing (lookups.ts and
// company-lookups.ts both import it, and company-lookups imports lookups).
const colorRefSchema = z
  .string()
  .regex(/^(platform|company):[0-9a-f-]{36}$/, 'Must be a scoped reference ("platform:<uuid>" or "company:<uuid>").')

const sheetThicknessSchema = z
  .number()
  .refine((v) => (SHEET_THICKNESSES_MM as readonly number[]).includes(v), {
    message: `Pick a sheet thickness: ${SHEET_THICKNESSES_MM.join(', ')} mm.`,
  })

const pvbThicknessSchema = z
  .number()
  .refine((v) => (PVB_THICKNESSES_MM as readonly number[]).includes(v), {
    message: `Pick a PVB thickness: ${PVB_THICKNESSES_MM.join(', ')} mm.`,
  })

export const glassSheetLayerSchema = z
  .object({
    kind: z.literal(GlassLayerKind.SHEET),
    thickness: sheetThicknessSchema,
    type: z.enum([SheetType.CLEAR, SheetType.TEMPERED, SheetType.FROSTED, SheetType.REFLECTIVE, SheetType.LOW_E]),
    color: colorRefSchema.nullable(),
  })
  .strict()
export type GlassSheetLayer = z.infer<typeof glassSheetLayerSchema>

export const glassSpacerLayerSchema = z
  .object({
    kind: z.literal(GlassLayerKind.GAP),
    gapType: z.literal(GapType.SPACER),
    gapThickness: z.number().positive('A spacer gap needs a thickness above 0 mm.').max(999.99),
    gapColor: colorRefSchema.nullable(),
    isGeorgian: z.boolean(),
    columnsCount: z.number().int().positive().nullable(),
    rowsCount: z.number().int().positive().nullable(),
  })
  .strict()
export type GlassSpacerLayer = z.infer<typeof glassSpacerLayerSchema>

export const glassLaminatedLayerSchema = z
  .object({
    kind: z.literal(GlassLayerKind.GAP),
    gapType: z.literal(GapType.LAMINATED),
    gapThickness: pvbThicknessSchema,
    gapColor: colorRefSchema.nullable(),
  })
  .strict()
export type GlassLaminatedLayer = z.infer<typeof glassLaminatedLayerSchema>

export const glassLayerSchema = z.union([glassSheetLayerSchema, glassSpacerLayerSchema, glassLaminatedLayerSchema])
export type GlassLayer = z.infer<typeof glassLayerSchema>
export type GlassGapLayer = GlassSpacerLayer | GlassLaminatedLayer

// The rules that span layers: they depend on a layer's place in the list,
// so they're checked once over the whole array.
export function glassLayerIssues(layers: readonly GlassLayer[]): { path: (string | number)[]; message: string }[] {
  const issues: { path: (string | number)[]; message: string }[] = []
  if (layers.length === 0) return [{ path: [], message: 'Add at least one sheet.' }]
  if (layers[0]?.kind !== GlassLayerKind.SHEET) issues.push({ path: [0], message: 'Start with a sheet, not a gap.' })
  if (layers[layers.length - 1]?.kind !== GlassLayerKind.SHEET)
    issues.push({ path: [layers.length - 1], message: 'End with a sheet, not a gap.' })
  layers.forEach((layer, i) => {
    if (i > 0 && layers[i - 1]?.kind === layer.kind)
      issues.push({
        path: [i],
        message:
          layer.kind === GlassLayerKind.SHEET
            ? 'Two sheets next to each other: put a gap between them.'
            : 'Two gaps next to each other: put a sheet between them.',
      })
    if (layer.kind === GlassLayerKind.GAP && layer.gapType === GapType.SPACER) {
      if (layer.isGeorgian && (layer.columnsCount === null || layer.rowsCount === null))
        issues.push({ path: [i], message: 'Georgian bars need columns and rows (1 or more).' })
      if (!layer.isGeorgian && (layer.columnsCount !== null || layer.rowsCount !== null))
        issues.push({ path: [i], message: 'Columns and rows are only for Georgian bars.' })
    }
  })
  return issues
}

export const glassLayersSchema = z
  .array(glassLayerSchema)
  .min(1, 'Add at least one sheet.')
  .superRefine((layers, ctx) => {
    for (const issue of glassLayerIssues(layers)) ctx.addIssue({ code: 'custom', ...issue })
  })

// Create and update take the layers only: name, thickness and weight are
// written by the API (D2, D4, D6).
export const writeGlassSchema = z.object({ layers: glassLayersSchema }).strict()
export type WriteGlassInput = z.infer<typeof writeGlassSchema>

// ---- derived values (§4.3) -------------------------------------------

const round2 = (n: number) => Math.round(n * 100) / 100
const fmt = (n: number) => String(round2(n))

const isSheet = (l: GlassLayer): l is GlassSheetLayer => l.kind === GlassLayerKind.SHEET
const isSpacer = (l: GlassLayer): l is GlassSpacerLayer => l.kind === GlassLayerKind.GAP && l.gapType === GapType.SPACER
const isLaminated = (l: GlassLayer): l is GlassLaminatedLayer =>
  l.kind === GlassLayerKind.GAP && l.gapType === GapType.LAMINATED

/** Sum of every layer, unrounded beyond 2 dp (8.76 for 4 + 0.76 PVB + 4). */
export function glassExactThicknessMm(layers: readonly GlassLayer[]): number {
  return round2(layers.reduce((sum, l) => sum + (isSheet(l) ? l.thickness : l.gapThickness), 0))
}

/** The stored total: always rounded UP to a whole mm (D6). */
export function glassThicknessMm(layers: readonly GlassLayer[]): number {
  return Math.ceil(glassExactThicknessMm(layers) - 1e-9)
}

/** kg/m² from the exact layers: sheets × 2.5 + PVB × 1.07, 2 dp (D4). */
export function glassWeightPerSqm(layers: readonly GlassLayer[]): number {
  let glassMm = 0
  let pvbMm = 0
  for (const l of layers) {
    if (isSheet(l)) glassMm += l.thickness
    else if (isLaminated(l)) pvbMm += l.gapThickness
  }
  return round2(glassMm * GLASS_KG_PER_SQM_PER_MM + pvbMm * PVB_KG_PER_SQM_PER_MM)
}

/** Panes = spacer gaps + 1 (a laminated pair counts as one pane). */
export function glassPanes(layers: readonly GlassLayer[]): number {
  return layers.filter(isSpacer).length + 1
}

/** Every colour ref the layers use, sheet tints and gap colours, once each. */
export function glassColorRefs(layers: readonly GlassLayer[]): string[] {
  const refs = new Set<string>()
  for (const l of layers) {
    const ref = isSheet(l) ? l.color : l.gapColor
    if (ref) refs.add(ref)
  }
  return [...refs]
}

/** The tint the editor draws: the first sheet that has a colour. */
export function glassTintRef(layers: readonly GlassLayer[]): string | null {
  return layers.find((l): l is GlassSheetLayer => isSheet(l) && l.color !== null)?.color ?? null
}

/** The Georgian grid the editor draws: the first Georgian spacer. */
export function glassGeorgian(
  layers: readonly GlassLayer[],
): { columns: number; rows: number; colorRef: string | null } | null {
  const spacer = layers.find((l): l is GlassSpacerLayer => isSpacer(l) && l.isGeorgian)
  if (!spacer || spacer.columnsCount === null || spacer.rowsCount === null) return null
  return { columns: spacer.columnsCount, rows: spacer.rowsCount, colorRef: spacer.gapColor }
}

function kindWord(layers: readonly GlassLayer[]): string {
  if (layers.length === 1) return 'Single'
  const panes = glassPanes(layers)
  const word = panes === 1 ? '' : panes === 2 ? 'Double' : panes === 3 ? 'Triple' : `${panes}-pane`
  if (!layers.some(isLaminated)) return word
  return word ? `${word} laminated` : 'Laminated'
}

/**
 * The generated name (D2). `colorCodeOf` turns a colour ref into its code
 * ("RAL 9006"); return null for no colour. Examples:
 *   Single 6 mm Clear
 *   Double 28 mm · 6 Clear + 16 spacer RAL 9006 Georgian 3×2 + 6 Tempered
 *   Laminated 9 mm · 4 Clear + 0.76 PVB + 4 Clear
 */
export function glassName(layers: readonly GlassLayer[], colorCodeOf: (ref: string) => string | null): string {
  const code = (ref: string | null) => {
    const c = ref ? colorCodeOf(ref) : null
    return c ? ` ${c}` : ''
  }
  const text = (l: GlassLayer) => {
    if (isSheet(l)) return `${fmt(l.thickness)} ${SHEET_TYPE_LABELS[l.type]}${code(l.color)}`
    if (isLaminated(l)) return `${fmt(l.gapThickness)} PVB${code(l.gapColor)}`
    return `${fmt(l.gapThickness)} spacer${code(l.gapColor)}${l.isGeorgian ? ` Georgian ${l.columnsCount}×${l.rowsCount}` : ''}`
  }
  const first = layers[0]
  if (layers.length === 1 && first && isSheet(first))
    return `Single ${fmt(first.thickness)} mm ${SHEET_TYPE_LABELS[first.type]}${code(first.color)}`
  return `${kindWord(layers)} ${glassThicknessMm(layers)} mm · ${layers.map(text).join(' + ')}`
}

/** Platform glass can only use platform colours (it can't see a company's). */
export function usesOnlyPlatformColors(layers: readonly GlassLayer[]): boolean {
  return glassColorRefs(layers).every((ref) => ref.startsWith('platform:'))
}
