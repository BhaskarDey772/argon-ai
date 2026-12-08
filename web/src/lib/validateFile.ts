// Client-side pre-checks give instant feedback and save bandwidth.
// They are a UX convenience only — the server re-validates by magic bytes.

export const MAX_FILE_BYTES = 20 * 1024 * 1024
export const ACCEPT = '.jpg,.jpeg,.png,.heic,.heif,image/jpeg,image/png,image/heic,image/heif'

const ALLOWED_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'heic', 'heif'])
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/heic', 'image/heif'])

const extensionOf = (name: string): string => name.split('.').pop()?.toLowerCase() ?? ''

export const isHeic = (file: File): boolean =>
  ['heic', 'heif'].includes(extensionOf(file.name)) || file.type === 'image/heic' || file.type === 'image/heif'

/** @returns a human-readable rejection reason, or null when the file may be uploaded. */
export function validateFile(file: File): string | null {
  // Many browsers report HEIC with an empty MIME type, so the extension is the primary signal.
  const extOk = ALLOWED_EXTENSIONS.has(extensionOf(file.name))
  const mimeOk = file.type === '' || ALLOWED_MIME.has(file.type)
  if (!extOk || !mimeOk) return 'Unsupported format — use JPG, PNG or HEIC'
  if (file.size > MAX_FILE_BYTES) return 'File is larger than 20 MB'
  if (file.size === 0) return 'File is empty'
  return null
}
