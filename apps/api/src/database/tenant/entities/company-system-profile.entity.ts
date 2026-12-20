import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { ProfileType } from '@repo/types/lookups';
import { CompanySystemCatalog } from './company-system-catalog.entity';

/**
 * A single extrusion this company added itself, for a catalogue that
 * may be either the platform's shared `SystemCatalog` or one of this
 * company's own `CompanySystemCatalog` rows — exactly one of
 * `platformCatalogId` / `companyCatalogId` is set (migration's
 * `CK_company_system_profile_one_catalog`). See
 * `CompanyPaintingPrice`'s doc comment for why `platformCatalogId`
 * carries no foreign key.
 *
 * `profileType` is `varchar`, not the platform's Postgres enum: the tenant
 * search_path excludes `public`, where those types live. Zod
 * (`@repo/types/lookups`) is the real enforcement point for its values.
 */
@Entity('company_system_profile')
export class CompanySystemProfile {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'platform_catalog_id', type: 'uuid', nullable: true })
  platformCatalogId: string | null;

  @Column({ name: 'company_catalog_id', type: 'uuid', nullable: true })
  companyCatalogId: string | null;

  @ManyToOne(() => CompanySystemCatalog, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'company_catalog_id' })
  companyCatalog?: CompanySystemCatalog;

  @Column({ name: 'profile_no', type: 'varchar', length: 100 })
  profileNo: string;

  @Column({ name: 'profile_type', type: 'varchar', length: 20 })
  profileType: ProfileType;

  @Column({ name: 'max_glass_thickness', type: 'integer' })
  maxGlassThickness: number;

  @Column({ type: 'real' })
  weight: number;

  @Column({ type: 'integer' })
  perimeter: number;

  @Column({ name: 'inertia_ix', type: 'real' })
  inertiaIx: number;

  @Column({ name: 'inertia_iy', type: 'real' })
  inertiaIy: number;

  @Column({ type: 'varchar', length: 2048, nullable: true })
  image: string | null;

  @Column({ name: 'accepts_fly_screen', type: 'boolean', default: false })
  acceptsFlyScreen: boolean;

  // Rail (track) count of a sliding FRAME profile; null for every other
  // profile — the service's `normalizeSlidingRails` decides, not the
  // client. See docs/sliding_windows_planing.md §11.
  @Column({ name: 'sliding_rails', type: 'integer', nullable: true })
  slidingRails: number | null;

  // Face width in mm, any profile type; null = the drawing's placeholder
  // (docs/mitre_cuts_planing.md §4).
  @Column({ name: 'face_width_mm', type: 'real', nullable: true })
  faceWidthMm: number | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
