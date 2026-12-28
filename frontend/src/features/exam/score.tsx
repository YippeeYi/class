import { Copy, Download, FileImage, Share2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { SectionHeading } from '@/components/archive/page-heading'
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
  const [status, setStatus] = useState('')
  const url = inviteUrl(id)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setStatus('链接已复制')
    } catch {
      setStatus('请选择链接并手动复制')
    }
  }
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Input
          aria-label="好友挑战链接"
          readOnly
          className="min-w-0 flex-1"
          value={url}
          onFocus={(event) => event.currentTarget.select()}
        />
        <Button variant="outline" onClick={copy}>
          <Copy />
          复制链接
        </Button>
      </div>
      <p className="text-meta text-muted-foreground" role="status">
        {status || '好友需有档案访问权限才能参加。'}
      </p>
    </div>
  )
}

function sections(questions: Question[], result: Result) {
  const rows = [
    '普通答题',
    '连线',
    questions.some((q) => q.type === 'pair') ? '人物配对' : '猜人',
  ].map((name) => ({ name, total: 0, score: 0 }))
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
  nickname: string | null
  rows: ReturnType<typeof sections>
}

// Only this allowlist of printed values reaches the canvas.
async function printSlip(slip: Slip) {
  const canvas = document.createElement('canvas')
  canvas.width = 1600
  canvas.height = 2080
  const c = canvas.getContext('2d')
  if (!c) throw Error()
  c.scale(2, 2)
  const ink = '#161310',
    red = '#ad2a13',
    blue = '#1727be'
  const text = (
    value: string,
    x: number,
    y: number,
    size: number,
    color = ink,
    align: CanvasTextAlign = 'left',
    weight = 500,
  ) => {
    c.fillStyle = color
    c.font = `${weight} ${size}px "Songti SC","Noto Serif CJK SC",serif`
    c.textAlign = align
    c.fillText(value, x, y, 632)
  }
  const line = (x: number, y: number, x2: number, y2: number, color = ink, width = 1) => {
    c.beginPath()
    c.strokeStyle = color
    c.lineWidth = width
    c.moveTo(x, y)
    c.lineTo(x2, y2)
    c.stroke()
  }
  c.fillStyle = '#fff5df'
  c.fillRect(0, 0, 800, 1040)
  c.setLineDash([6, 7])
  line(42, 40, 42, 1000, '#917e68')
  c.setLineDash([])
  text('编日史', 82, 84, 30, blue, 'left', 800)
  text('考  试  成  绩  单', 734, 84, 19, ink, 'right')
  line(82, 108, 734, 108, ink, 3)
  line(82, 115, 734, 115)
  text(slip.heading, 408, 195, 44, ink, 'center', 700)
  text(slip.reference, 408, 242, 22, ink, 'center')
  if (slip.nickname) text(`署名　${slip.nickname}`, 408, 292, 22, ink, 'center')
  c.save()
  c.translate(410, 435)
  c.rotate(-0.075)
  text(String(slip.score), 0, 40, 156, red, 'center', 700)
  c.beginPath()
  c.ellipse(0, -10, 165, 103, 0, 0, 2 * Math.PI)
  c.strokeStyle = red
  c.lineWidth = 3
  c.stroke()
  c.restore()
  text('题　型', 116, 616, 21)
  text('满　分', 470, 616, 21, ink, 'center')
  text('得　分', 649, 616, 21, ink, 'center')
  line(82, 577, 734, 577, ink, 2)
  line(82, 637, 734, 637)
  slip.rows.forEach(({ name, score, total }, i) => {
    const y = 690 + i * 80
    text(`${['一', '二', '三'][i]}　${name}`, 116, y, 25)
    text(String(total), 470, y, 25, ink, 'center')
    text(String(score), 649, y, 39, red, 'center', 700)
    line(82, y + 27, 734, y + 27, '#917e68')
  })
  line(385, 577, 385, 877)
  line(558, 577, 558, 877)
  text('编 日 史　·　班 级 纪 事', 82, 966, 18, blue)
  text('满分 100 分', 734, 966, 18, ink, 'right')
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
      <Button
        variant="outline"
        className="min-h-10"
        onClick={show}
        disabled={busy}
        aria-busy={busy}
      >
        {busy ? <Spinner /> : <FileImage />}
        生成成绩单
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="app-overlay max-h-[92dvh] overflow-auto">
          <DialogHeader>
            <DialogTitle>考试成绩单</DialogTitle>
            <DialogDescription>
              {challenge ? '系统分享将附上同卷挑战链接。' : '图片仅含考试日期、成绩及自选昵称。'}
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
  return {
    heading: result.practice ? '往期练习' : paper.date ? '每日试卷' : '好友挑战',
    reference: paper.date || paper.id,
    score: result.score,
    nickname: result.nickname,
    rows,
  }
}

export function Score({ paper, result }: { paper: Paper; result: Result }) {
  const slip = scoreSlip(paper, result)
  return (
    <section className="grid min-w-0 gap-3">
      <SectionHeading>
        {slip.heading} · {slip.reference.slice(0, paper.date ? 10 : 8)}
      </SectionHeading>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <strong className="text-4xl text-(--seal) tabular-nums">{result.score} 分</strong>
        <ShareSlip paper={paper} />
      </div>
      <dl className="grid grid-cols-3 divide-x text-center">
        {slip.rows.map((r) => (
          <div key={r.name}>
            <dt className="text-meta text-muted-foreground">{r.name}</dt>
            <dd className="font-semibold tabular-nums">
              {r.score} / {r.total}
            </dd>
          </div>
        ))}
      </dl>
      {result.hostScore !== null && <p>发起者得分　{result.hostScore} 分</p>}
      {!paper.date && <Invitation id={paper.id} />}
    </section>
  )
}
