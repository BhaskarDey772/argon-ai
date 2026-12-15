import { runStageService } from './run-service.ts';
import { compressedKey, convertedKey, variantKey } from '../pipeline/keys.ts';
import { makeVariants } from '../pipeline/transform.ts';
import { getObjectBuffer, objectUrl, putObject } from '../storage/s3.ts';

/** Variant generation service: thumbnail, web and full → S3, then their URLs and metadata → database. */
export const start = (): void =>
  runStageService({
    stage: 'variants',
    next: null,
    work: async ({ id }) => {
      const [master, compressed] = await Promise.all([getObjectBuffer(convertedKey(id)), getObjectBuffer(compressedKey(id))]);
      const variants = await makeVariants(master, compressed);
      const rows = await Promise.all(
        variants.map(async ({ name, data, width, height }) => {
          const key = variantKey(id, name);
          await putObject(key, data, 'image/jpeg');
          return { name, key, url: objectUrl(key), format: 'jpeg', width, height, bytes: data.length };
        }),
      );
      return { inputBytes: master.length, outputBytes: rows.reduce((sum, r) => sum + r.bytes, 0), variants: rows };
    },
  });
