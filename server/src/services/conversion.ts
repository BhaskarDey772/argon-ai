import { runStageService } from './run-service.ts';
import { UnprocessableError } from '../pipeline/errors.ts';
import { convertedKey } from '../pipeline/keys.ts';
import { toJpeg } from '../pipeline/transform.ts';
import { getObjectBuffer, putObject } from '../storage/s3.ts';

/** Conversion service: the original (HEIC, PNG or JPEG) → one normalized JPEG. */
export const start = (): void =>
  runStageService({
    stage: 'convert',
    next: 'compress',
    work: async (image) => {
      if (!image.originalKey) throw new UnprocessableError('No original file', 'the upload was never stored');
      const original = await getObjectBuffer(image.originalKey);
      const converted = await toJpeg(original, image.mimeType).catch((err: unknown) => {
        throw new UnprocessableError('The file is damaged or could not be decoded', err);
      });
      await putObject(convertedKey(image.id), converted.data, 'image/jpeg');
      return { inputBytes: original.length, outputBytes: converted.data.length };
    },
  });
