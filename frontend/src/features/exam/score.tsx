import { Copy, Download, FileImage, Share2 } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { wordmarkPaths } from '@/components/archive/chronicle-logo'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { useAuth } from '@/features/auth/auth-context'
import { examRequest, type Paper, type Question, type Result } from './model'

function inviteUrl(id: string) {
  const url = new URL(`${import.meta.env.BASE_URL}games/exam/`, location.origin)
  url.searchParams.set('paper', id)
  return url.href
}

export function Invitation({ id }: { id: string }) {
  const [copied, setCopied] = useState(false)
  const [manual, setManual] = useState(false)
  const url = inviteUrl(id)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
    } catch {
      setCopied(false)
      setManual(true)
    }
  }
  return (
    <>
      <Button
        data-stable-press=""
        variant="ghost"
        className="min-h-10"
        aria-label={copied ? '链接已复制' : '分享同卷'}
        onClick={copy}
      >
        <Copy />
        <span className="w-[4.25em]" role="status">
          {copied ? '已复制' : '分享同卷'}
        </span>
      </Button>
      {manual && (
        <Dialog open onOpenChange={setManual}>
          <DialogContent data-stable-press="" className="app-overlay">
            <DialogTitle>分享同卷</DialogTitle>
            <DialogDescription>未能自动复制，请手动复制链接。</DialogDescription>
            <Input
              aria-label="好友挑战链接"
              readOnly
              value={url}
              onFocus={(e) => e.currentTarget.select()}
            />
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}

function sections(questions: Question[], result: Result) {
  const rows = ['答题', '连线', questions.some((q) => q.type === 'pair') ? '人物配对' : '猜人'].map(
    (name) => ({ name, total: 0, score: 0 }),
  )
  questions.forEach((q, i) => {
    const row = rows[q.type === 'links' ? 1 : q.type === 'guess' || q.type === 'pair' ? 2 : 0]
    if (row) {
      row.total += q.points
      row.score += result.marks[i] ?? 0
    }
  })
  return rows
}

type Slip = {
  heading: string
  reference: string
  score: number
  total: number
  nickname: string | null
  rows: ReturnType<typeof sections>
  comparison: string
}

// Only this allowlist of printed values reaches the canvas.

function draw(canvas: HTMLCanvasElement, slip: Slip) {
  canvas.width = 1600
  canvas.height = 2000
  const c = canvas.getContext('2d')
  if (!c) throw Error()
  c.scale(2, 2)
  const theme = getComputedStyle(document.documentElement)
  const ink = theme.getPropertyValue('--foreground'),
    paper = theme.getPropertyValue('--background'),
    red = theme.getPropertyValue('--poster-red'),
    blue = theme.getPropertyValue('--primary')
  const family = theme.getPropertyValue('--font-sans')
  const block = (color: string, x: number, y: number, w: number, h: number) => {
    c.fillStyle = color
    c.fillRect(x, y, w, h)
  }
  const text = (
    value: string,
    x: number,
    y: number,
    size: number,
    color = ink,
    width = 700,
    align: CanvasTextAlign = 'left',
  ) => {
    c.fillStyle = color
    const font = (n: number) => `900 ${n}px ${family}`
    c.font = font(size)
    const measured = c.measureText(value).width
    if (measured > width) c.font = font(Math.floor((size * width) / measured))
    c.textAlign = align
    c.fillText(value, x, y)
  }
  block(paper, 0, 0, 800, 1000)
  block(ink, 42, 42, 716, 8)
  c.save()
  c.transform(1, 0, -0.23, 1, 0, 0)
  block(blue, 91, 75, 230, 84)

  block(ink, 334, 75, 19, 84)
  block(red, 365, 75, 19, 84)
  c.restore()
  c.save()
  c.translate(85, 87)
  c.scale(0.59, 0.59)
  c.fillStyle = paper
  wordmarkPaths.forEach((d, i) => {
    c.fill(new Path2D(d), i ? 'evenodd' : 'nonzero')
  })
  c.restore()
  text(slip.heading, 758, 110, 39, ink, 364, 'right')
  text(slip.reference, 758, 155, 30, blue, 364, 'right')
  block(ink, 42, 182, 716, 3)
  c.save()
  c.translate(42, 245)
  c.rotate(-0.075)
  text(String(slip.score), 274, 317, 368, red, 556, 'center')
  text(`/${slip.total}`, 714, 315, 68, ink, 150, 'right')
  block(ink, -10, 344, 740, 12)
  c.restore()
  if (slip.nickname) text(slip.nickname, 42, 661, 29, ink, 425)
  else {
    block(ink, 42, 634, slip.comparison ? 226 : 556, 24)
    block(red, slip.comparison ? 268 : 598, 634, 160, 24)
  }
  if (slip.comparison) text(slip.comparison, 756, 661, 29, blue, 266, 'right')
  block(blue, 0, 704, 800, 254)
  slip.rows.forEach(({ name, score, total }, i) => {
    const x = 44 + i * 248
    if (i) block(paper, x - 22, 738, 2, 177)
    text(name, x, 786, 35, paper, 207)
    text(String(score), x, 896, 98, paper, 124)
    text(`/${total}`, x + 124, 893, 39, paper, 85)
  })
  block(red, 0, 958, 248, 42)
  block(ink, 248, 958, 552, 42)
}

async function printSlip(slip: Slip) {
  await document.fonts.ready
  const canvas = document.createElement('canvas')
  draw(canvas, slip)
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject()), 'image/png'),
  )
  return new File([blob], `编日史-${slip.reference}.png`, { type: 'image/png' })
}

export function ShareSlip({ paper }: { paper: Pick<Paper, 'id' | 'date'> }) {
  const { token, clearAccess } = useAuth()
  const challenge = paper.date ? undefined : paper.id
  const [busy, setBusy] = useState(false)
  const [file, setFile] = useState<File>()
  const [src, setSrc] = useState('')
  const [message, setMessage] = useState('')
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!file) return
    const url = URL.createObjectURL(file)
    setSrc(url)
    return () => URL.revokeObjectURL(url)
  }, [file])
  const show = async () => {
    setBusy(true)
    setOpen(true)
    setFile(undefined)
    setSrc('')
    setMessage('')
    try {
      const current = await examRequest(token, clearAccess, 'read', paper.id)
      if (!current.result) throw Error()
      setFile(await printSlip(scoreSlip(current, current.result)))
    } catch {
      setMessage('无法生成成绩单，请稍后重试。')
    } finally {
      setBusy(false)
    }
  }
  const data: ShareData = {
    files: file ? [file] : [],
    ...(challenge ? { url: inviteUrl(challenge) } : {}),
  }
  return (
    <>
      <Button variant="ghost" className="min-h-10" onClick={show} disabled={busy} aria-busy={busy}>
        {busy ? <Spinner /> : <FileImage />}
        生成成绩单
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent data-stable-press="" className="app-overlay max-h-[92dvh] overflow-auto">
          <DialogHeader>
            <DialogTitle>考试成绩单</DialogTitle>
            <DialogDescription>
              {challenge
                ? '系统分享将附上同卷挑战链接。'
                : '图片包含考试日期、成绩及已公开的个人排名和昵称。'}
            </DialogDescription>
          </DialogHeader>
          {busy && <Spinner aria-label="正在生成成绩单" />}
          {src && file && (
            <>
              <img
                className="mx-auto max-h-[55dvh] max-w-full object-contain"
                src={src}
                alt="成绩单预览"
              />
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  variant="outline"
                  nativeButton={false}
                  render={<a href={src} download={file.name} />}
                >
                  <Download />
                  下载 PNG
                </Button>
                {navigator.canShare?.(data) && (
                  <Button
                    onClick={async () => {
                      try {
                        await navigator.share(data)
                      } catch (e) {
                        if ((e as Error).name !== 'AbortError')
                          setMessage('分享未成功，可下载图片后分享。')
                      }
                    }}
                  >
                    <Share2 />
                    系统分享
                  </Button>
                )}
              </div>
            </>
          )}
          {message && <p role="alert">{message}</p>}
        </DialogContent>
      </Dialog>
    </>
  )
}

function scoreSlip(paper: Paper, result: Result) {
  const rows = sections(paper.questions ?? [], result)
  const mine = paper.board?.find((entry) => entry.mine)
  return {
    comparison: mine
      ? `当日第 ${mine.rank} 名`
      : result.hostScore != null
        ? `发起者得分 ${result.hostScore} 分`
        : paper.date
          ? '未参加排名'
          : '',
    heading: result.practice ? '往期练习' : paper.date ? '每日试卷' : '好友挑战',
    reference: paper.date || paper.id.slice(0, 8),
    score: result.score,
    total: rows.reduce((sum, row) => sum + row.total, 0),
    nickname: result.nickname,
    rows,
  }
}

export function Score({
  paper,
  result,
  children,
}: {
  paper: Paper
  result: Result
  children: ReactNode
}) {
  const slip = scoreSlip(paper, result)
  return (
    <section aria-label="成绩概览" className="@container grid gap-6 py-3 tabular-nums">
      <div className="flex flex-wrap items-center gap-3 border-b-2 border-foreground pb-4">
        <h2 className="bg-primary px-4 py-1 text-section-title font-black text-primary-foreground">
          {slip.heading}
        </h2>
        <strong className="text-data">{slip.reference}</strong>
      </div>
      <div className="grid items-center gap-5 @min-[36rem]:grid-cols-[3fr_2fr]">
        <div>
          <div className="font-black tracking-tighter italic">
            <span className="text-[clamp(5rem,23cqi,12rem)] leading-none text-(--poster-red)">
              {slip.score}
            </span>
            <span className="text-section-title"> / {slip.total}</span>
          </div>
          {(slip.nickname || slip.comparison) && (
            <p className="mt-3 flex flex-wrap gap-3 font-semibold wrap-anywhere">
              {slip.nickname}
              <span className="text-primary">{slip.comparison}</span>
            </p>
          )}
        </div>
        <dl className="divide-y border-y">
          {slip.rows.map((r) => (
            <div key={r.name} className="flex items-center justify-between gap-4 py-3">
              <dt className="font-semibold">{r.name}</dt>
              <dd>
                <strong className="text-section-title text-primary">{r.score}</strong> / {r.total}
              </dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t-2 border-foreground pt-4">
        {children}
        <ShareSlip paper={paper} />
        {!paper.date && <Invitation id={paper.id} />}
      </div>
    </section>
  )
}
