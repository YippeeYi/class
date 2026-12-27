import { Archive, LogOut, MessagesSquare, ShieldCheck } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Spinner } from '@/components/ui/spinner'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ContentPreferenceProvider } from '@/features/preferences/content-preferences'
import { Publish } from './publish'
import { Records } from './records'
import { Reviews } from './reviews'
import { api, type Catalog, Confirm, disconnect, type Work } from './shared'
import './console.css'

function Console() {
  const [catalog, setCatalog] = useState<Catalog>()
  const [dialog, setDialog] = useState<{ title: string; detail: string; accept: () => void }>()
  const [pairing, setPairing] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const [tab, setTab] = useState('records')
  const [visited, setVisited] = useState(false)
  const clear = useCallback(() => {
    disconnect()
    setDialog(undefined)
    setCatalog(undefined)
    setTab('records')
    setVisited(false)
    setPairing('')
    setMessage('')
  }, [])
  useEffect(() => {
    window.addEventListener('disconnect', clear)
    window.addEventListener('pagehide', clear)
    return () => {
      window.removeEventListener('disconnect', clear)
      window.removeEventListener('pagehide', clear)
    }
  }, [clear])
  const run: Work['run'] = useCallback(async (task, success = '') => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await task()
      setMessage(success)
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败，请刷新核对。')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }, [])
  const refresh = async () => setCatalog(await api<Catalog>('catalog'))
  const connect = () =>
    run(async () => {
      const code = crypto.randomUUID().slice(0, 8)
      setPairing(code)
      await api('pair', code)
      await refresh()
      setPairing('')
    })
  const confirm: Work['confirm'] = (title, detail, accept) => setDialog({ title, detail, accept })
  const work = catalog && { catalog, run, refresh, confirm }
  return (
    <main className="mx-auto max-w-7xl p-3 text-sm wrap-anywhere sm:p-6">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b-2 border-foreground pb-3">
        <h1 className="text-section-title font-semibold">
          <span className="mr-3 bg-(--seal) px-2 py-1 font-book text-background">编日史</span>
          本机维护
        </h1>
        {catalog && (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() =>
              confirm('断开连接', '未暂存的编辑将丢失。', () =>
                run(async () => {
                  await api('logout')
                  clear()
                }),
              )
            }
          >
            <LogOut />
            断开连接
          </Button>
        )}
      </header>
      {(busy || message || error) && (
        <div
          role="status"
          className={`sticky top-0 z-20 mb-3 flex items-center gap-2 rounded-md bg-card p-3 font-medium ${error ? 'text-destructive' : 'text-primary'}`}
        >
          {busy ? (
            <>
              <Spinner />
              正在处理…
            </>
          ) : (
            error || message
          )}
        </div>
      )}
      {!work ? (
        <Card className="mx-auto mt-16 max-w-md p-6">
          <h2 className="text-section-title font-semibold">连接本机档案</h2>
          <p>连接后可查看隐藏原文及审核资料。请在私人设备上操作。</p>
          {busy && pairing ? (
            <p>
              在启动终端输入配对码{' '}
              <strong className="font-mono text-section-title text-primary">{pairing}</strong>
            </p>
          ) : (
            <Button disabled={busy} onClick={connect}>
              请求配对
            </Button>
          )}
        </Card>
      ) : (
        <fieldset disabled={busy} inert={busy} className="min-w-0">
          <Tabs
            value={tab}
            onValueChange={(value) => {
              setTab(String(value))
              setMessage('')
              setError('')
              if (value === 'notes') setVisited(true)
            }}
          >
            <TabsList variant="line" className="mb-3 w-full justify-start gap-1 sm:w-fit sm:gap-4">
              <TabsTrigger value="records">
                <Archive className="hidden sm:block" />
                档案录入
              </TabsTrigger>
              <TabsTrigger value="notes">
                <MessagesSquare className="hidden sm:block" />
                集注审核
              </TabsTrigger>
              <TabsTrigger value="publish">
                <ShieldCheck className="hidden sm:block" />
                审计发布
              </TabsTrigger>
            </TabsList>
            <TabsContent value="records" keepMounted>
              <Records {...work} />
            </TabsContent>
            <TabsContent value="notes" keepMounted>
              {visited && <Reviews {...work} />}
            </TabsContent>
            <TabsContent value="publish">
              <Publish {...work} />
            </TabsContent>
          </Tabs>
        </fieldset>
      )}
      {dialog && (
        <Confirm
          {...dialog}
          cancel={() => setDialog(undefined)}
          accept={() => {
            setDialog(undefined)
            dialog.accept()
          }}
        />
      )}
    </main>
  )
}
const root = document.getElementById('root')
if (!root) throw Error('Missing console root')
createRoot(root).render(
  <MemoryRouter>
    <ContentPreferenceProvider>
      <Console />
    </ContentPreferenceProvider>
  </MemoryRouter>,
)
