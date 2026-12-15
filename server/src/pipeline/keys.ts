import { pipeline } from '../config.ts';

// Keys depend only on the image id, so reprocessing overwrites the same objects instead of adding new ones.
export const convertedKey = (id: string): string => `images/${id}/converted.jpg`;
export const compressedKey = (id: string): string => `images/${id}/compressed.jpg`;
export const variantKey = (id: string, name: string): string => `images/${id}/variants/${name}.jpg`;

export const allPipelineKeys = (id: string): string[] => [
  convertedKey(id),
  compressedKey(id),
  ...pipeline.variants.map((v) => variantKey(id, v.name)),
];
