import { AnimatePresence } from 'motion/react'
import type { UploadItem } from '@/hooks/useImageUploads'
import { PhotoCard } from './PhotoCard'

interface PhotoGridProps {
  items: UploadItem[]
  onRemove: (key: string) => void
  onReprocess?: (item: UploadItem) => void
}

export function PhotoGrid({ items, onRemove, onReprocess }: PhotoGridProps) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-4">
      <AnimatePresence mode="popLayout">
        {items.map((item) => (
          <PhotoCard key={item.key} item={item} onRemove={onRemove} onReprocess={onReprocess} />
        ))}
      </AnimatePresence>
    </div>
  )
}
