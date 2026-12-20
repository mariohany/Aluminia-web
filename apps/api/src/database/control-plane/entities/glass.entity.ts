import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { GlassLayer } from '@repo/types/glass';
import { decimalTransformer } from './decimal.transformer';

// One glass product, single or not: its layers (sheets and gaps) are in
// `layers`; name, thickness (total, rounded up) and weight are written
// by the API from them (docs/glass_single_table_planing.md §3).
@Entity('glass')
export class Glass {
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
