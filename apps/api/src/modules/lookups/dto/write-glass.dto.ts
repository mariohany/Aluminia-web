import { createZodDto } from 'nestjs-zod';
import { writeGlassSchema } from '@repo/types/glass';

// Create and update send the same body: the layers, whole.
export class WriteGlassDto extends createZodDto(writeGlassSchema) {}
