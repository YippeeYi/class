import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { api, type Work } from './shared'

type Report = {
  ok: boolean
  summary: Record<string, number>
  warnings: { code: string; message: string }[]
  errors: { code: string; message: string }[]
}
type Plan = {
  audit: Report
  fingerprint: string
  deletions: boolean
  conflicts: boolean
  changes: {
    database: Record<string, { added: string[]; updated: string[]; removed: string[] }>
    fields: Record<string, { key: string; change: string; field: string; conflict: boolean }[]>
    storage: { added: string[]; removed: string[]; existingUploadCount: number }
  }
}
type Bank = {
  version?: string
  revision?: string
  current?: string
  generated?: string
  diameter?: number
  certified?: number
  counts?: Record<string, number>
  distances?: Record<string, number>
  pending: boolean
}
const sections: Record<string, string> = {
  choice: '选择',
  judge: '判断',
  fill: '填空',
  links: '连线',
  pair: '配对',
}
type Snapshot = { name: string; staged: boolean; applied: boolean }

export function Publish({ catalog, confirm, run }: Work) {
  const [audit, setAudit] = useState<Report>()
  const [plan, setPlan] = useState<Plan>()
  const [snapshots, setSnapshots] = useState<Snapshot[]>()
  const [deletions, setDeletions] = useState(false)
  const [conflicts, setConflicts] = useState(false)
  const [bank, setBank] = useState<Bank>()
  const status = async () => setBank(await api<Bank>('examStatus'))
  const target = catalog.project
  const reset = () => {
    setPlan(undefined)
    setDeletions(false)
    setConflicts(false)
    setAudit(undefined)
    setBank(undefined)
  }
  const list = async () => setSnapshots(await api<Snapshot[]>('snapshots'))
  const recover = (snapshot: string, op: 'resume' | 'rollback') => {
    confirm(
      op === 'resume' ? '续发' : '回退',
      `${target}\n${snapshot}\n请先核实快照内的差异。操作将修改目标档案，集注不受影响。`,
      () =>
        run(async () => {
          reset()
          await api(op, { snapshot, confirm: op })
          await list()
        }, '操作成功，请复验档案及权限。'),
    )
  }
  return (
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <Card className="min-w-0 gap-4 p-4 sm:p-6">
        <h2 className="text-section-title font-semibold">全量档案 · 差异发布</h2>
        <p>
          目标 · {target || '未配置'}。仅比较本地已保存的档案源。草稿、集注和网站前端均不进入发布。
        </p>
        <section className="grid min-w-0 gap-2 border-y py-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <strong>考试题库</strong>
            <Button variant="outline" onClick={() => run(status)}>
              刷新题库状态
            </Button>
            {bank?.pending && (
              <Button
                onClick={() =>
                  confirm('重试更新题库', `${target} · 只影响未来组卷。`, () =>
                    run(async () => {
                      setBank(await api<Bank>('examRetry', { confirm: 'examRetry' }))
                    }),
                  )
                }
              >
                重试更新
              </Button>
            )}
          </div>
          {bank && (
            <div className="grid gap-1 wrap-anywhere tabular-nums">
              <strong>{bank.pending ? '待更新 · 新组卷已暂停' : '更新成功'}</strong>
              {bank.version && <span>题库 · {bank.version}</span>}
              {bank.generated && (
                <span>生成 · {new Date(bank.generated).toLocaleString('zh-CN')}</span>
              )}
              {bank.revision && <span>题源 · {bank.revision}</span>}
              {bank.pending && bank.current && <span>当前题源 · {bank.current}</span>}
              {bank.counts && (
                <span>
                  {Object.entries(bank.counts)
                    .map(([k, v]) => `${sections[k]} ${v}`)
                    .join(' · ')}
                </span>
              )}
              {bank.distances && (
                <span>
                  最短路分布 ·{' '}
                  {Object.entries(bank.distances)
                    .map(([d, v]) => `${d} 步 ${v} 题`)
                    .join(' / ')}
                </span>
              )}
              {bank.counts?.links && (
                <span>
                  双端分支认证率 {(100 * (bank.certified ?? 0)) / bank.counts.links}% · 最长最短路{' '}
                  {bank.diameter} 步
                </span>
              )}
            </div>
          )}
        </section>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            onClick={() =>
              run(async () => {
                reset()
                setAudit(await api<Report>('audit'))
              })
            }
          >
            本地内容审计
          </Button>
          <Button
            disabled={!target}
            variant="outline"
            onClick={() =>
              run(async () => {
                reset()
                const result = await api<Plan>('plan')
                setPlan(result)
                setAudit(result.audit)
              })
            }
          >
            只读差异预览
          </Button>
        </div>
        {audit && (
          <div>
            <h3 className="font-semibold">
              审计{audit.ok ? '通过' : '失败'} · {audit.errors.length} 错误 ·{' '}
              {audit.warnings.length} 警告
            </h3>
            <p className="text-meta">
              {Object.entries(audit.summary || {})
                .map(([k, v]) => `${k} ${v}`)
                .join(' · ')}
            </p>
            {[...audit.errors, ...audit.warnings].map((i) => (
              <p key={i.code + i.message} className="text-destructive">
                {i.code} · {i.message}
              </p>
            ))}
          </div>
        )}
        {plan && (
          <>
            <p className="text-meta text-muted-foreground">
              计划指纹 · {plan.fingerprint} · 15 分钟有效
            </p>
            {Object.entries(plan.changes.database).map(([table, diff]) => (
              <details key={table} className="border-t pt-2" open={diff.removed.length > 0}>
                <summary className="cursor-pointer py-1">
                  {table}　新增 {diff.added.length} / 修改 {diff.updated.length} / 移除{' '}
                  {diff.removed.length}
                </summary>
                {diff.added.map((id) => (
                  <p key={id}>新增 · {id}</p>
                ))}
                {diff.updated.map((id) => (
                  <p key={id}>
                    修改 · {id} ·{' '}
                    {plan.changes.fields[table]
                      ?.filter((f) => String(f.key) === String(id))
                      .map((f) => `${f.field} (${f.change})`)
                      .join('、')}
                  </p>
                ))}
                {diff.removed.map((id) => (
                  <p className="text-destructive" key={id}>
                    移除 · {id}
                  </p>
                ))}
              </details>
            ))}
            <details>
              <summary className="cursor-pointer">
                媒体 · 新增 {plan.changes.storage.added.length} / 已有路径上传{' '}
                {plan.changes.storage.existingUploadCount} / 退休{' '}
                {plan.changes.storage.removed.length}
              </summary>
              {plan.changes.storage.added.map((k) => (
                <p key={k}>新增 · {k}</p>
              ))}
              {plan.changes.storage.removed.map((k) => (
                <p key={k}>保留待清理 · {k}</p>
              ))}
            </details>
            {plan.deletions && (
              <Label className="flex gap-2">
                <Checkbox checked={deletions} onCheckedChange={setDeletions} />
                已逐项确认移除清单
              </Label>
            )}
            {plan.conflicts && (
              <div>
                {Object.entries(plan.changes.fields).flatMap(([table, changes]) =>
                  changes
                    .filter((f) => f.conflict)
                    .map((f) => (
                      <p key={table + f.key + f.field} className="text-destructive">
                        {table} · {f.key} · {f.field} · {f.change}
                      </p>
                    )),
                )}
                <Label className="flex gap-2">
                  <Checkbox checked={conflicts} onCheckedChange={setConflicts} />
                  已逐项确认覆盖维护字段
                </Label>
              </div>
            )}
            <Button
              variant="destructive"
              disabled={plan.deletions !== deletions || plan.conflicts !== conflicts}
              onClick={() =>
                confirm(
                  '正式发布',
                  `目标 ${target}\n确认已取得发布批准、核对权限、备份空间与全部差异。将建立私有快照并同步正式档案。`,
                  () =>
                    run(async () => {
                      reset()
                      await api('publish', {
                        confirm: 'publish',
                        fingerprint: plan.fingerprint,
                        deletions,
                        conflicts,
                      })
                      await list()
                    }, '档案已发布，请复验权限与资源。'),
                )
              }
            >
              正式发布
            </Button>
          </>
        )}
      </Card>
      <Card className="min-w-0 gap-3 p-4">
        <h2 className="text-section-title font-semibold">快照与回退</h2>
        <p>仅使用本机已有的发布快照。遇到后续改动冲突，请先核对原始回执。</p>
        <Button variant="outline" onClick={() => run(list)}>
          读取本地快照
        </Button>
        {snapshots?.length === 0 && <p>暂无快照</p>}
        {snapshots?.map((s) => (
          <div key={s.name} className="grid gap-2 border-t pt-3 text-meta">
            {s.name}
            {s.applied || s.staged ? (
              <Button
                disabled={!target}
                variant="outline"
                onClick={() => recover(s.name, s.applied ? 'rollback' : 'resume')}
              >
                {s.applied ? '回退' : '续发'}
              </Button>
            ) : (
              '未暂存差异'
            )}
          </div>
        ))}
      </Card>
    </div>
  )
}
