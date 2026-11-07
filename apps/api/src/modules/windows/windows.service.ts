import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { In, type EntityManager } from 'typeorm';
import {
  GlassKind,
  HeadShape,
  freeWindowName,
  type CreateWindowInput,
  type MoveWindowsInput,
  type MoveWindowsResult,
  type UpdateWindowInput,
  type WindowDetail,
  type WindowPanelInput,
  type WindowDividerDetail,
  type WindowDividerInput,
  type WindowPanelDetail,
  type WindowSectionInput,
  type WindowSectionDetail,
  type WindowSummary,
} from '@repo/types/windows';
import {
  LookupScope,
  formatScopedRef,
  type ScopedRef,
} from '@repo/types/company-lookups';
import { Project } from '../../database/tenant/entities/project.entity';
import { Window } from '../../database/tenant/entities/window.entity';
import { WindowDivider } from '../../database/tenant/entities/window-divider.entity';
import { WindowPanel } from '../../database/tenant/entities/window-panel.entity';
import { WindowSection } from '../../database/tenant/entities/window-section.entity';
import { TenantContextService } from '../tenancy/tenant-context.service';
import { resolveScopedRef } from '../company-lookups/scoped-ref.util';
import { translatePostgresError } from '../lookups/pg-error.util';
import { PlanAccess } from '../subscriptions/plan-access.service';

/**
 * Window assemblies — one manufacturing job's individual designs —
 * inside one manufacturer's schema. See
 * docs/window_assembly_planing.md.
 *
 * Same rules as ProjectsService: every body runs through
 * `tenantContext.run()`, nothing here knows a schema name, and no
 * repository is injected. All of a request's tenant work happens inside
 * ONE `run()` call — nested calls open independent transactions that
 * cannot see each other's writes, which matters here because replacing
 * a panel set is a delete followed by an insert.
 */
@Injectable()
export class WindowsService {
  constructor(
    private readonly tenantContext: TenantContextService,
    private readonly planAccess: PlanAccess,
  ) {}

  list(projectId: string): Promise<WindowSummary[]> {
    return this.tenantContext.run(async (manager) => {
      const windows = await findProjectWindows(manager, projectId);
      return windows.map(toSummary);
    });
  }

  detail(id: string): Promise<WindowDetail> {
    return this.tenantContext.run(async (manager) =>
      toDetail(await this.findOrFail(manager, id)),
    );
  }

  create(
    input: CreateWindowInput,
    createdByUserId: string,
  ): Promise<WindowDetail> {
    return this.tenantContext.run(async (manager) => {
      // Checked inside the SAME run() as the insert, so it shares one
      // transaction with it — same reasoning as ProjectsService.create's
      // client check. The FK would reject a bad id anyway; this turns a
      // raw constraint violation into a 400 that names the problem.
      const projectExists = await manager.exists(Project, {
        where: { id: input.projectId },
      });
      if (!projectExists) {
        throw new BadRequestException('That project does not exist.');
      }
      await this.planAccess.assertProjectsEditable(manager, [input.projectId]);

      const panels = prepareAssembly(input.panels);
      const outer = boundingSize(panels);
      const isThermalBreak = input.isThermalBreak ?? false;
      assertColoursFitThermalBreak(panels, isThermalBreak);

      const window = manager.create(Window, {
        projectId: input.projectId,
        name: input.name,
        widthMm: outer.widthMm,
        heightMm: outer.heightMm,
        quantity: input.quantity,
        location: input.location ?? null,
        notes: input.notes ?? null,
        isThermalBreak,
        createdByUserId,
      });

      try {
        await manager.save(window);
        window.panels = await this.writePanels(manager, window.id, panels);
      } catch (error) {
        this.translateWriteError(error);
      }

      return toDetail(window);
    });
  }

  update(id: string, input: UpdateWindowInput): Promise<WindowDetail> {
    return this.tenantContext.run(async (manager) => {
      const window = await this.findOrFail(manager, id);
      await this.planAccess.assertProjectsEditable(manager, [window.projectId]);

      if (input.name !== undefined) window.name = input.name;
      if (input.quantity !== undefined) window.quantity = input.quantity;
      if (input.location !== undefined) window.location = input.location;
      if (input.notes !== undefined) window.notes = input.notes;

      // `panels` REPLACES the whole set rather than merging — the dialog
      // always submits the complete design, and a partial merge would
      // only add a way for the two sides to disagree about which panels
      // still exist. The overall size is re-derived from whatever came
      // in; it is never taken from the request (see createWindowSchema).
      const replacement =
        input.panels !== undefined ? prepareAssembly(input.panels) : null;
      if (input.isThermalBreak !== undefined) {
        window.isThermalBreak = input.isThermalBreak;
      }
      // Checked against whichever panels the window ends up with: a
      // PATCH that only turns the thermal break off must not leave a
      // stored panel with two colours behind.
      if (replacement || input.isThermalBreak !== undefined) {
        assertColoursFitThermalBreak(
          replacement ?? (window.panels ?? []).map(toPanelDetail),
          window.isThermalBreak,
        );
      }
      if (replacement) {
        const outer = boundingSize(replacement);
        window.widthMm = outer.widthMm;
        window.heightMm = outer.heightMm;
      }

      // Set explicitly: when only `panels` changed, the window row's own
      // columns are unchanged and TypeORM would skip the UPDATE, leaving
      // `updated_at` behind. The bar optimiser's cache keys on it
      // (docs/reports_planing.md §6), so every edit must move it.
      window.updatedAt = new Date();

      try {
        await manager.save(window);
        if (replacement) {
          await manager.delete(WindowPanel, { windowId: window.id });
          window.panels = await this.writePanels(
            manager,
            window.id,
            replacement,
          );
        }
      } catch (error) {
        this.translateWriteError(error);
      }

      return toDetail(window);
    });
  }

  /**
   * Moves windows into another project (the board's "Move to"), in one
   * transaction: all of them or none. Windows are looked up first, so a
   * window the caller can't see is a 404 whatever the target. One
   * already in the target is left alone. A name the target already has
   * is renamed "name (2)"… (`freeWindowName`, case-insensitive like
   * UQ_windows_project_name), in request order. Saving moves
   * `updated_at`, so anything cached per window sees the change.
   */
  move(input: MoveWindowsInput): Promise<MoveWindowsResult> {
    return this.tenantContext.run(async (manager) => {
      const ids = [...new Set(input.windowIds)];
      const found = await manager.find(Window, { where: { id: In(ids) } });
      if (found.length !== ids.length) {
        throw new NotFoundException('Window not found.');
      }

      const projectExists = await manager.exists(Project, {
        where: { id: input.projectId },
      });
      if (!projectExists) {
        throw new BadRequestException('That project does not exist.');
      }
      // Free (B13): moving out of or into a read-only project is an edit.
      await this.planAccess.assertProjectsEditable(manager, [
        input.projectId,
        ...found.map((w) => w.projectId),
      ]);

      const byId = new Map(found.map((w) => [w.id, w]));
      const incoming = ids
        .map((id) => byId.get(id)!)
        .filter((w) => w.projectId !== input.projectId);
      if (incoming.length === 0) return { moved: 0, renamed: 0 };

      const existing = await manager.find(Window, {
        where: { projectId: input.projectId },
        select: { id: true, name: true },
      });
      const taken = new Set(existing.map((w) => w.name.toLowerCase()));

      let renamed = 0;
      for (const window of incoming) {
        const name = freeWindowName(window.name, taken);
        if (name !== window.name) renamed++;
        taken.add(name.toLowerCase());
        window.name = name;
        window.projectId = input.projectId;
      }

      try {
        await manager.save(incoming);
      } catch (error) {
        this.translateWriteError(error);
      }
      return { moved: incoming.length, renamed };
    });
  }

  /**
   * No typed confirmation server-side — same posture as
   * ProjectsService.remove: this destroys one window, not a cascade
   * through an unknown number of them. The dialog in the UI is the
   * friction. Panels go with it via FK_window_panels_window's CASCADE.
   */
  remove(id: string): Promise<void> {
    return this.tenantContext.run(async (manager) => {
      const window = await this.findOrFail(manager, id);
      await manager.remove(window);
    });
  }

  private async writePanels(
    manager: EntityManager,
    windowId: string,
    panels: WindowPanelInput[],
  ): Promise<WindowPanel[]> {
    const rows = panels.map((panel, position) =>
      manager.create(WindowPanel, {
        ...toPanelColumns(panel),
        windowId,
        position,
      }),
    );
    const saved = await manager.save(rows);
    // Sections reference the panel's real (generated) id, so they can
    // only be written after the panel row itself exists — same
    // two-step shape `create()`/`update()` already use for
    // Window → WindowPanel just above.
    for (let i = 0; i < saved.length; i++) {
      saved[i].sections = await this.writeSections(
        manager,
        saved[i].id,
        panels[i].sections,
      );
      saved[i].dividers = await this.writeDividers(
        manager,
        saved[i].id,
        panels[i].dividers,
      );
    }
    return saved;
  }

  private async writeDividers(
    manager: EntityManager,
    panelId: string,
    dividers: WindowDividerInput[],
  ): Promise<WindowDivider[]> {
    if (dividers.length === 0) return [];
    const rows = dividers.map((divider, position) =>
      manager.create(WindowDivider, {
        ...toDividerColumns(divider),
        panelId,
        position,
      }),
    );
    return manager.save(rows);
  }

  private async writeSections(
    manager: EntityManager,
    panelId: string,
    sections: WindowSectionInput[],
  ): Promise<WindowSection[]> {
    const rows = sections.map((section, position) =>
      manager.create(WindowSection, {
        ...toSectionColumns(section),
        panelId,
        position,
      }),
    );
    return manager.save(rows);
  }

  private async findOrFail(
    manager: EntityManager,
    id: string,
  ): Promise<Window> {
    const window = await manager.findOne(Window, {
      where: { id },
      // See list()'s own comment: the nested relation needs its own
      // explicit `true`, TypeORM does not cascade it from the parent.
      relations: { panels: { sections: true, dividers: true } },
      order: {
        panels: {
          position: 'ASC',
          sections: { position: 'ASC' },
          dividers: { position: 'ASC' },
        },
      },
    });
    // 404 rather than 403 for another tenant's id — same reasoning as
    // ProjectsService.findOrFail: the search_path makes their rows
    // invisible here, so there's nothing to distinguish "someone else's"
    // from "does not exist", which is the correct answer either way.
    if (!window) throw new NotFoundException('Window not found.');
    return window;
  }

  private translateWriteError(error: unknown): never {
    const code = (error as { code?: string } | undefined)?.code;
    if (code === '23505') {
      throw new ConflictException(
        'You already have a window called that in this project.',
      );
    }
    translatePostgresError(
      error,
      'That frame, divider, sash, glass beading, glass, or colour reference does not exist.',
    );
  }
}

// ---- Assembly geometry ----------------------------------------------
//
// The invariants in docs/window_assembly_planing.md §1. Overlap and
// connectivity are relationships BETWEEN rows, which a row-scoped CHECK
// constraint cannot see, so they are enforced here rather than in the
// migration. Origin normalisation is applied rather than rejected: the
// client already has the same helper, and shifting is idempotent, so an
// assembly ends up with exactly one stored representation either way.
//
// Deliberately NOT enforced: that the panels tile their bounding box. A
// stepped, L-shaped assembly is a real fabricated shape — the UI flags
// it amber, the API accepts it.

/** Normalises the origin and every panel's head, then enforces overlap
 * and connectivity.
 *
 * Every rule scoped to ONE panel's own fields — head shape and rise,
 * divider ids and their anchor ordering, the default-profile
 * requirement, section face keys — is NOT re-checked here:
 * `windowPanelSchema`'s `superRefine` (packages/types/src/windows.ts)
 * already enforces it on every request via the global
 * `ZodValidationPipe` before this method runs, and nothing calls
 * `WindowsService.create`/`.update` outside that HTTP path. The service
 * re-checks only what Zod structurally cannot see: relationships
 * BETWEEN panels (overlap, connectivity). Light GEOMETRY (that the
 * face keys match the lights the dividers really make) needs the arch
 * maths only apps/web has — the editor's `lightsMismatch` blocks Save
 * (docs/free_dividers_planing.md's assumptions). */
/** Without a thermal break a panel has ONE colour, stored on both
 * sides (one side alone is fine: reports fill the other). Two different
 * sides need the thermal break on (Mario 2026-11-07). */
function assertColoursFitThermalBreak(
  panels: { interiorColor?: string | null; exteriorColor?: string | null }[],
  isThermalBreak: boolean,
): void {
  if (isThermalBreak) return;
  const split = panels.some(
    (p) =>
      p.interiorColor && p.exteriorColor && p.interiorColor !== p.exteriorColor,
  );
  if (split) {
    throw new BadRequestException(
      'Interior and exterior colours can differ only on a thermal break window.',
    );
  }
}

function prepareAssembly(panels: WindowPanelInput[]): WindowPanelInput[] {
  const normalized = normalizeHeads(normalizeOrigin(panels));
  assertNoOverlap(normalized);
  assertConnected(normalized);
  return normalized;
}

function normalizeOrigin(panels: WindowPanelInput[]): WindowPanelInput[] {
  const minX = Math.min(...panels.map((p) => p.xMm));
  const minY = Math.min(...panels.map((p) => p.yMm));
  if (minX === 0 && minY === 0) return panels;
  return panels.map((p) => ({ ...p, xMm: p.xMm - minX, yMm: p.yMm - minY }));
}

/** A `round` head's rise is always exactly `widthMm / 2` — a true
 * semicircle — regardless of what a client sent for `headRiseMm`
 * (Zod only checks it's non-null on a non-flat head, not that it's
 * accurate; `round` doesn't get its own derivation in
 * arch-geometry.ts either, it's segmental with the rise pinned).
 *
 * Every non-flat shape's rise is ALSO clamped below its own
 * `heightMm` — at or beyond it, the springing line falls at or below
 * the panel's own bottom edge and the curve extends past its declared
 * rect rather than staying inside it, the same invariant `arch-
 * geometry.ts`'s `normalizeHeadRise` enforces client-side. Found live,
 * not hypothetical: a 3000×500 panel with a round head demands a
 * 1500mm rise — more than triple its own height — because `round`'s
 * derivation above has no awareness of `heightMm` at all. Clamped
 * rather than rejected: one stored representation per design, same
 * posture as `normalizeOrigin` just above and as `round`'s own rise
 * already was before this fix. */
function normalizeHeads(panels: WindowPanelInput[]): WindowPanelInput[] {
  return panels.map((panel) => {
    if (panel.headShape === HeadShape.FLAT) return panel;
    const raw =
      panel.headShape === HeadShape.ROUND
        ? panel.widthMm / 2
        : (panel.headRiseMm ?? 0);
    const headRiseMm = Math.min(raw, panel.heightMm - 1);
    return headRiseMm === panel.headRiseMm ? panel : { ...panel, headRiseMm };
  });
}

function boundingSize(panels: WindowPanelInput[]): {
  widthMm: number;
  heightMm: number;
} {
  return {
    widthMm: Math.max(...panels.map((p) => p.xMm + p.widthMm)),
    heightMm: Math.max(...panels.map((p) => p.yMm + p.heightMm)),
  };
}

/** Length of the overlap between two 1-D spans; 0 or less means none. */
function spanOverlap(a0: number, a1: number, b0: number, b1: number): number {
  return Math.min(a1, b1) - Math.max(a0, b0);
}

function assertNoOverlap(panels: WindowPanelInput[]): void {
  for (let i = 0; i < panels.length; i++) {
    for (let j = i + 1; j < panels.length; j++) {
      const a = panels[i];
      const b = panels[j];
      const x = spanOverlap(a.xMm, a.xMm + a.widthMm, b.xMm, b.xMm + b.widthMm);
      const y = spanOverlap(
        a.yMm,
        a.yMm + a.heightMm,
        b.yMm,
        b.yMm + b.heightMm,
      );
      if (x > 0 && y > 0) {
        throw new BadRequestException(
          `Panels ${i + 1} and ${j + 1} overlap. Panels may share an edge but not an area.`,
        );
      }
    }
  }
}

/**
 * Two panels are coupled when they share an edge SEGMENT of non-zero
 * length. Corner contact is deliberately not adjacency — two units
 * meeting at a point are not joined in any physical sense.
 */
function edgesTouch(a: WindowPanelInput, b: WindowPanelInput): boolean {
  const verticallyAligned =
    spanOverlap(a.yMm, a.yMm + a.heightMm, b.yMm, b.yMm + b.heightMm) > 0;
  const horizontallyAligned =
    spanOverlap(a.xMm, a.xMm + a.widthMm, b.xMm, b.xMm + b.widthMm) > 0;
  const sideBySide = a.xMm + a.widthMm === b.xMm || b.xMm + b.widthMm === a.xMm;
  const stacked = a.yMm + a.heightMm === b.yMm || b.yMm + b.heightMm === a.yMm;
  return (sideBySide && verticallyAligned) || (stacked && horizontallyAligned);
}

function assertConnected(panels: WindowPanelInput[]): void {
  const seen = new Set<number>([0]);
  const queue = [0];
  while (queue.length > 0) {
    const current = queue.shift() as number;
    for (let i = 0; i < panels.length; i++) {
      if (seen.has(i)) continue;
      if (!edgesTouch(panels[current], panels[i])) continue;
      seen.add(i);
      queue.push(i);
    }
  }
  if (seen.size !== panels.length) {
    const orphan = panels.findIndex((_, i) => !seen.has(i));
    throw new BadRequestException(
      `Panel ${orphan + 1} is not attached to the rest of the assembly. Every panel must share an edge with another.`,
    );
  }
}

// ---- Column mapping --------------------------------------------------

function toPanelColumns(
  panel: WindowPanelInput,
): Omit<
  WindowPanel,
  'id' | 'window' | 'windowId' | 'position' | 'sections' | 'dividers'
> {
  const framePair = resolveScopedRef(panel.frameProfile);
  const dividerPair = resolveOptionalScopedRef(panel.dividerProfile);
  const interiorPair = resolveOptionalScopedRef(panel.interiorColor);
  const exteriorPair = resolveOptionalScopedRef(panel.exteriorColor);

  return {
    xMm: panel.xMm,
    yMm: panel.yMm,
    widthMm: panel.widthMm,
    heightMm: panel.heightMm,
    framePlatformProfileId: framePair.platformId,
    frameCompanyProfileId: framePair.companyId,
    dividerPlatformProfileId: dividerPair.platformId,
    dividerCompanyProfileId: dividerPair.companyId,
    isDoor: panel.isDoor,
    interiorColorPlatformId: interiorPair.platformId,
    interiorColorCompanyId: interiorPair.companyId,
    exteriorColorPlatformId: exteriorPair.platformId,
    exteriorColorCompanyId: exteriorPair.companyId,
    headShape: panel.headShape,
    headRiseMm: panel.headRiseMm ?? null,
  };
}

function toDividerColumns(
  divider: WindowDividerInput,
): Omit<WindowDivider, 'id' | 'panel' | 'panelId' | 'position'> {
  const profilePair = resolveOptionalScopedRef(divider.profile);
  return {
    dividerKey: divider.id,
    fromOn: divider.from.on,
    fromAt: divider.from.at,
    toOn: divider.to.on,
    toAt: divider.to.at,
    sagMm: divider.sagMm,
    profilePlatformId: profilePair.platformId,
    profileCompanyId: profilePair.companyId,
    cutLengthMm: divider.cut.lengthMm,
    cutFromLeftDeg: divider.cut.fromLeftDeg,
    cutFromRightDeg: divider.cut.fromRightDeg,
    cutToLeftDeg: divider.cut.toLeftDeg,
    cutToRightDeg: divider.cut.toRightDeg,
  };
}

function toSectionColumns(
  section: WindowSectionInput,
): Omit<WindowSection, 'id' | 'panel' | 'panelId' | 'position'> {
  const sashPair = resolveOptionalScopedRef(section.sashProfile);
  const beadPair = resolveOptionalScopedRef(section.beadProfile);
  const glassPair = resolveScopedRef(section.glass);
  const isSingle = section.glassKind === GlassKind.SINGLE;

  return {
    faceKey: section.faceKey,
    sectionKind: section.kind,
    sashPlatformProfileId: sashPair.platformId,
    sashCompanyProfileId: sashPair.companyId,
    beadPlatformProfileId: beadPair.platformId,
    beadCompanyProfileId: beadPair.companyId,
    openingType: section.openingType ?? null,
    glassKind: section.glassKind,
    glassPlatformSingleId: isSingle ? glassPair.platformId : null,
    glassCompanySingleId: isSingle ? glassPair.companyId : null,
    glassPlatformCombinationId: isSingle ? null : glassPair.platformId,
    glassCompanyCombinationId: isSingle ? null : glassPair.companyId,
    hasFlyScreen: section.hasFlyScreen,
    sliding: section.sliding,
  };
}

// `undefined` (absent from the request) and `null` (explicitly cleared)
// both resolve to an empty pair; a real `ScopedRef` resolves to the
// platform/company pair — same nullable-pair shape `company-lookups`
// already uses. Only interior/exterior colour ever need this nullable
// form; frame/sash/glass are always-required refs and call
// `resolveScopedRef` directly.
function resolveOptionalScopedRef(ref: ScopedRef | null | undefined): {
  platformId: string | null;
  companyId: string | null;
} {
  if (!ref) return { platformId: null, companyId: null };
  return resolveScopedRef(ref);
}

// The DB's CHECK constraints guarantee exactly one side of each pair is
// set (or, for the two optional colours, at most one) — these throw only
// if that invariant were somehow violated, which would mean the CHECK
// itself failed to do its job.
function toRequiredScopedRef(
  platformId: string | null,
  companyId: string | null,
): ScopedRef {
  if (platformId) return formatScopedRef(LookupScope.PLATFORM, platformId);
  if (companyId) return formatScopedRef(LookupScope.COMPANY, companyId);
  throw new Error(
    'Expected exactly one of a required reference pair to be set.',
  );
}

function toOptionalScopedRef(
  platformId: string | null,
  companyId: string | null,
): ScopedRef | null {
  if (platformId) return formatScopedRef(LookupScope.PLATFORM, platformId);
  if (companyId) return formatScopedRef(LookupScope.COMPANY, companyId);
  return null;
}

/**
 * Panels in stored order. A window with none is impossible through this
 * service (the schema demands at least one, and both write paths go
 * through `prepareAssembly`), so an empty set means the row was written
 * by something else — worth failing loudly rather than rendering a
 * window with no build.
 */
function orderedPanels(window: Window): WindowPanel[] {
  const panels = window.panels ?? [];
  if (panels.length === 0) {
    throw new Error(`Window ${window.id} has no panels.`);
  }
  return [...panels].sort((a, b) => a.position - b.position);
}

/**
 * A panel's sections in the order the editor sent them (top to bottom,
 * then left to right — docs/free_dividers_planing.md §4.2). A panel with
 * none is impossible through this service: every panel has at least one
 * light.
 */
function orderedSections(panel: WindowPanel): WindowSection[] {
  const sections = panel.sections ?? [];
  if (sections.length === 0) {
    throw new Error(`Panel ${panel.id} has no sections.`);
  }
  return [...sections].sort((a, b) => a.position - b.position);
}

function orderedDividers(panel: WindowPanel): WindowDivider[] {
  return [...(panel.dividers ?? [])].sort((a, b) => a.position - b.position);
}

/** Every window of a project with its panels, sections and dividers,
 * in name order (panels/sections/dividers by position). */
function findProjectWindows(
  manager: EntityManager,
  projectId: string,
): Promise<Window[]> {
  return manager.find(Window, {
    where: { projectId },
    // TypeORM does not cascade a nested relation just because the
    // parent one is requested — `panels: true` alone loads every
    // panel with `sections: undefined`, not `[]`, so `panels:
    // { sections: true }` is required here too.
    relations: { panels: { sections: true, dividers: true } },
    order: {
      name: 'ASC',
      panels: {
        position: 'ASC',
        sections: { position: 'ASC' },
        dividers: { position: 'ASC' },
      },
    },
  });
}

/** A project's windows as details, inside the caller's tenant
 * transaction — the bar optimiser report reads them alongside its own
 * tables in one `run()` (docs/reports_planing.md §7). */
export async function loadProjectWindows(
  manager: EntityManager,
  projectId: string,
): Promise<WindowDetail[]> {
  return (await findProjectWindows(manager, projectId)).map(toDetail);
}

function toSummary(window: Window): WindowSummary {
  const panels = orderedPanels(window);
  // The card's frame is the FIRST panel's, its glass is that panel's
  // FIRST (top-left) section's — an assembly has no single frame
  // or glass. The card draws the whole thing, so the full panel set
  // goes out with the summary: these rows are already loaded (resolving
  // `first`/`firstSection` needs them anyway), and the alternative is
  // one detail request per card.
  const first = panels[0];
  const firstSection = orderedSections(first)[0];
  return {
    id: window.id,
    name: window.name,
    widthMm: window.widthMm,
    heightMm: window.heightMm,
    quantity: window.quantity,
    panels: panels.map(toPanelDetail),
    frameProfile: toRequiredScopedRef(
      first.framePlatformProfileId,
      first.frameCompanyProfileId,
    ),
    glassKind: firstSection.glassKind as WindowSummary['glassKind'],
    glass: toGlassRef(firstSection),
    hasFlyScreen: firstSection.hasFlyScreen,
    isDoor: first.isDoor,
    isThermalBreak: window.isThermalBreak,
  };
}

function toGlassRef(section: WindowSection): ScopedRef {
  const isSingle = section.glassKind === GlassKind.SINGLE;
  return toRequiredScopedRef(
    isSingle
      ? section.glassPlatformSingleId
      : section.glassPlatformCombinationId,
    isSingle ? section.glassCompanySingleId : section.glassCompanyCombinationId,
  );
}

function toSectionDetail(section: WindowSection): WindowSectionDetail {
  return {
    faceKey: section.faceKey,
    kind: section.sectionKind as WindowSectionDetail['kind'],
    sashProfile: toOptionalScopedRef(
      section.sashPlatformProfileId,
      section.sashCompanyProfileId,
    ),
    beadProfile: toOptionalScopedRef(
      section.beadPlatformProfileId,
      section.beadCompanyProfileId,
    ),
    openingType: section.openingType as WindowSectionDetail['openingType'],
    glassKind: section.glassKind as WindowSectionDetail['glassKind'],
    glass: toGlassRef(section),
    hasFlyScreen: section.hasFlyScreen,
    sliding: section.sliding,
  };
}

function toPanelDetail(panel: WindowPanel): WindowPanelDetail {
  return {
    xMm: panel.xMm,
    yMm: panel.yMm,
    widthMm: panel.widthMm,
    heightMm: panel.heightMm,
    frameProfile: toRequiredScopedRef(
      panel.framePlatformProfileId,
      panel.frameCompanyProfileId,
    ),
    dividerProfile: toOptionalScopedRef(
      panel.dividerPlatformProfileId,
      panel.dividerCompanyProfileId,
    ),
    dividers: orderedDividers(panel).map(toDividerDetail),
    sections: orderedSections(panel).map(toSectionDetail),
    isDoor: panel.isDoor,
    interiorColor: toOptionalScopedRef(
      panel.interiorColorPlatformId,
      panel.interiorColorCompanyId,
    ),
    exteriorColor: toOptionalScopedRef(
      panel.exteriorColorPlatformId,
      panel.exteriorColorCompanyId,
    ),
    headShape: panel.headShape as WindowPanelDetail['headShape'],
    headRiseMm: panel.headRiseMm,
  };
}

function toDividerDetail(divider: WindowDivider): WindowDividerDetail {
  return {
    id: divider.dividerKey,
    from: { on: divider.fromOn, at: divider.fromAt },
    to: { on: divider.toOn, at: divider.toAt },
    sagMm: divider.sagMm,
    profile: toOptionalScopedRef(
      divider.profilePlatformId,
      divider.profileCompanyId,
    ),
    cut: {
      lengthMm: divider.cutLengthMm,
      fromLeftDeg: divider.cutFromLeftDeg,
      fromRightDeg: divider.cutFromRightDeg,
      toLeftDeg: divider.cutToLeftDeg,
      toRightDeg: divider.cutToRightDeg,
    },
  };
}

function toDetail(window: Window): WindowDetail {
  return {
    ...toSummary(window),
    projectId: window.projectId,
    location: window.location,
    notes: window.notes,
    createdByUserId: window.createdByUserId,
    createdAt: window.createdAt.toISOString(),
    updatedAt: window.updatedAt.toISOString(),
  };
}
