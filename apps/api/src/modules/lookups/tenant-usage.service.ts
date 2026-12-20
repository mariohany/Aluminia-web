import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, type EntityManager } from 'typeorm';
import { Company } from '../../database/control-plane/entities/company.entity';
import { TenantConnectionService } from '../tenancy/tenant-connection.service';
import { colorRefsUsedInGlassLayers } from './glass-layer-usage.util';

/**
 * Platform rows that company rows point at without a foreign key (they
 * live in another schema). Before deleting one, the platform asks every
 * company schema whether it's still used (docs/glass_single_table_planing.md
 * D14, §6.4). Every company is asked, archived ones too: their windows
 * still exist and come back if the company does.
 */
@Injectable()
export class TenantUsageService {
  constructor(
    @InjectRepository(Company) private readonly companies: Repository<Company>,
    private readonly tenantConnection: TenantConnectionService,
  ) {}

  /** Platform glass ids that some company's window uses. */
  async platformGlassUsedByWindows(ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    return this.unionOverTenants(async (manager) => {
      const rows = await manager.query<{ id: string }[]>(
        `SELECT DISTINCT "glass_platform_id" AS "id" FROM "window_sections"
          WHERE "glass_platform_id" = ANY($1::uuid[])`,
        [ids],
      );
      return rows.map((row) => row.id);
    });
  }

  /** Platform colour ids that some company's own glass layers use. */
  async platformColorsUsedByCompanyGlass(ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const refs = ids.map((id) => `platform:${id}`);
    const used = await this.unionOverTenants(async (manager) => [
      ...(await colorRefsUsedInGlassLayers(manager, 'company_glass', refs)),
    ]);
    return new Set([...used].map((ref) => ref.slice('platform:'.length)));
  }

  private async unionOverTenants(
    work: (manager: EntityManager) => Promise<string[]>,
  ): Promise<Set<string>> {
    const companies = await this.companies.find({
      select: { id: true, schemaName: true },
    });
    const found = await Promise.all(
      companies.map(async (company) => {
        try {
          return await this.tenantConnection.runInSchema(
            company.schemaName,
            work,
          );
        } catch (error) {
          // undefined_table: the company was deleted (schema dropped)
          // after the list above was read. Nothing of it is left to
          // block a delete.
          if ((error as { code?: string } | undefined)?.code === '42P01') {
            return [];
          }
          throw error;
        }
      }),
    );
    return new Set(found.flat());
  }
}
