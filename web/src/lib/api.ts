export type ServerStatus = 'processing' | 'accepted' | 'rejected'

export interface Reason {
  code: string
  message: string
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
  createdAt: string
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
