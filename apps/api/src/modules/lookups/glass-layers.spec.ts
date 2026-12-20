import {
  GapType,
  GlassLayerKind,
  SheetType,
  glassColorRefs,
  glassExactThicknessMm,
  glassGeorgian,
  glassLayersSchema,
  glassName,
  glassPanes,
  glassThicknessMm,
  glassTintRef,
  glassWeightPerSqm,
  usesOnlyPlatformColors,
  writeGlassSchema,
  type GlassLayer,
} from '@repo/types/glass';

// docs/glass_single_table_planing.md §4 — the layers of one glass and
// everything derived from them (name, thickness, weight).

const RAL_9006 = 'platform:6f1d2a90-3b1e-4c0a-9a51-0c1f5c1e9a02';
const BRONZE = 'company:a2c4e6f8-1b3d-4f5a-8c7e-9d0b1a2c3e01';
const CODES: Record<string, string> = {
  [RAL_9006]: 'RAL 9006',
  [BRONZE]: 'Bronze',
};
const codeOf = (ref: string) => CODES[ref] ?? null;

const sheet = (
  thickness: number,
  type: SheetType = SheetType.CLEAR,
  color: string | null = null,
): GlassLayer => ({ kind: GlassLayerKind.SHEET, thickness, type, color });
const spacer = (
  gapThickness = 16,
  gapColor: string | null = null,
  georgian: [number, number] | null = null,
): GlassLayer => ({
  kind: GlassLayerKind.GAP,
  gapType: GapType.SPACER,
  gapThickness,
  gapColor,
  isGeorgian: georgian !== null,
  columnsCount: georgian?.[0] ?? null,
  rowsCount: georgian?.[1] ?? null,
});
const pvb = (
  gapThickness = 0.76,
  gapColor: string | null = null,
): GlassLayer => ({
  kind: GlassLayerKind.GAP,
  gapType: GapType.LAMINATED,
  gapThickness,
  gapColor,
});

const messages = (input: unknown) => {
  const result = glassLayersSchema.safeParse(input);
  return result.success ? [] : result.error.issues.map((i) => i.message);
};

describe('glass names', () => {
  it('names a single sheet', () => {
    expect(glassName([sheet(6)], codeOf)).toBe('Single 6 mm Clear');
    expect(glassName([sheet(8, SheetType.LOW_E, BRONZE)], codeOf)).toBe(
      'Single 8 mm Low-E Bronze',
    );
  });

  it('names a double with a coloured Georgian spacer', () => {
    const layers = [
      sheet(6, SheetType.REFLECTIVE, BRONZE),
      spacer(16, RAL_9006, [3, 2]),
      sheet(6, SheetType.TEMPERED),
    ];
    expect(glassName(layers, codeOf)).toBe(
      'Double 28 mm · 6 Reflective Bronze + 16 spacer RAL 9006 Georgian 3×2 + 6 Tempered',
    );
  });

  it('names laminated glass with its PVB and the rounded-up total', () => {
    expect(glassName([sheet(4), pvb(0.76), sheet(4)], codeOf)).toBe(
      'Laminated 9 mm · 4 Clear + 0.76 PVB + 4 Clear',
    );
  });

  it('names triple and double laminated', () => {
    expect(
      glassName([sheet(4), spacer(12), sheet(4), spacer(12), sheet(4)], codeOf),
    ).toBe(
      'Triple 36 mm · 4 Clear + 12 spacer + 4 Clear + 12 spacer + 4 Clear',
    );
    expect(
      glassName([sheet(4), pvb(0.38), sheet(4), spacer(16), sheet(6)], codeOf),
    ).toBe(
      'Double laminated 31 mm · 4 Clear + 0.38 PVB + 4 Clear + 16 spacer + 6 Clear',
    );
  });

  it('leaves out a colour whose code is unknown', () => {
    expect(
      glassName(
        [
          sheet(
            6,
            SheetType.CLEAR,
            'platform:00000000-0000-0000-0000-000000000000',
          ),
        ],
        codeOf,
      ),
    ).toBe('Single 6 mm Clear');
  });
});

describe('glass thickness and weight', () => {
  it('rounds the total up to a whole mm and keeps the exact sum', () => {
    const layers = [sheet(4), pvb(0.76), sheet(4)];
    expect(glassExactThicknessMm(layers)).toBe(8.76);
    expect(glassThicknessMm(layers)).toBe(9);
    expect(glassThicknessMm([sheet(6), spacer(16), sheet(6)])).toBe(28);
    expect(glassThicknessMm([sheet(4), pvb(1.52), sheet(6)])).toBe(12);
  });

  it('weighs glass at 2.5 and PVB at 1.07 kg/m² per mm, air at 0', () => {
    expect(glassWeightPerSqm([sheet(6)])).toBe(15);
    expect(glassWeightPerSqm([sheet(6), spacer(16), sheet(6)])).toBe(30);
    expect(glassWeightPerSqm([sheet(4), pvb(0.76), sheet(4)])).toBe(20.81);
    expect(glassWeightPerSqm([sheet(4), pvb(1.52), sheet(6)])).toBe(26.63);
  });

  it('counts panes and finds tint, Georgian and colours', () => {
    const layers = [
      sheet(6, SheetType.CLEAR, BRONZE),
      spacer(16, RAL_9006, [3, 2]),
      sheet(6),
    ];
    expect(glassPanes(layers)).toBe(2);
    expect(glassPanes([sheet(4), pvb(), sheet(4)])).toBe(1);
    expect(glassTintRef(layers)).toBe(BRONZE);
    expect(glassGeorgian(layers)).toEqual({
      columns: 3,
      rows: 2,
      colorRef: RAL_9006,
    });
    expect(glassGeorgian([sheet(6)])).toBeNull();
    expect(glassColorRefs(layers).sort()).toEqual([BRONZE, RAL_9006].sort());
    expect(usesOnlyPlatformColors(layers)).toBe(false);
    expect(
      usesOnlyPlatformColors([sheet(6), spacer(16, RAL_9006), sheet(6)]),
    ).toBe(true);
  });
});

describe('glass layer rules', () => {
  it('accepts single, double and laminated', () => {
    expect(messages([sheet(6)])).toEqual([]);
    expect(messages([sheet(6), spacer(), sheet(6)])).toEqual([]);
    expect(messages([sheet(4), pvb(), sheet(4)])).toEqual([]);
  });

  it('refuses an empty list, a gap at either end and two layers of a kind side by side', () => {
    expect(messages([])).toContain('Add at least one sheet.');
    expect(messages([spacer(), sheet(6)])).toContain(
      'Start with a sheet, not a gap.',
    );
    expect(messages([sheet(6), spacer()])).toContain(
      'End with a sheet, not a gap.',
    );
    expect(messages([sheet(6), sheet(6)])).toContain(
      'Two sheets next to each other: put a gap between them.',
    );
    expect(messages([sheet(6), spacer(), pvb(), sheet(6)])).toContain(
      'Two gaps next to each other: put a sheet between them.',
    );
  });

  it('only takes sheet and PVB thicknesses from the lists', () => {
    expect(messages([sheet(7)])).toEqual([
      'Pick a sheet thickness: 3, 4, 5, 6, 8, 10, 12, 15, 19 mm.',
    ]);
    expect(messages([sheet(4), pvb(0.5), sheet(4)])).toHaveLength(1);
    expect(messages([sheet(4), pvb(0), sheet(4)])).toHaveLength(1);
  });

  it('needs a spacer above 0 and Georgian counts only with Georgian bars', () => {
    expect(messages([sheet(6), spacer(0), sheet(6)])).toHaveLength(1);
    const georgianNoCounts = {
      ...spacer(16, null, [3, 2]),
      columnsCount: null,
    };
    expect(messages([sheet(6), georgianNoCounts, sheet(6)])).toContain(
      'Georgian bars need columns and rows (1 or more).',
    );
    const countsNoGeorgian = { ...spacer(), columnsCount: 2, rowsCount: 2 };
    expect(messages([sheet(6), countsNoGeorgian, sheet(6)])).toContain(
      'Columns and rows are only for Georgian bars.',
    );
  });

  it('refuses Georgian fields on a laminated gap, unknown keys and a bad colour ref', () => {
    expect(
      messages([sheet(4), { ...pvb(), isGeorgian: true }, sheet(4)]).length,
    ).toBeGreaterThan(0);
    expect(messages([{ ...sheet(6), price: 10 }]).length).toBeGreaterThan(0);
    expect(
      messages([sheet(6, SheetType.CLEAR, 'RAL 9006')]).length,
    ).toBeGreaterThan(0);
  });

  it('takes only layers in the write body', () => {
    expect(writeGlassSchema.safeParse({ layers: [sheet(6)] }).success).toBe(
      true,
    );
    expect(
      writeGlassSchema.safeParse({ layers: [sheet(6)], name: 'Mine' }).success,
    ).toBe(false);
  });
});
