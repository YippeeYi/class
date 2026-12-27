import { type ReactNode, useState } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { clearMarkupCaches } from '@/lib/markup'

export type Catalog = {
  project: string | null
  people: { id: string; name: string; legacy?: string; labels: string[] }[]
  records: {
    id: string
    title: string | null
    content: string
    date: string | null
    written: string | null
    source: string | null
    hidden: boolean
    chapter: string
    order: number
    participants: string[]
  }[]
  drafts: { name: string; time: string }[]
}
export type Work = {
  catalog: Catalog
  refresh: () => Promise<void>
  run: (task: () => Promise<void>, message?: string) => void
  confirm: (title: string, detail: string, task: () => void) => void
}
let token = ''
export function disconnect() {
  token = ''
  clearMarkupCaches()
}
export async function api<T>(action: string, input: unknown = {}): Promise<T> {
  const res = await fetch('/api', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Archive-Console': '1',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ action, input }),
  })
  const data = await res.json()
  if (!res.ok) {
    if (res.status === 403) window.dispatchEvent(new Event('disconnect'))
    throw Error(data.error)
  }
  if (action === 'pair') token = data.token
  return data
}
export function Select({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: string
  options: Record<string, string>
  onChange: (s: string) => void
}) {
  return (
    <Label className="grid min-w-0 gap-1 text-meta">
      {label}
      <NativeSelect
        aria-label={label}
        className="w-full min-w-0 [&_select]:h-10"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {Object.entries(options).map(([id, text]) => (
          <NativeSelectOption key={id} value={id}>
            {text}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </Label>
  )
}
export function personOptions({ catalog }: { catalog: Catalog }) {
  return catalog.people.map((p) => ({ value: p.id, label: [p.name, ...p.labels].join(' · ') }))
}
export function Rows<T>({ rows, render }: { rows: T[]; render: (item: T) => ReactNode }) {
  const [size, setSize] = useState(30)
  return (
    <div className="grid max-h-72 min-w-0 gap-1 overflow-y-auto p-1 lg:max-h-[58vh]">
      {!rows.length && <p className="py-4 text-muted-foreground">没有匹配的条目</p>}
      {rows.slice(0, size).map(render)}
      {size < rows.length && (
        <Button variant="outline" onClick={() => setSize(size + 30)}>
          显示更多
        </Button>
      )}
    </div>
  )
}
export function Confirm({
  title,
  detail,
  accept,
  cancel,
}: {
  title: string
  detail: string
  accept: () => void
  cancel: () => void
}) {
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) cancel()
      }}
    >
      <AlertDialogContent className="app-overlay wrap-anywhere">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription className="whitespace-pre-wrap">{detail}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction onClick={accept}>确认{title}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
