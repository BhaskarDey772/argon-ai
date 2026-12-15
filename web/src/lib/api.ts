export type ServerStatus = 'processing' | 'accepted' | 'rejected'

export interface Reason {
  code: string
  message: string
}

export type PipelineStatus = 'queued' | 'converting' | 'compressing' | 'generating' | 'completed' | 'failed'

export interface Pipeline {
  status: PipelineStatus
  run: number
  error: { stage: string; code: string; message: string } | null
  stages: { stage: string; status: string; inputBytes: number | null; outputBytes: number | null }[]
}

export interface Variant {
  name: string
  url: string
  width: number
  height: number
  bytes: number
}

export interface ImageDto {
  id: string
  originalName: string
  status: ServerStatus
  reasons: Reason[]
  width: number | null
  height: number | null
  faceCount: number | null
  blurScore: number | null
  previewUrl: string | null
  pipeline: Pipeline | null
  variants: Variant[]
  createdAt: string
  updatedAt: string
}

interface ListResponse {
  data: ImageDto[]
  meta: { nextCursor: string | null; counts: Partial<Record<ServerStatus, number>> }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init)
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new Error(body?.error ?? `Request failed (${res.status})`)
  }
  return (res.status === 204 ? undefined : await res.json()) as T
}

export async function uploadImages(files: File[]): Promise<ImageDto[]> {
  const form = new FormData()
  files.forEach((file) => form.append('files', file))
  const { data } = await request<{ data: ImageDto[] }>('/api/images', { method: 'POST', body: form })
  return data
}

export function listImages(params: { ids?: string[]; limit?: number } = {}): Promise<ListResponse> {
  const query = new URLSearchParams()
  if (params.ids?.length) query.set('ids', params.ids.join(','))
  query.set('limit', String(params.limit ?? 100))
  return request<ListResponse>(`/api/images?${query}`)
}

export const deleteImage = (id: string): Promise<void> => request<void>(`/api/images/${id}`, { method: 'DELETE' })

export async function reprocessImage(id: string): Promise<ImageDto> {
  const { data } = await request<{ data: ImageDto }>(`/api/images/${id}/reprocess`, { method: 'POST' })
  return data
}

export interface ImageChanges {
  images: ImageDto[]
  deletedIds: string[]
}

/**
 * Live updates over server-sent events. `onOpen` also runs after every automatic reconnect, which is
 * when the caller should reload the list: changes made while disconnected are not replayed.
 */
export function subscribeToImages(onOpen: () => void, onChanges: (changes: ImageChanges) => void): () => void {
  const source = new EventSource('/api/images/events')
  source.onopen = onOpen
  source.onmessage = (event: MessageEvent<string>) => onChanges(JSON.parse(event.data) as ImageChanges)
  return () => source.close()
}
