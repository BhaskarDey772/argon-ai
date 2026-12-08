import { ChevronDownIcon, ListChecksIcon } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'

const RULES = [
  ['Format', 'JPG, PNG or HEIC (iPhone photos are converted automatically)'],
  ['Resolution', 'At least 512 × 512 px and 10 KB'],
  ['Sharpness', 'Face in focus — no motion blur'],
  ['One person', 'Only you in the photo — no group shots'],
  ['Distance', 'Face clearly visible, not too far from the camera'],
  ['Variety', 'Each photo different — near-duplicates are rejected'],
] as const

export function Requirements() {
  return (
    <Card>
      <Collapsible>
        <CardHeader>
          <CollapsibleTrigger className="group flex w-full items-center gap-2 text-left">
            <ListChecksIcon className="size-4 text-success" aria-hidden />
            <CardTitle className="flex-1">Photo requirements</CardTitle>
            <ChevronDownIcon className="size-4 text-muted-foreground transition-transform group-data-panel-open:rotate-180" aria-hidden />
          </CollapsibleTrigger>
        </CardHeader>
        <CollapsibleContent>
          <CardContent className="pt-3">
            <ul className="flex flex-col gap-2 text-muted-foreground">
              {RULES.map(([title, text]) => (
                <li key={title}>
                  <span className="font-medium text-foreground">{title}</span> — {text}
                </li>
              ))}
            </ul>
          </CardContent>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  )
}
