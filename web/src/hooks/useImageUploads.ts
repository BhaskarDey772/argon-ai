import { useCallback, useEffect, useReducer, useRef } from 'react'
import {
  deleteImage,
  listImages,
  reprocessImage,
  subscribeToImages,
  uploadImages,
  type ImageDto,
  type Pipeline,
  type Variant,
} from '@/lib/api'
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
  pipeline: Pipeline | null // null until the photo is accepted
  variants: Variant[]
  updatedAt: string // server timestamp, '' before the upload finishes
}

type Action =
  | { type: 'add'; items: UploadItem[] }
  | { type: 'patch'; key: string; patch: Partial<UploadItem> }
  | { type: 'sync'; images: ImageDto[] }
  | { type: 'remove'; keys: string[] }

const REFRESH_MS = 10 * 60_000 // signed URLs last 15 minutes
const BATCH_SIZE = 10 // matches the API's per-request file limit

/** Every response signs URLs again; keep the old one for the same file so the <img> doesn't reload. */
const keepUrl = (current: string | null, next: string | null) =>
  current && next && current.split('?')[0] === next.split('?')[0] ? current : (next ?? current)

const fromDto = (dto: ImageDto, base?: UploadItem): UploadItem => ({
  key: base?.key ?? dto.id,
  serverId: dto.id,
  name: dto.originalName,
  status: dto.status,
  reasons: dto.reasons.map((r) => r.message),
  localPreview: base?.localPreview ?? null,
  previewUrl: keepUrl(base?.previewUrl ?? null, dto.previewUrl),
  pipeline: dto.pipeline,
  variants: dto.variants,
  updatedAt: dto.updatedAt,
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
        return dto && dto.updatedAt >= it.updatedAt ? fromDto(dto, it) : it // responses can arrive out of order
      })
      // Events can beat the upload response. While uploading we can't tell our own new photos from
      // another tab's, so skip unknown ones; the reload after each upload picks them up.
      if (items.some((it) => it.status === 'uploading')) return updated
      const fresh = action.images.filter((img) => !known.has(img.id)).map((img) => fromDto(img))
      return [...fresh, ...updated]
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

  const sync = useCallback((images: ImageDto[]) => dispatch({ type: 'sync', images }), [])
  const reload = useCallback(
    () =>
      listImages()
        .then(({ data }) => sync(data))
        .catch(() => undefined), // the stream reconnects by itself and reloads again
    [sync],
  )

  // Opening the stream restores previous uploads; after that the server pushes every status change.
  useEffect(() => {
    const unsubscribe = subscribeToImages(
      () => void reload(),
      ({ images, deletedIds }) => {
        sync(images)
        const gone = itemsRef.current.filter((it) => it.serverId && deletedIds.includes(it.serverId))
        if (gone.length > 0) dispatch({ type: 'remove', keys: gone.map((it) => it.key) })
      },
    )
    const timer = setInterval(() => void reload(), REFRESH_MS)
    return () => {
      unsubscribe()
      clearInterval(timer)
    }
  }, [reload, sync])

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
        pipeline: null,
        variants: [],
        updatedAt: '',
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
    await reload() // catch up on events that arrived before the upload response
  }, [reload])

  const reprocess = useCallback(
    async (item: UploadItem) => {
      if (item.serverId) sync([await reprocessImage(item.serverId)])
    },
    [sync],
  )

  const remove = useCallback(async (keys: string[]) => {
    const targets = itemsRef.current.filter((it) => keys.includes(it.key))
    const results = await Promise.allSettled(targets.map((it) => (it.serverId ? deleteImage(it.serverId) : Promise.resolve())))
    // Only drop what the server actually deleted, so the UI never hides a still-stored photo.
    const removed = targets.filter((_, i) => results[i].status === 'fulfilled')
    removed.forEach((it) => it.localPreview && URL.revokeObjectURL(it.localPreview))
    dispatch({ type: 'remove', keys: removed.map((it) => it.key) })
    if (removed.length < targets.length) throw new Error('Some photos could not be deleted. Please try again.')
  }, [])

  return { items, addFiles, remove, reprocess }
}
