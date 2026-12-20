import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { getDataSourceToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import ExcelJS from 'exceljs';
import request from 'supertest';
import { App } from 'supertest/types';
import { UserRole } from '@repo/types/auth';
import type { LoginResponse } from '@repo/types/auth';
import type {
  CompanyColorSummary,
  CompanyGlassSummary,
  CompanyLookupSliceResponse,
  CompanySystemBrandSummary,
  CompanySystemCatalogSummary,
  CompanySystemProfileSummary,
} from '@repo/types/company-lookups';
import {
  LOOKUP_SLICE_ENTITIES,
  LookupEntity,
  LookupSlice,
  type BulkDeleteResult,
  type LookupVersion,
  type SystemProfileSummary,
} from '@repo/types/lookups';
import { AppModule } from './../src/app.module';
import { TenantProvisioningService } from './../src/modules/tenancy/tenant-provisioning.service';
import {
  dropPlatformCatalogue,
  seedPlatformCatalogue,
  type PlatformCatalogue,
} from './fixtures/platform-catalogue';
import { PasswordService } from './../src/modules/auth/password.service';

/**
 * Phase 2 of Company Lookups (docs/company_lookups_planing.md) — the
 * same real-Postgres, real-HTTP, two-genuinely-provisioned-schemas
 * approach as clients-projects-isolation.e2e-spec.ts, extended to cover
 * this feature's two new rules that test proves nothing about:
 * platform-vs-company collision (a control-plane read, not a tenant
 * one) and cross-scope parent references (a company row pointing at
 * either scope).
 */
describe('Company lookups (e2e)', () => {
  let app: INestApplication<App>;
  let controlPlane: DataSource;

  const companyOneName = 'E2E CL Alpha Aluminium';
  const CATALOGUE_PREFIX = 'E2E CL';
  const companyTwoName = 'E2E CL Beta Glazing';
  const adminEmail = 'e2e-cl-admin@test.local';
  const userEmail = 'e2e-cl-user@test.local';
  const adminTwoEmail = 'e2e-cl-beta-admin@test.local';
  const superAdminEmail = 'e2e-cl-super@test.local';
  const password = 'TestPassword123!';

  let tokenAdmin: string;
  let tokenUser: string;
  let tokenBeta: string;
  let tokenSuper: string;

  let catalogue: PlatformCatalogue;
  let platformColorId: string;
  let platformColorCode: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();

    controlPlane = app.get<DataSource>(getDataSourceToken());
    const provisioning = app.get(TenantProvisioningService);
    const passwordService = app.get(PasswordService);

    const { company } = await provisioning.provision({
      name: companyOneName,
      planKey: 'pro',
      maxUsers: 5,
      admin: { email: adminEmail, password },
    });
    await provisioning.provision({
      name: companyTwoName,
      planKey: 'pro',
      maxUsers: 5,
      admin: { email: adminTwoEmail, password },
    });

    // A plain USER seat on company one — bulk-writing here is exactly
    // what proves "any company user", not just the admin.
    await controlPlane.query(
      `INSERT INTO users (email, password_hash, role, company_id, status)
       VALUES ($1, $2, $3, $4, 'active')`,
      [
        userEmail,
        await passwordService.hash(password),
        UserRole.USER,
        company.id,
      ],
    );
    await controlPlane.query(
      `INSERT INTO users (email, password_hash, role, company_id, status)
       VALUES ($1, $2, $3, NULL, 'active')`,
      [
        superAdminEmail,
        await passwordService.hash(password),
        UserRole.SUPER_ADMIN,
      ],
    );

    tokenAdmin = await loginAs(adminEmail);
    tokenUser = await loginAs(userEmail);
    tokenBeta = await loginAs(adminTwoEmail);
    tokenSuper = await loginAs(superAdminEmail);

    // The platform rows this whole file collides against / references.
    catalogue = await seedPlatformCatalogue(controlPlane, CATALOGUE_PREFIX);
    platformColorId = catalogue.colorId;
    platformColorCode = catalogue.colorCode;
  });

  afterAll(async () => {
    await dropCompanies(controlPlane, [companyOneName, companyTwoName]);
    await dropPlatformCatalogue(controlPlane, CATALOGUE_PREFIX);
    // The super admin writes audit rows (the profile-rails case below
    // creates/updates platform profiles as them) — those reference the
    // user, so they go first or the user delete trips the FK.
    await controlPlane.query(
      `DELETE FROM admin_audit_log WHERE actor_user_id IN (SELECT id FROM users WHERE email = ANY($1::text[]))`,
      [[userEmail, superAdminEmail]],
    );
    await controlPlane.query(
      `DELETE FROM users WHERE email = ANY($1::text[])`,
      [[userEmail, superAdminEmail]],
    );
    await app.close();
  });

  async function loginAs(email: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password })
      .expect(200);
    return (res.body as LoginResponse).accessToken;
  }

  // Glass layers (docs/glass_single_table_planing.md). Every test glass
  // carries this suite's platform colour, whose code starts with the
  // suite's prefix: its generated name can't match a real glass (the
  // platform name check) or another suite's.
  const platformColor = () => `platform:${platformColorId}`;
  function sheet(
    thickness: number,
    color: string | null = platformColor(),
    type = 'clear',
  ) {
    return { kind: 'sheet', thickness, type, color };
  }
  function spacer(gapThickness: number, gapColor: string | null = null) {
    return {
      kind: 'gap',
      gapType: 'spacer',
      gapThickness,
      gapColor,
      isGeorgian: false,
      columnsCount: null,
      rowsCount: null,
    };
  }

  it('lets a plain USER seat write, not just the company admin', async () => {
    const res = await request(app.getHttpServer())
      .post('/company/lookups/glass')
      .set('Authorization', `Bearer ${tokenUser}`)
      .send({ layers: [sheet(4)] })
      .expect(201);
    const created = res.body as CompanyGlassSummary;
    expect(created.scope).toBe('company');

    await request(app.getHttpServer())
      .delete(`/company/lookups/glass/${created.id}`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .expect(204);
  });

  it('refuses a super admin — no companyId to resolve a tenant from', async () => {
    await request(app.getHttpServer())
      .get('/company/lookups/colors')
      .set('Authorization', `Bearer ${tokenSuper}`)
      .expect(403);
    await request(app.getHttpServer())
      .post('/company/lookups/colors')
      .set('Authorization', `Bearer ${tokenSuper}`)
      .send({ code: 'Nope', hex: '#000000' })
      .expect(403);
  });

  it("keeps tenant B blind to tenant A's company rows, and unable to mutate them by real id", async () => {
    const created = await request(app.getHttpServer())
      .post('/company/lookups/system-brands')
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ name: 'Alpha In-House' })
      .expect(201);
    const brandId = (created.body as CompanySystemBrandSummary).id;

    const betaSlice = await request(app.getHttpServer())
      .get('/company/lookups/systems')
      .set('Authorization', `Bearer ${tokenBeta}`)
      .expect(200);
    const betaBrandNames = (
      betaSlice.body as { data: { brands: CompanySystemBrandSummary[] } }
    ).data.brands.map((b) => b.name);
    expect(betaBrandNames).not.toContain('Alpha In-House');

    // 404, not 403 — the row is structurally invisible from tenant B's
    // schema, the same isolation guarantee clients/projects already
    // proved, now exercised against a lookup table.
    await request(app.getHttpServer())
      .patch(`/company/lookups/system-brands/${brandId}`)
      .set('Authorization', `Bearer ${tokenBeta}`)
      .send({ name: 'Hijacked' })
      .expect(404);
    await request(app.getHttpServer())
      .delete(`/company/lookups/system-brands/${brandId}`)
      .set('Authorization', `Bearer ${tokenBeta}`)
      .expect(404);

    // Untouched for its real owner.
    const stillThere = await request(app.getHttpServer())
      .get('/company/lookups/systems')
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .expect(200);
    expect(
      (
        stillThere.body as { data: { brands: CompanySystemBrandSummary[] } }
      ).data.brands.map((b) => b.name),
    ).toContain('Alpha In-House');

    await request(app.getHttpServer())
      .delete(`/company/lookups/system-brands/${brandId}`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .expect(204);
  });

  it('rejects a company row that collides with a platform row, case- and whitespace-insensitively', async () => {
    const res = await request(app.getHttpServer())
      .post('/company/lookups/colors')
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ code: `  ${platformColorCode.toUpperCase()}  `, hex: '#111111' })
      .expect(409);
    expect((res.body as { message: string }).message).toMatch(
      /already exists/i,
    );
  });

  it('refuses a company glass whose layers give a platform glass name', async () => {
    const layers = [sheet(5, platformColor(), 'tempered')];
    const platform = await request(app.getHttpServer())
      .post('/admin/lookups/glass')
      .set('Authorization', `Bearer ${tokenSuper}`)
      .send({ layers })
      .expect(201);
    const res = await request(app.getHttpServer())
      .post('/company/lookups/glass')
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ layers })
      .expect(409);
    expect((res.body as { message: string }).message).toMatch(
      /already exists/i,
    );
    await request(app.getHttpServer())
      .delete(`/admin/lookups/glass/${(platform.body as { id: string }).id}`)
      .set('Authorization', `Bearer ${tokenSuper}`)
      .expect(204);
  });

  it("rejects a company row that collides with the company's own existing row", async () => {
    const first = await request(app.getHttpServer())
      .post('/company/lookups/colors')
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ code: 'Dup Test Colour', hex: '#123456' })
      .expect(201);

    const res = await request(app.getHttpServer())
      .post('/company/lookups/colors')
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ code: 'dup test colour', hex: '#654321' })
      .expect(409);
    expect((res.body as { message: string }).message).toMatch(/already have/i);

    await request(app.getHttpServer())
      .delete(
        `/company/lookups/colors/${(first.body as CompanyColorSummary).id}`,
      )
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .expect(204);
  });

  it('resolves a cross-scope parent reference on both write and read', async () => {
    const created = await request(app.getHttpServer())
      .post('/company/lookups/system-catalogs')
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({
        brand: 'platform:' + (await firstPlatformSystemBrandId(controlPlane)),
        name: 'Cross-scope Catalogue',
        systemType: 'sliding',
        maxGlassThickness: 24,
        maxSashWeight: 100,
      })
      .expect(201);
    const catalog = created.body as CompanySystemCatalogSummary;
    expect(catalog.brandScope).toBe('platform');
    expect(catalog.brandName).toBeTruthy();

    const slice = await request(app.getHttpServer())
      .get('/company/lookups/systems')
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .expect(200);
    const inSlice = (
      slice.body as { data: { catalogs: CompanySystemCatalogSummary[] } }
    ).data.catalogs.find((c) => c.id === catalog.id);
    expect(inSlice?.brandName).toBe(catalog.brandName);
    expect(inSlice?.brandScope).toBe('platform');

    await request(app.getHttpServer())
      .delete(`/company/lookups/system-catalogs/${catalog.id}`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .expect(204);
  });

  it('reports a blocked bulk-delete id back instead of failing the batch, then deletes what it can', async () => {
    const brand = await request(app.getHttpServer())
      .post('/company/lookups/system-brands')
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ name: 'Blocked Brand' })
      .expect(201);
    const brandId = (brand.body as CompanySystemBrandSummary).id;

    const catalog = await request(app.getHttpServer())
      .post('/company/lookups/system-catalogs')
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({
        brand: `company:${brandId}`,
        name: 'Blocking Catalogue',
        systemType: 'hinged',
        maxGlassThickness: 20,
        maxSashWeight: 80,
      })
      .expect(201);
    const catalogId = (catalog.body as CompanySystemCatalogSummary).id;

    const freeBrand = await request(app.getHttpServer())
      .post('/company/lookups/system-brands')
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ name: 'Free Brand' })
      .expect(201);
    const freeBrandId = (freeBrand.body as CompanySystemBrandSummary).id;

    const bulk = await request(app.getHttpServer())
      .post('/company/lookups/system-brands/bulk-delete')
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ ids: [brandId, freeBrandId] })
      .expect(201);
    const result = bulk.body as BulkDeleteResult;
    expect(result.blockedIds).toEqual([brandId]);
    expect(result.deletedIds).toEqual([freeBrandId]);

    await request(app.getHttpServer())
      .delete(`/company/lookups/system-catalogs/${catalogId}`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .expect(204);
    await request(app.getHttpServer())
      .delete(`/company/lookups/system-brands/${brandId}`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .expect(204);
  });

  // ---- Glass from layers (docs/glass_single_table_planing.md) ----

  it('builds a glass from its layers: mixed-scope colours, name, thickness rounded up, weight', async () => {
    const bronze = await request(app.getHttpServer())
      .post('/company/lookups/colors')
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ code: 'CL Bronze', hex: '#6b4f2a' })
      .expect(201);
    const bronzeRef = `company:${(bronze.body as CompanyColorSummary).id}`;

    const double = await request(app.getHttpServer())
      .post('/company/lookups/glass')
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({
        layers: [
          sheet(6, platformColor(), 'reflective'),
          {
            ...spacer(16, bronzeRef),
            isGeorgian: true,
            columnsCount: 3,
            rowsCount: 2,
          },
          sheet(6, null, 'tempered'),
        ],
      })
      .expect(201);
    const doubleGlass = double.body as CompanyGlassSummary;
    expect(doubleGlass.name).toBe(
      `Double 28 mm · 6 Reflective ${platformColorCode} + 16 spacer CL Bronze Georgian 3×2 + 6 Tempered`,
    );
    expect(doubleGlass.thickness).toBe(28);
    expect(doubleGlass.weightPerSqm).toBe(30);
    expect(doubleGlass.layers).toHaveLength(3);
    expect('pricePerSqm' in doubleGlass).toBe(false);

    // 4 + 0.76 + 4 = 8.76 mm, rounded up to 9; 8 × 2.5 + 0.76 × 1.07.
    const laminated = await request(app.getHttpServer())
      .post('/company/lookups/glass')
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({
        layers: [
          sheet(4),
          {
            kind: 'gap',
            gapType: 'laminated',
            gapThickness: 0.76,
            gapColor: null,
          },
          sheet(4, null),
        ],
      })
      .expect(201);
    const laminatedGlass = laminated.body as CompanyGlassSummary;
    expect(laminatedGlass.name).toBe(
      `Laminated 9 mm · 4 Clear ${platformColorCode} + 0.76 PVB + 4 Clear`,
    );
    expect(laminatedGlass.thickness).toBe(9);
    expect(laminatedGlass.weightPerSqm).toBe(20.81);

    // The same layers give the same name: refused.
    const again = await request(app.getHttpServer())
      .post('/company/lookups/glass')
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ layers: laminatedGlass.layers })
      .expect(409);
    expect((again.body as { message: string }).message).toMatch(
      /already have/i,
    );

    // Read back through the slice, layers and all.
    const slice = await request(app.getHttpServer())
      .get('/company/lookups/glass')
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .expect(200);
    const data = (
      slice.body as CompanyLookupSliceResponse<{
        glass: CompanyGlassSummary[];
      }>
    ).data;
    expect(Object.keys(data)).toEqual(['glass']);
    expect(data.glass.find((g) => g.id === doubleGlass.id)?.layers).toEqual(
      doubleGlass.layers,
    );

    // A colour inside a glass's layers can't be deleted (no foreign key
    // there any more: the API checks the layers).
    await request(app.getHttpServer())
      .delete(`/company/lookups/colors/${bronzeRef.slice('company:'.length)}`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .expect(409);
    const bulk = await request(app.getHttpServer())
      .post('/company/lookups/colors/bulk-delete')
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ ids: [bronzeRef.slice('company:'.length)] })
      .expect(201);
    expect((bulk.body as BulkDeleteResult).blockedIds).toEqual([
      bronzeRef.slice('company:'.length),
    ]);

    // A platform colour inside a company glass can't be deleted either.
    await request(app.getHttpServer())
      .delete(`/admin/lookups/colors/${platformColorId}`)
      .set('Authorization', `Bearer ${tokenSuper}`)
      .expect(409);
    const platformBulk = await request(app.getHttpServer())
      .post('/admin/lookups/colors/bulk-delete')
      .set('Authorization', `Bearer ${tokenSuper}`)
      .send({ ids: [platformColorId] })
      .expect(201);
    expect((platformBulk.body as BulkDeleteResult).blockedIds).toEqual([
      platformColorId,
    ]);

    for (const id of [doubleGlass.id, laminatedGlass.id]) {
      await request(app.getHttpServer())
        .delete(`/company/lookups/glass/${id}`)
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .expect(204);
    }
    await request(app.getHttpServer())
      .delete(`/company/lookups/colors/${bronzeRef.slice('company:'.length)}`)
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .expect(204);
  });

  it('rejects bad layers and colours that do not exist', async () => {
    const post = (layers: unknown) =>
      request(app.getHttpServer())
        .post('/company/lookups/glass')
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({ layers });
    // Off-list sheet thickness, a gap at the end, two sheets in a row.
    await post([sheet(7)]).expect(400);
    await post([sheet(6), spacer(12)]).expect(400);
    await post([sheet(6), sheet(6)]).expect(400);
    // A name is never sent: the body is the layers only.
    await request(app.getHttpServer())
      .post('/company/lookups/glass')
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ name: 'Mine', layers: [sheet(6)] })
      .expect(400);
    // A colour that doesn't exist, in either scope.
    await post([
      sheet(6, 'company:00000000-0000-4000-8000-000000000000'),
    ]).expect(400);
    await post([
      sheet(6, 'platform:00000000-0000-4000-8000-000000000000'),
    ]).expect(400);
    // A platform glass can't use a company colour.
    await request(app.getHttpServer())
      .post('/admin/lookups/glass')
      .set('Authorization', `Bearer ${tokenSuper}`)
      .send({
        layers: [sheet(6, 'company:00000000-0000-4000-8000-000000000000')],
      })
      .expect(400);
  });

  it('has no combination or glass bulk-duplicate routes any more', async () => {
    await request(app.getHttpServer())
      .post('/company/lookups/glass-combinations')
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({})
      .expect(404);
    await request(app.getHttpServer())
      .post('/company/lookups/glass/bulk-duplicate')
      .set('Authorization', `Bearer ${tokenAdmin}`)
      .send({ items: [] })
      .expect(404);
    await request(app.getHttpServer())
      .get('/admin/lookups/glass-combinations')
      .set('Authorization', `Bearer ${tokenSuper}`)
      .expect(404);
  });

  // ---- Sliding rails on a frame profile (docs/sliding_windows_planing.md §11) ----
  //
  // The rail count is a profile fact the API owns: a FRAME in a SLIDING
  // catalogue stores what was sent or 2; anything else stores null no
  // matter what the client said. Checked on both the platform (super
  // admin) and the company endpoints, since each service normalises on
  // its own.

  describe('sliding rails on a profile', () => {
    let slidingCatalogId: string;
    let hingedCatalogId: string;
    const baseProfile = {
      maxGlassThickness: 24,
      weight: 1,
      perimeter: 100,
      inertiaIx: 1,
      inertiaIy: 1,
      acceptsFlyScreen: false,
    };

    beforeAll(() => {
      slidingCatalogId = catalogue.slidingCatalogId;
      hingedCatalogId = catalogue.hingedCatalogId;
    });

    it('platform: a sliding frame defaults to 2, keeps an explicit 3, and nulls when retyped or moved', async () => {
      const created = await request(app.getHttpServer())
        .post('/admin/lookups/system-profiles')
        .set('Authorization', `Bearer ${tokenSuper}`)
        .send({
          ...baseProfile,
          catalogId: slidingCatalogId,
          profileNo: 'E2E-RAILS-P1',
          profileType: 'frame',
        })
        .expect(201);
      const profile = created.body as SystemProfileSummary;
      expect(profile.slidingRails).toBe(2);

      const three = await request(app.getHttpServer())
        .patch(`/admin/lookups/system-profiles/${profile.id}`)
        .set('Authorization', `Bearer ${tokenSuper}`)
        .send({ slidingRails: 3 })
        .expect(200);
      expect((three.body as SystemProfileSummary).slidingRails).toBe(3);

      await request(app.getHttpServer())
        .patch(`/admin/lookups/system-profiles/${profile.id}`)
        .set('Authorization', `Bearer ${tokenSuper}`)
        .send({ slidingRails: 5 })
        .expect(400);

      // Retyped as a leaf — rails vanish even though the client only
      // changed the type.
      const leaf = await request(app.getHttpServer())
        .patch(`/admin/lookups/system-profiles/${profile.id}`)
        .set('Authorization', `Bearer ${tokenSuper}`)
        .send({ profileType: 'leaf' })
        .expect(200);
      expect((leaf.body as SystemProfileSummary).slidingRails).toBeNull();

      // Back to a frame, but in a hinged catalogue — still null, even
      // with an explicit value sent.
      const hinged = await request(app.getHttpServer())
        .patch(`/admin/lookups/system-profiles/${profile.id}`)
        .set('Authorization', `Bearer ${tokenSuper}`)
        .send({
          profileType: 'frame',
          catalogId: hingedCatalogId,
          slidingRails: 3,
        })
        .expect(200);
      expect((hinged.body as SystemProfileSummary).slidingRails).toBeNull();

      // And back into the sliding catalogue: the default reappears.
      const again = await request(app.getHttpServer())
        .patch(`/admin/lookups/system-profiles/${profile.id}`)
        .set('Authorization', `Bearer ${tokenSuper}`)
        .send({ catalogId: slidingCatalogId })
        .expect(200);
      expect((again.body as SystemProfileSummary).slidingRails).toBe(2);

      await request(app.getHttpServer())
        .delete(`/admin/lookups/system-profiles/${profile.id}`)
        .set('Authorization', `Bearer ${tokenSuper}`)
        .expect(204);
    });

    it('company: the same rule on an own profile, including the read slice and bulk duplicate', async () => {
      const created = await request(app.getHttpServer())
        .post('/company/lookups/system-profiles')
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({
          ...baseProfile,
          catalog: `platform:${slidingCatalogId}`,
          profileNo: 'E2E-RAILS-C1',
          profileType: 'frame',
          slidingRails: 4,
        })
        .expect(201);
      const profile = created.body as CompanySystemProfileSummary;
      expect(profile.slidingRails).toBe(4);

      const leafSent = await request(app.getHttpServer())
        .post('/company/lookups/system-profiles')
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({
          ...baseProfile,
          catalog: `platform:${slidingCatalogId}`,
          profileNo: 'E2E-RAILS-C2',
          profileType: 'leaf',
          slidingRails: 3,
        })
        .expect(201);
      expect(
        (leafSent.body as CompanySystemProfileSummary).slidingRails,
      ).toBeNull();

      const slice = await request(app.getHttpServer())
        .get('/company/lookups/systems')
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .expect(200);
      const inSlice = (
        slice.body as { data: { profiles: CompanySystemProfileSummary[] } }
      ).data.profiles.find((p) => p.id === profile.id);
      expect(inSlice?.slidingRails).toBe(4);

      const dup = await request(app.getHttpServer())
        .post('/company/lookups/system-profiles/bulk-duplicate')
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({
          items: [
            {
              ...baseProfile,
              catalog: `platform:${slidingCatalogId}`,
              profileNo: 'E2E-RAILS-C1-copy',
              profileType: 'frame',
            },
            {
              ...baseProfile,
              catalog: `platform:${hingedCatalogId}`,
              profileNo: 'E2E-RAILS-C3',
              profileType: 'frame',
              slidingRails: 3,
            },
          ],
        })
        .expect(201);
      const copies = dup.body as CompanySystemProfileSummary[];
      expect(
        copies.find((p) => p.profileNo === 'E2E-RAILS-C1-copy')?.slidingRails,
      ).toBe(2);
      expect(
        copies.find((p) => p.profileNo === 'E2E-RAILS-C3')?.slidingRails,
      ).toBeNull();

      const moved = await request(app.getHttpServer())
        .patch(`/company/lookups/system-profiles/${profile.id}`)
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({ catalog: `platform:${hingedCatalogId}` })
        .expect(200);
      expect(
        (moved.body as CompanySystemProfileSummary).slidingRails,
      ).toBeNull();

      await request(app.getHttpServer())
        .post('/company/lookups/system-profiles/bulk-delete')
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({
          ids: [
            profile.id,
            (leafSent.body as CompanySystemProfileSummary).id,
            ...copies.map((p) => p.id),
          ],
        })
        .expect(201);
    });
  });

  // docs/mitre_cuts_planing.md §4: an optional face width on every
  // profile type, platform and company; null = the placeholder width.
  describe('face width on a profile', () => {
    const base = {
      maxGlassThickness: 24,
      weight: 1,
      perimeter: 100,
      inertiaIx: 1,
      inertiaIy: 1,
      acceptsFlyScreen: false,
    };

    it('platform: optional, kept on unrelated edits, cleared with null, validated', async () => {
      const created = await request(app.getHttpServer())
        .post('/admin/lookups/system-profiles')
        .set('Authorization', `Bearer ${tokenSuper}`)
        .send({
          ...base,
          catalogId: catalogue.hingedCatalogId,
          profileNo: 'E2E-FACE-P1',
          profileType: 'glass_beading',
        })
        .expect(201);
      const profile = created.body as SystemProfileSummary;
      expect(profile.faceWidthMm).toBeNull();

      const set = await request(app.getHttpServer())
        .patch(`/admin/lookups/system-profiles/${profile.id}`)
        .set('Authorization', `Bearer ${tokenSuper}`)
        .send({ faceWidthMm: 12.5 })
        .expect(200);
      expect((set.body as SystemProfileSummary).faceWidthMm).toBe(12.5);

      const other = await request(app.getHttpServer())
        .patch(`/admin/lookups/system-profiles/${profile.id}`)
        .set('Authorization', `Bearer ${tokenSuper}`)
        .send({ weight: 2 })
        .expect(200);
      expect((other.body as SystemProfileSummary).faceWidthMm).toBe(12.5);

      for (const bad of [0, -3, 501, 12.25]) {
        await request(app.getHttpServer())
          .patch(`/admin/lookups/system-profiles/${profile.id}`)
          .set('Authorization', `Bearer ${tokenSuper}`)
          .send({ faceWidthMm: bad })
          .expect(400);
      }

      const cleared = await request(app.getHttpServer())
        .patch(`/admin/lookups/system-profiles/${profile.id}`)
        .set('Authorization', `Bearer ${tokenSuper}`)
        .send({ faceWidthMm: null })
        .expect(200);
      expect((cleared.body as SystemProfileSummary).faceWidthMm).toBeNull();

      await request(app.getHttpServer())
        .delete(`/admin/lookups/system-profiles/${profile.id}`)
        .set('Authorization', `Bearer ${tokenSuper}`)
        .expect(204);
    });

    it('platform import: the column sets it, a sheet without the column keeps it, a blank cell clears it', async () => {
      const sheet = async (column: boolean, value: number | null) => {
        const workbook = new ExcelJS.Workbook();
        const ws = workbook.addWorksheet('Profile');
        const header = [
          'Catalogue',
          'Profile no.',
          'Profile type',
          'Max glass thickness',
          'Weight',
          'Perimeter',
          'Inertia Ix',
          'Inertia Iy',
        ];
        ws.addRow(column ? [...header, 'Face width'] : header);
        const row = [
          `${CATALOGUE_PREFIX} Hinged`,
          'E2E-FACE-IMP',
          'Frame',
          24,
          1,
          100,
          1,
          1,
        ];
        ws.addRow(column ? [...row, value] : row);
        return Buffer.from(await workbook.xlsx.writeBuffer());
      };
      const upload = async (file: Buffer) =>
        request(app.getHttpServer())
          .post('/admin/lookups/systems/import')
          .set('Authorization', `Bearer ${tokenSuper}`)
          .attach('file', file, 'systems.xlsx')
          .expect(201);
      const read = async () => {
        const rows: { face_width_mm: number | null }[] =
          await controlPlane.query(
            `SELECT face_width_mm FROM system_profile WHERE profile_no = 'E2E-FACE-IMP'`,
          );
        return rows[0]?.face_width_mm;
      };

      await upload(await sheet(true, 52.5));
      expect(await read()).toBe(52.5);
      await upload(await sheet(false, null));
      expect(await read()).toBe(52.5);
      await upload(await sheet(true, null));
      expect(await read()).toBeNull();

      await controlPlane.query(
        `DELETE FROM system_profile WHERE profile_no = 'E2E-FACE-IMP'`,
      );
    });

    it('company: create, read slice, bulk duplicate and update carry it', async () => {
      const created = await request(app.getHttpServer())
        .post('/company/lookups/system-profiles')
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({
          ...base,
          catalog: `platform:${catalogue.hingedCatalogId}`,
          profileNo: 'E2E-FACE-C1',
          profileType: 'frame',
          faceWidthMm: 48,
        })
        .expect(201);
      const profile = created.body as CompanySystemProfileSummary;
      expect(profile.faceWidthMm).toBe(48);

      const slice = await request(app.getHttpServer())
        .get('/company/lookups/systems')
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .expect(200);
      expect(
        (
          slice.body as { data: { profiles: CompanySystemProfileSummary[] } }
        ).data.profiles.find((p) => p.id === profile.id)?.faceWidthMm,
      ).toBe(48);

      const dup = await request(app.getHttpServer())
        .post('/company/lookups/system-profiles/bulk-duplicate')
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({
          items: [
            {
              ...base,
              catalog: `platform:${catalogue.hingedCatalogId}`,
              profileNo: 'E2E-FACE-C1-copy',
              profileType: 'frame',
              faceWidthMm: 48,
            },
          ],
        })
        .expect(201);
      const copies = dup.body as CompanySystemProfileSummary[];
      expect(copies[0].faceWidthMm).toBe(48);

      const kept = await request(app.getHttpServer())
        .patch(`/company/lookups/system-profiles/${profile.id}`)
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({ weight: 3 })
        .expect(200);
      expect((kept.body as CompanySystemProfileSummary).faceWidthMm).toBe(48);
      const cleared = await request(app.getHttpServer())
        .patch(`/company/lookups/system-profiles/${profile.id}`)
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({ faceWidthMm: null })
        .expect(200);
      expect(
        (cleared.body as CompanySystemProfileSummary).faceWidthMm,
      ).toBeNull();

      await request(app.getHttpServer())
        .post('/company/lookups/system-profiles/bulk-delete')
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({ ids: [profile.id, ...copies.map((p) => p.id)] })
        .expect(201);
    });
  });

  // docs/lookup_caching_planing.md §5.2: per-company versions, bumped by
  // triggers, so the web refetches a slice only when it changed.
  describe('versions', () => {
    async function versionsOf(token: string): Promise<LookupVersion> {
      const res = await request(app.getHttpServer())
        .get('/company/lookups/version')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      return res.body as LookupVersion;
    }

    function moved(before: LookupVersion, after: LookupVersion): string[] {
      return Object.values(LookupEntity).filter(
        (entity) => after[entity] !== before[entity],
      );
    }

    it('reports every entity, and refuses a super admin', async () => {
      const versions = await versionsOf(tokenAdmin);
      expect(Object.keys(versions).sort()).toEqual(
        Object.values(LookupEntity).sort(),
      );
      for (const version of Object.values(versions)) {
        expect(version).toBeGreaterThanOrEqual(1);
      }
      await request(app.getHttpServer())
        .get('/company/lookups/version')
        .set('Authorization', `Bearer ${tokenSuper}`)
        .expect(403);
    });

    it('bumps only the written entity, only for its own company', async () => {
      const before = await versionsOf(tokenAdmin);
      const betaBefore = await versionsOf(tokenBeta);

      const created = await request(app.getHttpServer())
        .post('/company/lookups/glass')
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({ layers: [sheet(6)] })
        .expect(201);
      const id = (created.body as CompanyGlassSummary).id;
      const afterCreate = await versionsOf(tokenAdmin);
      expect(moved(before, afterCreate)).toEqual([LookupEntity.GLASS]);

      await request(app.getHttpServer())
        .patch(`/company/lookups/glass/${id}`)
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({ layers: [sheet(8)] })
        .expect(200);
      const afterUpdate = await versionsOf(tokenAdmin);
      expect(afterUpdate.glass).toBeGreaterThan(afterCreate.glass);

      await request(app.getHttpServer())
        .delete(`/company/lookups/glass/${id}`)
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .expect(204);
      const afterDelete = await versionsOf(tokenAdmin);
      expect(afterDelete.glass).toBeGreaterThan(afterUpdate.glass);
      expect(moved(before, afterDelete)).toEqual([LookupEntity.GLASS]);

      expect(await versionsOf(tokenBeta)).toEqual(betaBefore);
    });

    it('bumps on bulk duplicate and bulk delete', async () => {
      const before = await versionsOf(tokenAdmin);
      const dup = await request(app.getHttpServer())
        .post('/company/lookups/colors/bulk-duplicate')
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({ items: [{ code: 'Versioned 1', hex: '#112233' }] })
        .expect(201);
      const ids = (dup.body as CompanyColorSummary[]).map((c) => c.id);
      const afterDup = await versionsOf(tokenAdmin);
      expect(moved(before, afterDup)).toEqual([LookupEntity.COLOR]);

      await request(app.getHttpServer())
        .post('/company/lookups/colors/bulk-delete')
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({ ids })
        .expect(201);
      const afterDelete = await versionsOf(tokenAdmin);
      expect(afterDelete.color).toBeGreaterThan(afterDup.color);
    });

    it("carries the slice's own versions on every slice", async () => {
      const versions = await versionsOf(tokenAdmin);
      for (const slice of Object.values(LookupSlice)) {
        const res = await request(app.getHttpServer())
          .get(`/company/lookups/${slice}`)
          .set('Authorization', `Bearer ${tokenAdmin}`)
          .expect(200);
        const body = res.body as CompanyLookupSliceResponse<unknown>;
        expect(body.versions).toEqual(
          Object.fromEntries(
            LOOKUP_SLICE_ENTITIES[slice].map((e) => [e, versions[e]]),
          ),
        );
      }
    });
  });
});

async function firstPlatformSystemBrandId(
  controlPlane: DataSource,
): Promise<string> {
  const [row]: { id: string }[] = await controlPlane.query(
    `SELECT id FROM system_brand ORDER BY name ASC LIMIT 1`,
  );
  return row.id;
}

async function dropCompanies(controlPlane: DataSource, names: string[]) {
  for (const name of names) {
    const companies: Array<{ id: string; schema_name: string }> =
      await controlPlane.query(
        `SELECT id, schema_name FROM companies WHERE name = $1`,
        [name],
      );
    for (const company of companies) {
      await controlPlane.query(
        `DROP SCHEMA IF EXISTS "${company.schema_name}" CASCADE`,
      );
      await controlPlane.query(`DELETE FROM users WHERE company_id = $1`, [
        company.id,
      ]);
      await controlPlane.query(`DELETE FROM billing WHERE company_id = $1`, [
        company.id,
      ]);
      await controlPlane.query(`DELETE FROM companies WHERE id = $1`, [
        company.id,
      ]);
    }
  }
}
