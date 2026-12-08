// Pure pixel math — no I/O, so it is trivially unit-testable.

/**
 * Variance of the 4-neighbour Laplacian over a grayscale image.
 * Sharp edges produce large second derivatives; blur flattens them, so low variance = blurry.
 * @param gray  row-major luminance, length = width * height
 */
export function laplacianVariance(gray: Uint8Array, width: number, height: number): number {
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const lap = gray[i - width]! + gray[i + width]! + gray[i - 1]! + gray[i + 1]! - 4 * gray[i]!;
      sum += lap;
      sumSq += lap * lap;
      n++;
    }
  }
  if (n === 0) return 0;
  const mean = sum / n;
  return sumSq / n - mean * mean;
}

/**
 * Difference hash: compare each pixel with its right neighbour on a 9x8 grayscale thumbnail.
 * Robust to resizing, re-compression and small brightness shifts; returned as a signed
 * 64-bit BigInt so it fits a Postgres BIGINT column.
 */
export function dHash(gray9x8: Uint8Array): bigint {
  if (gray9x8.length !== 72) throw new Error('dHash expects a 9x8 grayscale buffer');
  let hash = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const bit = gray9x8[y * 9 + x]! > gray9x8[y * 9 + x + 1]! ? 1n : 0n;
      hash = (hash << 1n) | bit;
    }
  }
  return BigInt.asIntN(64, hash);
}

export function hammingDistance(a: bigint, b: bigint): number {
  let x = BigInt.asUintN(64, a ^ b);
  let count = 0;
  while (x) {
    count += Number(x & 1n);
    x >>= 1n;
  }
  return count;
}
