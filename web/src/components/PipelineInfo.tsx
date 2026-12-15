import { RotateCwIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import type { Pipeline, PipelineStatus, Variant } from '@/lib/api'
import { cn } from '@/lib/utils'

interface PipelineInfoProps {
  pipeline: Pipeline
  variants: Variant[]
  name: string
  onReprocess: () => void
}

const STEPS = ['convert', 'compress', 'variants']

const LABEL: Record<PipelineStatus, string> = {
  queued: 'Waiting…',
  converting: 'Converting…',
  compressing: 'Compressing…',
  generating: 'Creating sizes…',
  completed: 'Ready',
  failed: 'Failed',
}

const formatBytes = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`)

/** Progress through the three services, then either the generated sizes or the reason it failed. */
export function PipelineInfo({ pipeline, variants, name, onReprocess }: PipelineInfoProps) {
  const { status, stages, error } = pipeline
  const stateOf = (step: string) => stages.find((s) => s.stage === step)?.status

  if (status === 'failed') {
    return (
      <div className="flex w-full flex-col items-center gap-1.5" role="status">
        <Badge variant="destructive" className="h-auto max-w-full whitespace-normal">
          {error?.message ?? 'Processing failed'}
        </Badge>
        <Button variant="outline" size="xs" onClick={onReprocess} aria-label={`Reprocess ${name}`}>
          <RotateCwIcon data-icon="inline-start" />
          Reprocess
        </Button>
      </div>
    )
  }

  if (status !== 'completed') {
    return (
      <div className="flex w-full flex-col items-center gap-1" role="status">
        <div className="flex w-full gap-1" aria-hidden>
          {STEPS.map((step) => (
            <span
              key={step}
              className={cn(
                'h-1 flex-1 rounded-full bg-muted transition-colors',
                stateOf(step) === 'running' && 'animate-pulse bg-foreground/40',
                stateOf(step) === 'done' && 'bg-success',
              )}
            />
          ))}
        </div>
        <span className="text-muted-foreground">{LABEL[status]}</span>
      </div>
    )
  }

  return (
    <ul className="flex w-full flex-col gap-0.5">
      {variants.map((v) => (
        <li key={v.name} className="flex justify-between gap-2 tabular-nums">
          <a href={v.url} target="_blank" rel="noreferrer" className="capitalize underline underline-offset-2" aria-label={`Open ${v.name} size of ${name}`}>
            {v.name}
          </a>
          <span className="text-muted-foreground" title={`${v.width}×${v.height} px`}>
            {formatBytes(v.bytes)}
          </span>
        </li>
      ))}
    </ul>
  )
}
