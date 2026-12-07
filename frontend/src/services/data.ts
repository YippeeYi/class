import { getStoredAccessToken } from '@/features/auth/auth-storage'
import { clearMarkupCaches, extractQuoteMarkers } from '@/lib/markup'
import { buildSupplementalRecords } from '@/lib/record-identity'
import { type RecordPagePosition, recordAnnotation } from '@/lib/record-stream'
import { clearRuntimeCache, loadCached } from '@/services/cache'
import { createRequestQueue } from '@/services/request-queue'
import { getSupabase, supabaseConfig } from '@/services/supabase'
import type {
  CreditsPage,
  Material,
  PageMessage,
  PageSupplement,
  Person,
  QuizQuestion,
  Quote,
  RecordItem,
  RecordPage,
} from '@/types/domain'

type Row = Record<string, unknown>
type SignedUrlEntry = { promise: Promise<string>; refreshAt: number; value: string }
let scopeRequests = new AbortController()
const signedUrls = new Map<string, SignedUrlEntry>()
const warmedRecordSets = new WeakSet<object>()
const runSignatureRequest = createRequestQueue(4)
export const DEFAULT_ASSET_PREVIEW_WIDTH = 1280
export const DEFAULT_ASSET_PREVIEW_QUALITY = 72
export type AssetVariant = 'original' | 'preview'
export type AssetSignOptions = {
  expiresIn?: number
  forceRefresh?: boolean
  variant?: AssetVariant
  width?: number
  quality?: number
}

function cached<T>(key: string, loader: () => Promise<T>, force = false): Promise<T> {
  return loadCached({ key, loader, force })
}

function warmRecordMedia<T extends { content: string; annotation?: string | null }>(
  rows: Promise<T[]>,
  hidden = false,
) {
  const signal = scopeRequests.signal
  const metadata = import('@/services/image-metadata')
  void metadata
    .then(({ preloadMediaManifest }) => (signal.aborted ? undefined : preloadMediaManifest(hidden)))
    .catch(() => {})
  void rows
    .then((items) => {
      if (signal.aborted || warmedRecordSets.has(items)) return
      warmedRecordSets.add(items)
      return metadata.then(({ preloadRecordMediaDimensions }) =>
        signal.aborted
          ? undefined
          : preloadRecordMediaDimensions(
              items.flatMap((item) => [item.content, item.annotation || '']),
              hidden,
            ),
      )
    })
    .catch(() => {})
  return rows
}

function objectValue(value: unknown): Row {
  if (!value) return {}
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Row) : {}
    } catch {
      return {}
    }
  }
  return typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {}
}

function text(value: unknown) {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}

function bool(value: unknown) {
  return value === true || text(value).trim().toLowerCase() === 'true'
}

function stringList(value: unknown) {
  return Array.isArray(value) ? value.map(text).filter(Boolean) : []
}

function currentClient() {
  const token = getStoredAccessToken()
  if (!token) throw new Error('访问凭证不可用，请重新验证邀请码。')
  return getSupabase(token)
}

export function clearDataCache() {
  scopeRequests.abort()
  scopeRequests = new AbortController()
  signedUrls.clear()
  clearMarkupCaches()
  clearRuntimeCache()
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => signedUrls.clear())
}

export function loadRecords({ hidden = false, complete = false, force = false } = {}) {
  return warmRecordMedia(
    loadCached<RecordItem[]>({
      key: `archive-records-v2:${hidden}:${complete}`,
      force,
      persistent: !hidden && !complete,
      sessionTtl: hidden || complete ? 0 : undefined,
      loader: async () => {
        let query = currentClient()
          .from(supabaseConfig.tables.records)
          .select(
            'archive_id,visible_order,record_date,record_time,author,content,importance,hidden,attachments,image_path,chapter,source_kind,record_kind,title,written_date,source_note,annotation',
          )
          .order('record_date')
          .order('visible_order')
          .order('archive_id')
        query = query.eq('hidden', hidden)
        const signal = scopeRequests.signal
        const rows: Row[] = []
        for (let offset = 0; ; offset += 500) {
          const { data, error } = await query.range(offset, offset + 499).abortSignal(signal)
          if (error) throw error
          rows.push(...((data || []) as Row[]))
          if (!data || data.length < 500) break
        }
        const order = complete ? await loadEditorialOrder() : new Map<string, number>()
        return rows
          .map((row, index) => {
            const id = text(row.archive_id)
            const attachments = Array.isArray(row.attachments) ? row.attachments : []
            return {
              id,
              fileName: '',
              archiveId: id,
              chapter: row.chapter === 'continuation' ? 'continuation' : 'main',
              sourceKind: row.source_kind === 'digital' ? 'digital' : 'paper',
              recordKind: row.record_kind === 'date_entry' ? 'date_entry' : 'entry',
              withinDayOrder: order.get(id) ?? Number(row.visible_order ?? index + 1),
              title: text(row.title),
              writtenDate: text(row.written_date),
              sourceNote: text(row.source_note),
              recordIndex: Number(row.visible_order ?? index + 1),
              date: text(row.record_date),
              time: text(row.record_time),
              author: text(row.author),
              content: text(row.content),
              annotation: recordAnnotation(row.annotation),
              importance: text(row.importance),
              attachments: attachments.filter((item): item is { file: string; name?: string } => {
                return Boolean(item && typeof item === 'object' && text((item as Row).file))
              }),
              hidden: bool(row.hidden),
              imagePath: text(row.image_path),
            } satisfies RecordItem
          })
          .filter((item) => item.archiveId && item.hidden === hidden)
      },
    }),
    hidden,
  )
}

function loadEditorialOrder() {
  return loadCached<Map<string, number>>({
    key: 'archive-editorial-order',
    persistent: false,
    sessionTtl: 0,
    loader: async () => {
      const order = new Map<string, number>()
      const signal = scopeRequests.signal
      const query = currentClient().rpc('get_class_archive_complete_order').order('archive_id')
      for (let offset = 0; ; offset += 500) {
        const { data, error } = await query.range(offset, offset + 499).abortSignal(signal)
        if (error) throw error
        const rows = (data || []) as Row[]
        for (const row of rows) order.set(text(row.archive_id), Number(row.editorial_order))
        if (rows.length < 500) return order
      }
    },
  })
}

export async function resolveHistoricalRecordFile(wanted: string, includeHidden: boolean) {
  const { data, error } = await currentClient()
    .rpc('resolve_class_archive_file', { wanted, include_hidden: includeHidden })
    .abortSignal(scopeRequests.signal)
  return error ? '' : text(data)
}

export function loadPeople(force = false) {
  return cached<Person[]>(
    'people',
    async () => {
      const { data, error } = await currentClient()
        .from(supabaseConfig.tables.people)
        .select('id,archive_id,name,aliases,alias,role,subject,main,bio,avatar_url')
        .order('id', { ascending: true })
      if (error) throw error
      return ((data || []) as Row[]).map((row, index) => ({
        archiveId: text(row.archive_id),
        id: text(row.id || `person-${index + 1}`),
        name: text(row.name),
        aliases: stringList(row.aliases),
        alias: text(row.alias),
        role: text(row.role || 'student'),
        subject: text(row.subject),
        main: row.main === true,
        bio: text(row.bio),
        avatarUrl: text(row.avatar_url),
      })) as Person[]
    },
    force,
  )
}

// Quotes are derived from the supplied record snapshot, not an independent cache.
export async function loadQuotes(records?: RecordItem[]) {
  const source = records || (await loadRecords())
  const map = new Map<string, Quote>()
  for (const record of source) {
    if (record.hidden) continue
    for (const marker of extractQuoteMarkers(record.content)) {
      if (!marker.id || map.has(marker.id)) continue
      map.set(marker.id, {
        id: marker.id,
        quote: marker.quote,
        content: marker.quote,
        recordFile: record.archiveId || record.id,
        sourceDate: record.date,
      })
    }
  }
  return [...map.values()].sort(
    (a, b) => a.sourceDate.localeCompare(b.sourceDate) || a.id.localeCompare(b.id),
  )
}

export function loadMaterials(force = false) {
  return warmRecordMedia(
    cached<Material[]>(
      'materials',
      async () => {
        const { data, error } = await currentClient()
          .from(supabaseConfig.tables.materials)
          .select('material_id,archive_id,title,content')
          .order('sort_order', { ascending: true })
        if (error) throw error
        return ((data || []) as Row[])
          .map(
            (row, index) =>
              ({
                archiveId: text(row.archive_id),
                id: text(row.material_id || `material-${index + 1}`),
                title: text(row.title),
                content: text(row.content),
              }) as Material,
          )
          .filter((item) => item.id && item.title)
      },
      force,
    ),
  )
}

export function loadQuizQuestions(force = false) {
  return loadCached<QuizQuestion[]>({
    key: 'quiz',
    force,
    persistent: false,
    sessionTtl: 0,
    loader: async () => {
      const { data, error } = await currentClient()
        .from(supabaseConfig.tables.quizQuestions)
        .select(
          'id,content_key,question_group,question_type,prompt,choices,answer,explanation,image_path,raw',
        )
        .order('sort_order', { ascending: true })
        .abortSignal(scopeRequests.signal)
      if (error) throw error
      return ((data || []) as Row[]).map((row, index) => {
        const raw = objectValue(row.raw)
        const contentKeys = [
          row.content_key,
          row.question_group,
          raw.contentKey,
          raw.content,
          raw.group,
        ]
          .map(text)
          .filter(Boolean)
        return {
          id: text(raw.id || row.id || `quiz-${index + 1}`),
          contentKey: contentKeys[0] || '',
          contentKeys: [...new Set(contentKeys)],
          type: text(row.question_type || raw.type || 'choice'),
          prompt: text(row.prompt || raw.prompt),
          choices: stringList(row.choices || raw.choices),
          answer: text(row.answer || raw.answer),
          explanation: text(row.explanation || raw.explanation),
          image: normalizePrivatePath(row.image_path || raw.image || raw.imagePath, 'images/quiz/'),
          imageVersion: text(row.updated_at || raw.updatedAt || raw.imageVersion),
        }
      }) as QuizQuestion[]
    },
  })
}

export function loadRecordPages() {
  return loadCached<RecordPage[]>({
    key: 'record-pages:all',
    persistent: false,
    sessionTtl: 0,
    loader: async () => {
      const { data, error } = await currentClient()
        .from(supabaseConfig.tables.recordPages)
        .select('page,start_file,end_file,image_path,hidden')
        .order('sort_order', { ascending: true })
        .abortSignal(scopeRequests.signal)
      if (error) throw error
      return ((data || []) as Row[]).map((row, index) => {
        return {
          page: text(row.page ?? index + 1),
          startFile: text(row.start_file),
          endFile: text(row.end_file),
          imagePath: normalizePrivatePath(row.image_path),
          hidden: bool(row.hidden),
        } as RecordPage
      })
    },
  })
}

export function loadPageMessages({ force = false, hidden = false } = {}) {
  return warmRecordMedia(
    loadCached<PageMessage[]>({
      key: hidden ? 'page-messages:hidden' : 'page-messages',
      persistent: !hidden,
      sessionTtl: hidden ? 0 : undefined,
      force,
      loader: async () => {
        const { data, error } = await currentClient()
          .from(supabaseConfig.tables.pageMessages)
          .select('page,archive_id,hidden,content,author,annotation')
          .eq('hidden', hidden)
          .order('page', { ascending: true })
          .abortSignal(scopeRequests.signal)
        if (error) throw error
        return ((data || []) as Row[])
          .map(
            (row) =>
              ({
                page: text(row.page),
                archiveId: text(row.archive_id),
                hidden: bool(row.hidden),
                content: text(row.content),
                author: text(row.author),
                annotation: recordAnnotation(row.annotation),
              }) as PageMessage,
          )
          .filter((item) => item.page && item.content)
      },
    }),
    hidden,
  )
}

export function loadPageSupplements({ force = false, hidden = false } = {}) {
  return warmRecordMedia(
    loadCached<PageSupplement[]>({
      key: hidden ? 'archive-supplements:hidden' : 'archive-supplements',
      persistent: !hidden,
      sessionTtl: hidden ? 0 : undefined,
      force,
      loader: async () => {
        const { data, error } = await currentClient()
          .from(supabaseConfig.tables.pageSupplements)
          .select(
            'archive_id,page,visible_order,author,content,hidden,annotation,event_date,event_time,importance',
          )
          .eq('hidden', hidden)
          .order('page', { ascending: true })
          .order('visible_order', { ascending: true })
          .abortSignal(scopeRequests.signal)
        if (error) throw error
        return ((data || []) as Row[])
          .map((row, index) => {
            const page = text(row.page)
            const supplementIndex = Number(row.visible_order ?? index + 1)
            return {
              id: text(row.archive_id || `supplement-${page}-${supplementIndex}`),
              fileName: '',
              page,
              supplementIndex,
              archiveId: text(row.archive_id),
              hidden: bool(row.hidden),
              annotation: recordAnnotation(row.annotation),
              author: text(row.author),
              content: text(row.content),
              importance: text(row.importance || 'normal'),
              date: text(row.event_date),
              time: text(row.event_time),
            } as PageSupplement
          })
          .filter((item) => item.page && item.content)
      },
    }),
    hidden,
  )
}

export async function loadSupplementalRecords({ force = false, hidden = false } = {}) {
  const [messages, supplements] = await Promise.all([
    loadPageMessages({ force, hidden }),
    loadPageSupplements({ force, hidden }),
  ])
  return buildSupplementalRecords(messages, supplements)
}

export function loadRecordPagePositions(includeHidden = false) {
  return loadCached<RecordPagePosition[]>({
    key: `record-page-positions:${includeHidden}`,
    persistent: !includeHidden,
    sessionTtl: includeHidden ? 0 : undefined,
    loader: async () => {
      const { data, error } = await currentClient()
        .rpc('get_class_paper_members', { include_hidden: includeHidden })
        .abortSignal(scopeRequests.signal)
      if (error) throw error
      return ((data || []) as Row[]).map((row) => ({
        fileName: text(row.file_name),
        entityId: text(row.entity_id),
        role: text(row.role),
        position: Number(row.position),
        page: text(row.page),
      }))
    },
  })
}

export async function loadRecordStreamData(includeHidden = false) {
  const [records, supplements, positions, hidden, hiddenSupplements] = await Promise.all([
    loadRecords({ complete: includeHidden }),
    loadSupplementalRecords(),
    loadRecordPagePositions(includeHidden),
    includeHidden ? loadRecords({ hidden: true, complete: true }) : Promise.resolve([]),
    includeHidden ? loadSupplementalRecords({ hidden: true }) : Promise.resolve([]),
  ])
  return { records: [...records, ...supplements, ...hidden, ...hiddenSupplements], positions }
}

function normalizeTextItems(value: unknown) {
  if (!Array.isArray(value)) return text(value).trim() ? [text(value).trim()] : []
  return value
    .map((item) =>
      typeof item === 'object' && item
        ? text((item as Row).content || (item as Row).text || (item as Row).label)
        : text(item),
    )
    .map((item) => item.trim())
    .filter(Boolean)
}

export async function loadScopedCredits(full: boolean) {
  const credits = await loadCredits()
  if (!credits || !full) return credits
  const { data, error } = await currentClient()
    .rpc('get_class_credit_attachments')
    .abortSignal(scopeRequests.signal)
  if (error) throw error
  const scans = ((data || []) as Row[]).map((row) => text(row.object_name))
  const content = scans
    .filter((s) => s.startsWith('hidden/data/attachments/'))
    .map((s) => `[[illu:hidden/${s.split('/').pop()}]]`)
    .join('')
  return content
    ? {
        ...credits,
        originalImages: [
          ...credits.originalImages,
          { id: 'scans', title: '原始扫描附件', content },
        ],
      }
    : credits
}

export function loadCredits(force = false) {
  return cached<CreditsPage | null>(
    'credits',
    async () => {
      const { data, error } = await currentClient()
        .from(supabaseConfig.tables.creditsPage)
        .select('id,title,sections,thanks,original_images,updated_at')
        .eq('id', 'main')
        .limit(1)
        .maybeSingle()
      if (error) throw error
      if (!data) return null
      const row = data as Row
      const sectionsSource = row.sections
      const imagesSource = row.original_images
      return {
        id: text(row.id || 'main'),
        title: text(row.title),
        sections: (Array.isArray(sectionsSource) ? sectionsSource : []).map((value, index) => {
          const item = objectValue(value)
          return {
            id: text(item.id || `section-${index + 1}`),
            title: text(item.title || item.name),
            members: normalizeTextItems(item.members || item.items || item.content || item.text),
          }
        }),
        thanks: normalizeTextItems(row.thanks),
        originalImages: (Array.isArray(imagesSource) ? imagesSource : []).map((value, index) => {
          const item = objectValue(value)
          return {
            id: text(item.id || `image-${index + 1}`),
            title: text(item.title || item.name),
            content: text(item.content || item.text || item.description),
          }
        }),
        updatedAt: text(row.updated_at),
      }
    },
    force,
  )
}

export async function hasAdminAccess() {
  const { data, error } = await currentClient().rpc('has_class_record_admin_access', {})
  return !error && data === true
}

export function normalizePrivatePath(value: unknown, requiredPrefix = '') {
  const raw = text(value).trim().replace(/^\/+/, '').replace(/\\/g, '/')
  if (
    !raw ||
    /^https?:\/\//i.test(raw) ||
    raw.split('/').some((segment) => !segment || segment === '.' || segment === '..')
  )
    return ''
  const bucketPrefix = `${supabaseConfig.bucket}/`
  const path = raw.startsWith(bucketPrefix) ? raw.slice(bucketPrefix.length) : raw
  return requiredPrefix && !path.startsWith(requiredPrefix) ? '' : path
}

function isSensitivePath(path: string) {
  return (
    path === 'images/private/meal-map.png' ||
    path.startsWith('hidden/') ||
    path.startsWith('images/record-pages/') ||
    path.startsWith('images/quiz/')
  )
}

function assetRequest(path: string, options: number | AssetSignOptions = {}) {
  const safePath = normalizePrivatePath(path)
  if (!safePath) return null
  const settings: AssetSignOptions = typeof options === 'number' ? { expiresIn: options } : options
  const variant = settings.variant || 'original'
  const width = Math.round(
    Math.min(2048, Math.max(160, settings.width || DEFAULT_ASSET_PREVIEW_WIDTH)),
  )
  const quality = Math.round(
    Math.min(92, Math.max(40, settings.quality || DEFAULT_ASSET_PREVIEW_QUALITY)),
  )
  const configured = isSensitivePath(safePath) ? 180 : 600
  const expiresIn = Math.min(configured, Math.max(30, settings.expiresIn || configured))
  const key = `asset:${safePath}:${expiresIn}:${variant}:${variant === 'preview' ? `${width}:${quality}` : 'source'}`
  return { expiresIn, key, quality, safePath, variant, width }
}

export function getCachedAssetUrl(path: string, options: number | AssetSignOptions = {}) {
  const request = assetRequest(path, options)
  if (!request) return ''
  const cached = signedUrls.get(request.key)
  if (!cached) return ''
  if (cached.refreshAt <= Date.now()) {
    signedUrls.delete(request.key)
    return ''
  }
  return cached.value
}

export async function signAssetUrl(path: string, options: number | AssetSignOptions = {}) {
  const request = assetRequest(path, options)
  if (!request) return ''
  const { expiresIn, key, quality, safePath, variant, width } = request
  const settings: AssetSignOptions = typeof options === 'number' ? { expiresIn: options } : options
  if (settings.forceRefresh) signedUrls.delete(key)
  const cachedUrl = signedUrls.get(key)
  if (cachedUrl && cachedUrl.refreshAt > Date.now()) return cachedUrl.promise
  const entry: SignedUrlEntry = {
    promise: Promise.resolve(''),
    refreshAt: Date.now() + expiresIn * 800,
    value: '',
  }
  const accessToken = getStoredAccessToken()
  const client = currentClient()
  const signal = scopeRequests.signal
  entry.promise = runSignatureRequest(async () => {
    signal.throwIfAborted()
    if (accessToken !== getStoredAccessToken()) throw new Error('访问范围已改变，请重新加载。')
    const logical = [
      'data/attachments/qb.jpg',
      'images/private/meal-map.png',
      'data/attachments/record-media-dimensions.txt',
      'hidden/data/attachments/record-media-dimensions.txt',
    ].includes(safePath)
    let objectPath = safePath
    if (logical) {
      const { data, error } = await client
        .rpc('get_class_media_location', { wanted: safePath })
        .abortSignal(signal)
      if (error || typeof data !== 'string' || !normalizePrivatePath(data))
        throw new Error('媒体不可用。')
      objectPath = data
    }
    if (variant === 'preview' && safePath.startsWith('images/record-pages/')) {
      const { data, error } = await client
        .rpc('get_class_scan_preview', { wanted: objectPath })
        .abortSignal(signal)
      if (error) throw error
      if (typeof data === 'string' && normalizePrivatePath(data, 'images/record-pages/previews/'))
        objectPath = data
    }
    signal.throwIfAborted()
    if (isSensitivePath(safePath)) {
      const { protectedMediaUrl } = await import('@/services/protected-media')
      return protectedMediaUrl(objectPath)
    }
    // Storage transformations keep the original object path and RLS policy while
    // producing a separately cached, modern-format rendition for inline display.
    const { data, error } = await client.storage
      .from(supabaseConfig.bucket)
      .createSignedUrl(
        objectPath,
        Math.min(900, Math.max(30, expiresIn)),
        variant === 'preview' ? { transform: { width, quality, resize: 'contain' } } : undefined,
      )
    if (error) throw error
    return data.signedUrl
  })
    .then((url) => {
      signal.throwIfAborted()
      entry.value = url
      return url
    })
    .catch((error) => {
      if (signedUrls.get(key) === entry) signedUrls.delete(key)
      throw error
    })
  signedUrls.set(key, entry)
  return entry.promise
}

export function loadMealMapMetadata(force = false) {
  return loadCached<{ width: number; height: number } | null>({
    key: 'private-asset:meal-map:dimensions',
    force,
    loader: async () => {
      const { data, error } = await currentClient()
        .from(supabaseConfig.tables.privateAssets)
        .select('asset_key,width,height,updated_at')
        .eq('asset_key', 'meal-map')
        .maybeSingle()
      if (error) throw error
      if (!data) return null
      return { width: Number(data.width) || 4838, height: Number(data.height) || 2721 }
    },
  })
}
