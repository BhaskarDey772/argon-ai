import { useEffect, useRef } from 'react'
import { AnimatePresence, LayoutGroup, motion } from 'motion/react'
import { CircleCheckIcon, CircleAlertIcon, Trash2Icon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Progress, ProgressLabel, ProgressValue } from '@/components/ui/progress'
import { toast } from '@/components/ui/toast'
import { DropZone } from '@/components/DropZone'
import { PhotoGrid } from '@/components/PhotoGrid'
import { Requirements } from '@/components/Requirements'
import { useImageUploads, type UploadItem } from '@/hooks/useImageUploads'

const TARGET_ACCEPTED = 10

const section = {
  initial: { opacity: 0, y: 12 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -8 },
  transition: { duration: 0.25 },
}

/** Toast a summary each time a batch finishes processing. */
function useBatchSummary(pending: number, accepted: number, rejected: number) {
  const prevPending = useRef(pending)
  useEffect(() => {
    if (prevPending.current > 0 && pending === 0) {
      toast.add({
        type: rejected > 0 ? 'warning' : 'success',
        title: 'All photos checked',
        description: `${accepted} accepted · ${rejected} need replacing`,
      })
    }
    prevPending.current = pending
  }, [pending, accepted, rejected])
}

export default function App() {
  const { items, addFiles, remove } = useImageUploads()

  const byStatus = (...statuses: UploadItem['status'][]) => items.filter((it) => statuses.includes(it.status))
  const pending = byStatus('uploading', 'processing')
  const accepted = byStatus('accepted')
  const rejected = byStatus('rejected')
  useBatchSummary(pending.length, accepted.length, rejected.length)

  const handleRemove = (keys: string[]) => {
    remove(keys).catch((err: unknown) =>
      toast.add({ type: 'error', title: 'Delete failed', description: err instanceof Error ? err.message : undefined }),
    )
  }
  const removeOne = (key: string) => handleRemove([key])

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-5 px-5 pt-12 pb-20">
      <header className="flex flex-col gap-1.5">
        <h1 className="font-heading text-3xl font-semibold tracking-tight">Upload your photos</h1>
        <p className="text-muted-foreground">
          Pick a batch of selfies and portraits. Each one is checked automatically — good photos are kept, the rest are flagged
          with a reason.
        </p>
      </header>

      <Card>
        <CardContent className="flex flex-col gap-5">
          <Progress value={Math.min(accepted.length, TARGET_ACCEPTED)} max={TARGET_ACCEPTED}>
            <ProgressLabel>Accepted photos</ProgressLabel>
            <ProgressValue>{() => `${accepted.length} of ${TARGET_ACCEPTED}`}</ProgressValue>
          </Progress>
          <DropZone onFiles={(files) => void addFiles(files)} />
        </CardContent>
      </Card>

      <LayoutGroup>
        <AnimatePresence initial={false}>
          {pending.length > 0 && (
            <motion.div key="pending" {...section}>
              <Card>
                <CardHeader>
                  <CardTitle>In progress</CardTitle>
                  <CardDescription aria-live="polite">
                    Checking {pending.length} photo{pending.length > 1 ? 's' : ''}…
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <PhotoGrid items={pending} onRemove={removeOne} />
                </CardContent>
              </Card>
            </motion.div>
          )}

          {accepted.length > 0 && (
            <motion.div key="accepted" {...section}>
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <CircleCheckIcon className="size-4 text-success" aria-hidden />
                    Accepted photos
                  </CardTitle>
                  <CardAction>
                    <Badge variant="secondary">{accepted.length}</Badge>
                  </CardAction>
                </CardHeader>
                <CardContent>
                  <PhotoGrid items={accepted} onRemove={removeOne} />
                </CardContent>
              </Card>
            </motion.div>
          )}

          {rejected.length > 0 && (
            <motion.div key="rejected" {...section}>
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <CircleAlertIcon className="size-4 text-destructive" aria-hidden />
                    Some photos didn't meet our guidelines
                  </CardTitle>
                  <CardDescription>
                    {accepted.length >= TARGET_ACCEPTED
                      ? `You already have ${accepted.length} good photos — replacing these is optional.`
                      : 'Remove these and upload replacements to reach your goal.'}
                  </CardDescription>
                  <CardAction>
                    <Button variant="destructive" size="sm" onClick={() => handleRemove(rejected.map((it) => it.key))}>
                      <Trash2Icon data-icon="inline-start" />
                      Remove all ({rejected.length})
                    </Button>
                  </CardAction>
                </CardHeader>
                <CardContent>
                  <PhotoGrid items={rejected} onRemove={removeOne} />
                </CardContent>
              </Card>
            </motion.div>
          )}
        </AnimatePresence>
      </LayoutGroup>

      <Requirements />
    </main>
  )
}
