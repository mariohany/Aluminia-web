import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { getDataSourceToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import request from 'supertest';
import { App } from 'supertest/types';
import { UserRole, type LoginResponse } from '@repo/types/auth';
import type { ClientDetail } from '@repo/types/clients';
import type { ProjectDetail } from '@repo/types/projects';
import type {
  MoveWindowsResult,
  WindowDetail,
  WindowSummary,
} from '@repo/types/windows';
import type {
  CompanyGlassSummary,
  CompanySystemProfileSummary,
} from '@repo/types/company-lookups';
import type { BulkDeleteResult } from '@repo/types/lookups';
import { AppModule } from './../src/app.module';
import { TenantProvisioningService } from './../src/modules/tenancy/tenant-provisioning.service';
import { PasswordService } from './../src/modules/auth/password.service';
import {
  dropPlatformCatalogue,
  seedPlatformCatalogue,
} from './fixtures/platform-catalogue';

/**
 * docs/window_creation_planing.md + docs/window_assembly_planing.md —
 * a window is an ASSEMBLY of coupled panels. Real Postgres, real HTTP,
 * real /auth/login, genuinely provisioned schemas — same shape as
 * project-preferences.e2e-spec.ts, which this file's ScopedRef plumbing
 * borrows directly.
 *
 * Platform lookup rows are read straight out of the control plane
 * rather than fabricated; the company-scope counterpart is created
 * through the real `/company/lookups/*` endpoints. See
 * .wolf/cerebrum.md's e2e pattern note, 2026-08-15.
 */
// Face keys (docs/free_dividers_planing.md §4.2): the sorted ids of the
// members around a light, as apps/web's light graph builds them.
const SINGLE_LIGHT = 'left|right|sill|top';
const LEFT_LIGHT = 'left|m1|sill|top';
const RIGHT_LIGHT = 'm1|right|sill|top';

describe('Windows (e2e)', () => {
  let app: INestApplication<App>;
  let controlPlane: DataSource;

  const companyName = 'E2E Windows Aluminium';
  const CATALOGUE_PREFIX = 'E2E WIN';
  const adminEmail = 'e2e-windows-admin@test.local';
  const otherCompanyName = 'E2E Windows Other Co';
  const otherAdminEmail = 'e2e-windows-other@test.local';
  // Deletes platform glass a window uses (D14, docs/glass_single_table_planing.md).
  const superAdminEmail = 'e2e-windows-super@test.local';
  const password = 'TestPassword123!';

  let token: string;
  let otherToken: string;
  let superToken: string;
  let clientId: string;
  let projectId: string;

  let platformFrameId: string;
  let platformSashId: string;
  let platformBeadId: string;
  let platformGlassId: string;
  let platformCatalogId: string;
  let platformDividerId: string;
  let companySashId: string;
  let colorId: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();

    controlPlane = app.get<DataSource>(getDataSourceToken());
    const provisioning = app.get(TenantProvisioningService);

    await provisioning.provision({
      name: companyName,
      planKey: 'pro',
      maxUsers: 5,
      admin: { email: adminEmail, password },
    });
    await provisioning.provision({
      name: otherCompanyName,
      planKey: 'pro',
      maxUsers: 5,
      admin: { email: otherAdminEmail, password },
    });

    await controlPlane.query(
      `INSERT INTO users (email, password_hash, role, company_id, status)
       VALUES ($1, $2, $3, NULL, 'active')`,
      [
        superAdminEmail,
        await app.get(PasswordService).hash(password),
        UserRole.SUPER_ADMIN,
      ],
    );

    token = await loginAs(adminEmail);
    otherToken = await loginAs(otherAdminEmail);
    superToken = await loginAs(superAdminEmail);

    const catalogue = await seedPlatformCatalogue(
      controlPlane,
      CATALOGUE_PREFIX,
    );
    platformFrameId = catalogue.frameId;
    platformSashId = catalogue.leafId;
    platformBeadId = catalogue.beadId;
    platformGlassId = catalogue.glassId;
    platformCatalogId = catalogue.hingedCatalogId;
    // A divider (mullion/transom) is one `ProfileType.TRANSOM` profile
    // (docs/sections_planing.md decision 4) — the exact same catalogue
    // category the old coupled transom panel drew its bar from.
    platformDividerId = catalogue.transomId;
    colorId = catalogue.colorId;

    const client = await request(app.getHttpServer())
      .post('/clients')
      .set('Authorization', `Bearer ${token}`)
      .send({ enName: 'Windows Client' })
      .expect(201);
    clientId = (client.body as ClientDetail).id;

    const project = await request(app.getHttpServer())
      .post('/projects')
      .set('Authorization', `Bearer ${token}`)
      .send({ clientId, enName: 'Windows Project' })
      .expect(201);
    projectId = (project.body as ProjectDetail).id;

    const companySash = await request(app.getHttpServer())
      .post('/company/lookups/system-profiles')
      .set('Authorization', `Bearer ${token}`)
      .send({
        catalog: `platform:${platformCatalogId}`,
        profileNo: 'E2E-SASH-01',
        profileType: 'leaf',
        maxGlassThickness: 24,
        weight: 1,
        perimeter: 100,
        inertiaIx: 1,
        inertiaIy: 1,
        acceptsFlyScreen: false,
      })
      .expect(201);
    companySashId = (companySash.body as CompanySystemProfileSummary).id;
    // A leaf never carries a rail count, whatever the catalogue
    // (docs/sliding_windows_planing.md §11) — the profile tests in
    // company-lookups.e2e-spec.ts cover the frame side.
    expect(
      (companySash.body as CompanySystemProfileSummary).slidingRails,
    ).toBeNull();
  });

  afterAll(async () => {
    await request(app.getHttpServer())
      .delete(`/clients/${clientId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ confirmName: 'Windows Client' })
      .expect(204);
    await dropCompanies(controlPlane, [companyName, otherCompanyName]);
    await dropPlatformCatalogue(controlPlane, CATALOGUE_PREFIX);
    await controlPlane.query(
      `DELETE FROM admin_audit_log WHERE actor_user_id IN (SELECT id FROM users WHERE email = $1)`,
      [superAdminEmail],
    );
    await controlPlane.query(`DELETE FROM users WHERE email = $1`, [
      superAdminEmail,
    ]);
    await app.close();
  });

  async function loginAs(email: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password })
      .expect(200);
    return (res.body as LoginResponse).accessToken;
  }

  /** One section's worth of a valid request body — opening, by default,
   * with a real sash so every existing (pre-sections) test that never
   * mentions sections at all still gets a fully-drawn window. */
  function section(overrides: Record<string, unknown> = {}) {
    return {
      faceKey: SINGLE_LIGHT,
      kind: 'opening',
      sashProfile: `platform:${platformSashId}`,
      beadProfile: null,
      openingType: null,
      glass: `platform:${platformGlassId}`,
      hasFlyScreen: false,
      // Required-but-nullable: null for every hinged/curtain-wall
      // section and for a fixed sliding light (docs/sliding_windows_planing.md
      // decision 6). The sliding tests below override it with a real
      // layout — on the SECTION since §12, so a sliding panel can be
      // gridded.
      sliding: null,
      ...overrides,
    };
  }

  /** One panel's worth of a valid request body — no dividers, one light
   * covering the whole frame, unless `overrides` supplies its own
   * `dividers`/`sections`/`dividerProfile`. */
  function panel(overrides: Record<string, unknown> = {}) {
    const widthMm =
      'widthMm' in overrides ? (overrides.widthMm as number) : 1200;
    const heightMm =
      'heightMm' in overrides ? (overrides.heightMm as number) : 1500;
    return {
      xMm: 0,
      yMm: 0,
      widthMm,
      heightMm,
      frameProfile: `platform:${platformFrameId}`,
      dividerProfile: null,
      dividers: [],
      sections: [section()],
      isDoor: false,
      // Flat — headShape/headRiseMm are required (no `.default` on the
      // schema), so every panel literal carries them explicitly.
      headShape: 'flat',
      headRiseMm: null,
      ...overrides,
    };
  }

  /** A sliding layout in request shape — rail per sash, left → right,
   * every sash `auto` with the opening type the neighbour rule gives
   * it (decision 7), so the schema's "auto agrees with the rails"
   * check passes by construction. Negative tests override single
   * sashes from here. No rail COUNT: that's the frame profile's
   * (planing §11, decision 13), not the layout's. */
  function slidingLayout(sashRails: number[]) {
    const typeFor = (i: number) => {
      const left = i > 0 && sashRails[i - 1] !== sashRails[i];
      const right =
        i < sashRails.length - 1 && sashRails[i + 1] !== sashRails[i];
      if (left && right) return 'free_sliding';
      if (left) return 'sliding_left';
      return 'sliding_right';
    };
    return {
      sashes: sashRails.map((rail, i) => ({
        rail,
        openingType: typeFor(i),
        directionSource: 'auto',
      })),
    };
  }

  /** A 1×1 panel whose single opening section carries `layout`. */
  function slidingPanel(layout: unknown) {
    return panel({ sections: [section({ sliding: layout })] });
  }

  /** One divider in request shape — straight, no own profile, a zero
   * cut cache (the editor fills it on save; the API stores what it gets). */
  function divider(
    id: string,
    from: { on: string; at: number },
    to: { on: string; at: number },
    overrides: Record<string, unknown> = {},
  ) {
    return {
      id,
      from,
      to,
      sagMm: 0,
      profile: null,
      cut: {
        lengthMm: 0,
        fromLeftDeg: 0,
        fromRightDeg: 0,
        toLeftDeg: 0,
        toRightDeg: 0,
      },
      ...overrides,
    };
  }

  /** A panel split by one mullion `m1` (sill → top at 600) into an
   * opening light and a fixed one — docs/free_dividers_planing.md. Every
   * negative divider test starts from this valid shape and breaks exactly
   * one rule, so a 400 can only mean the rule under test. */
  function gridPanel(overrides: Record<string, unknown> = {}) {
    return panel({
      dividerProfile: `platform:${platformDividerId}`,
      dividers: [
        divider('m1', { on: 'sill', at: 600 }, { on: 'top', at: 600 }),
      ],
      sections: [
        section({ faceKey: LEFT_LIGHT }),
        section({
          faceKey: RIGHT_LIGHT,
          kind: 'fixed',
          sashProfile: null,
          beadProfile: `platform:${platformBeadId}`,
          openingType: null,
          hasFlyScreen: false,
        }),
      ],
      ...overrides,
    });
  }

  function createWindow(body: Record<string, unknown>) {
    return request(app.getHttpServer())
      .post('/windows')
      .set('Authorization', `Bearer ${token}`)
      .send({
        projectId,
        name: 'W-01',
        quantity: 1,
        panels: [panel()],
        ...body,
      });
  }

  function patchWindow(id: string, body: Record<string, unknown>) {
    return request(app.getHttpServer())
      .patch(`/windows/${id}`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);
  }

  it('creates a window with a platform frame and a company sash — cross-scope refs round-trip', async () => {
    const res = await createWindow({
      name: 'W-cross-scope',
      panels: [
        panel({
          sections: [section({ sashProfile: `company:${companySashId}` })],
        }),
      ],
    }).expect(201);
    const body = res.body as WindowDetail;

    expect(body.projectId).toBe(projectId);
    expect(body.panels).toHaveLength(1);
    // The summary fields are the FIRST panel's frame and its FIRST
    // (row 0, col 0) section's glass — see WindowSummary.
    expect(body.frameProfile).toBe(`platform:${platformFrameId}`);
    expect(body.glass).toBe(`platform:${platformGlassId}`);
    expect(body.panels[0].sections[0].sashProfile).toBe(
      `company:${companySashId}`,
    );
    expect(body.panels[0].sections[0].glass).toBe(
      `platform:${platformGlassId}`,
    );
    expect(body.panels[0].interiorColor).toBeNull();
    expect(body.panels[0].exteriorColor).toBeNull();

    const fetched = await request(app.getHttpServer())
      .get(`/windows/${body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(
      (fetched.body as WindowDetail).panels[0].sections[0].sashProfile,
    ).toBe(`company:${companySashId}`);
  });

  it('round-trips nullable interior/exterior colours and location/notes', async () => {
    const res = await createWindow({
      name: 'W-colours',
      panels: [
        panel({
          interiorColor: `platform:${colorId}`,
          exteriorColor: `platform:${colorId}`,
        }),
      ],
      location: 'North elevation',
      notes: 'Handle on the left',
    }).expect(201);
    const body = res.body as WindowDetail;

    expect(body.panels[0].interiorColor).toBe(`platform:${colorId}`);
    expect(body.panels[0].exteriorColor).toBe(`platform:${colorId}`);
    expect(body.location).toBe('North elevation');
    expect(body.notes).toBe('Handle on the left');
  });

  it('thermal break: off by default, two colours only when on, turning it off checks stored panels', async () => {
    const schema = await schemaNameFor(controlPlane, companyName);
    // The company dies in afterAll, so its colour goes with it.
    const [{ id: greyId }] = await controlPlane.query<{ id: string }[]>(
      `INSERT INTO "${schema}".company_color (code, hex)
       VALUES ('E2E TB 7016', '#383e42') RETURNING id`,
    );
    const twoTone = panel({
      interiorColor: `platform:${colorId}`,
      exteriorColor: `company:${greyId}`,
    });

    const plain = await createWindow({ name: 'W-tb-plain' }).expect(201);
    expect((plain.body as WindowDetail).isThermalBreak).toBe(false);

    // Off (absent) + two colours → 400, nothing written.
    await createWindow({ name: 'W-tb-refused', panels: [twoTone] }).expect(400);

    const res = await createWindow({
      name: 'W-tb',
      isThermalBreak: true,
      panels: [twoTone],
    }).expect(201);
    const body = res.body as WindowDetail;
    expect(body.isThermalBreak).toBe(true);
    expect(body.panels[0].exteriorColor).toBe(`company:${greyId}`);

    // Turning it off alone is refused while a stored panel has two colours…
    await patchWindow(body.id, { isThermalBreak: false }).expect(400);
    // …and accepted together with panels that have one colour.
    const off = await patchWindow(body.id, {
      isThermalBreak: false,
      panels: [
        panel({
          interiorColor: `company:${greyId}`,
          exteriorColor: `company:${greyId}`,
        }),
      ],
    }).expect(200);
    expect((off.body as WindowDetail).isThermalBreak).toBe(false);
  });

  it('round-trips openingType per section, defaults to null, and PATCHes', async () => {
    const created = await createWindow({ name: 'W-opening-type' }).expect(201);
    const body = created.body as WindowDetail;
    expect(body.panels[0].sections[0].openingType).toBeNull();

    const patched = await patchWindow(body.id, {
      panels: [
        panel({ sections: [section({ openingType: 'side_hung_left' })] }),
      ],
    }).expect(200);
    expect(
      (patched.body as WindowDetail).panels[0].sections[0].openingType,
    ).toBe('side_hung_left');

    const cleared = await patchWindow(body.id, {
      panels: [panel({ sections: [section({ openingType: null })] })],
    }).expect(200);
    expect(
      (cleared.body as WindowDetail).panels[0].sections[0].openingType,
    ).toBeNull();
  });

  it('rejects an unknown openingType', async () => {
    await createWindow({
      name: 'W-bad-opening-type',
      panels: [
        panel({ sections: [section({ openingType: 'diagonal_slide' })] }),
      ],
    }).expect(400);
  });

  // Dividers — docs/free_dividers_planing.md §1. Anchors, ordering,
  // per-divider profiles and the cut cache round-trip; the structural
  // rules (ordering, hosts valid for the head shape, unique ids, a
  // default profile, light keys naming real members) are the schema's.

  it('round-trips a fan: springing transom, a curved transom, a spoke with its own profile', async () => {
    const cut = {
      lengthMm: 548.5,
      fromLeftDeg: 62,
      fromRightDeg: 28,
      toLeftDeg: 2,
      toRightDeg: 2,
    };
    const res = await createWindow({
      name: 'W-fan-round-trip',
      panels: [
        panel({
          headShape: 'round',
          headRiseMm: 600,
          dividerProfile: `platform:${platformDividerId}`,
          dividers: [
            divider('s', { on: 'left', at: 859 }, { on: 'right', at: 859 }),
            divider(
              'a',
              { on: 's', at: 300 },
              { on: 's', at: 900 },
              { sagMm: -250 },
            ),
            divider(
              'k',
              { on: 'a', at: 0.5 },
              { on: 'head', at: 0.5 },
              { profile: `platform:${platformSashId}`, cut },
            ),
          ],
          // The keys apps/web's light graph computes for this drawing.
          sections: [
            section({ faceKey: 'a|head|k|left|s' }),
            section({ faceKey: 'a|head|k|right|s' }),
            section({ faceKey: 'a|s' }),
            section({ faceKey: 'left|right|s|sill' }),
          ],
        }),
      ],
    }).expect(201);
    const body = res.body as WindowDetail;
    const p0 = body.panels[0];
    expect(p0.dividers.map((d) => d.id)).toEqual(['s', 'a', 'k']);
    expect(p0.dividers[1]).toMatchObject({ sagMm: -250, profile: null });
    expect(p0.dividers[2]).toEqual({
      id: 'k',
      from: { on: 'a', at: 0.5 },
      to: { on: 'head', at: 0.5 },
      sagMm: 0,
      profile: `platform:${platformSashId}`,
      cut,
    });
    expect(p0.sections.map((x) => x.faceKey)).toEqual([
      'a|head|k|left|s',
      'a|head|k|right|s',
      'a|s',
      'left|right|s|sill',
    ]);

    const fetched = await request(app.getHttpServer())
      .get(`/windows/${body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect((fetched.body as WindowDetail).panels[0].dividers).toEqual(
      p0.dividers,
    );
  });

  it("normalises a round head's rise to widthMm / 2, ignoring whatever the client sent", async () => {
    const res = await createWindow({
      name: 'W-arch-round-normalize',
      panels: [
        panel({
          widthMm: 1400,
          headShape: 'round',
          headRiseMm: 1,
          sections: [section({ faceKey: 'head|left|right|sill' })],
        }),
      ],
    }).expect(201);
    expect((res.body as WindowDetail).panels[0].headRiseMm).toBe(700);
  });

  it('rejects a divider that lands on a LATER divider — proves the schema catches it, not the service', async () => {
    // A single panel can't fail assertNoOverlap/assertConnected, so a
    // 400 here can only come from windowPanelSchema's superRefine.
    await createWindow({
      name: 'W-div-forward-ref',
      panels: [
        gridPanel({
          dividers: [
            divider('t1', { on: 'left', at: 900 }, { on: 'm1', at: 900 }),
            divider('m1', { on: 'sill', at: 600 }, { on: 'top', at: 600 }),
          ],
        }),
      ],
    }).expect(400);
  });

  it('rejects a divider landing on a member that does not exist', async () => {
    await createWindow({
      name: 'W-div-bad-ref',
      panels: [
        gridPanel({
          dividers: [
            divider('m1', { on: 'nope', at: 600 }, { on: 'top', at: 600 }),
          ],
        }),
      ],
    }).expect(400);
  });

  it("rejects 'head' on a flat panel and 'top' on an arched one", async () => {
    await createWindow({
      name: 'W-div-head-on-flat',
      panels: [
        gridPanel({
          dividers: [
            divider('m1', { on: 'sill', at: 600 }, { on: 'head', at: 0.5 }),
          ],
        }),
      ],
    }).expect(400);
    await createWindow({
      name: 'W-div-top-on-arch',
      panels: [gridPanel({ headShape: 'segmental', headRiseMm: 400 })],
    }).expect(400);
  });

  it('rejects duplicate divider ids, and a divider named like a frame side', async () => {
    await createWindow({
      name: 'W-div-dup-ids',
      panels: [
        gridPanel({
          dividers: [
            divider('m1', { on: 'sill', at: 400 }, { on: 'top', at: 400 }),
            divider('m1', { on: 'sill', at: 800 }, { on: 'top', at: 800 }),
          ],
        }),
      ],
    }).expect(400);
    await createWindow({
      name: 'W-div-named-left',
      panels: [
        gridPanel({
          dividers: [
            divider('left', { on: 'sill', at: 400 }, { on: 'top', at: 400 }),
          ],
        }),
      ],
    }).expect(400);
  });

  it('rejects duplicate light keys, and a light naming a divider the panel lacks', async () => {
    await createWindow({
      name: 'W-light-dup',
      panels: [
        gridPanel({
          sections: [
            section({ faceKey: LEFT_LIGHT }),
            section({ faceKey: LEFT_LIGHT }),
          ],
        }),
      ],
    }).expect(400);
    await createWindow({
      name: 'W-light-ghost',
      panels: [
        gridPanel({
          sections: [
            section({ faceKey: LEFT_LIGHT }),
            section({ faceKey: 'm9|right|sill|top' }),
          ],
        }),
      ],
    }).expect(400);
  });

  it("lists a project's windows as summaries, sorted by name", async () => {
    await createWindow({ name: 'W-list-b' }).expect(201);
    await createWindow({ name: 'W-list-a' }).expect(201);

    const res = await request(app.getHttpServer())
      .get('/windows')
      .query({ projectId })
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const names = (res.body as WindowSummary[])
      .map((w) => w.name)
      .filter((n) => n.startsWith('W-list'));
    expect(names).toEqual(['W-list-a', 'W-list-b']);
  });

  it('rejects a duplicate name within the same project with 409', async () => {
    await createWindow({ name: 'W-dup' }).expect(201);
    await createWindow({ name: 'W-dup' }).expect(409);
  });

  it('allows the same name in a different project — the index is scoped, not global', async () => {
    await createWindow({ name: 'W-shared-name' }).expect(201);

    const otherProject = await request(app.getHttpServer())
      .post('/projects')
      .set('Authorization', `Bearer ${token}`)
      .send({ clientId, enName: 'Second Windows Project' })
      .expect(201);
    const otherProjectId = (otherProject.body as ProjectDetail).id;

    await createWindow({
      projectId: otherProjectId,
      name: 'W-shared-name',
    }).expect(201);
  });

  // ---- Move (POST /windows/move, the board's "Move to") ----

  async function newProject(enName: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/projects')
      .set('Authorization', `Bearer ${token}`)
      .send({ clientId, enName })
      .expect(201);
    return (res.body as ProjectDetail).id;
  }

  function moveWindows(body: Record<string, unknown>, as = token) {
    return request(app.getHttpServer())
      .post('/windows/move')
      .set('Authorization', `Bearer ${as}`)
      .send(body);
  }

  async function namesIn(project: string): Promise<string[]> {
    const res = await request(app.getHttpServer())
      .get('/windows')
      .query({ projectId: project })
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    return (res.body as WindowSummary[]).map((w) => w.name);
  }

  it('moves windows to another project, renaming a taken name case-insensitively', async () => {
    const target = await newProject('Move Target');
    await createWindow({ projectId: target, name: 'w-move-a' }).expect(201);

    const a = await createWindow({ name: 'W-move-A' }).expect(201);
    const b = await createWindow({ name: 'W-move-B' }).expect(201);
    const ids = [a, b].map((r) => (r.body as WindowDetail).id);

    const res = await moveWindows({ windowIds: ids, projectId: target }).expect(
      200,
    );
    expect(res.body as MoveWindowsResult).toEqual({ moved: 2, renamed: 1 });

    expect((await namesIn(target)).sort()).toEqual(
      ['W-move-A (2)', 'W-move-B', 'w-move-a'].sort(),
    );
    const source = await namesIn(projectId);
    expect(source).not.toContain('W-move-A');
    expect(source).not.toContain('W-move-B');

    // Same id, panels intact — a real move, not a copy.
    const moved = await request(app.getHttpServer())
      .get(`/windows/${ids[0]}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect((moved.body as WindowDetail).projectId).toBe(target);
    expect((moved.body as WindowDetail).panels).toHaveLength(1);
  });

  it('leaves a window already in the target project alone', async () => {
    const w = await createWindow({ name: 'W-move-same' }).expect(201);
    const res = await moveWindows({
      windowIds: [(w.body as WindowDetail).id],
      projectId,
    }).expect(200);
    expect(res.body as MoveWindowsResult).toEqual({ moved: 0, renamed: 0 });
    expect(await namesIn(projectId)).toContain('W-move-same');
  });

  it('moves nothing when one id is unknown (404), and 400s an unknown project', async () => {
    const target = await newProject('Move Target Atomic');
    const w = await createWindow({ name: 'W-move-atomic' }).expect(201);
    const id = (w.body as WindowDetail).id;

    await moveWindows({
      windowIds: [id, '00000000-0000-4000-8000-000000000000'],
      projectId: target,
    }).expect(404);
    await moveWindows({
      windowIds: [id],
      projectId: '00000000-0000-4000-8000-000000000000',
    }).expect(400);
    await moveWindows({ windowIds: [], projectId: target }).expect(400);

    expect(await namesIn(projectId)).toContain('W-move-atomic');
    expect(await namesIn(target)).toEqual([]);
  });

  it("refuses company B moving company A's window, with 404", async () => {
    const w = await createWindow({ name: 'W-move-isolation' }).expect(201);
    await moveWindows(
      { windowIds: [(w.body as WindowDetail).id], projectId },
      otherToken,
    ).expect(404);
    expect(await namesIn(projectId)).toContain('W-move-isolation');
  });

  it('rejects quantity 0', async () => {
    await createWindow({ name: 'W-bad-qty', quantity: 0 }).expect(400);
  });

  it('rejects a panel of width 0', async () => {
    await createWindow({
      name: 'W-bad-width',
      panels: [panel({ widthMm: 0 })],
    }).expect(400);
  });

  it('rejects a malformed ScopedRef', async () => {
    await createWindow({
      name: 'W-bad-ref',
      panels: [panel({ frameProfile: `foo:${platformFrameId}` })],
    }).expect(400);
  });

  it('rejects a section missing glass, or with an empty one', async () => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { glass: _glass, ...noGlass } = section();
    await createWindow({
      name: 'W-no-glass',
      panels: [panel({ sections: [noGlass] })],
    }).expect(400);
    await createWindow({
      name: 'W-empty-glass',
      panels: [panel({ sections: [section({ glass: '' })] })],
    }).expect(400);
  });

  // docs/glass_single_table_planing.md D11: the glass change kept every
  // window and cleared its glass. Such a window reads back with '' and
  // the editor asks for a glass before the next save.
  it('reads back a section whose glass was cleared as no glass', async () => {
    const created = await createWindow({ name: 'W-glass-cleared' }).expect(201);
    const id = (created.body as WindowDetail).id;
    const schema = await schemaNameFor(controlPlane, companyName);
    await controlPlane.query(
      `UPDATE "${schema}".window_sections SET glass_platform_id = NULL
        WHERE panel_id IN (SELECT id FROM "${schema}".window_panels WHERE window_id = $1)`,
      [id],
    );

    const fetched = await request(app.getHttpServer())
      .get(`/windows/${id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const body = fetched.body as WindowDetail;
    expect(body.glass).toBe('');
    expect(body.panels[0].sections[0].glass).toBe('');

    await request(app.getHttpServer())
      .delete(`/windows/${id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(204);
  });

  it('refuses to delete a glass a window uses: company glass, and platform glass across companies', async () => {
    const companyGlass = await request(app.getHttpServer())
      .post('/company/lookups/glass')
      .set('Authorization', `Bearer ${token}`)
      .send({
        layers: [
          {
            kind: 'sheet',
            thickness: 8,
            type: 'clear',
            color: `platform:${colorId}`,
          },
        ],
      })
      .expect(201);
    const companyGlassId = (companyGlass.body as CompanyGlassSummary).id;
    const created = await createWindow({
      name: 'W-glass-in-use',
      panels: [
        panel({ sections: [section({ glass: `company:${companyGlassId}` })] }),
      ],
    }).expect(201);
    const windowId = (created.body as WindowDetail).id;

    await request(app.getHttpServer())
      .delete(`/company/lookups/glass/${companyGlassId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(409);
    const companyBulk = await request(app.getHttpServer())
      .post('/company/lookups/glass/bulk-delete')
      .set('Authorization', `Bearer ${token}`)
      .send({ ids: [companyGlassId] })
      .expect(201);
    expect((companyBulk.body as BulkDeleteResult).blockedIds).toEqual([
      companyGlassId,
    ]);

    // The suite's platform glass is used by this company's windows: the
    // platform asks every company schema before deleting it.
    const refused = await request(app.getHttpServer())
      .delete(`/admin/lookups/glass/${platformGlassId}`)
      .set('Authorization', `Bearer ${superToken}`)
      .expect(409);
    expect((refused.body as { message: string }).message).toMatch(
      /used by a window/i,
    );
    const platformBulk = await request(app.getHttpServer())
      .post('/admin/lookups/glass/bulk-delete')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ ids: [platformGlassId] })
      .expect(201);
    expect(platformBulk.body as BulkDeleteResult).toEqual({
      deletedIds: [],
      blockedIds: [platformGlassId],
    });

    await request(app.getHttpServer())
      .delete(`/windows/${windowId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(204);
    await request(app.getHttpServer())
      .delete(`/company/lookups/glass/${companyGlassId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(204);
  });

  it('PATCHes name alone, leaving every other field untouched', async () => {
    const created = await createWindow({
      name: 'W-patch-name',
      notes: 'original notes',
    }).expect(201);
    const id = (created.body as WindowDetail).id;

    const patched = await patchWindow(id, {
      name: 'W-patch-name-renamed',
    }).expect(200);
    const body = patched.body as WindowDetail;

    expect(body.name).toBe('W-patch-name-renamed');
    expect(body.notes).toBe('original notes');
    expect(body.panels).toHaveLength(1);
    expect(body.panels[0].sections[0].glass).toBe(
      `platform:${platformGlassId}`,
    );
  });

  it('deleting the project cascades its windows away', async () => {
    const scratchProject = await request(app.getHttpServer())
      .post('/projects')
      .set('Authorization', `Bearer ${token}`)
      .send({ clientId, enName: 'Scratch Cascade Project' })
      .expect(201);
    const scratchProjectId = (scratchProject.body as ProjectDetail).id;

    const scratchWindow = await createWindow({
      projectId: scratchProjectId,
      name: 'W-cascade',
    }).expect(201);
    const scratchWindowId = (scratchWindow.body as WindowDetail).id;

    await request(app.getHttpServer())
      .delete(`/projects/${scratchProjectId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ confirmName: 'Scratch Cascade Project' })
      .expect(204);

    await request(app.getHttpServer())
      .get(`/windows/${scratchWindowId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(404);
  });

  it("refuses company B every operation on company A's window, with 404 not 403", async () => {
    const created = await createWindow({ name: 'W-isolation' }).expect(201);
    const id = (created.body as WindowDetail).id;

    await request(app.getHttpServer())
      .get(`/windows/${id}`)
      .set('Authorization', `Bearer ${otherToken}`)
      .expect(404);

    await request(app.getHttpServer())
      .patch(`/windows/${id}`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({ name: 'Hijacked' })
      .expect(404);

    await request(app.getHttpServer())
      .delete(`/windows/${id}`)
      .set('Authorization', `Bearer ${otherToken}`)
      .expect(404);
  });

  // ---- Assembly invariants (docs/window_assembly_planing.md §1) ----

  it('round-trips a multi-panel assembly and derives the overall size', async () => {
    const res = await createWindow({
      name: 'W-assembly',
      panels: [
        panel({ xMm: 0, yMm: 0, widthMm: 1200, heightMm: 1500 }),
        panel({ xMm: 1200, yMm: 0, widthMm: 800, heightMm: 1500 }),
      ],
    }).expect(201);
    const body = res.body as WindowDetail;

    expect(body.panels).toHaveLength(2);
    expect(body.panels).toHaveLength(2);
    // Derived from the bounding box, never taken from the request.
    expect(body.widthMm).toBe(2000);
    expect(body.heightMm).toBe(1500);
    expect(body.panels[1].xMm).toBe(1200);

    const fetched = await request(app.getHttpServer())
      .get(`/windows/${body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const refetched = fetched.body as WindowDetail;
    expect(refetched.panels.map((p) => p.xMm)).toEqual([0, 1200]);
    expect(refetched.widthMm).toBe(2000);
  });

  it('accepts a stepped, non-rectangular outline — the UI flags it, the API does not', async () => {
    const res = await createWindow({
      name: 'W-l-shape',
      panels: [
        panel({ xMm: 0, yMm: 0, widthMm: 1000, heightMm: 1000 }),
        panel({ xMm: 1000, yMm: 0, widthMm: 1000, heightMm: 600 }),
      ],
    }).expect(201);
    const body = res.body as WindowDetail;
    expect(body.widthMm).toBe(2000);
    expect(body.heightMm).toBe(1000);
  });

  it('normalises the origin rather than rejecting an offset assembly', async () => {
    const res = await createWindow({
      name: 'W-offset',
      panels: [
        panel({ xMm: 500, yMm: 300, widthMm: 1000, heightMm: 1000 }),
        panel({ xMm: 1500, yMm: 300, widthMm: 1000, heightMm: 1000 }),
      ],
    }).expect(201);
    const body = res.body as WindowDetail;

    expect(body.panels.map((p) => p.xMm)).toEqual([0, 1000]);
    expect(body.panels.map((p) => p.yMm)).toEqual([0, 0]);
    expect(body.widthMm).toBe(2000);
    expect(body.heightMm).toBe(1000);
  });

  it('rejects overlapping panels', async () => {
    await createWindow({
      name: 'W-overlap',
      panels: [
        panel({ xMm: 0, yMm: 0, widthMm: 1200, heightMm: 1500 }),
        panel({ xMm: 600, yMm: 0, widthMm: 1200, heightMm: 1500 }),
      ],
    }).expect(400);
  });

  it('rejects a panel detached from the rest', async () => {
    await createWindow({
      name: 'W-detached',
      panels: [
        panel({ xMm: 0, yMm: 0, widthMm: 1000, heightMm: 1000 }),
        panel({ xMm: 2000, yMm: 0, widthMm: 1000, heightMm: 1000 }),
      ],
    }).expect(400);
  });

  it('rejects panels touching only at a corner — a point is not a joint', async () => {
    await createWindow({
      name: 'W-corner',
      panels: [
        panel({ xMm: 0, yMm: 0, widthMm: 1000, heightMm: 1000 }),
        panel({ xMm: 1000, yMm: 1000, widthMm: 1000, heightMm: 1000 }),
      ],
    }).expect(400);
  });

  it('rejects an empty panel list', async () => {
    await createWindow({ name: 'W-no-panels', panels: [] }).expect(400);
  });

  it('PATCHing panels replaces the whole set and re-derives the size', async () => {
    const created = await createWindow({
      name: 'W-replace',
      panels: [
        panel({ xMm: 0, yMm: 0, widthMm: 1000, heightMm: 1000 }),
        panel({ xMm: 1000, yMm: 0, widthMm: 1000, heightMm: 1000 }),
      ],
    }).expect(201);
    const id = (created.body as WindowDetail).id;
    expect((created.body as WindowDetail).widthMm).toBe(2000);

    const patched = await patchWindow(id, {
      panels: [panel({ xMm: 0, yMm: 0, widthMm: 900, heightMm: 800 })],
    }).expect(200);
    const body = patched.body as WindowDetail;

    expect(body.panels).toHaveLength(1);
    expect(body.panels).toHaveLength(1);
    expect(body.widthMm).toBe(900);
    expect(body.heightMm).toBe(800);
  });

  // The bar optimiser report's cache keys on windows.updated_at
  // (docs/reports_planing.md §6): an edit that only changes panels must
  // still move it, even when the window row's own columns don't change.
  it('PATCHing only panels (same size) still moves updatedAt', async () => {
    const created = await createWindow({ name: 'W-stamp' }).expect(201);
    const before = created.body as WindowDetail;
    await new Promise((resolve) => setTimeout(resolve, 20));

    const patched = await patchWindow(before.id, {
      panels: [panel({ sections: [section({ hasFlyScreen: true })] })],
    }).expect(200);
    const after = patched.body as WindowDetail;

    expect(after.widthMm).toBe(before.widthMm);
    expect(after.heightMm).toBe(before.heightMm);
    expect(Date.parse(after.updatedAt)).toBeGreaterThan(
      Date.parse(before.updatedAt),
    );
  });

  it('deleting a window cascades its panel rows away', async () => {
    const created = await createWindow({
      name: 'W-panel-cascade',
      panels: [
        panel({ xMm: 0, yMm: 0, widthMm: 1000, heightMm: 1000 }),
        panel({ xMm: 1000, yMm: 0, widthMm: 1000, heightMm: 1000 }),
      ],
    }).expect(201);
    const id = (created.body as WindowDetail).id;

    const schema = await schemaNameFor(controlPlane, companyName);
    const before: Array<{ count: string }> = await controlPlane.query(
      `SELECT count(*) FROM "${schema}"."window_panels" WHERE window_id = $1`,
      [id],
    );
    expect(Number(before[0].count)).toBe(2);

    await request(app.getHttpServer())
      .delete(`/windows/${id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(204);

    const after: Array<{ count: string }> = await controlPlane.query(
      `SELECT count(*) FROM "${schema}"."window_panels" WHERE window_id = $1`,
      [id],
    );
    expect(Number(after[0].count)).toBe(0);
  });

  it('records the authenticated caller as the author', async () => {
    const created = await createWindow({ name: 'W-author' }).expect(201);
    const body = created.body as WindowDetail;
    expect(body.createdByUserId).toEqual(expect.any(String));
    expect(body.createdByUserId.length).toBeGreaterThan(0);
  });

  // ---- Sections (docs/sections_planing.md) — replaces the old coupled
  // transom panel: a divider now grows the SAME panel and splits its
  // opening into a fixed + opening pair, rather than coupling a second
  // frame beside it.

  it('saves and reads back a panel split by a mullion into an opening and a fixed light', async () => {
    const created = await createWindow({
      name: 'W-sections-grid',
      panels: [gridPanel()],
    }).expect(201);
    const body = created.body as WindowDetail;

    // A divider inside one panel, not a second coupled frame — the
    // assembly's overall size is exactly the one panel's own.
    expect(body.panels).toHaveLength(1);
    expect(body.widthMm).toBe(1200);
    expect(body.heightMm).toBe(1500);

    const panel0 = body.panels[0];
    expect(panel0.dividerProfile).toBe(`platform:${platformDividerId}`);
    expect(panel0.dividers.map((d) => [d.id, d.from, d.to])).toEqual([
      ['m1', { on: 'sill', at: 600 }, { on: 'top', at: 600 }],
    ]);
    expect(panel0.sections.map((x) => x.faceKey)).toEqual([
      LEFT_LIGHT,
      RIGHT_LIGHT,
    ]);
    expect(panel0.sections).toHaveLength(2);
    expect(panel0.sections[0].kind).toBe('opening');
    expect(panel0.sections[0].sashProfile).toBe(`platform:${platformSashId}`);
    expect(panel0.sections[1].kind).toBe('fixed');
    expect(panel0.sections[1].sashProfile).toBeNull();
    expect(panel0.sections[1].beadProfile).toBe(`platform:${platformBeadId}`);
    expect(panel0.sections[1].openingType).toBeNull();

    const fetched = await request(app.getHttpServer())
      .get(`/windows/${body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect((fetched.body as WindowDetail).panels[0].sections).toHaveLength(2);
  });

  it('rejects dividers without a default transom profile', async () => {
    await createWindow({
      name: 'W-grid-no-divider',
      panels: [gridPanel({ dividerProfile: null })],
    }).expect(400);
  });

  it('rejects an opening section without a sash profile', async () => {
    await createWindow({
      name: 'W-section-opening-no-sash',
      panels: [panel({ sections: [section({ sashProfile: null })] })],
    }).expect(400);
  });

  it('rejects a fixed section carrying a sash profile', async () => {
    // `kind: 'fixed'` alone, sashProfile left at section()'s default —
    // exactly the shape decision 11 forbids.
    await createWindow({
      name: 'W-section-fixed-with-sash',
      panels: [panel({ sections: [section({ kind: 'fixed' })] })],
    }).expect(400);
  });

  it('rejects a fixed section without a glass beading profile', async () => {
    await createWindow({
      name: 'W-section-fixed-no-bead',
      panels: [
        panel({
          sections: [
            section({ kind: 'fixed', sashProfile: null, beadProfile: null }),
          ],
        }),
      ],
    }).expect(400);
  });

  it('rejects an opening section carrying a glass beading profile', async () => {
    await createWindow({
      name: 'W-section-opening-with-bead',
      panels: [
        panel({
          sections: [section({ beadProfile: `platform:${platformBeadId}` })],
        }),
      ],
    }).expect(400);
  });

  it('accepts a mullion rising into an arch (three lights under one arch is legal now)', async () => {
    await createWindow({
      name: 'W-arch-mullion',
      panels: [
        gridPanel({
          headShape: 'segmental',
          headRiseMm: 400,
          dividers: [
            divider('m1', { on: 'sill', at: 600 }, { on: 'head', at: 0.5 }),
          ],
          sections: [
            section({ faceKey: 'head|left|m1|sill' }),
            section({
              faceKey: 'head|m1|right|sill',
              kind: 'fixed',
              sashProfile: null,
              beadProfile: `platform:${platformBeadId}`,
            }),
          ],
        }),
      ],
    }).expect(201);
  });

  // ---- Sliding layouts (docs/sliding_windows_planing.md §3) -------------

  it('round-trips a 3-sash / 2-rail sliding layout and PATCHes it', async () => {
    const created = await createWindow({
      name: 'W-sliding-3-sash',
      panels: [slidingPanel(slidingLayout([0, 1, 0]))],
    }).expect(201);
    const body = created.body as WindowDetail;
    expect(body.panels[0].sections[0].sliding).toEqual({
      sashes: [
        { rail: 0, openingType: 'sliding_right', directionSource: 'auto' },
        { rail: 1, openingType: 'free_sliding', directionSource: 'auto' },
        { rail: 0, openingType: 'sliding_left', directionSource: 'auto' },
      ],
    });

    const fetched = await request(app.getHttpServer())
      .get(`/windows/${body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(
      (fetched.body as WindowDetail).panels[0].sections[0].sliding?.sashes,
    ).toHaveLength(3);

    // A manual override survives the round trip verbatim — the API
    // stores what the user picked, it does not re-derive (decision 7).
    const manual = slidingLayout([0, 1]);
    manual.sashes[0] = {
      rail: 0,
      openingType: 'sliding_right',
      directionSource: 'manual',
    };
    const patched = await patchWindow(body.id, {
      panels: [slidingPanel(manual)],
    }).expect(200);
    expect(
      (patched.body as WindowDetail).panels[0].sections[0].sliding,
    ).toEqual(manual);
  });

  it('accepts sliding: null (a legacy or fixed sliding frame) and reads it back as null', async () => {
    const created = await createWindow({
      name: 'W-sliding-null',
      panels: [slidingPanel(null)],
    }).expect(201);
    expect(
      (created.body as WindowDetail).panels[0].sections[0].sliding,
    ).toBeNull();
  });

  it("bounds a sash rail by the global maximum only — the frame profile check is the editor's", async () => {
    // The API doesn't resolve the frame profile's rail count
    // (planing §11, decision 13), so rail 3 (a 4-rail frame's front)
    // is accepted here whatever profile the panel points at, and only
    // rail 4+ is refused.
    await createWindow({
      name: 'W-sliding-rail-max',
      panels: [slidingPanel(slidingLayout([0, 3]))],
    }).expect(201);
    await createWindow({
      name: 'W-sliding-rail-out-of-range',
      panels: [slidingPanel(slidingLayout([0, 4]))],
    }).expect(400);
  });

  it('rejects a layout that still carries a rail count', async () => {
    await createWindow({
      name: 'W-sliding-rails-key',
      panels: [slidingPanel({ rails: 2, ...slidingLayout([0, 1]) })],
    }).expect(400);
  });

  it('rejects an auto sash whose stored opening type disagrees with the rails', async () => {
    const layout = slidingLayout([0, 1]);
    // Sash 1 has its only different-rail neighbour on the RIGHT, so
    // auto must be sliding_right — a client sending sliding_left with
    // directionSource 'auto' is lying about the derivation.
    layout.sashes[0].openingType = 'sliding_left';
    await createWindow({
      name: 'W-sliding-auto-disagrees',
      panels: [slidingPanel(layout)],
    }).expect(400);
  });

  it('rejects a blocked layout — two sashes on the same rail cannot slide', async () => {
    await createWindow({
      name: 'W-sliding-blocked',
      panels: [slidingPanel(slidingLayout([0, 0]))],
    }).expect(400);
  });

  it('rejects a manual sash that slides into the frame or into a same-rail neighbour', async () => {
    const intoFrame = slidingLayout([0, 1]);
    intoFrame.sashes[0] = {
      rail: 0,
      openingType: 'sliding_left',
      directionSource: 'manual',
    };
    await createWindow({
      name: 'W-sliding-into-frame',
      panels: [slidingPanel(intoFrame)],
    }).expect(400);

    const intoNeighbour = slidingLayout([0, 1, 1, 0]);
    intoNeighbour.sashes[1] = {
      rail: 1,
      openingType: 'sliding_right',
      directionSource: 'manual',
    };
    await createWindow({
      name: 'W-sliding-into-neighbour',
      panels: [slidingPanel(intoNeighbour)],
    }).expect(400);
  });

  it("accepts a layout that leaves a rail unused — the empty-rail warning is the editor's", async () => {
    // [0, 2] uses rails 1 and 3 of a 3+-rail frame and skips the middle
    // one; buildable (both slide toward each other), so it saves.
    const created = await createWindow({
      name: 'W-sliding-empty-rail',
      panels: [slidingPanel(slidingLayout([0, 2]))],
    }).expect(201);
    expect(
      (created.body as WindowDetail).panels[0].sections[0].sliding?.sashes.map(
        (s) => s.rail,
      ),
    ).toEqual([0, 2]);
  });

  it('accepts a divided sliding panel — a sliding section next to a fixed one (§12) — and reads each section back', async () => {
    // gridPanel's own shape: opening left light + fixed right one; the opening
    // one carries the layout, the fixed one none.
    const created = await createWindow({
      name: 'W-sliding-on-grid',
      panels: [
        gridPanel({
          sections: [
            section({ faceKey: LEFT_LIGHT, sliding: slidingLayout([0, 1]) }),
            section({
              faceKey: RIGHT_LIGHT,
              kind: 'fixed',
              sashProfile: null,
              beadProfile: `platform:${platformBeadId}`,
              openingType: null,
              hasFlyScreen: false,
            }),
          ],
        }),
      ],
    }).expect(201);
    const sections = (created.body as WindowDetail).panels[0].sections;
    expect(sections[0].sliding?.sashes.map((s) => s.rail)).toEqual([0, 1]);
    expect(sections[1].sliding).toBeNull();
  });

  it('accepts two sliding sections in one panel (§12: any mix)', async () => {
    const created = await createWindow({
      name: 'W-sliding-two-sections',
      panels: [
        gridPanel({
          sections: [
            section({ faceKey: LEFT_LIGHT, sliding: slidingLayout([0, 1]) }),
            section({
              faceKey: RIGHT_LIGHT,
              sliding: slidingLayout([1, 0, 1]),
            }),
          ],
        }),
      ],
    }).expect(201);
    const sections = (created.body as WindowDetail).panels[0].sections;
    expect(sections.map((s) => s.sliding?.sashes.length)).toEqual([2, 3]);
  });

  it('rejects a sliding layout on a fixed section', async () => {
    await createWindow({
      name: 'W-sliding-on-fixed',
      panels: [
        panel({
          sections: [
            section({
              kind: 'fixed',
              sashProfile: null,
              beadProfile: `platform:${platformBeadId}`,
              sliding: slidingLayout([0, 1]),
            }),
          ],
        }),
      ],
    }).expect(400);
  });

  it('rejects sash counts outside 2..8', async () => {
    await createWindow({
      name: 'W-sliding-one-sash',
      panels: [slidingPanel(slidingLayout([0]))],
    }).expect(400);
    await createWindow({
      name: 'W-sliding-nine-sashes',
      panels: [slidingPanel(slidingLayout([0, 1, 0, 1, 0, 1, 0, 1, 0]))],
    }).expect(400);
  });
});

async function schemaNameFor(
  controlPlane: DataSource,
  name: string,
): Promise<string> {
  const rows: Array<{ schema_name: string }> = await controlPlane.query(
    `SELECT schema_name FROM companies WHERE name = $1`,
    [name],
  );
  return rows[0].schema_name;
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
