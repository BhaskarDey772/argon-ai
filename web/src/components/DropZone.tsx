import { useRef, useState, type DragEvent } from 'react'
import { motion } from 'motion/react'
import { ImageUpIcon } from 'lucide-react'
import { ACCEPT } from '@/lib/validateFile'
import { cn } from '@/lib/utils'

interface DropZoneProps {
  onFiles: (files: File[]) => void
}

export function DropZone({ onFiles }: DropZoneProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [isDragging, setIsDragging] = useState(false)
  const openPicker = () => inputRef.current?.click()

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setIsDragging(false)
    if (e.dataTransfer.files.length) onFiles(Array.from(e.dataTransfer.files))
  }

  return (
    <motion.div
      role="button"
      tabIndex={0}
      aria-label="Upload photos"
      onClick={openPicker}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && openPicker()}
      onDragOver={(e) => {
        e.preventDefault()
        setIsDragging(true)
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={handleDrop}
      animate={{ scale: isDragging ? 1.015 : 1 }}
      whileTap={{ scale: 0.99 }}
      transition={{ type: 'spring', stiffness: 400, damping: 30 }}
      className={cn(
        'flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed px-4 py-10 text-center text-muted-foreground transition-colors outline-none',
        'hover:border-primary/40 hover:bg-muted/50 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50',
        isDragging && 'border-primary bg-muted',
      )}
    >
      <ImageUpIcon className="size-9" strokeWidth={1.5} aria-hidden />
      <p className="font-medium text-foreground">Click to upload or drag and drop</p>
      <p className="text-xs">Select one or many photos · JPG, PNG or HEIC · up to 20 MB each</p>
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT}
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files?.length) onFiles(Array.from(e.target.files))
          e.target.value = '' // allow re-selecting the same files
        }}
      />
    </motion.div>
  )
}
