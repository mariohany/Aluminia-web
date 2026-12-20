import { LookupSlice, staleLookupSlices } from '@repo/types/lookups';

// docs/lookup_caching_planing.md §6.2 — which cached slices a version
// check sends back to the server.
describe('staleLookupSlices', () => {
  const systems = { system_brand: 3, system_catalog: 5, system_profile: 1 };

  it('keeps a slice whose versions are unchanged', () => {
    expect(staleLookupSlices({ systems }, systems)).toEqual([]);
  });

  it('refetches a slice when any member entity moved up', () => {
    expect(
      staleLookupSlices({ systems }, { ...systems, system_catalog: 6 }),
    ).toEqual([LookupSlice.SYSTEMS]);
  });

  it('keeps a slice newer than the answer (own write), so it never loops', () => {
    expect(
      staleLookupSlices({ systems }, { ...systems, system_brand: 2 }),
    ).toEqual([]);
  });

  it('only looks at slices it holds, and at their own entities', () => {
    expect(
      staleLookupSlices(
        { systems, colors: { color: 1, paint_brand: 1, painting_price: 1 } },
        {
          ...systems,
          color: 1,
          paint_brand: 1,
          painting_price: 1,
          glass: 9,
        },
      ),
    ).toEqual([]);
  });

  it('treats a member missing from the cached slice as stale', () => {
    expect(
      staleLookupSlices({ systems: { system_brand: 3 } }, systems),
    ).toEqual([LookupSlice.SYSTEMS]);
  });
});
