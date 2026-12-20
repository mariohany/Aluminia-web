import type { EntityManager, QueryRunner } from 'typeorm';

/**
 * Which of `refs` ("platform:<uuid>" / "company:<uuid>") a glass table's
 * layers use, as a sheet tint (`color`) or a gap colour (`gapColor`).
 * Colours inside layers have no foreign key (docs/glass_single_table_planing.md
 * §6.4), so every colour delete asks this first. `table` is one of our
 * own fixed table names, never user input.
 */
export async function colorRefsUsedInGlassLayers(
  runner: EntityManager | QueryRunner,
  table: 'glass' | 'company_glass',
  refs: string[],
): Promise<Set<string>> {
  if (refs.length === 0) return new Set();
  const rows = (await runner.query(
    `SELECT DISTINCT v."ref" AS "ref"
       FROM "${table}" g
       CROSS JOIN LATERAL jsonb_array_elements(g."layers") e
       CROSS JOIN LATERAL (VALUES (e->>'color'), (e->>'gapColor')) v("ref")
      WHERE v."ref" = ANY($1::text[])`,
    [refs],
  )) as { ref: string }[];
  return new Set(rows.map((row) => row.ref));
}
