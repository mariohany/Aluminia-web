import type { MigrationInterface } from 'typeorm';
import { InitialTenantSchema1785971048351 } from './1785971048351-InitialTenantSchema';
import { AddClientsAndProjects1786143076516 } from './1786143076516-AddClientsAndProjects';
import { AddCompanyLookups1786531275742 } from './1786531275742-AddCompanyLookups';
import { AddProjectPreferences1786786169898 } from './1786786169898-AddProjectPreferences';
import { AddCompanyProfileFlyScreen1786831096555 } from './1786831096555-AddCompanyProfileFlyScreen';
import { AddWindows1786835416435 } from './1786835416435-AddWindows';
import { AddWindowOpeningType1786900000000 } from './1786900000000-AddWindowOpeningType';
import { AddWindowPanels1787632599315 } from './1787632599315-AddWindowPanels';
import { AddPanelArchHeads1787899610005 } from './1787899610005-AddPanelArchHeads';
import { AddTransomPanels1788337151528 } from './1788337151528-AddTransomPanels';
import { AddWindowSections1788500000000 } from './1788500000000-AddWindowSections';
import { AddSectionBeadProfile1788500100000 } from './1788500100000-AddSectionBeadProfile';
import { AddPanelSlidingLayout1788600000000 } from './1788600000000-AddPanelSlidingLayout';
import { AddCompanyProfileSlidingRails1788700000001 } from './1788700000001-AddCompanyProfileSlidingRails';
import { MoveSlidingLayoutToSections1788800000000 } from './1788800000000-MoveSlidingLayoutToSections';
import { FreeDividers1788900000000 } from './1788900000000-FreeDividers';
import { AddReports1789000000000 } from './1789000000000-AddReports';
import { ReportJobQueued1789100000000 } from './1789100000000-ReportJobQueued';
import { AddCompanyProfile1792252000000 } from './1792252000000-AddCompanyProfile';
import { AddProjectSettings1792280000000 } from './1792280000000-AddProjectSettings';
import { AddReportSolve1792420000000 } from './1792420000000-AddReportSolve';
import { AddReportSnapshot1792440000000 } from './1792440000000-AddReportSnapshot';
import { DropReportCache1792450000000 } from './1792450000000-DropReportCache';
import { AddCompanyLookupVersions1792460000000 } from './1792460000000-AddCompanyLookupVersions';
import { AddCompanyProfileFaceWidth1792700000001 } from './1792700000001-AddCompanyProfileFaceWidth';
import { AddCompanyProfileEta1793400000000 } from './1793400000000-AddCompanyProfileEta';
import { AddWindowThermalBreak1794100000000 } from './1794100000000-AddWindowThermalBreak';
import { CompanyGlassSingleTable1794200000000 } from './1794200000000-CompanyGlassSingleTable';

/**
 * The tenant migration track, explicitly ordered.
 *
 * A hand-maintained list rather than a glob: both the provisioning path
 * and the migrate-all-tenants runner read from here, so there is exactly
 * one definition of "what migrations exist and in what order". A glob
 * would let the two paths silently disagree (different cwd, different
 * `.ts` vs `.js` resolution in dist), which in a multi-tenant system
 * means schemas drifting apart from each other.
 *
 * Append new migrations to the END of this array.
 */
export const tenantMigrations: Array<new () => MigrationInterface> = [
  InitialTenantSchema1785971048351,
  AddClientsAndProjects1786143076516,
  AddCompanyLookups1786531275742,
  AddProjectPreferences1786786169898,
  AddCompanyProfileFlyScreen1786831096555,
  AddWindows1786835416435,
  AddWindowOpeningType1786900000000,
  AddWindowPanels1787632599315,
  AddPanelArchHeads1787899610005,
  AddTransomPanels1788337151528,
  AddWindowSections1788500000000,
  AddSectionBeadProfile1788500100000,
  AddPanelSlidingLayout1788600000000,
  AddCompanyProfileSlidingRails1788700000001,
  MoveSlidingLayoutToSections1788800000000,
  FreeDividers1788900000000,
  AddReports1789000000000,
  ReportJobQueued1789100000000,
  AddCompanyProfile1792252000000,
  AddProjectSettings1792280000000,
  AddReportSolve1792420000000,
  AddReportSnapshot1792440000000,
  DropReportCache1792450000000,
  AddCompanyLookupVersions1792460000000,
  AddCompanyProfileFaceWidth1792700000001,
  AddCompanyProfileEta1793400000000,
  AddWindowThermalBreak1794100000000,
  CompanyGlassSingleTable1794200000000,
];

/** TypeORM records applied migrations as `{timestamp}-{ClassName}`. */
export function migrationTimestamp(
  migration: new () => MigrationInterface,
): number {
  const match = /(\d+)$/.exec(migration.name);
  if (!match) {
    throw new Error(
      `Migration class ${migration.name} must end with its numeric timestamp.`,
    );
  }
  return Number(match[1]);
}
