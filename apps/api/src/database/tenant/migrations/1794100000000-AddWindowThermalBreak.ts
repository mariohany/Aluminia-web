import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `windows.is_thermal_break` (Mario 2026-11-07): one setting per
 * window. Off by default; a window that already has a panel with two
 * DIFFERENT colours is switched on, so no saved design loses a colour.
 */
export class AddWindowThermalBreak1794100000000 implements MigrationInterface {
  name = 'AddWindowThermalBreak1794100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "windows" ADD COLUMN "is_thermal_break" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `UPDATE "windows" w SET "is_thermal_break" = true
         WHERE EXISTS (
           SELECT 1 FROM "window_panels" p
            WHERE p."window_id" = w."id"
              AND (p."interior_color_platform_id" IS NOT NULL OR p."interior_color_company_id" IS NOT NULL)
              AND (p."exterior_color_platform_id" IS NOT NULL OR p."exterior_color_company_id" IS NOT NULL)
              AND (p."interior_color_platform_id" IS DISTINCT FROM p."exterior_color_platform_id"
                OR p."interior_color_company_id" IS DISTINCT FROM p."exterior_color_company_id"))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "windows" DROP COLUMN "is_thermal_break"`,
    );
  }
}
