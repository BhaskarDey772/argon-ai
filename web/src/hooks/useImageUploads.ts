import { useCallback, useEffect, useReducer, useRef } from 'react'
import { deleteImage, listImages, uploadImages, type ImageDto } from '@/lib/api'
import { isHeic, validateFile } from '@/lib/validateFile'

export type ItemStatus = 'uploading' | 'processing' | 'accepted' | 'rejected'

export interface UploadItem {
  key: string // stable React key (local id until the server assigns one)
  serverId: string | null
  name: string
  status: ItemStatus
  reasons: string[]
  localPreview: string | null // object URL; null for HEIC (most browsers can't render it)
  previewUrl: string | null // server-generated JPEG thumbnail (signed URL)
}

type Action =
  | { type: 'add'; items: UploadItem[] }
  | { type: 'patch'; key: string; patch: Partial<UploadItem> }
  | { type: 'sync'; images: ImageDto[] }
  | { type: 'remove'; keys: string[] }

const POLL_MS = 1500
const BATCH_SIZE = 10 // matches the API's per-request file limit

const fromDto = (dto: ImageDto, base?: UploadItem): UploadItem => ({
  key: base?.key ?? dto.id,
  serverId: dto.id,
  name: dto.originalName,
  status: dto.status,
  reasons: dto.reasons.map((r) => r.message),
  localPreview: base?.localPreview ?? null,
  previewUrl: dto.previewUrl ?? base?.previewUrl ?? null,
})

function reducer(items: UploadItem[], action: Action): UploadItem[] {
  switch (action.type) {
    case 'add':
      return [...action.items, ...items]
    case 'patch':
      return items.map((it) => (it.key === action.key ? { ...it, ...action.patch } : it))
    case 'sync': {
      const byId = new Map(action.images.map((img) => [img.id, img]))
      const known = new Set(items.map((it) => it.serverId))
      const updated = items.map((it) => {
        const dto = it.serverId ? byId.get(it.serverId) : undefined
        return dto ? fromDto(dto, it) : it
      })
      const fresh = action.images.filter((img) => !known.has(img.id)).map((img) => fromDto(img))
      return [...updated, ...fresh]
    }
    case 'remove':
      return items.filter((it) => !action.keys.includes(it.key))
  }
}

const chunk = <T,>(arr: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(arr.length / size) }, (_, i) => arr.slice(i * size, i * size + size))

export function useImageUploads() {
  const [items, dispatch] = useReducer(reducer, [])
  const itemsRef = useRef(items)
  itemsRef.current = items

  // Restore previous uploads on load.
  useEffect(() => {
    listImages()
      .then(({ data }) => dispatch({ type: 'sync', images: data }))
      .catch(() => undefined) // empty state is fine if the API is down; uploads will surface errors
  }, [])

  // Poll only the images still being validated by the worker; stops when nothing is pending.
  const pendingIds = items.filter((it) => it.status === 'processing' && it.serverId).map((it) => it.serverId!)
  const pendingKey = pendingIds.join(',')
  useEffect(() => {
    if (!pendingKey) return
    const timer = setInterval(() => {
      listImages({ ids: pendingKey.split(',') })
        .then(({ data }) => dispatch({ type: 'sync', images: data }))
        .catch(() => undefined) // transient; next tick retries
    }, POLL_MS)
    return () => clearInterval(timer)
  }, [pendingKey])

  // Revoke object URLs on unmount.
  useEffect(
    () => () => itemsRef.current.forEach((it) => it.localPreview && URL.revokeObjectURL(it.localPreview)),
    [],
  )

  const addFiles = useCallback(async (files: File[]) => {
    const entries = files.map((file) => {
      const clientError = validateFile(file)
      const item: UploadItem = {
        key: crypto.randomUUID(),
        serverId: null,
        name: file.name,
        status: clientError ? 'rejected' : 'uploading',
        reasons: clientError ? [clientError] : [],
        localPreview: !clientError && !isHeic(file) ? URL.createObjectURL(file) : null,
        previewUrl: null,
      }
      return { file, item, ok: !clientError }
    })
    dispatch({ type: 'add', items: entries.map((e) => e.item) })

    const valid = entries.filter((e) => e.ok)
    await Promise.all(
      chunk(valid, BATCH_SIZE).map(async (batch) => {
        try {
          const dtos = await uploadImages(batch.map((e) => e.file))
          // API returns one record per file, in request order.
          dtos.forEach((dto, i) => dispatch({ type: 'patch', key: batch[i].item.key, patch: fromDto(dto, batch[i].item) }))
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Upload failed'
          batch.forEach((e) => dispatch({ type: 'patch', key: e.item.key, patch: { status: 'rejected', reasons: [message] } }))
        }
      }),
    )
  }, [])

  const remove = useCallback(async (keys: string[]) => {
    const targets = itemsRef.current.filter((it) => keys.includes(it.key))
    const results = await Promise.allSettled(targets.map((it) => (it.serverId ? deleteImage(it.serverId) : Promise.resolve())))
    // Only drop what the server actually deleted, so the UI never hides a still-stored photo.
    const removed = targets.filter((_, i) => results[i].status === 'fulfilled')
    removed.forEach((it) => it.localPreview && URL.revokeObjectURL(it.localPreview))
    dispatch({ type: 'remove', keys: removed.map((it) => it.key) })
    if (removed.length < targets.length) throw new Error('Some photos could not be deleted. Please try again.')
  }, [])

  return { items, addFiles, remove }
}
