import { DEFAULT_PVB_THICKNESS_MM, SheetType, type GlassLayer } from '@repo/types/glass'

// The glass dialog's working copy of the layers
// (docs/glass_single_table_planing.md §7).
// A spacer's typed numbers may be blank while the user types.
export type DraftLayer =
  | { kind: 'sheet'; thickness: number; type: SheetType; color: string | null }
  | { kind: 'gap'; gapType: 'laminated'; gapThickness: number; gapColor: string | null }
  | {
      kind: 'gap'
      gapType: 'spacer'
      gapThickness: number | null
      gapColor: string | null
      isGeorgian: boolean
      columnsCount: number | null
      rowsCount: number | null
    }

export const newSheet = (): DraftLayer => ({ kind: 'sheet', thickness: 6, type: SheetType.CLEAR, color: null })
export const newSpacer = (gapColor: string | null = null): DraftLayer => ({
  kind: 'gap',
  gapType: 'spacer',
  gapThickness: 16,
  gapColor,
  isGeorgian: false,
  columnsCount: null,
  rowsCount: null,
})
export const newLaminated = (gapColor: string | null = null): DraftLayer => ({
  kind: 'gap',
  gapType: 'laminated',
  gapThickness: DEFAULT_PVB_THICKNESS_MM,
  gapColor,
})

/** What the live name / totals read: blanks count as 0. */
export function toLayers(draft: DraftLayer[]): GlassLayer[] {
  return draft.map((l) =>
    l.kind === 'gap' && l.gapType === 'spacer'
      ? { ...l, gapThickness: l.gapThickness ?? 0 }
      : (l as GlassLayer),
  )
}

export function draftFromLayers(layers: readonly GlassLayer[]): DraftLayer[] {
  return layers.map((l) => ({ ...l }) as DraftLayer)
}

