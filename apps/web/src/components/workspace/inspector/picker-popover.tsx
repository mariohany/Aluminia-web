import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { PropertyValueButton } from '@/components/workspace/inspector/property-controls'
import { SearchList, type SearchListItem } from '@/components/workspace/inspector/search-list'

/**
 * A picker row's value + the popover it opens —
 * docs/inspector_redesign_planing.md §1/§4: every picker in the
 * inspector sits closed as one row and opens on click, instead of
 * standing open in the panel. `children` gets `close` so a pick can
 * shut it.
 */
export function PickerPopover({
  id,
  button,
  contentClassName,
  children,
}: {
  id?: string
  button: Omit<React.ComponentProps<typeof PropertyValueButton>, 'id'>
  contentClassName?: string
  children: (close: () => void) => React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  const isRtl = typeof document !== 'undefined' && document.documentElement.dir === 'rtl'
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <PropertyValueButton id={id} aria-haspopup="dialog" {...button} />
      </PopoverTrigger>
      {/* Radix aligns by physical side — the inspector is on the right in
          LTR and the left in RTL, so grow inward either way (CLAUDE.md). */}
      <PopoverContent align={isRtl ? 'start' : 'end'} className={cn('w-80 p-2', contentClassName)}>
        {children(() => setOpen(false))}
      </PopoverContent>
    </Popover>
  )
}

export interface ColourOption {
  value: string
  label: string
  hex: string
}

/** A colour swatch — every colour selector shows one next to its code
 * (standing convention). */
export function Swatch({ hex, className }: { hex: string | null; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn('inline-block h-3 w-4.5 shrink-0 rounded-[3px] border border-border', !hex && 'bg-transparent', className)}
      style={hex ? { backgroundColor: hex } : undefined}
    />
  )
}

/** The colour popover's list: a search box, "None" first, then every
 * RAL option with its swatch. Built on `SearchList` like the profile
 * pickers (Mario 2026-11-08); "None" is its `NONE` row, picked as null. */
const NONE = '__none'

export function ColourList({
  value,
  options,
  noneLabel,
  onPick,
}: {
  value: string | null
  options: ColourOption[]
  noneLabel: string
  onPick: (value: string | null) => void
}) {
  const { t } = useTranslation('workspace')
  const items: SearchListItem[] = [
    { value: NONE, label: noneLabel, lead: <Swatch hex={null} /> },
    ...options.map((o) => ({ value: o.value, label: o.label, lead: <Swatch hex={o.hex} />, keywords: o.hex ?? undefined })),
  ]
  return (
    <SearchList
      label={t('windowDialog.inspector.groups.finish')}
      searchPlaceholder={t('windowDialog.inspector.search.colours')}
      value={value ?? NONE}
      groups={[{ items }]}
      onPick={(picked) => onPick(picked === NONE ? null : picked)}
    />
  )
}
