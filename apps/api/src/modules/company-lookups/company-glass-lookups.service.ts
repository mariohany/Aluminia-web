import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import type { EntityManager } from 'typeorm';
import {
  LookupScope,
  parseScopedRef,
  type CompanyGlassLookups,
  type CompanyLookupSliceResponse,
  type CompanyGlassSummary,
} from '@repo/types/company-lookups';
import {
  LOOKUP_SLICE_ENTITIES,
  LookupSlice,
  type BulkDeleteResult,
} from '@repo/types/lookups';
import {
  glassColorRefs,
  glassName,
  glassThicknessMm,
  glassWeightPerSqm,
  type GlassLayer,
  type WriteGlassInput,
} from '@repo/types/glass';
import { Color } from '../../database/control-plane/entities/color.entity';
import { Glass } from '../../database/control-plane/entities/glass.entity';
import { CompanyColor } from '../../database/tenant/entities/company-color.entity';
import { CompanyGlass } from '../../database/tenant/entities/company-glass.entity';
import { TenantContextService } from '../tenancy/tenant-context.service';
import { readCompanyLookupVersions } from './company-lookup-versions';
import { assertGlassAvailable } from './platform-collision.util';
import { findBlockedIds } from './find-blocked-ids.util';

const IN_USE_MESSAGE = 'This glass is used by a window and cannot be deleted.';

// Glass cluster's tenant-owned counterpart to GlassLookupsService
// (docs/glass_single_table_planing.md). A company glass's layers may
// use platform and company colours alike; the name, thickness and
// weight are worked out here from the layers, never sent. See
// CompanyColorLookupsService's header comment for the "one
// tenantContext.run() call, platform reads mixed in freely" pattern.
@Injectable()
export class CompanyGlassLookupsService {
  constructor(
    private readonly tenantContext: TenantContextService,
    @InjectRepository(Glass)
    private readonly platformGlasses: Repository<Glass>,
    @InjectRepository(Color) private readonly platformColors: Repository<Color>,
  ) {}

  // No standalone list route — see CompanyColorLookupsService's comment
  // on why only assembleSlice() is wired to a controller GET.

  async createGlass(input: WriteGlassInput): Promise<CompanyGlassSummary> {
    return this.tenantContext.run(async (manager) => {
      const values = await this.derive(manager, input.layers);
      await assertGlassAvailable(this.platformGlasses, values.name);
      const glass = manager.create(CompanyGlass, values);
      await saveUnique(manager, glass);
      return toCompanyGlassSummary(glass);
    });
  }

  async updateGlass(
    id: string,
    input: WriteGlassInput,
  ): Promise<CompanyGlassSummary> {
    return this.tenantContext.run(async (manager) => {
      const glass = await manager.findOneBy(CompanyGlass, { id });
      if (!glass) throw new NotFoundException('Glass not found.');
      const values = await this.derive(manager, input.layers);
      await assertGlassAvailable(this.platformGlasses, values.name);
      Object.assign(glass, values);
      await saveUnique(manager, glass);
      return toCompanyGlassSummary(glass);
    });
  }

  async deleteGlass(id: string): Promise<void> {
    return this.tenantContext.run(async (manager) => {
      const glass = await manager.findOneBy(CompanyGlass, { id });
      if (!glass) throw new NotFoundException('Glass not found.');
      if ((await usedByWindows(manager, [id])).size > 0) {
        throw new ConflictException(IN_USE_MESSAGE);
      }
      await manager.delete(CompanyGlass, { id });
    });
  }

  async bulkDeleteGlass(ids: string[]): Promise<BulkDeleteResult> {
    return this.tenantContext.run(async (manager) => {
      const blockedIds = await usedByWindows(manager, ids);
      const deletableIds = ids.filter((id) => !blockedIds.has(id));
      if (deletableIds.length > 0)
        await manager.delete(CompanyGlass, deletableIds);
      return { deletedIds: deletableIds, blockedIds: [...blockedIds] };
    });
  }

  // ---- Tenant read slice ----

  async assembleSlice(): Promise<
    CompanyLookupSliceResponse<CompanyGlassLookups>
  > {
    return this.tenantContext.run(async (manager) => {
      const versions = await readCompanyLookupVersions(
        manager,
        LOOKUP_SLICE_ENTITIES[LookupSlice.GLASS],
      );
      const glass = await manager.find(CompanyGlass, {
        order: { name: 'ASC' },
      });
      return {
        versions,
        data: { glass: glass.map(toCompanyGlassSummary) },
      };
    });
  }

  // Name, thickness and weight from the layers. Every colour must exist
  // in its own scope (400 otherwise); its code goes into the name.
  private async derive(
    manager: EntityManager,
    layers: GlassLayer[],
  ): Promise<
    Pick<CompanyGlass, 'name' | 'thickness' | 'weightPerSqm' | 'layers'>
  > {
    const platformIds: string[] = [];
    const companyIds: string[] = [];
    for (const ref of glassColorRefs(layers)) {
      const { scope, id } = parseScopedRef(ref);
      (scope === LookupScope.PLATFORM ? platformIds : companyIds).push(id);
    }
    const [platform, company]: [Color[], CompanyColor[]] = await Promise.all([
      platformIds.length
        ? this.platformColors.findBy({ id: In(platformIds) })
        : Promise.resolve([]),
      companyIds.length
        ? manager.findBy(CompanyColor, { id: In(companyIds) })
        : Promise.resolve([]),
    ]);
    if (
      platform.length !== platformIds.length ||
      company.length !== companyIds.length
    ) {
      throw new BadRequestException('A colour in the layers does not exist.');
    }
    const codes = new Map<string, string>([
      ...platform.map((c) => [`platform:${c.id}`, c.code] as [string, string]),
      ...company.map((c) => [`company:${c.id}`, c.code] as [string, string]),
    ]);
    return {
      name: glassName(layers, (ref) => codes.get(ref) ?? null),
      thickness: glassThicknessMm(layers),
      weightPerSqm: glassWeightPerSqm(layers),
      layers,
    };
  }
}

// FK_window_sections_glass_company is RESTRICT; checked first so the
// answer is a clear 409, and so bulk delete can report what's blocked.
function usedByWindows(
  manager: EntityManager,
  ids: string[],
): Promise<Set<string>> {
  return findBlockedIds(manager, ids, [
    { table: 'window_sections', column: 'glass_company_id' },
  ]);
}

// UQ_company_glass_name: the same layers give the same name.
async function saveUnique(
  manager: EntityManager,
  glass: CompanyGlass,
): Promise<void> {
  try {
    await manager.save(glass);
  } catch (error) {
    if ((error as { code?: string } | undefined)?.code === '23505') {
      throw new ConflictException(
        `You already have this glass: "${glass.name}".`,
      );
    }
    throw error;
  }
}

function toCompanyGlassSummary(glass: CompanyGlass): CompanyGlassSummary {
  return {
    id: glass.id,
    name: glass.name,
    thickness: glass.thickness,
    weightPerSqm: glass.weightPerSqm,
    layers: glass.layers,
    scope: LookupScope.COMPANY,
    createdAt: glass.createdAt.toISOString(),
    updatedAt: glass.updatedAt.toISOString(),
  };
}
