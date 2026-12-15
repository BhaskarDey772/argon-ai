import { motion } from 'motion/react'
import { Trash2Icon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { PipelineInfo } from '@/components/PipelineInfo'
import type { UploadItem } from '@/hooks/useImageUploads'
import { cn } from '@/lib/utils'

interface PhotoCardProps {
  item: UploadItem
  onRemove: (key: string) => void
  onReprocess?: (item: UploadItem) => void
}

const BUSY_LABEL: Partial<Record<UploadItem['status'], string>> = {
  uploading: 'Uploading…',
  processing: 'Checking…',
}

export function PhotoCard({ item, onRemove, onReprocess }: PhotoCardProps) {
  const src = item.previewUrl ?? item.localPreview
  const busyLabel = BUSY_LABEL[item.status]

  return (
    // layoutId lets the card glide from "In progress" into its Accepted/Rejected grid.
    <motion.figure
      layout
      layoutId={item.key}
      initial={{ opacity: 0, scale: 0.92 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.9 }}
      transition={{ type: 'spring', stiffness: 350, damping: 30 }}
      className="m-0 flex flex-col gap-2"
    >
      <div className="relative aspect-4/5 overflow-hidden rounded-lg bg-muted ring-1 ring-foreground/10">
        {src ? (
          <img src={src} alt={item.name} loading="lazy" className={cn('size-full object-cover', item.status === 'rejected' && 'saturate-75')} />
        ) : (
          <div className="flex size-full items-center justify-center text-xs font-semibold text-muted-foreground">
            {item.name.split('.').pop()?.toUpperCase()}
          </div>
        )}
        {busyLabel ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-background/70 text-xs font-medium backdrop-blur-[2px]">
            <Spinner />
            {busyLabel}
          </div>
        ) : (
          <Button
            variant="secondary"
            size="icon-xs"
            className="absolute top-1.5 right-1.5 rounded-full shadow-sm"
            aria-label={`Remove ${item.name}`}
            onClick={() => onRemove(item.key)}
          >
            <Trash2Icon />
          </Button>
        )}
      </div>
      <figcaption className="flex flex-col items-center gap-1 text-center text-xs">
        {item.status === 'rejected' ? (
          item.reasons.map((r) => (
            <Badge key={r} variant="destructive" className="h-auto max-w-full whitespace-normal">
              {r}
            </Badge>
          ))
        ) : (
          <span className="max-w-full truncate text-muted-foreground" title={item.name}>
            {item.name}
          </span>
        )}
        {item.pipeline && item.status === 'accepted' && (
          <PipelineInfo pipeline={item.pipeline} variants={item.variants} name={item.name} onReprocess={() => onReprocess?.(item)} />
        )}
      </figcaption>
    </motion.figure>
  )
}
