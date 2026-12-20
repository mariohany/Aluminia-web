import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import {
  GLASS_KG_PER_SQM_PER_MM,
  GapType,
  GlassLayerKind,
  PVB_KG_PER_SQM_PER_MM,
  PVB_THICKNESSES_MM,
  SHEET_THICKNESSES_MM,
  SheetType,
  glassExactThicknessMm,
  glassName,
  glassPanes,
  glassThicknessMm,
  glassWeightPerSqm,
  writeGlassSchema,
  type GlassLayer,
} from '@repo/types/glass'
import { apiErrorMessage } from '@/lib/api-client'
import { newLaminated, newSheet, newSpacer, toLayers, type DraftLayer } from '@/lib/glass-draft'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ColourList, Swatch, type ColourOption } from '@/components/workspace/inspector/picker-popover'
import { DEFAULT_GLASS_FILL, GLASS_FILL_OPACITY } from '@/components/workspace/window-shapes'

/**
 * Create / edit one glass (docs/glass_single_table_planing.md §7): the
 * layers only. The name, the thickness (rounded up) and the weight are
 * shown live from the same @repo/types/glass functions the API uses to
 * write them, so what you see is what gets saved.
 */

const SHEET_TYPES = [SheetType.CLEAR, SheetType.TEMPERED, SheetType.FROSTED, SheetType.REFLECTIVE, SheetType.LOW_E]

// Fixed material colours, not theme tokens: glass looks the same in
// both themes (apps/web/CLAUDE.md, window material colours).
const SPACER_FILL = 'oklch(0.62 0.01 258)'
const PVB_FILL = 'oklch(0.86 0.06 95)'

function CrossSection({ layers, hexOf }: { layers: GlassLayer[]; hexOf: (ref: string | null) => string | null }) {
  const w = 400
  const h = 110
  const pad = 10
  const lamW = 4
  const mm = layers.reduce((s, l) => s + (l.kind === 'sheet' ? l.thickness : l.gapType === 'spacer' ? l.gapThickness : 0), 0) || 1
  const lamCount = layers.filter((l) => l.kind === 'gap' && l.gapType === 'laminated').length
  const scale = Math.min(9, (w - 2 * pad - lamCount * lamW) / mm)
  let x = (w - (mm * scale + lamCount * lamW)) / 2
  const top = pad
  const hh = h - 2 * pad
  const parts: React.ReactNode[] = []
  layers.forEach((l, i) => {
    if (l.kind === 'sheet') {
      const ww = Math.max(l.thickness * scale, 1.5)
      const hex = hexOf(l.color)
      parts.push(
        <rect
          key={i}
          x={x}
          y={top}
          width={ww}
          height={hh}
          fill={hex ?? DEFAULT_GLASS_FILL}
          fillOpacity={hex ? 0.75 : GLASS_FILL_OPACITY + 0.3}
          stroke={DEFAULT_GLASS_FILL}
        />,
      )
      if (l.type === SheetType.FROSTED)
        parts.push(<rect key={`${i}f`} x={x} y={top} width={ww} height={hh} fill="#ffffff" fillOpacity={0.4} />)
      x += ww
    } else if (l.gapType === 'laminated') {
      parts.push(
        <rect key={i} x={x} y={top} width={lamW} height={hh} fill={hexOf(l.gapColor) ?? PVB_FILL} fillOpacity={0.85} />,
      )
      x += lamW
    } else {
      const ww = l.gapThickness * scale
      const fill = hexOf(l.gapColor) ?? SPACER_FILL
      const bar = 12
      parts.push(
        <g key={i}>
          <rect x={x} y={top} width={ww} height={bar} fill={fill} />
          <rect x={x} y={top + hh - bar} width={ww} height={bar} fill={fill} />
          {l.isGeorgian && <rect x={x + ww / 2 - 2} y={top + bar} width={4} height={hh - 2 * bar} fill={fill} />}
        </g>,
      )
      x += ww
    }
  })
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-24 w-full" role="img" aria-hidden="true">
      {parts}
    </svg>
  )
}

const fmt = (n: number) => String(Math.round(n * 100) / 100)

/** A colour a layer may use. `label` may carry a scope tag; the
 * generated name uses `code` only. */
export type GlassColourOption = ColourOption & { code: string }

export function GlassDialog({
  title,
  initialLayers,
  colourOptions,
  takenNames,
  onClose,
  onSave,
}: {
  title: string
  initialLayers: DraftLayer[]
  /** The colours a layer may use: platform ones only on the admin page. */
  colourOptions: GlassColourOption[]
  /** Lower-cased names of every other glass the user can see. */
  takenNames: Set<string>
  onClose: () => void
  onSave: (layers: GlassLayer[]) => Promise<void>
}) {
  const { t } = useTranslation('lookups')
  const [draft, setDraft] = useState<DraftLayer[]>(initialLayers)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const byRef = new Map(colourOptions.map((o) => [o.value, o]))
  const hexOf = (ref: string | null) => (ref ? (byRef.get(ref)?.hex ?? null) : null)
  // The name carries the colour's code, never its scope tag.
  const codeOf = (ref: string) => byRef.get(ref)?.code ?? null

  const layers = toLayers(draft)
  const issues = layerIssues(draft, t)
  const unfinished = issues.some((list) => list.length > 0)
  const name = layers.length ? glassName(layers, codeOf) : ''
  const exact = glassExactThicknessMm(layers)
  const total = glassThicknessMm(layers)
  const sheets = layers.filter((l) => l.kind === 'sheet')
  const sheetMm = sheets.reduce((s, l) => s + (l.kind === 'sheet' ? l.thickness : 0), 0)
  const pvbMm = layers.reduce((s, l) => s + (l.kind === 'gap' && l.gapType === 'laminated' ? l.gapThickness : 0), 0)
  const duplicate = name !== '' && takenNames.has(name.toLowerCase())
  const last = draft[draft.length - 1]?.kind

  const update = (index: number, next: DraftLayer) => setDraft((prev) => prev.map((l, i) => (i === index ? next : l)))
  const move = (index: number, by: -1 | 1) =>
    setDraft((prev) => {
      const to = index + by
      if (to < 0 || to >= prev.length) return prev
      const next = [...prev]
      ;[next[index], next[to]] = [next[to], next[index]]
      return next
    })

  const handleSave = async () => {
    setError(null)
    const parsed = writeGlassSchema.safeParse({ layers })
    if (!parsed.success || unfinished) {
      setError(t('glassDialog.fixLayers'))
      return
    }
    setSaving(true)
    try {
      await onSave(parsed.data.layers)
    } catch (err) {
      setError(apiErrorMessage(err, t('messages.error')))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t('glassDialog.description')}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="rounded-lg border border-border bg-muted/40 px-3 py-2.5" aria-live="polite">
            <div className="text-xs font-medium text-muted-foreground">{t('glassDialog.nameLabel')}</div>
            <div className={cn('mt-0.5 text-sm font-semibold', (!name || unfinished) && 'font-normal text-muted-foreground')}>
              {name ? (unfinished ? t('glassDialog.nameUnfinished', { name }) : name) : t('glassDialog.namePlaceholder')}
            </div>
          </div>

          {layers.length > 0 && (
            <div className="rounded-lg border border-border p-3">
              <CrossSection layers={layers} hexOf={hexOf} />
              <div className="mt-2 flex flex-wrap items-baseline gap-x-2 text-sm">
                <span className="text-muted-foreground">{t('glassDialog.total')}</span>
                <b className="text-foreground">{t('glassDialog.mm', { value: total })}</b>
                <span className="text-muted-foreground">
                  {t('glassDialog.sheets', { count: sheets.length })}
                  {sheets.length > 1 && ` · ${t('glassDialog.panes', { count: glassPanes(layers) })}`}
                  {exact !== total && ` · ${t('glassDialog.roundedUp', { exact: fmt(exact) })}`}
                </span>
              </div>
            </div>
          )}

          <div>
            <div className="mb-2 flex items-center justify-between">
              <Label>{t('glassDialog.layers')}</Label>
              <span className="text-xs text-muted-foreground">{t('glassDialog.layerCount', { count: draft.length })}</span>
            </div>
            <div className="flex flex-col gap-2">
              {draft.length === 0 && <p className="text-sm text-muted-foreground">{t('glassDialog.noLayers')}</p>}
              {draft.map((layer, index) => (
                <div
                  key={index}
                  className={cn(
                    'flex flex-col gap-2 rounded-md border p-3',
                    issues[index].length ? 'border-destructive/60' : 'border-border',
                  )}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                      {index + 1}. {layer.kind === 'sheet' ? t('glassDialog.sheet') : t('glassDialog.gap')}
                    </span>
                    <div className="flex gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-7"
                        aria-label={t('glassDialog.moveUp')}
                        disabled={index === 0}
                        onClick={() => move(index, -1)}
                      >
                        <ArrowUp className="size-3.5" aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-7"
                        aria-label={t('glassDialog.moveDown')}
                        disabled={index === draft.length - 1}
                        onClick={() => move(index, 1)}
                      >
                        <ArrowDown className="size-3.5" aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-7 text-destructive hover:text-destructive"
                        aria-label={t('glassDialog.removeLayer')}
                        onClick={() => setDraft((prev) => prev.filter((_, i) => i !== index))}
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>

                  {layer.kind === 'sheet' ? (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      <Field label={t('glassDialog.thickness')}>
                        <Select
                          value={String(layer.thickness)}
                          onValueChange={(v) => {
                            if (!v) return
                            update(index, { ...layer, thickness: Number(v) })
                          }}
                        >
                          <SelectTrigger className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {SHEET_THICKNESSES_MM.map((mm) => (
                              <SelectItem key={mm} value={String(mm)}>
                                {t('glassDialog.mm', { value: mm })}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </Field>
                      <Field label={t('glassDialog.type')}>
                        <Select
                          value={layer.type}
                          onValueChange={(v) => {
                            if (!v) return
                            update(index, { ...layer, type: v as SheetType })
                          }}
                        >
                          <SelectTrigger className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {SHEET_TYPES.map((type) => (
                              <SelectItem key={type} value={type}>
                                {t(`glassDialog.sheetTypes.${type}`)}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </Field>
                      <Field label={t('glassDialog.colourOptional')}>
                        <ColourButton
                          value={layer.color}
                          options={colourOptions}
                          onPick={(color) => update(index, { ...layer, color })}
                        />
                      </Field>
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                        <Field label={t('glassDialog.gapType')}>
                          <Select
                            value={layer.gapType}
                            onValueChange={(v) => {
                              if (!v || v === layer.gapType) return
                              update(index, v === GapType.LAMINATED ? newLaminated(layer.gapColor) : newSpacer(layer.gapColor))
                            }}
                          >
                            <SelectTrigger className="w-full">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value={GapType.SPACER}>{t('glassDialog.spacer')}</SelectItem>
                              <SelectItem value={GapType.LAMINATED}>{t('glassDialog.laminated')}</SelectItem>
                            </SelectContent>
                          </Select>
                        </Field>
                        {layer.gapType === 'spacer' ? (
                          <Field label={t('glassDialog.gapThickness')}>
                            <Input
                              type="number"
                              inputMode="decimal"
                              min={0.01}
                              step={0.01}
                              value={layer.gapThickness ?? ''}
                              onChange={(e) =>
                                update(index, {
                                  ...layer,
                                  gapThickness: e.target.value === '' ? null : Number(e.target.value),
                                })
                              }
                            />
                          </Field>
                        ) : (
                          <Field label={t('glassDialog.pvbThickness')}>
                            <Select
                              value={String(layer.gapThickness)}
                              onValueChange={(v) => {
                                if (!v) return
                                update(index, { ...layer, gapThickness: Number(v) })
                              }}
                            >
                              <SelectTrigger className="w-full">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {PVB_THICKNESSES_MM.map((mm) => (
                                  <SelectItem key={mm} value={String(mm)}>
                                    {t('glassDialog.pvbOption', { value: mm, count: Math.round(mm / 0.38) })}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </Field>
                        )}
                        <Field
                          label={
                            layer.gapType === 'spacer' ? t('glassDialog.spacerColourOptional') : t('glassDialog.colourOptional')
                          }
                        >
                          <ColourButton
                            value={layer.gapColor}
                            options={colourOptions}
                            onPick={(gapColor) => update(index, { ...layer, gapColor })}
                          />
                        </Field>
                      </div>
                      {layer.gapType === 'spacer' && (
                        <div className="flex flex-col gap-2 rounded-md bg-muted/50 p-2">
                          <label className="flex items-center gap-2 text-sm">
                            <Checkbox
                              checked={layer.isGeorgian}
                              onCheckedChange={(checked) =>
                                update(index, {
                                  ...layer,
                                  isGeorgian: !!checked,
                                  columnsCount: checked ? (layer.columnsCount ?? 2) : null,
                                  rowsCount: checked ? (layer.rowsCount ?? 2) : null,
                                })
                              }
                            />
                            {t('glassDialog.georgian')}
                          </label>
                          {layer.isGeorgian && (
                            <div className="grid grid-cols-2 gap-2">
                              <Field label={t('glassDialog.columns')}>
                                <Input
                                  type="number"
                                  min={1}
                                  step={1}
                                  value={layer.columnsCount ?? ''}
                                  onChange={(e) =>
                                    update(index, {
                                      ...layer,
                                      columnsCount: e.target.value === '' ? null : Number(e.target.value),
                                    })
                                  }
                                />
                              </Field>
                              <Field label={t('glassDialog.rows')}>
                                <Input
                                  type="number"
                                  min={1}
                                  step={1}
                                  value={layer.rowsCount ?? ''}
                                  onChange={(e) =>
                                    update(index, {
                                      ...layer,
                                      rowsCount: e.target.value === '' ? null : Number(e.target.value),
                                    })
                                  }
                                />
                              </Field>
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  )}
                  {issues[index].length > 0 && (
                    <p className="text-xs text-destructive">{issues[index].join(' ')}</p>
                  )}
                </div>
              ))}
            </div>
            <div className="mt-2.5 flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={last === 'sheet'}
                title={last === 'sheet' ? t('glassDialog.addSheetDisabled') : undefined}
                onClick={() => setDraft((prev) => [...prev, newSheet()])}
              >
                <Plus className="size-4" aria-hidden="true" />
                {t('glassDialog.addSheet')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={last !== 'sheet'}
                title={last !== 'sheet' ? t('glassDialog.addGapDisabled') : undefined}
                onClick={() => setDraft((prev) => [...prev, newSpacer()])}
              >
                <Plus className="size-4" aria-hidden="true" />
                {t('glassDialog.addGap')}
              </Button>
            </div>
          </div>

          <div className="flex flex-col gap-0.5 rounded-lg border border-border px-3 py-2.5" aria-live="polite">
            <div className="text-xs font-medium text-muted-foreground">{t('glassDialog.weightLabel')}</div>
            <b className="text-sm text-foreground">{t('glassDialog.kgPerSqm', { value: fmt(glassWeightPerSqm(layers)) })}</b>
            <span className="text-xs text-muted-foreground">
              {t('glassDialog.weightGlass', {
                mm: fmt(sheetMm),
                factor: GLASS_KG_PER_SQM_PER_MM,
                kg: fmt(sheetMm * GLASS_KG_PER_SQM_PER_MM),
              })}
              {pvbMm > 0 &&
                ` · ${t('glassDialog.weightPvb', {
                  mm: fmt(pvbMm),
                  factor: PVB_KG_PER_SQM_PER_MM,
                  kg: fmt(pvbMm * PVB_KG_PER_SQM_PER_MM),
                })}`}
            </span>
            <span className="text-xs text-muted-foreground">{t('glassDialog.weightSource')}</span>
          </div>

          {duplicate && <p className="text-sm text-destructive">{t('glassDialog.duplicate')}</p>}
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t('glassDialog.cancel')}
          </Button>
          <Button
            type="button"
            disabled={saving || draft.length === 0 || unfinished || duplicate}
            onClick={() => void handleSave()}
          >
            {t('glassDialog.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </div>
  )
}

function ColourButton({
  value,
  options,
  onPick,
}: {
  value: string | null
  options: ColourOption[]
  onPick: (value: string | null) => void
}) {
  const { t } = useTranslation('lookups')
  const [open, setOpen] = useState(false)
  const picked = value ? options.find((o) => o.value === value) : undefined
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" className="w-full justify-start gap-2 font-normal" aria-haspopup="dialog">
          <Swatch hex={picked?.hex ?? null} />
          <span className={cn('truncate', !picked && 'text-muted-foreground')}>
            {picked ? picked.label : value ? t('glassDialog.unknownColour') : t('glassDialog.noColour')}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-2">
        <ColourList
          value={value}
          options={options}
          noneLabel={t('glassDialog.noColour')}
          onPick={(next) => {
            onPick(next)
            setOpen(false)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

// The same rules as @repo/types/glass's schema, in the user's language,
// per layer, so each card can say what's wrong with it.
function layerIssues(draft: DraftLayer[], t: (key: string) => string): string[][] {
  const out: string[][] = draft.map(() => [])
  if (draft.length === 0) return out
  if (draft[0].kind !== GlassLayerKind.SHEET) out[0].push(t('glassDialog.issues.startWithSheet'))
  if (draft[draft.length - 1].kind !== GlassLayerKind.SHEET) out[draft.length - 1].push(t('glassDialog.issues.endWithSheet'))
  draft.forEach((layer, i) => {
    if (i > 0 && draft[i - 1].kind === layer.kind)
      out[i].push(layer.kind === 'sheet' ? t('glassDialog.issues.twoSheets') : t('glassDialog.issues.twoGaps'))
    if (layer.kind === 'gap' && layer.gapType === 'spacer') {
      if (layer.gapThickness === null || !(layer.gapThickness > 0) || layer.gapThickness > 999.99)
        out[i].push(t('glassDialog.issues.spacerThickness'))
      const whole = (n: number | null) => n !== null && Number.isInteger(n) && n >= 1
      if (layer.isGeorgian && (!whole(layer.columnsCount) || !whole(layer.rowsCount)))
        out[i].push(t('glassDialog.issues.georgianCounts'))
    }
  })
  return out
}
