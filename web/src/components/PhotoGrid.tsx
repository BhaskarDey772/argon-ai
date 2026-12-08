import { AnimatePresence } from 'motion/react'
import type { UploadItem } from '@/hooks/useImageUploads'
import { PhotoCard } from './PhotoCard'

interface PhotoGridProps {
  items: UploadItem[]
  onRemove: (key: string) => void
}

export function PhotoGrid({ items, onRemove }: PhotoGridProps) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-4">
      <AnimatePresence mode="popLayout">
        {items.map((item) => (
          <PhotoCard key={item.key} item={item} onRemove={onRemove} />
        ))}
      </AnimatePresence>
    </div>
  )
}
