import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { GlassLayer } from '@repo/types/glass';
import { decimalTransformer } from '../../control-plane/entities/decimal.transformer';

/**
 * A glass this company added itself, alongside the platform's shared
 * `Glass` catalogue. Lives in the TENANT schema. Same shape as `Glass`
 * (docs/glass_single_table_planing.md §3); its layers may use platform
 * or company colours.
 */
@Entity('company_glass')
export class CompanyGlass {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // Generated from the layers, English (D2, D12). Unique, case-insensitive.
  @Column({ type: 'varchar', length: 255 })
  name: string;

  // Total of the layers, rounded UP to a whole mm (D6).
  @Column({ type: 'integer' })
  thickness: number;

  // kg/m²: glass 2.5 + PVB 1.07 per mm (D4).
  @Column({
    name: 'weight_per_sqm',
    type: 'numeric',
    precision: 6,
    scale: 2,
    transformer: decimalTransformer,
  })
  weightPerSqm: number;

  @Column({ type: 'jsonb' })
  layers: GlassLayer[];

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
