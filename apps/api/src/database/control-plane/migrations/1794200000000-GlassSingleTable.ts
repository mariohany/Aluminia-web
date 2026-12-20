import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Glass becomes one table with its layers in a jsonb column
 * (docs/glass_single_table_planing.md §3, §5). Mario 2026-12-20: drop
 * all the old glass data instead of converting it, and no undo.
 *
 * - glass: every row deleted; price_per_sqm dropped; weight_per_sqm
 *   real → numeric(6,2); layers jsonb added; name unique.
 * - glass_combination + glass_combination_item dropped, with their
 *   version trigger and the two enums only they used.
 * - lookup_meta loses its glass_combination row; lookup_entity is
 *   rebuilt without that value (Postgres can't drop one enum value).
 *
 * Tenant windows that pointed at platform glass are cleared by the
 * tenant migration of the same timestamp.
 */
export class GlassSingleTable1794200000000 implements MigrationInterface {
  name = 'GlassSingleTable1794200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // --- combinations go ---------------------------------------------
    // Dropping a table drops its triggers, indexes and outgoing FKs.
    await queryRunner.query(`DROP TABLE "glass_combination_item"`);
    await queryRunner.query(`DROP TABLE "glass_combination"`);
    await queryRunner.query(`DROP TYPE "combination_item_kind"`);
    await queryRunner.query(`DROP TYPE "glass_gap_type"`);

    // --- glass: emptied, then reshaped -------------------------------
    // The DELETE fires the statement trigger, which bumps the glass
    // version so every open browser refetches the (now empty) slice.
    await queryRunner.query(`DELETE FROM "glass"`);
    await queryRunner.query(`
      ALTER TABLE "glass"
        DROP COLUMN "price_per_sqm",
        ALTER COLUMN "weight_per_sqm" TYPE numeric(6,2),
        ADD COLUMN "layers" jsonb NOT NULL,
        ADD CONSTRAINT "CK_glass_layers" CHECK (
          jsonb_typeof("layers") = 'array'
          AND jsonb_array_length("layers") % 2 = 1
        )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_glass_name" ON "glass" (lower("name"))`,
    );

    // --- version rows ------------------------------------------------
    await queryRunner.query(
      `DELETE FROM "lookup_meta" WHERE "id" = 'glass_combination'`,
    );
    const labels = (await queryRunner.query(`
      SELECT e."enumlabel" AS "label"
        FROM pg_enum e JOIN pg_type t ON t."oid" = e."enumtypid"
       WHERE t."typname" = 'lookup_entity' AND e."enumlabel" <> 'glass_combination'
       ORDER BY e."enumsortorder"
    `)) as { label: string }[];
    const values = labels.map((l) => `'${l.label.replace(/'/g, "''")}'`);
    await queryRunner.query(
      `ALTER TYPE "lookup_entity" RENAME TO "lookup_entity_old"`,
    );
    await queryRunner.query(
      `CREATE TYPE "lookup_entity" AS ENUM (${values.join(', ')})`,
    );
    await queryRunner.query(`
      ALTER TABLE "lookup_meta"
        ALTER COLUMN "id" TYPE "lookup_entity" USING "id"::text::"lookup_entity"
    `);
    await queryRunner.query(`DROP TYPE "lookup_entity_old"`);
  }

  public down(): Promise<void> {
    // Mario 2026-12-20: no undo. The old glass data is gone by design;
    // to go back, restore the pg_dumpall taken before the deploy.
    return Promise.reject(
      new Error(
        'GlassSingleTable1794200000000 cannot be reverted: it drops the old glass data. Restore the database backup instead.',
      ),
    );
  }
}
