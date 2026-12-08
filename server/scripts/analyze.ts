// Debug helper: print raw validation metrics for image files. node scripts/analyze.ts <files...>
import fs from 'node:fs/promises';
import path from 'node:path';
import { normalize, analyzeContent } from '../src/validation/analyze.ts';

for (const file of process.argv.slice(2)) {
  const n = await normalize(await fs.readFile(file), file.endsWith('.heic') ? 'image/heic' : 'image/jpeg');
  const m = await analyzeContent(n.jpeg, n.width, n.height);
  const faces = m.faces.map((f) => `${Math.round(f.x)},${Math.round(f.y)} ${Math.round(f.width)}x${Math.round(f.height)} (${f.score.toFixed(2)})`);
  console.log(path.basename(file).padEnd(26), `${n.width}x${n.height}`.padEnd(10), 'blur', m.blurScore.toFixed(0).padStart(5), 'hash', m.phash.toString(16), 'faces', faces.join(' | '));
}
