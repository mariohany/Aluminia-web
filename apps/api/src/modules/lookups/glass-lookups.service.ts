import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository, type EntityManager } from 'typeorm';
import type {
  BulkDeleteResult,
  GlassLookups,
  GlassSummary,
} from '@repo/types/lookups';
import {
  glassColorRefs,
  glassName,
  glassThicknessMm,
  glassWeightPerSqm,
  usesOnlyPlatformColors,
  type GlassLayer,
  type WriteGlassInput,
} from '@repo/types/glass';
import { Glass } from '../../database/control-plane/entities/glass.entity';
import { Color } from '../../database/control-plane/entities/color.entity';
import { AuditLogService } from '../audit-log/audit-log.service';
import { rollbackQuietly } from '../../database/rollback';
import { TenantUsageService } from './tenant-usage.service';

const IN_USE_MESSAGE =
  'This glass is used by a window in a company and cannot be deleted.';

/**
 * The platform glass catalogue (docs/glass_single_table_planing.md). A
 * write sends layers only; the name, thickness (rounded up) and weight
 * are worked out here with the same @repo/types/glass functions the
 * web dialog uses, so the two always agree.
 */
@Injectable()
export class GlassLookupsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectRepository(Glass) private readonly glasses: Repository<Glass>,
    private readonly tenantUsage: TenantUsageService,
    private readonly auditLog: AuditLogService,
  ) {}

  listGlass(): Promise<GlassSummary[]> {
    return this.glasses
      .find({ order: { name: 'ASC' } })
      .then((rows) => rows.map(toGlassSummary));
  }

  async createGlass(
    input: WriteGlassInput,
    actorId: string,
  ): Promise<GlassSummary> {
    const values = await derivePlatformGlass(
      this.glasses.manager,
      input.layers,
    );
    const glass = await saveUnique(() =>
      this.glasses.save(this.glasses.create(values)),
    );
    await this.auditLog.record(this.glasses.manager, {
      actorUserId: actorId,
      action: 'lookup.glass.created',
      targetType: 'glass',
      targetId: glass.id,
      metadata: { name: glass.name, layers: glass.layers },
    });
    return toGlassSummary(glass);
  }

  async updateGlass(
    id: string,
    input: WriteGlassInput,
    actorId: string,
  ): Promise<GlassSummary> {
    const glass = await this.glasses.findOneBy({ id });
    if (!glass) throw new NotFoundException('Glass not found.');
    Object.assign(
      glass,
      await derivePlatformGlass(this.glasses.manager, input.layers),
    );
    await saveUnique(() => this.glasses.save(glass));
    await this.auditLog.record(this.glasses.manager, {
      actorUserId: actorId,
      action: 'lookup.glass.updated',
      targetType: 'glass',
      targetId: glass.id,
      metadata: { name: glass.name, layers: glass.layers },
    });
    return toGlassSummary(glass);
  }

  // No foreign key reaches a platform glass from a company window (other
  // schema), so every company is asked first (D14). Racy by nature, like
  // the platform-collision check: a window saved in the instant between
  // the check and the delete keeps a ref to a gone glass, and the editor
  // shows "Pick a glass." on it.
  async deleteGlass(id: string, actorId: string): Promise<void> {
    const glass = await this.glasses.findOneBy({ id });
    if (!glass) throw new NotFoundException('Glass not found.');
    if ((await this.tenantUsage.platformGlassUsedByWindows([id])).size > 0) {
      throw new ConflictException(IN_USE_MESSAGE);
    }
    await this.glasses.delete({ id });
    await this.auditLog.record(this.glasses.manager, {
      actorUserId: actorId,
      action: 'lookup.glass.deleted',
      targetType: 'glass',
      targetId: id,
      metadata: { name: glass.name },
    });
  }

  // Blocked ids (used by a company window) are reported back, the rest
  // deleted, as every other bulk delete does.
  async bulkDeleteGlass(
    ids: string[],
    actorId: string,
  ): Promise<BulkDeleteResult> {
    const blockedIds = await this.tenantUsage.platformGlassUsedByWindows(ids);
    const deletableIds = ids.filter((id) => !blockedIds.has(id));
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      if (deletableIds.length > 0) {
        await queryRunner.manager.delete(Glass, deletableIds);
        await this.auditLog.record(queryRunner.manager, {
          actorUserId: actorId,
          action: 'lookup.glass.bulk_deleted',
          targetType: 'glass',
          metadata: { count: deletableIds.length, ids: deletableIds },
        });
      }
      await queryRunner.commitTransaction();
      return { deletedIds: deletableIds, blockedIds: [...blockedIds] };
    } catch (error) {
      await rollbackQuietly(queryRunner);
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  // ---- Tenant read slice ----

  async assembleSlice(): Promise<GlassLookups> {
    return { glass: await this.listGlass() };
  }
}

/** Name, thickness and weight from the layers; checks the colours. */
async function derivePlatformGlass(
  manager: EntityManager,
  layers: GlassLayer[],
): Promise<Pick<Glass, 'name' | 'thickness' | 'weightPerSqm' | 'layers'>> {
  if (!usesOnlyPlatformColors(layers)) {
    throw new BadRequestException(
      'A platform glass can only use platform colours.',
    );
  }
  const ids = glassColorRefs(layers).map((ref) =>
    ref.slice('platform:'.length),
  );
  const colors = ids.length ? await manager.findBy(Color, { id: In(ids) }) : [];
  if (colors.length !== ids.length) {
    throw new BadRequestException('A colour in the layers does not exist.');
  }
  const codes = new Map(colors.map((c) => [`platform:${c.id}`, c.code]));
  return {
    name: glassName(layers, (ref) => codes.get(ref) ?? null),
    thickness: glassThicknessMm(layers),
    weightPerSqm: glassWeightPerSqm(layers),
    layers,
  };
}

// UQ_glass_name: the same layers give the same name.
async function saveUnique(save: () => Promise<Glass>): Promise<Glass> {
  try {
    return await save();
  } catch (error) {
    if ((error as { code?: string } | undefined)?.code === '23505') {
      throw new ConflictException(
        'This glass already exists: the same layers give the same name.',
      );
    }
    throw error;
  }
}

export function toGlassSummary(glass: Glass): GlassSummary {
  return {
    id: glass.id,
    name: glass.name,
    thickness: glass.thickness,
    weightPerSqm: glass.weightPerSqm,
    layers: glass.layers,
    createdAt: glass.createdAt.toISOString(),
    updatedAt: glass.updatedAt.toISOString(),
  };
}
