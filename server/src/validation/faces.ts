import { createRequire } from 'node:module';
import path from 'node:path';
import '@tensorflow/tfjs-backend-wasm';
import faceapi from '@vladmandic/face-api/dist/face-api.node-wasm.js';
import { rules } from '../config.ts';

export interface FaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
  score: number;
}

const { tf } = faceapi; // share face-api's tfjs instance
// face-api's bundled typings omit the backend API, so view the same instance through tfjs' types for that.
const tfBackend = tf as unknown as typeof import('@tensorflow/tfjs');
const require = createRequire(import.meta.url);
const MODEL_DIR = path.join(path.dirname(require.resolve('@vladmandic/face-api/package.json')), 'model');

// WASM backend: pure-JS install, no native TensorFlow build (tfjs-node lacks binaries for new Node).
// ponytail: CPU wasm ~100-300ms/image; swap to tfjs-node or a GPU service if throughput matters.
let ready: Promise<void> | undefined;
function init(): Promise<void> {
  ready ??= (async () => {
    await tfBackend.setBackend('wasm');
    await tfBackend.ready();
    await faceapi.nets.ssdMobilenetv1.loadFromDisk(MODEL_DIR);
  })();
  return ready;
}

/** @param rgb raw interleaved RGB pixels */
export async function detectFaces(rgb: Buffer, width: number, height: number): Promise<FaceBox[]> {
  await init();
  const input = tf.tensor3d(new Uint8Array(rgb.buffer, rgb.byteOffset, rgb.length), [height, width, 3], 'int32');
  try {
    const detections = await faceapi.detectAllFaces(
      input,
      new faceapi.SsdMobilenetv1Options({ minConfidence: rules.faceMinConfidence, maxResults: 10 }),
    );
    // Box exposes getters, not own props, so copy fields explicitly.
    return detections.map(({ box, score }) => ({ x: box.x, y: box.y, width: box.width, height: box.height, score }));
  } finally {
    input.dispose();
  }
}

export const warmUpFaceModel = init;
