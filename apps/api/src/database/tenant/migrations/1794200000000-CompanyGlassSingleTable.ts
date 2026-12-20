import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The company half of GlassSingleTable1794200000000
 * (docs/glass_single_table_planing.md §3, §5). Mario 2026-12-20: drop
 * all the old glass data, keep the windows with their glass cleared,
 * no undo.
 *
 * - window_sections: the 5 glass columns become glass_platform_id (no
 *   FK, other schema) and glass_company_id (FK company_glass RESTRICT),
 *   both empty; at most one is set. The API still needs one on save, so
 *   an old window opens with "Pick a glass." until a glass is picked.
 * - company_glass_combination + company_glass_combination_item dropped.
 * - company_glass: emptied and reshaped like the platform table.
 * - company_lookup_meta loses its glass_combination row.
 */
export class CompanyGlassSingleTable1794200000000 implements MigrationInterface {
  name = 'CompanyGlassSingleTable1794200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // --- window_sections first: it holds FKs into both glass tables ---
    await queryRunner.query(`
      ALTER TABLE "window_sections"
        DROP CONSTRAINT "CK_window_sections_glass_shape",
        DROP CONSTRAINT "CK_window_sections_glass_kind",
        DROP COLUMN "glass_kind",
        DROP COLUMN "glass_platform_single_id",
        DROP COLUMN "glass_company_single_id",
        DROP COLUMN "glass_platform_combination_id",
        DROP COLUMN "glass_company_combination_id",
        ADD COLUMN "glass_platform_id" uuid,
        ADD COLUMN "glass_company_id" uuid,
        ADD CONSTRAINT "CK_window_sections_glass"
          CHECK (num_nonnulls("glass_platform_id", "glass_company_id") <= 1)
    `);

    // --- combinations go ---------------------------------------------
    await queryRunner.query(`DROP TABLE "company_glass_combination_item"`);
    await queryRunner.query(`DROP TABLE "company_glass_combination"`);

    // --- company_glass: emptied, then reshaped -----------------------
    await queryRunner.query(`DELETE FROM "company_glass"`);
    await queryRunner.query(`
      ALTER TABLE "company_glass"
        DROP COLUMN "price_per_sqm",
        ALTER COLUMN "weight_per_sqm" TYPE numeric(6,2),
        ADD COLUMN "layers" jsonb NOT NULL,
        ADD CONSTRAINT "CK_company_glass_layers" CHECK (
          jsonb_typeof("layers") = 'array'
          AND jsonb_array_length("layers") % 2 = 1
        )
    `);

    // Added after company_glass is emptied, so nothing can point at a
    // deleted row.
    await queryRunner.query(`
      ALTER TABLE "window_sections"
        ADD CONSTRAINT "FK_window_sections_glass_company"
          FOREIGN KEY ("glass_company_id") REFERENCES "company_glass"("id") ON DELETE RESTRICT
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_window_sections_glass_platform" ON "window_sections" ("glass_platform_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_window_sections_glass_company" ON "window_sections" ("glass_company_id")`,
    );

    // --- version rows ------------------------------------------------
    await queryRunner.query(
      `DELETE FROM "company_lookup_meta" WHERE "id" = 'glass_combination'`,
    );
    await queryRunner.query(
      `ALTER TABLE "company_lookup_meta" DROP CONSTRAINT "CK_company_lookup_meta_id"`,
    );
    await queryRunner.query(`
      ALTER TABLE "company_lookup_meta" ADD CONSTRAINT "CK_company_lookup_meta_id"
        CHECK ("id" IN ('color', 'paint_brand', 'painting_price', 'glass',
                        'system_brand', 'system_catalog', 'system_profile'))
    `);
  }

  public down(): Promise<void> {
    // Mario 2026-12-20: no undo; restore the database backup instead.
    return Promise.reject(
      new Error(
        'CompanyGlassSingleTable1794200000000 cannot be reverted: it drops the old glass data. Restore the database backup instead.',
      ),
    );
  }
}
