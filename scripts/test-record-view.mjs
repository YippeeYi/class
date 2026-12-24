import assert from 'node:assert/strict'
import { loadTypescriptModule, readFrontend } from './test-react-helpers.mjs'

const page = await readFrontend('src/pages/records-page.tsx')
const writtenData = await readFrontend('src/features/records/written-record-data.ts')
const recordIdentity = await readFrontend('src/lib/record-identity.ts')
const writtenPages = await readFrontend('src/features/records/written-record-pages.tsx')
const card = await readFrontend('src/components/archive/record-card.tsx')
const filters = await readFrontend('src/components/archive/record-filters.tsx')
const navigation = await readFrontend('src/lib/record-navigation.ts')
const person = await readFrontend('src/pages/person-page.tsx')
const people = await readFrontend('src/pages/people-page.tsx')
const search = await readFrontend('src/pages/search-page.tsx')
const recordOrderControls = await readFrontend('src/components/archive/record-order-toggle.tsx')
const recordOrder = await loadTypescriptModule('src/lib/record-order.ts')
assert.match(page, /value: 'list'/, 'list view is missing')
assert.match(page, /value: 'written'/, 'written view is missing')
assert.deepEqual(
  recordOrder
    .orderRecords(
      [
        { id: '10', fileName: '10.json', recordIndex: 10 },
        { id: '2', fileName: '2.json', recordIndex: 2 },
      ],
      'ascending',
      (left, right) => left.recordIndex - right.recordIndex,
    )
    .map((record) => record.id),
  ['2', '10'],
)
assert.match(
  page,
  /className="record-view-order-control"[\s\S]*inert=\{view === 'written' \|\| undefined\}[\s\S]*<RecordOrderToggle/,
  'the shared order control must remain mounted and become inert only after the animated transition',
)
assert.match(
  page,
  /modeRight = mode\.offsetLeft \+ mode\.offsetWidth[\s\S]*orderRight = order\.offsetLeft \+ order\.offsetWidth[\s\S]*orderRight - modeRight[\s\S]*--record-view-shift-y/,
  'the outer mode control must align measured right edges without overshooting the order control',
)
assert.doesNotMatch(
  writtenPages,
  /RecordOrderToggle/,
  'written mode must never expose a reversible order control',
)
assert.match(writtenPages, /new Map\(stream\.map[\s\S]*relatedPages\.get\(record\)/, 'written pages must use canonical membership for all related scans')
assert.match(
  person,
  /<RecordOrderToggle[\s\S]*人物相关记录显示顺序/,
  'person records must reuse the moving shared order control',
)
assert.match(
  people,
  /<RecordOrderToggle[\s\S]*value=\{descending \? 'descending' : 'ascending'\}[\s\S]*onOrderChange\(\{ descending: value === 'descending' \}\)/,
  'every people-list section must adapt its existing direction state to the shared order control',
)
assert.match(
  recordOrderControls,
  /function RecordOrderToggle[\s\S]*<Tabs[\s\S]*<SegmentedTabsList/,
  'all order controls must reuse the existing shadcn Tabs moving-selection composition',
)
assert.match(search, /<RecordOrderToggle[\s\S]*搜索记录结果显示顺序/, 'record search results must reuse the order control')
assert.match(page, /<SegmentedTabsList[\s\S]*items=\{recordViewItems\}/, 'record modes must restore the shared shadcn Tabs selection motion')
assert.match(page, /function recordsSearch/, 'record navigation state needs one URL serializer')
assert.match(page, /replaceRouteState\(value, criteria\)/, 'view tabs must update state and URL exactly once')
assert.match(writtenPages, /value=\{page\.page\}/, 'the written page selector must use the visible page identity')
assert.match(writtenPages, /value=\{item\.page\}/, 'written page options must use one-based domain page identities')
assert.doesNotMatch(writtenPages, /value=\{String\(safeIndex\)\}/, 'zero-based page indexes must stay internal')
assert.match(filters, /year.*month.*day.*important.*excludeDaily.*query/s, 'record filters are incomplete')
assert.match(
  writtenData,
  /loadRecordPages\(\)/,
  'the written interface must request administrator-protected scan pages',
)
assert.doesNotMatch(writtenData, /loadPageMessages|loadPageSupplements/, 'hidden written mode must never load proverbs or supplements')
assert.match(recordIdentity, /hidden: item.hidden === true[\s\S]*recordType: 'message'/, 'page messages must preserve their hidden flag')
assert.match(
  page,
  /if \(!hidden \|\| view !== 'written'\) return null[\s\S]*loadWrittenRecordData\(\)/,
  'written data must remain unavailable until the administrator unlock is active',
)
assert.match(page, /recordsResource = useAsyncData\(\s*\(\) => loadRecordStreamData\(hidden\),\s*\[hidden\],\s*\{\s*readingKey: 'stream'/, 'the list view must own its complete record stream request')
assert.doesNotMatch(page, /useArchive\(\)/, 'the record list must not wait for unrelated people and quote data')
const guide = await readFrontend('src/pages/home-page.tsx')
assert.doesNotMatch(page, /qibaishihuaxia|隐藏记录模式/)
assert.match(guide, /qibaishihuaxia/, 'admin hidden-record sequence was not preserved')
assert.match(guide, /hasAdminAccess/, 'hidden records must check admin access')
assert.match(page, /useState<'list' \| 'written'>\(\(\) =>\s*hidden && params\.get\('view'\) === 'written' \? 'written' : 'list'/, 'every ordinary records-page entry must start in list mode')
assert.match(page, /const permittedView = hidden \? nextView : 'list'/, 'the URL must not bypass the administrator-only written view')
assert.match(page, /actions=\{[\s\S]*hidden \? \([\s\S]*<RecordViewControls/, 'mode controls must render only inside the unlocked administrator interface')
assert.match(page, /loadRecordStreamData\(hidden\)/, 'the unlocked interface must load the entire authorized stream')
assert.match(page, /onSourceAction=\{hidden \? navigateToWrittenSource : undefined\}[\s\S]*showSourceAction=\{\s*hidden &&\s*record.chapter !== 'continuation' &&\s*\(paperRecords.has\(record\) \|\| record.sourceKind === 'digital'\)\s*\}/, 'only verified readers may open an actual paper membership or a main-volume digital leaf')
assert.doesNotMatch(page, /decodeURIComponent/, 'record pages must not decode malformed hashes during render')
assert.match(navigation, /function decodeRecordHash[\s\S]*catch[\s\S]*return ''/, 'record hashes need a non-throwing decoder')
assert.doesNotMatch(
  page.slice(page.indexOf('export function RecordsPage'), page.indexOf('useLayoutEffect(() => {', page.indexOf('export function RecordsPage'))),
  /consumeRecordJump\(\)/,
  'pending record jumps must not be consumed during render',
)
assert.match(
  page,
  /recordNavigation = useRef\([\s\S]*origin:\s*\{[\s\S]*view: state\.view,[\s\S]*pageKey: state\.pageKey,[\s\S]*criteria: \{ \.\.\.state\.criteria \}[\s\S]*scrollY:/,
  'internal record jumps must capture the complete origin state without destabilizing card callbacks',
)
assert.match(page, /pendingReturn/, 'returning from an internal jump must restore the previous scroll position')
assert.match(page, /onRecordReference=\{navigateToRecord\}/, 'record cards must use the in-page navigation coordinator')
assert.match(card, /RecordCard/, 'record card component is missing')
assert.match(card, /memo\(function RecordCard/, 'record cards must skip unchanged rerenders')
assert.match(page, /const navigateToRecord = useCallback\(/, 'record-reference callbacks must remain stable across list renders')
assert.match(card, /onRecordReference/, 'record cards must forward internal record references')
assert.match(card, /signAssetUrl\(attachment\.file\)/, 'attachments must be signed on demand')
assert.match(filters, /WeakMap<RecordItem, Map<boolean, string>>/, 'record search text variants must be parsed once per record object')
assert.match(filters, /const \{ years, months, days \} = useMemo/, 'date selector options must be memoized')
assert.match(
  filters,
  /<section aria-label="筛选记录" className="record-filters">\s*<div className="record-filter-bar">[\s\S]*?<Input[\s\S]*?record-date-selects[\s\S]*?record-filter-actions/,
  'the chapter, search, date, and option controls must share one filter bar',
)
assert.doesNotMatch(filters, /<Card(?:Content)?\b/, 'filters must not stack extra card padding above the search field')
assert.match(card, /recordTypeLabel\(record\)/, 'type badges must use the shared record type label')
assert.match(card, /recordDisplayTitle\(record\)/, 'record card actions must use the shared unnumbered title')
assert.doesNotMatch(card, /日期未记录/, 'record cards must omit absent dates instead of rendering a placeholder')
assert.match(card, /showSourceAction = false/, 'record cards must not expose written pages by default')
assert.match(card, /onSourceAction\(record, event\.currentTarget\)/, 'record cards must let the records page coordinate same-route source jumps')
assert.match(card, /showSourceAction && onSourceAction/, 'a written-source action must require the explicit administrator callback')
assert.match(card, /record-source-action/, 'record source actions must remain quiet until hover or focus')
assert.match(writtenPages, /showSourceAction=\{false\}/, 'written-mode cards must not show a redundant source action')
assert.match(
  page,
  /openWritten && hidden \? 'written'[\s\S]*origin:[\s\S]*pageKey: state\.pageKey,[\s\S]*criteria: \{ \.\.\.state\.criteria \}[\s\S]*replaceRouteState\(targetView, targetCriteria\)[\s\S]*navigateToWrittenSource = useCallback[\s\S]*navigateToRecord\(target\.archiveId \|\| target\.id, source, true\)/,
  'list source actions must preserve their in-page origin before switching to written mode',
)
assert.match(
  page,
  /targetRecord = records\.find\([\s\S]*targetPageIndex[\s\S]*setPageIndex/,
  'asynchronous written jumps must select the page containing the target before scrolling',
)
assert.match(
  page,
  /view === 'written' && \(written\.loading \|\| !written\.data\)/,
  'same-route list-to-written jumps must wait for written data, not only its next loading flag',
)
assert.match(
  page,
  /useLayoutEffect\(\(\) => \{[\s\S]*scrollTargetIntoView\(target, 'smooth'\)[\s\S]*replaceRecordJumpHash[\s\S]*waitForWindowScrollEnd/,
  'record targets must perform one clamped smooth scroll and wait for its real completion',
)
assert.doesNotMatch(
  page.slice(page.indexOf('const loading ='), page.indexOf('const returnToOrigin')),
  /scrollIntoView|scrollTargetIntoView\(target[^)]*\)[\s\S]*scrollTargetIntoView\(target/,
  'record locating must not stack native alignment or a second target correction',
)
assert.match(page, /waitForWindowScrollEnd[\s\S]*setJumpPanel\(\{/, 'the jump actions must mount only after movement settles')
assert.equal((page.match(/scrollTargetIntoView\(target/g) || []).length, 1, 'the locator must contain exactly one target scroll call')
assert.doesNotMatch(page, /target\.scrollIntoView/, 'near-bottom records must not rely on browser centre alignment')
assert.doesNotMatch(page, /<AlertDialog/, 'record jump actions must not mount a modal overlay')
assert.match(page, /jumpActions=\{[\s\S]*?jumpPanel\?\.targetAnchorId === recordAnchor\(record\)/, 'only the target card receives jump actions')
assert.match(page, /userOnly: true/, 'programmatic location scroll must not dismiss jump actions')
assert.doesNotMatch(page, /<Card className="bg-muted\/45">/, 'proverbs must not keep a separate heavy card treatment')
assert.match(
  writtenPages,
  /className="relative h-auto w-full overflow-hidden rounded-sm border border-border\/70 bg-transparent p-0 shadow-none/,
  'written images must not retain a padded gray trigger frame',
)
assert.doesNotMatch(writtenPages, /bg-muted\/40 p-2|bg-muted\/55/, 'written images must not keep nested gray backgrounds')
assert.doesNotMatch(
  page,
  /key=\{`\$\{criteria\.year\}/,
  'changing one filter must not remount the entire record list',
)
console.log('React record view checks passed.')
