import { z } from 'zod'
import { SLIDING_MAX_RAILS, SLIDING_MIN_RAILS } from '@repo/types/sliding'
import type { GlassLayer } from '@repo/types/glass'

// Same rationale as CompanyStatus in companies.ts: const objects, not TS
// `enum`s, so they survive erasable-syntax-only TypeScript stripping —
// and the entity files import + re-export these directly rather than
// redeclaring the values, so there's one source of truth for each.

export const SystemType = {
  SLIDING: 'sliding',
  HINGED: 'hinged',
  CURTAIN_WALL: 'curtain_wall',
} as const
export type SystemType = (typeof SystemType)[keyof typeof SystemType]

export const ProfileType = {
  FRAME: 'frame',
  LEAF: 'leaf',
  TRANSOM: 'transom',
  GLASS_BEADING: 'glass_beading',
  INSERT: 'insert',
  SLIDING_INSERT: 'sliding_insert',
  CONTROL_ROD: 'control_rod',
  BOTTOM_RAIL: 'bottom_rail'
} as const
export type ProfileType = (typeof ProfileType)[keyof typeof ProfileType]

// The three cache/read slices — matches the cluster boundaries in
// Section 4 (the only cross-cluster FK is glass reaching into colour).
export const LookupSlice = {
  GLASS: 'glass',
  COLORS: 'colors',
  SYSTEMS: 'systems',
} as const
export type LookupSlice = (typeof LookupSlice)[keyof typeof LookupSlice]

// One version counter per entity, not one global counter — a write to
// `color` no longer retires the cached `systems` slice. `lookup_meta`
// has one row per value here. Glass combinations are gone: a glass of
// any build-up is one `glass` row (docs/glass_single_table_planing.md).
export const LookupEntity = {
  COLOR: 'color',
  PAINT_BRAND: 'paint_brand',
  PAINTING_PRICE: 'painting_price',
  GLASS: 'glass',
  SYSTEM_BRAND: 'system_brand',
  SYSTEM_CATALOG: 'system_catalog',
  SYSTEM_PROFILE: 'system_profile',
} as const
export type LookupEntity = (typeof LookupEntity)[keyof typeof LookupEntity]

// Which entities feed each read slice — the slice's cache key is a
// composite of these entities' versions (see LookupCacheService).
export const LOOKUP_SLICE_ENTITIES: Record<LookupSlice, LookupEntity[]> = {
  [LookupSlice.GLASS]: [LookupEntity.GLASS],
  [LookupSlice.COLORS]: [LookupEntity.COLOR, LookupEntity.PAINT_BRAND, LookupEntity.PAINTING_PRICE],
  [LookupSlice.SYSTEMS]: [LookupEntity.SYSTEM_BRAND, LookupEntity.SYSTEM_CATALOG, LookupEntity.SYSTEM_PROFILE],
}

// The slices the browser holds that a version check says are out of date
// (docs/lookup_caching_planing.md §6.2): a member entity's current version
// is GREATER than the one the cached slice came with. Not "different":
// right after our own write the cached slice can be newer than a version
// answer fetched before it, and refetching then would loop. A slice not
// in `cached` isn't held, so there is nothing to refresh.
export function staleLookupSlices(
  cached: Partial<Record<LookupSlice, Partial<Record<LookupEntity, number>>>>,
  current: Partial<Record<LookupEntity, number>>,
): LookupSlice[] {
  return Object.values(LookupSlice).filter((slice) => {
    const held = cached[slice]
    if (!held) return false
    return LOOKUP_SLICE_ENTITIES[slice].some((entity) => {
      const now = current[entity]
      return now !== undefined && now > (held[entity] ?? 0)
    })
  })
}

// Shared shape for every lookup entity's bulk-select actions (bulk
// delete, bulk duplicate) — see admin-lookups.controller.ts's
// `*/bulk-delete` and `*/bulk-duplicate` routes.
export const bulkIdsSchema = z.object({
  ids: z.array(z.string().uuid()).min(1),
})
export type BulkIdsInput = z.infer<typeof bulkIdsSchema>

// Wraps any entity's create schema for a bulk-duplicate request body —
// the caller (SimpleLookupSection's `duplicate` prop, ColorGridSection's
// bulk duplicate) already builds each row's create payload client-side,
// same as the existing single-row create flow; this just batches them.
export function bulkCreateSchema<T extends z.ZodTypeAny>(itemSchema: T) {
  return z.object({ items: z.array(itemSchema).min(1).max(500) })
}

// `blockedIds` are rows the caller asked to delete but that are still
// referenced elsewhere (e.g. a colour used in a glass's layers) —
// reported back rather than failing the whole batch, so the caller can
// delete everything else in one shot and only re-surface the blocked
// ones. The caller already has each row's own data locally (it's what
// built the selection), so this only needs ids, not display labels.
export interface BulkDeleteResult {
  deletedIds: string[]
  blockedIds: string[]
}

// ---- Colour cluster --------------------------------------------------

export const createColorSchema = z.object({
  code: z.string().trim().min(1).max(50),
  hex: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Must be a 6-digit hex colour, e.g. #F1F0EA.'),
})
export type CreateColorInput = z.infer<typeof createColorSchema>
export const updateColorSchema = createColorSchema.partial()
export type UpdateColorInput = z.infer<typeof updateColorSchema>

export interface ColorSummary {
  id: string
  code: string
  hex: string
  createdAt: string
  updatedAt: string
}

// Result of an Excel import (admin-lookups.controller.ts's
// POST /colors/import). Duplicate RAL codes within the sheet are
// collapsed (last row for a code wins) rather than rejected — the count
// here is informational, not an error.
export interface ColorImportResult {
  created: string[]
  updated: { code: string; oldHex: string; newHex: string }[]
  unchangedCount: number
  duplicates: { code: string; occurrences: number }[]
  errors: string[]
}

export const createPaintBrandSchema = z.object({
  name: z.string().trim().min(1).max(255),
})
export type CreatePaintBrandInput = z.infer<typeof createPaintBrandSchema>
export const updatePaintBrandSchema = createPaintBrandSchema.partial()
export type UpdatePaintBrandInput = z.infer<typeof updatePaintBrandSchema>

export interface PaintBrandSummary {
  id: string
  name: string
  createdAt: string
  updatedAt: string
}

// `type` stays a free string — the actual finish values (powder coat,
// anodised, wood-grain, ...) are still an open question (Section 4).
export const createPaintingPriceSchema = z.object({
  brandId: z.string().min(1),
  type: z.string().trim().min(1).max(50),
  price: z.number().nonnegative(),
})
export type CreatePaintingPriceInput = z.infer<typeof createPaintingPriceSchema>
export const updatePaintingPriceSchema = createPaintingPriceSchema.partial()
export type UpdatePaintingPriceInput = z.infer<typeof updatePaintingPriceSchema>

export interface PaintingPriceSummary {
  id: string
  brandId: string
  brandName: string
  type: string
  price: number
  createdAt: string
  updatedAt: string
}

// ---- Glass cluster -----------------------------------------------------
// docs/glass_single_table_planing.md. The layer schemas and everything
// derived from them live in @repo/types/glass; a write sends layers only.

export interface GlassSummary {
  id: string
  // Generated from the layers (English).
  name: string
  // Total of the layers, rounded up to a whole mm.
  thickness: number
  // kg/m², from the layers.
  weightPerSqm: number
  layers: GlassLayer[]
  createdAt: string
  updatedAt: string
}

// ---- Systems cluster --------------------------------------------------

export const createSystemBrandSchema = z.object({
  name: z.string().trim().min(1).max(255),
})
export type CreateSystemBrandInput = z.infer<typeof createSystemBrandSchema>
export const updateSystemBrandSchema = createSystemBrandSchema.partial()
export type UpdateSystemBrandInput = z.infer<typeof updateSystemBrandSchema>

export interface SystemBrandSummary {
  id: string
  name: string
  createdAt: string
  updatedAt: string
}

export const createSystemCatalogSchema = z.object({
  brandId: z.string().min(1),
  name: z.string().trim().min(1).max(255),
  systemType: z.enum([SystemType.SLIDING, SystemType.HINGED, SystemType.CURTAIN_WALL]),
  maxGlassThickness: z.number().int().positive(),
  maxSashWeight: z.number().int().positive(),
})
export type CreateSystemCatalogInput = z.infer<typeof createSystemCatalogSchema>
export const updateSystemCatalogSchema = createSystemCatalogSchema.partial()
export type UpdateSystemCatalogInput = z.infer<typeof updateSystemCatalogSchema>

export interface SystemCatalogSummary {
  id: string
  brandId: string
  brandName: string
  name: string
  systemType: SystemType
  maxGlassThickness: number
  maxSashWeight: number
  createdAt: string
  updatedAt: string
}

// A sliding frame's rail count — docs/sliding_windows_planing.md §11.
// Meaningful ONLY for a FRAME profile in a SLIDING catalogue; the API
// normalises it on every write (`normalizeSlidingRails`), so clients may
// omit it (→ 2 on a sliding frame) or send a stale value for a hinged
// frame (→ null) and the stored row is still right. Both profile tables
// (platform `system_profile`, tenant `company_system_profile`) carry the
// same nullable column, the `acceptsFlyScreen` posture.
export const slidingRailsSchema = z
  .number()
  .int()
  .min(SLIDING_MIN_RAILS)
  .max(SLIDING_MAX_RAILS)
  .nullable()
  .optional()

export const DEFAULT_SLIDING_RAILS = 2

// A profile's face width, mm, to one decimal — any profile type
// (docs/mitre_cuts_planing.md §4). Null / omitted = the drawing's
// placeholder width for its member.
export const FACE_WIDTH_MAX_MM = 500
export const faceWidthSchema = z
  .number()
  .positive()
  .max(FACE_WIDTH_MAX_MM)
  .refine((v) => Math.abs(v * 10 - Math.round(v * 10)) < 1e-9, { message: 'At most one decimal.' })
  .nullable()
  .optional()

export const isSlidingFrameProfile = (profileType: ProfileType, systemType: SystemType | null | undefined): boolean =>
  profileType === ProfileType.FRAME && systemType === SystemType.SLIDING

/** What actually gets stored: 2 unless told otherwise on a sliding
 * frame, null on everything else no matter what was sent. */
export function normalizeSlidingRails(
  profileType: ProfileType,
  systemType: SystemType | null | undefined,
  input: number | null | undefined,
): number | null {
  if (!isSlidingFrameProfile(profileType, systemType)) return null
  return input ?? DEFAULT_SLIDING_RAILS
}

export const createSystemProfileSchema = z.object({
  catalogId: z.string().min(1),
  profileNo: z.string().trim().min(1).max(100),
  profileType: z.enum([
    ProfileType.FRAME,
    ProfileType.LEAF,
    ProfileType.TRANSOM,
    ProfileType.GLASS_BEADING,
    ProfileType.INSERT,
    ProfileType.SLIDING_INSERT,
    ProfileType.CONTROL_ROD,
    ProfileType.BOTTOM_RAIL,
  ]),
  maxGlassThickness: z.number().int().positive(),
  weight: z.number().positive(),
  perimeter: z.number().int().positive(),
  inertiaIx: z.number().positive(),
  inertiaIy: z.number().positive(),
  image: z.url().nullable().optional(),
  acceptsFlyScreen: z.boolean(),
  slidingRails: slidingRailsSchema,
  faceWidthMm: faceWidthSchema,
})
export type CreateSystemProfileInput = z.infer<typeof createSystemProfileSchema>
export const updateSystemProfileSchema = createSystemProfileSchema.partial()
export type UpdateSystemProfileInput = z.infer<typeof updateSystemProfileSchema>

export interface SystemProfileSummary {
  id: string
  catalogId: string
  catalogName: string
  profileNo: string
  profileType: ProfileType
  maxGlassThickness: number
  weight: number
  perimeter: number
  inertiaIx: number
  inertiaIy: number
  image: string | null
  acceptsFlyScreen: boolean
  slidingRails: number | null
  faceWidthMm: number | null
  createdAt: string
  updatedAt: string
}

// Result of the combined Brand/Catalogue/Profile Excel import (see
// admin-lookups.controller.ts's POST systems/import). One sub-result per
// table since each is its own lookup_meta row/version — a sheet that
// only touches catalogues shouldn't look like it also touched profiles.
export interface SystemsImportEntityResult {
  created: string[]
  updated: string[]
  unchangedCount: number
  errors: string[]
}

export interface SystemsImportResult {
  brands: SystemsImportEntityResult
  catalogs: SystemsImportEntityResult
  profiles: SystemsImportEntityResult
}

// ---- The tenant read API ------------------------------------------------

// Keyed by LookupEntity — every entity's current version in one call,
// since the admin UI needs to show the version of whichever table is
// on screen, and a client fetching one slice needs to know which of
// its member entities is now stale.
export type LookupVersion = Record<LookupEntity, number>

export interface GlassLookups {
  glass: GlassSummary[]
}

export interface ColorLookups {
  colors: ColorSummary[]
  brands: PaintBrandSummary[]
  prices: PaintingPriceSummary[]
}

export interface SystemLookups {
  brands: SystemBrandSummary[]
  catalogs: SystemCatalogSummary[]
  profiles: SystemProfileSummary[]
}
