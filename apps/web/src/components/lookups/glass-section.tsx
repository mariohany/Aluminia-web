import { useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Copy, MoreHorizontal, Pencil, Plus, Trash2, X } from 'lucide-react'
import { LookupScope } from '@repo/types/company-lookups'
import type { GlassLayer } from '@repo/types/glass'
import { apiErrorMessage } from '@/lib/api-client'
import * as lookupsApi from '@/lib/lookups-api'
import * as companyLookupsApi from '@/lib/company-lookups-api'
import {
  useCreateGlassMutation,
  useDeleteGlassMutation,
  useGlassQuery,
  useUpdateGlassMutation,
} from '@/lib/lookups-queries'
import {
  useCreateCompanyGlassMutation,
  useDeleteCompanyGlassMutation,
  useUpdateCompanyGlassMutation,
} from '@/lib/company-lookups-queries'
import type { MergedGlassSummary } from '@/lib/lookup-merge'
import type { LookupRowScope } from './lookup-table-section'
import { GlassDialog, type GlassColourOption } from './glass-dialog'
import { draftFromLayers, type DraftLayer } from '@/lib/glass-draft'
import { Button } from '@/components/ui/button'
import { SearchInput } from '@/components/ui/search-input'
import { Checkbox } from '@/components/ui/checkbox'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { ScopeSummary, ScopeToggle, type ScopeFilterValue } from '@/components/lookups/scope-summary'

type ListResult = { data: MergedGlassSummary[] | undefined; isLoading: boolean; isError: boolean }

function usePlatformGlassList(): ListResult {
  const { data, isLoading, isError } = useGlassQuery()
  const rows = useMemo(() => data?.map((g) => ({ ...g, scope: LookupScope.PLATFORM })), [data])
  return { data: rows, isLoading, isError }
}

// The dialog's create mode: blank, a copy of a row (Duplicate, D15), or
// a platform row copied into the company's own data.
type CreateSeed = { layers: DraftLayer[] }

/**
 * The Glass tab on both Data pages (docs/glass_single_table_planing.md §7).
 * One glass of any build-up per row; the name, thickness and weight come
 * from its layers. There is no bulk duplicate: a copy has the same
 * layers, so the same name (D15). Duplicate opens the dialog prefilled
 * instead, and Save waits until a layer changes. `scoped` = the
 * workspace (company endpoints, merged platform + company rows).
 */
export function GlassSection({
  useList = usePlatformGlassList,
  colourOptions,
  scoped = false,
  rowScope,
  canEdit,
  copyToScope,
}: {
  useList?: () => ListResult
  colourOptions: GlassColourOption[]
  scoped?: boolean
  rowScope?: (row: MergedGlassSummary) => LookupRowScope
  canEdit?: (row: MergedGlassSummary) => boolean
  copyToScope?: { label: string }
}) {
  const { t, i18n } = useTranslation('lookups')
  const { t: tCommon } = useTranslation('common')
  const queryClient = useQueryClient()
  const { data, isLoading, isError } = useList()
  const rows = useMemo(() => data ?? [], [data])
  const rowIsEditable = (row: MergedGlassSummary) => (canEdit ? canEdit(row) : true)
  const numberFormatter = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 2 })

  const [createSeed, setCreateSeed] = useState<CreateSeed | null>(null)
  const [editTarget, setEditTarget] = useState<MergedGlassSummary | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<MergedGlassSummary | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulkBusy, setBulkBusy] = useState(false)
  const [bulkDeleteConfirmOpen, setBulkDeleteConfirmOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [scopeFilter, setScopeFilter] = useState<ScopeFilterValue>('__all')

  const adminCreate = useCreateGlassMutation()
  const companyCreate = useCreateCompanyGlassMutation()
  const adminUpdate = useUpdateGlassMutation(editTarget?.id ?? '')
  const companyUpdate = useUpdateCompanyGlassMutation(editTarget?.id ?? '')
  const adminDelete = useDeleteGlassMutation(deleteTarget?.id ?? '')
  const companyDelete = useDeleteCompanyGlassMutation(deleteTarget?.id ?? '')

  // Every glass name the user can see, but the one being edited: the
  // dialog warns before Save that the same layers already exist.
  const takenNames = (exceptId?: string) =>
    new Set(rows.filter((row) => row.id !== exceptId).map((row) => row.name.toLowerCase()))

  const term = searchQuery.trim().toLowerCase()
  const visibleRows = rows.filter((row) => {
    if (rowScope && scopeFilter !== '__all' && rowScope(row) !== scopeFilter) return false
    return !term || row.name.toLowerCase().includes(term)
  })
  const selectableVisibleRows = visibleRows.filter(rowIsEditable)
  const allSelected = selectableVisibleRows.length > 0 && selectableVisibleRows.every((row) => selected.has(row.id))
  const someSelected = selected.size > 0
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(selectableVisibleRows.map((row) => row.id)))
  const toggleOne = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const onDelete = async () => {
    try {
      if (scoped) await companyDelete.mutateAsync()
      else await adminDelete.mutateAsync()
      toast.success(t('messages.deleteSuccess'))
      setDeleteTarget(null)
    } catch (err) {
      toast.error(apiErrorMessage(err, t('messages.error')))
    }
  }

  const onBulkDelete = async () => {
    const ids = [...selected]
    setBulkDeleteConfirmOpen(false)
    setBulkBusy(true)
    try {
      const { deletedIds, blockedIds } = scoped
        ? await companyLookupsApi.bulkDeleteCompanyGlass(ids)
        : await lookupsApi.bulkDeleteGlass(ids)
      await queryClient.invalidateQueries({ queryKey: scoped ? ['company-lookups'] : ['lookups'] })
      if (blockedIds.length > 0) {
        toast.error(t('messages.bulkDeletePartial', { failed: blockedIds.length, succeeded: deletedIds.length }))
      } else {
        toast.success(t('messages.bulkDeleteSuccess', { count: deletedIds.length }))
      }
    } catch (err) {
      toast.error(apiErrorMessage(err, t('messages.error')))
    } finally {
      setBulkBusy(false)
      setSelected(new Set())
    }
  }

  const onSaveCreate = async (layers: GlassLayer[]) => {
    if (scoped) await companyCreate.mutateAsync({ layers })
    else await adminCreate.mutateAsync({ layers })
  }
  const onSaveEdit = async (layers: GlassLayer[]) => {
    if (scoped) await companyUpdate.mutateAsync({ layers })
    else await adminUpdate.mutateAsync({ layers })
  }

  const colSpan = 5 + (rowScope ? 1 : 0)

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      {!rowScope && <h2 className="sr-only">{t('tables.glass')}</h2>}

      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-2">
        {someSelected ? (
          <div className="flex flex-1 flex-wrap items-center gap-3 rounded-md bg-muted/60 px-3 py-0.5">
            <span className="text-sm font-medium text-foreground">{t('bulk.selectedCount', { count: selected.size })}</span>
            <Button
              size="sm"
              variant="outline"
              className="text-destructive hover:text-destructive"
              disabled={bulkBusy}
              onClick={() => setBulkDeleteConfirmOpen(true)}
            >
              <Trash2 className="size-4" aria-hidden="true" />
              {t('bulk.delete')}
            </Button>
            <Button size="sm" variant="ghost" className="ms-auto" disabled={bulkBusy} onClick={() => setSelected(new Set())}>
              <X className="size-4" aria-hidden="true" />
              {t('bulk.clear')}
            </Button>
          </div>
        ) : (
          <>
            {rowScope && <ScopeSummary title={t('tables.glass')} rows={rows} rowScope={rowScope} />}
            <SearchInput
              icon
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder={t('search.glass')}
              className="w-full max-w-xs"
            />
            {rowScope && <ScopeToggle value={scopeFilter} onChange={setScopeFilter} />}
            <Button
              className="ms-auto"
              size="sm"
              variant={rowScope ? 'default' : 'outline'}
              onClick={() => setCreateSeed({ layers: [] })}
            >
              <Plus className="size-4" aria-hidden="true" />
              {t('createButtons.glass')}
            </Button>
          </>
        )}
      </div>

      <Table containerClassName="min-h-0 flex-1 overflow-y-auto rounded-lg border border-border">
        <TableHeader className="sticky top-0 z-10 bg-background">
          <TableRow>
            <TableHead className="w-10">
              {selectableVisibleRows.length > 0 && (
                <Checkbox checked={allSelected} onCheckedChange={toggleAll} aria-label={t('bulk.selectAll')} />
              )}
            </TableHead>
            <TableHead>{t('fields.name')}</TableHead>
            <TableHead className="w-36">{t('fields.thickness')}</TableHead>
            <TableHead className="w-36">{t('fields.weightPerSqm')}</TableHead>
            {rowScope && <TableHead className="w-24">{t('scope.columnHeader')}</TableHead>}
            <TableHead className="w-12">
              <span className="sr-only">{t('rowMenu.actions')}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {(isLoading || isError || rows.length === 0) && (
            <TableRow>
              <TableCell
                colSpan={colSpan}
                className={isError ? 'text-center text-destructive' : 'text-center text-muted-foreground'}
              >
                {isError ? t('messages.error') : isLoading ? '' : t('empty.glass')}
              </TableCell>
            </TableRow>
          )}
          {!isLoading && !isError && rows.length > 0 && visibleRows.length === 0 && (
            <TableRow>
              <TableCell colSpan={colSpan} className="text-center text-muted-foreground">
                {t('messages.noResults')}
              </TableCell>
            </TableRow>
          )}
          {!isLoading &&
            !isError &&
            visibleRows.map((row) => {
              const editable = rowIsEditable(row)
              return (
                <TableRow key={`${row.scope}:${row.id}`}>
                  <TableCell>
                    {editable && (
                      <Checkbox
                        checked={selected.has(row.id)}
                        onCheckedChange={() => toggleOne(row.id)}
                        aria-label={row.name}
                      />
                    )}
                  </TableCell>
                  <TableCell className="font-medium whitespace-normal text-foreground">{row.name}</TableCell>
                  <TableCell>{numberFormatter.format(row.thickness)}</TableCell>
                  <TableCell>{numberFormatter.format(row.weightPerSqm)}</TableCell>
                  {rowScope && (
                    <TableCell>
                      <span
                        className={
                          rowScope(row) === 'company'
                            ? 'rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary'
                            : 'rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground'
                        }
                      >
                        {rowScope(row) === 'company' ? t('scope.ours') : t('scope.platform')}
                      </span>
                    </TableCell>
                  )}
                  <TableCell className="text-end">
                    {(editable || copyToScope) && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon-sm" aria-label={t('rowMenu.label', { name: row.name })}>
                            <MoreHorizontal className="size-4" aria-hidden="true" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                          align={i18n.dir() === 'rtl' ? 'start' : 'end'}
                          className="w-auto min-w-44 whitespace-nowrap *:data-[slot=dropdown-menu-item]:gap-2.5 *:data-[slot=dropdown-menu-item]:px-2.5 *:data-[slot=dropdown-menu-item]:py-1.5"
                        >
                          {editable ? (
                            <>
                              <DropdownMenuItem onClick={() => setEditTarget(row)}>
                                <Pencil className="text-muted-foreground" aria-hidden="true" />
                                {t('rowMenu.edit')}
                              </DropdownMenuItem>
                              <DropdownMenuItem onClick={() => setCreateSeed({ layers: draftFromLayers(row.layers) })}>
                                <Copy className="text-muted-foreground" aria-hidden="true" />
                                {t('bulk.duplicate')}
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem variant="destructive" onClick={() => setDeleteTarget(row)}>
                                <Trash2 aria-hidden="true" />
                                {t('rowMenu.delete')}
                              </DropdownMenuItem>
                            </>
                          ) : (
                            copyToScope && (
                              <DropdownMenuItem onClick={() => setCreateSeed({ layers: draftFromLayers(row.layers) })}>
                                <Copy className="text-muted-foreground" aria-hidden="true" />
                                {copyToScope.label}
                              </DropdownMenuItem>
                            )
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </TableCell>
                </TableRow>
              )
            })}
        </TableBody>
      </Table>

      {createSeed && (
        <GlassDialog
          title={t('createButtons.glass')}
          initialLayers={createSeed.layers}
          colourOptions={colourOptions}
          takenNames={takenNames()}
          onClose={() => setCreateSeed(null)}
          onSave={async (layers) => {
            await onSaveCreate(layers)
            toast.success(t('messages.createSuccess'))
            setCreateSeed(null)
          }}
        />
      )}

      {editTarget && (
        <GlassDialog
          title={editTarget.name}
          initialLayers={draftFromLayers(editTarget.layers)}
          colourOptions={colourOptions}
          takenNames={takenNames(editTarget.id)}
          onClose={() => setEditTarget(null)}
          onSave={async (layers) => {
            await onSaveEdit(layers)
            toast.success(t('messages.updateSuccess'))
            setEditTarget(null)
          }}
        />
      )}

      <AlertDialog open={!!deleteTarget} onOpenChange={(next) => !next && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {deleteTarget ? t('messages.deleteConfirmTitle', { name: deleteTarget.name }) : ''}
            </AlertDialogTitle>
            <AlertDialogDescription>{t('deleteWarnings.glass')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tCommon('actions.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              disabled={scoped ? companyDelete.isPending : adminDelete.isPending}
              onClick={() => void onDelete()}
            >
              {tCommon('actions.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={bulkDeleteConfirmOpen} onOpenChange={setBulkDeleteConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('bulk.deleteConfirmTitle', { count: selected.size })}</AlertDialogTitle>
            <AlertDialogDescription>{t('deleteWarnings.glass')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tCommon('actions.cancel')}</AlertDialogCancel>
            <AlertDialogAction disabled={bulkBusy} onClick={() => void onBulkDelete()}>
              {tCommon('actions.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
