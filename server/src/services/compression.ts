import { runStageService } from './run-service.ts';
import { compressedKey, convertedKey } from '../pipeline/keys.ts';
import { compressJpeg } from '../pipeline/transform.ts';
import { getObjectBuffer, putObject } from '../storage/s3.ts';

/** Compression service: smaller file at the same resolution; records sizes and ratio per job. */
export const start = (): void =>
  runStageService({
    stage: 'compress',
    next: 'variants',
    work: async ({ id }) => {
      const input = await getObjectBuffer(convertedKey(id));
      const output = await compressJpeg(input);
      await putObject(compressedKey(id), output, 'image/jpeg');
      return { inputBytes: input.length, outputBytes: output.length, compressionRatio: output.length / input.length };
    },
  });
