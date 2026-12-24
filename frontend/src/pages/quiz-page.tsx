import {
  Check,
  CheckCheck,
  Expand,
  Lightbulb,
  ListChecks,
  PenLine,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import {
  type FormEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useLocation } from 'react-router'

import { EmptyState, ErrorState, PageSkeleton } from '@/components/archive/async-state'
import { ContentFrame } from '@/components/archive/content-frame'
import { FilterToggle } from '@/components/archive/filter-toggle'
import { ImageViewer } from '@/components/archive/image-viewer'
import {
  interactiveSurfaceVariants,
  mediaAffordanceClassName,
} from '@/components/archive/interaction'
import { QuizMarkupContent } from '@/components/archive/markup-content'
import { PageHeading, SectionHeading } from '@/components/archive/page-heading'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { CardContent, CardFooter, CardHeader } from '@/components/ui/card'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'
import { Spinner } from '@/components/ui/spinner'
import { useArchive } from '@/features/archive/archive-context'
import { useContentPreferences, useFilteredText } from '@/features/preferences/content-preferences'
import {
  buildQuestions,
  filteredQuestions,
  normalizeSecretQuestion,
  type PlayQuestion,
  pickQuestion,
} from '@/features/quiz/quiz-engine'
import { useAsyncData, useReadingSeed } from '@/hooks/use-async-data'
import { useDataVersion } from '@/hooks/use-data-version'
import { useSignedAsset } from '@/hooks/use-signed-asset'
import { normalizeText } from '@/lib/archive'
import { stripMarkup } from '@/lib/markup'
import { filterProfanity } from '@/lib/profanity'
import { cn } from '@/lib/utils'
import { hasAdminAccess, loadQuizQuestions, loadSupplementalRecords } from '@/services/data'
import {
  preloadImageDimensions,
  rememberImageDimensions,
  useImageDimensions,
} from '@/services/image-metadata'

import '@/features/quiz/quiz.css'

const TYPE_LABELS: Record<PlayQuestion['type'], string> = {
  choice: '选择题',
  fill: '填空题',
  judge: '判断题',
}

const CONTENT_LABELS: Record<PlayQuestion['content'], string> = {
  author: '记录人',
  date: '记录时间',
  person: '人名',
  quote: '名言',
  secret: '???',
}

function normalizeSecretAnswer(value: string) {
  return String(value || '')
    .normalize('NFC')
    .trim()
}

function splitAnswerCharacters(value: string) {
  const normalized = normalizeSecretAnswer(value)
  if (typeof Intl.Segmenter === 'function') {
    return [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(normalized)].map(
      (item) => item.segment,
    )
  }
  return Array.from(normalized)
}

function QuestionSource({ question, revealed }: { question: PlayQuestion; revealed: boolean }) {
  const sideText = useFilteredText(question.sideText || '')
  const correctedSideText = useFilteredText(question.sideCorrection?.correctText || '')
  if (!question.body && !question.sideText) return null
  return (
    <div className="quiz-excerpt grid gap-3">
      {question.body && (
        <blockquote className="quiz-question-source text-foreground/90">
          <QuizMarkupContent
            content={question.markupBody || question.body}
            blankReference={question.blankReference}
            corrections={question.corrections}
            revealed={revealed}
          />
        </blockquote>
      )}
      {question.sideText && (
        <div className="quiz-question-side">
          <span className="quiz-question-side-label">{question.sideLabel}</span>
          {revealed && question.sideCorrection ? (
            <span className="quiz-question-side-value quiz-judge-correction">
              <span className="quiz-judge-wrong">{sideText}</span>
              <span className="quiz-judge-answer">{correctedSideText}</span>
            </span>
          ) : (
            <span className="quiz-question-side-value">{sideText}</span>
          )}
        </div>
      )}
    </div>
  )
}

function QuizAnswerFeedback({
  answer,
  explanation,
  result,
  secretHint,
}: {
  answer: string
  explanation: string
  result: 'correct' | 'wrong' | null
  secretHint: string
}) {
  const state = result || (secretHint ? 'hint' : null)
  if (!state) return <span className="text-muted-foreground">选择答案或填写完整内容后提交。</span>

  const Icon = state === 'correct' ? Check : state === 'wrong' ? X : Lightbulb
  const title = state === 'correct' ? '回答正确' : state === 'wrong' ? '回答错误' : '继续作答'

  return (
    <div className="quiz-result-feedback" data-state={state} role="status" aria-live="polite">
      <Icon className="quiz-result-icon size-5 shrink-0" aria-hidden="true" />
      <div className="min-w-0">
        <AlertTitle>{title}</AlertTitle>
        <AlertDescription>
          {state === 'correct' && (explanation || '本题回答正确。')}
          {state === 'wrong' && (
            <>
              <span className="quiz-result-answer">
                正确答案 <strong>{answer}</strong>
              </span>
              {explanation && <span>{explanation}</span>}
            </>
          )}
          {state === 'hint' && secretHint}
        </AlertDescription>
      </div>
    </div>
  )
}

export function SecretImage({ path }: { path: string }) {
  const resource = useSignedAsset(path, { variant: 'preview', width: 960 })
  const frameDimensions = useImageDimensions(path, true, 960)
  const [ready, setReady] = useState(false)
  const [decodeFailed, setDecodeFailed] = useState(false)

  const retryPreview = () => {
    setDecodeFailed(false)
    void preloadImageDimensions(path, 960)
    void resource.retry()
  }

  if (!frameDimensions) {
    const failed = !resource.loading && !resource.src
    return (
      <div
        className="mx-auto flex min-h-10 max-w-full items-center justify-center text-sm text-muted-foreground"
        data-secret-image-dimensions-pending=""
        role="status"
        aria-live="polite"
      >
        {failed ? (
          <Button size="sm" variant="outline" onClick={retryPreview}>
            题图加载失败，重试
          </Button>
        ) : (
          <span className="flex items-center gap-2">
            <Spinner aria-hidden="true" />
            正在读取题图尺寸
          </span>
        )}
      </div>
    )
  }

  const ratio = frameDimensions.width / frameDimensions.height
  const hasViewerTrigger = Boolean(resource.src && !decodeFailed)
  const sizingStyle = {
    aspectRatio: `${frameDimensions.width} / ${frameDimensions.height}`,
    width: `min(100%, 48rem, calc(52svh * ${ratio}))`,
  }

  const frame = (
    <div
      className={`grid place-items-center overflow-hidden rounded-xl bg-muted/60 text-sm text-muted-foreground ${hasViewerTrigger ? 'absolute inset-0' : 'relative mx-auto max-w-full'}`}
      data-secret-image-frame=""
      data-image-ready={ready ? 'true' : 'false'}
      style={hasViewerTrigger ? undefined : sizingStyle}
      aria-busy={!ready && !decodeFailed}
    >
      {!ready && !decodeFailed && (
        <span className="flex items-center gap-2" role="status" aria-live="polite">
          <Spinner aria-hidden="true" />
          正在加载题图
        </span>
      )}
      {(decodeFailed || (!resource.loading && !resource.src)) && (
        <div className="grid gap-3 px-5 text-center">
          <p>题图加载失败，请检查网络后重试。</p>
          <Button
            size="sm"
            variant="outline"
            disabled={resource.loading}
            aria-busy={resource.loading || undefined}
            onClick={retryPreview}
          >
            {resource.loading ? (
              <>
                <Spinner />
                正在重试…
              </>
            ) : (
              '重试'
            )}
          </Button>
        </div>
      )}
      {resource.src && !decodeFailed && (
        <img
          src={resource.src}
          width={frameDimensions.width}
          height={frameDimensions.height}
          alt="题目插图"
          decoding="async"
          fetchPriority="high"
          onLoad={(event) => {
            const dimensions = {
              width: event.currentTarget.naturalWidth,
              height: event.currentTarget.naturalHeight,
            }
            rememberImageDimensions(path, dimensions)
            setReady(true)
          }}
          onError={() => {
            setReady(false)
            setDecodeFailed(true)
          }}
          className={`absolute inset-0 size-full object-contain object-center transition-opacity duration-(--interaction-duration-slow) ${ready ? 'opacity-100' : 'opacity-0'}`}
        />
      )}
    </div>
  )
  if (!resource.src || decodeFailed) return <div className="pb-12">{frame}</div>
  return (
    <div className="pb-12">
      <ImageViewer
        path={path}
        initialUrl={resource.src}
        initialDimensions={frameDimensions}
        alt="题目插图"
        trigger={
          <Button
            type="button"
            variant="ghost"
            style={sizingStyle}
            className={`${interactiveSurfaceVariants({ kind: 'media' })} relative mx-auto flex h-auto max-w-full rounded-xl p-0`}
            aria-label="查看题目插图大图"
          >
            {frame}
            <span
              className={`${mediaAffordanceClassName} absolute right-0 top-full mt-2 inline-flex items-center gap-2 rounded-lg border border-border/60 bg-background/90 px-3 py-2 text-xs font-medium text-foreground shadow-sm backdrop-blur`}
            >
              <Expand className="size-3.5" />
              查看大图
            </span>
          </Button>
        }
      />
    </div>
  )
}

type Attempt = {
  enabledTypes: Set<PlayQuestion['type']>
  enabledContent: Set<PlayQuestion['content']>
  current: PlayQuestion
  input: string
  result: 'correct' | 'wrong' | null
  score: { correct: number; total: number }
}

export function QuizPage() {
  const resource = useArchive()
  const { hideProfanity } = useContentPreferences()
  const adminResource = useAsyncData(() => hasAdminAccess(), [], { business: false })
  const supplementalResource = useAsyncData(
    async () => [
      ...(await loadSupplementalRecords()),
      ...(resource.full ? await loadSupplementalRecords({ hidden: true }) : []),
    ],
    [resource.full],
    { readingKey: 'supplements' },
  )
  const { key } = useLocation()
  const { initial, remember } = useReadingSeed<Attempt | null>(
    resource.full ? 'attempt' : undefined,
    `${key}:${useDataVersion()}`,
  )
  const [enabledTypes, setEnabledTypes] = useState<Set<PlayQuestion['type']>>(
    initial?.enabledTypes ?? new Set(['choice', 'fill', 'judge']),
  )
  const [enabledContent, setEnabledContent] = useState<Set<PlayQuestion['content']>>(
    initial?.enabledContent ?? new Set(['author', 'date', 'person', 'quote']),
  )
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [secret, setSecret] = useState<PlayQuestion[]>([])
  const secretResource = useAsyncData(
    async () =>
      secret.length
        ? (await loadQuizQuestions()).filter((item) => item.answer).map(normalizeSecretQuestion)
        : null,
    [Boolean(secret.length)],
  )
  const [current, setCurrent] = useState<PlayQuestion | null>(initial?.current ?? null)
  const [input, setInput] = useState(initial?.input ?? '')
  const [result, setResult] = useState<'correct' | 'wrong' | null>(initial?.result ?? null)
  const [secretProgress, setSecretProgress] = useState<string[]>([])
  const [secretHint, setSecretHint] = useState('')
  const [secretError, setSecretError] = useState('')
  const [secretPreparation, setSecretPreparation] = useState(false)
  const [score, setScore] = useState(initial?.score ?? { correct: 0, total: 0 })
  const source = useFilteredText(current?.entryId || '')
  const visiblePrompt = useFilteredText(current?.prompt || '')
  const visibleAnswer = useFilteredText(current?.answer || '')
  const visibleExplanation = useFilteredText(current?.explanation || '')
  const visibleSecretHint = useFilteredText(secretHint)
  const questionAnchorRef = useRef<HTMLDivElement>(null)
  const pendingQuestionTop = useRef<number | null>(null)
  const secretUnlocking = useRef(false)
  const answerLocked = useRef(Boolean(initial?.result))
  const keyboardNextLocked = useRef(false)
  // Secret questions have their own unlock flow and must never resume from an archive check.
  useLayoutEffect(() => {
    if (!resource.full) return
    remember(
      current && current.content !== 'secret' && !enabledContent.has('secret')
        ? { enabledTypes, enabledContent, current, input, result, score }
        : null,
    )
  }, [resource.full, remember, enabledTypes, enabledContent, current, input, result, score])
  const questions = useMemo(
    () =>
      resource.data
        ? buildQuestions(
            resource.data.records.concat(supplementalResource.data || []),
            resource.data.people,
            resource.data.quotes,
            resource.full,
          ).concat(secretResource.data || secret)
        : [],
    [resource.data, resource.full, secret, secretResource.data, supplementalResource.data],
  )
  const questionPool = useMemo(
    () => filteredQuestions(questions, enabledTypes, enabledContent),
    [enabledContent, enabledTypes, questions],
  )
  const quizInteractionLocked = Boolean(secretPreparation)

  const captureQuestionPosition = useCallback(() => {
    if (current && questionAnchorRef.current) {
      pendingQuestionTop.current = questionAnchorRef.current.getBoundingClientRect().top
    }
  }, [current])

  const showQuestion = useCallback(
    (candidates: PlayQuestion[]) => {
      if (quizInteractionLocked || secretUnlocking.current) return
      captureQuestionPosition()
      answerLocked.current = false
      setCurrent(pickQuestion(candidates))
      setInput('')
      setResult(null)
      setSecretProgress([])
      setSecretHint('')
    },
    [captureQuestionPosition, quizInteractionLocked],
  )
  const next = useCallback(() => showQuestion(questionPool), [questionPool, showQuestion])

  useLayoutEffect(() => {
    const previousTop = pendingQuestionTop.current
    const anchor = questionAnchorRef.current
    if (previousTop === null || !anchor) return
    pendingQuestionTop.current = null
    const offset = anchor.getBoundingClientRect().top - previousTop
    if (Math.abs(offset) > 0.5) window.scrollBy({ top: offset, left: 0, behavior: 'auto' })
  })

  useLayoutEffect(() => {
    if (!current && questionPool.length) next()
  }, [questionPool, current, next])
  useEffect(() => {
    if (result) keyboardNextLocked.current = false
  }, [result])
  useEffect(() => {
    if (!result || !current || quizInteractionLocked || secretUnlocking.current) return
    const listener = (event: KeyboardEvent) => {
      if (
        event.key !== 'Enter' ||
        event.repeat ||
        event.isComposing ||
        event.defaultPrevented ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        keyboardNextLocked.current ||
        (event.target instanceof Element &&
          event.target.closest(
            'input, textarea, select, button, a, [contenteditable], [role="button"], [role="textbox"], [role="combobox"], [role="dialog"]',
          ))
      )
        return
      event.preventDefault()
      keyboardNextLocked.current = true
      next()
    }
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [current, next, quizInteractionLocked, result])
  useEffect(() => {
    let buffer = ''
    let active = true
    const listener = async (event: KeyboardEvent) => {
      if (
        !adminResource.data ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.key.length !== 1
      )
        return
      buffer = (buffer + event.key.toLowerCase()).slice(-6)
      if (buffer !== 'lamian' || secret.length || secretUnlocking.current) return
      secretUnlocking.current = true
      if (active) {
        setSecretError('')
        setSecretPreparation(true)
      }
      try {
        const rows = await loadQuizQuestions(true)
        const extra = rows.filter((item) => item.answer).map(normalizeSecretQuestion)
        if (!extra.length) throw new Error('题库为空')
        const imagePaths = [
          ...new Set(
            extra.map((item) => item.image).filter((path): path is string => Boolean(path)),
          ),
        ]
        const imageSizes = await Promise.all(
          imagePaths.map((path) => preloadImageDimensions(path, 960)),
        )
        if (!active) return
        if (imageSizes.some((size) => !size)) {
          setSecretError('隐藏题目图片尺寸读取失败，请稍后重新解锁。')
          return
        }
        setSecret(extra)
        setSecretError('')
      } catch {
        if (active) setSecretError('隐藏题库暂时无法加载，请稍后重试。')
      } finally {
        secretUnlocking.current = false
        if (active) setSecretPreparation(false)
      }
    }
    window.addEventListener('keydown', listener)
    return () => {
      active = false
      window.removeEventListener('keydown', listener)
    }
  }, [adminResource.data, secret.length])
  const answer = (value: string) => {
    if (
      !current ||
      result ||
      answerLocked.current ||
      quizInteractionLocked ||
      secretUnlocking.current
    )
      return
    if (current.content === 'secret') {
      const answerChars = splitAnswerCharacters(current.answer)
      const inputChars = splitAnswerCharacters(value)
      if (inputChars.length !== answerChars.length) {
        setSecretHint(`答案应为 ${answerChars.length} 个字符。`)
        return
      }
      const nextProgress = answerChars.map((character, index) =>
        inputChars[index] === character ? character : secretProgress[index] || '',
      )
      setSecretProgress(nextProgress)
      const correct = inputChars.every((character, index) => character === answerChars[index])
      if (!correct) {
        setSecretHint(
          nextProgress.some(Boolean)
            ? '部分字符正确，已保留在方框中，请继续。'
            : '本次没有新增正确字符，请重试。',
        )
        setInput('')
        return
      }
      setSecretHint('')
      answerLocked.current = true
      setResult('correct')
      setScore((score) => ({ correct: score.correct + 1, total: score.total + 1 }))
      return
    }
    const correct = normalizeText(stripMarkup(value)) === normalizeText(stripMarkup(current.answer))
    answerLocked.current = true
    setResult(correct ? 'correct' : 'wrong')
    setScore((score) => ({ correct: score.correct + Number(correct), total: score.total + 1 }))
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    answer(input)
  }
  const applyFilters = (
    types: Set<PlayQuestion['type']>,
    contents: Set<PlayQuestion['content']>,
  ) => {
    if (quizInteractionLocked || secretUnlocking.current) return
    const matches = filteredQuestions(questions, types, contents)
    if (!matches.length) return
    setEnabledTypes(types)
    setEnabledContent(contents)
    showQuestion(matches)
  }
  const toggleType = (type: PlayQuestion['type']) => {
    const next = new Set(enabledTypes)
    if (next.has(type)) next.delete(type)
    else next.add(type)
    applyFilters(next, enabledContent)
  }
  const toggleContent = (content: PlayQuestion['content']) => {
    const next = new Set(enabledContent)
    if (next.has(content)) next.delete(content)
    else next.add(content)
    applyFilters(enabledTypes, next)
  }
  const secretBoxes =
    current?.content === 'secret'
      ? splitAnswerCharacters(current.answer).map((character, index) => ({
          character,
          key: `${current.id}-${character}-${index}`,
        }))
      : []
  const typeCannotBeRemoved = (type: PlayQuestion['type']) => {
    if (!enabledTypes.has(type)) return false
    const next = new Set(enabledTypes)
    next.delete(type)
    return !filteredQuestions(questions, next, enabledContent).length
  }
  const contentCannotBeRemoved = (content: PlayQuestion['content']) => {
    if (!enabledContent.has(content)) return false
    const next = new Set(enabledContent)
    next.delete(content)
    return !filteredQuestions(questions, enabledTypes, next).length
  }
  const allAvailableSelected =
    enabledTypes.size === 3 &&
    enabledContent.size === (secret.length ? 5 : 4) &&
    (!secret.length || enabledContent.has('secret'))
  const selectAllAvailable = () => {
    if (allAvailableSelected) return
    applyFilters(
      new Set(['choice', 'fill', 'judge']),
      new Set([
        'author',
        'date',
        'person',
        'quote',
        ...(secret.length ? (['secret'] as const) : []),
      ]),
    )
  }
  const failed = resource.error || supplementalResource.error
  const retry = () => {
    if (resource.error) resource.retry()
    if (supplementalResource.error) supplementalResource.retry()
  }
  const available = Boolean(
    resource.data && (questions.length || current || secretError || secretPreparation),
  )
  const filters = (
    <ContentFrame role="group" aria-label="答题筛选" region="tools" className="quiz-filter-bar">
      <CardContent className="flex flex-wrap items-center gap-x-5 gap-y-2 px-3 py-2.5 sm:px-4">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-meta font-medium text-muted-foreground">题型</span>
          <ButtonGroup aria-label="题型">
            {(['choice', 'fill', 'judge'] as const).map((type) => (
              <FilterToggle
                key={type}
                pressed={enabledTypes.has(type)}
                disabled={quizInteractionLocked || typeCannotBeRemoved(type)}
                onPressedChange={() => toggleType(type)}
              >
                {TYPE_LABELS[type]}
              </FilterToggle>
            ))}
          </ButtonGroup>
        </div>
        <div className="quiz-content-types flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-meta font-medium text-muted-foreground">内容</span>
          <ButtonGroup aria-label="内容">
            {(
              [
                'author',
                'date',
                'person',
                'quote',
                ...(secret.length || secretPreparation ? ['secret' as const] : []),
              ] as const
            ).map((content) => (
              <FilterToggle
                key={content}
                pressed={enabledContent.has(content)}
                disabled={quizInteractionLocked || contentCannotBeRemoved(content)}
                onPressedChange={() => toggleContent(content)}
              >
                {CONTENT_LABELS[content]}
              </FilterToggle>
            ))}
          </ButtonGroup>
          <Button
            className="ml-auto"
            size="sm"
            variant="ghost"
            disabled={quizInteractionLocked || allAvailableSelected}
            onClick={selectAllAvailable}
          >
            <RotateCcw data-icon="inline-start" />
            全选可用
          </Button>
        </div>
      </CardContent>
    </ContentFrame>
  )
  const QuestionIcon =
    current?.type === 'fill' ? PenLine : current?.type === 'judge' ? CheckCheck : ListChecks
  const sourceLabel = !current
    ? ''
    : current.content === 'date' && !result
      ? '作答后显示出处'
      : `条目 ${source}`
  return (
    <div className="quiz-page flex h-full min-h-0 flex-col overflow-x-hidden overflow-y-auto">
      <PageHeading
        eyebrow={null}
        title="答题"
        className="quiz-actions shrink-0"
        compact
        actions={
          available && (
            <>
              <Sheet open={filtersOpen} onOpenChange={setFiltersOpen}>
                <SheetTrigger
                  render={
                    <Button
                      className="quiz-filter-trigger"
                      variant="outline"
                      aria-label="答题筛选"
                    />
                  }
                >
                  <SlidersHorizontal data-icon="inline-start" />
                  答题筛选
                  {secret.length > 0 && <span aria-hidden="true">???</span>}
                </SheetTrigger>
                <SheetContent side="bottom" showCloseButton={false} className="quiz-filter-sheet">
                  <SheetHeader className="flex-row items-center justify-between p-0">
                    <SheetTitle>答题筛选</SheetTitle>
                    <SheetClose
                      render={<Button variant="ghost" className="size-10" aria-label="收起筛选" />}
                    >
                      <X />
                    </SheetClose>
                  </SheetHeader>
                  {filters}
                </SheetContent>
              </Sheet>
              <Button
                className="min-h-10 sm:min-h-9"
                variant="outline"
                onClick={next}
                disabled={!questionPool.length || quizInteractionLocked}
              >
                <RefreshCw data-icon="inline-start" />
                换一题
              </Button>
            </>
          )
        }
      />
      {!available ? (
        failed ? (
          <ErrorState title="题库加载失败" onRetry={retry} retrying={resource.retrying} />
        ) : !resource.data || supplementalResource.loading ? (
          <PageSkeleton rows={3} />
        ) : (
          <EmptyState title="暂无可用题目" description="目前的记录还不能生成题目。" />
        )
      ) : (
        <div className="quiz-workspace flex min-h-0 flex-1 flex-col">
          {failed && (
            <Alert className="shrink-0 py-3">
              <AlertTitle>部分题目加载失败</AlertTitle>
              <AlertAction className="top-1/2 -translate-y-1/2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={retry}
                  disabled={resource.retrying}
                  aria-busy={resource.retrying || undefined}
                >
                  {resource.retrying ? '重试中' : '重试'}
                </Button>
              </AlertAction>
            </Alert>
          )}
          {secretError && (
            <Alert variant="destructive" className="shrink-0">
              <AlertTitle>隐藏题库加载失败</AlertTitle>
              <AlertDescription>{secretError}</AlertDescription>
            </Alert>
          )}
          {secretPreparation && (
            <Alert className="quiz-secret-preload-notice shrink-0" role="status" aria-live="polite">
              <Spinner aria-hidden="true" />
              <AlertTitle>正在准备隐藏题库与图片尺寸</AlertTitle>
            </Alert>
          )}
          {!filtersOpen && filters}
          <ContentFrame
            className="quiz-question-card overflow-hidden"
            data-question-type={current?.type || 'choice'}
            data-answer-result={result || 'pending'}
            data-preparing={quizInteractionLocked || undefined}
            aria-busy={quizInteractionLocked || undefined}
          >
            <CardHeader className="quiz-question-header shrink-0 rounded-none border-b">
              <div className="quiz-kind flex min-w-0 items-center gap-2">
                {current && (
                  <>
                    <QuestionIcon className="size-4 shrink-0" aria-hidden="true" />
                    <Badge className="quiz-question-type-badge" variant="outline">
                      {TYPE_LABELS[current.type]}
                    </Badge>
                    <span className="text-meta font-medium">{CONTENT_LABELS[current.content]}</span>
                  </>
                )}
              </div>
              <span
                className="quiz-source-reference truncate text-meta text-muted-foreground"
                title={sourceLabel}
              >
                {sourceLabel}
              </span>
              <div className="quiz-score grid gap-1.5 text-right text-meta tabular-nums text-muted-foreground">
                <span>
                  正确 <strong>{score.correct}</strong> / {score.total}
                </span>
                <Progress
                  value={score.total ? (score.correct / score.total) * 100 : 0}
                  aria-label="答题正确率"
                />
              </div>
            </CardHeader>
            <CardContent className="quiz-question-content min-h-0 flex-1 p-0">
              {current ? (
                <ScrollArea key={current.id} className="h-full">
                  <div ref={questionAnchorRef} key={current.id} className="quiz-body">
                    <SectionHeading className="quiz-question-prompt text-foreground">
                      {visiblePrompt}
                    </SectionHeading>
                    <QuestionSource question={current} revealed={Boolean(result)} />
                    {current.image && (
                      <div className="my-5">
                        <SecretImage path={current.image} />
                      </div>
                    )}
                    {current.content === 'secret' && (
                      <fieldset className="my-5 flex flex-wrap justify-center gap-2">
                        <legend className="sr-only">答案字数 {secretBoxes.length}</legend>
                        {secretBoxes.map((box, index) => (
                          <span
                            key={box.key}
                            className="quiz-secret-answer-box grid size-10 place-items-center rounded-md border bg-muted font-heading text-lg font-semibold"
                          >
                            {secretProgress[index] || ''}
                          </span>
                        ))}
                      </fieldset>
                    )}
                    {current.type === 'fill' ? (
                      <form onSubmit={submit} className="quiz-answers">
                        <Field>
                          <FieldLabel htmlFor="quiz-answer">填入完整答案（需完全相同）</FieldLabel>
                          <div className="flex min-w-0 items-center gap-2">
                            <Input
                              id="quiz-answer"
                              className={cn(
                                'quiz-answer-input h-11 min-w-0 disabled:opacity-100',
                                result === 'correct' && 'is-correct',
                                result === 'wrong' && 'is-wrong',
                              )}
                              value={input}
                              onChange={(event) => setInput(event.target.value)}
                              disabled={Boolean(result) || quizInteractionLocked}
                              aria-invalid={result === 'wrong' || undefined}
                              aria-describedby="quiz-answer-feedback"
                              autoComplete="off"
                              autoFocus={
                                !filtersOpen && !window.matchMedia('(pointer: coarse)').matches
                              }
                              placeholder="请输入挖空内容"
                            />
                            <Button
                              type="submit"
                              className={cn(
                                'quiz-submit-button h-11 disabled:opacity-100',
                                result === 'correct' && 'is-correct',
                                result === 'wrong' && 'is-wrong',
                              )}
                              disabled={!input.trim() || Boolean(result) || quizInteractionLocked}
                              aria-describedby="quiz-answer-feedback"
                            >
                              {result ? (
                                <>
                                  {result === 'correct' ? <Check /> : <X />}
                                  已提交
                                </>
                              ) : (
                                '提交'
                              )}
                            </Button>
                          </div>
                        </Field>
                      </form>
                    ) : (
                      <div className="quiz-answers quiz-options grid gap-2">
                        {current.choices.map((choice, index) => {
                          const isAnswer = normalizeText(choice) === normalizeText(current.answer)
                          const isSelected = normalizeText(choice) === normalizeText(input)
                          return (
                            <Button
                              key={choice}
                              size="lg"
                              variant="outline"
                              className={cn(
                                'quiz-option h-auto min-h-13 min-w-0 justify-start px-3 py-2 text-left whitespace-normal disabled:opacity-100',
                                result && isAnswer && 'is-correct',
                                result && isSelected && !isAnswer && 'is-wrong',
                              )}
                              aria-pressed={isSelected}
                              disabled={Boolean(result) || quizInteractionLocked}
                              onClick={() => {
                                setInput(choice)
                                answer(choice)
                              }}
                            >
                              <span className="quiz-option-label">
                                {result && isAnswer ? (
                                  <Check />
                                ) : result && isSelected && !isAnswer ? (
                                  <X />
                                ) : current.type === 'judge' ? (
                                  index === 0 ? (
                                    <Check />
                                  ) : (
                                    <X />
                                  )
                                ) : (
                                  String.fromCharCode(65 + index)
                                )}
                              </span>
                              <span>{filterProfanity(choice, hideProfanity)}</span>
                            </Button>
                          )
                        })}
                      </div>
                    )}
                  </div>
                </ScrollArea>
              ) : (
                <div className="grid h-full overflow-auto p-2 sm:p-4">
                  <EmptyState
                    title="当前筛选下没有可生成的题目"
                    description="请重新选择题型或题目内容；至少保留一个可生成组合。"
                  />
                </div>
              )}
            </CardContent>
            {current && (
              <CardFooter className="quiz-footer shrink-0 items-center gap-3 border-t bg-transparent">
                <div
                  id="quiz-answer-feedback"
                  className={cn(
                    'quiz-feedback-slot min-w-0 flex-1 text-sm leading-6',
                    !result && secretHint && 'quiz-result-progress',
                    result === 'correct' && 'quiz-result-correct',
                    result === 'wrong' && 'quiz-result-wrong',
                  )}
                  tabIndex={result || secretHint ? 0 : -1}
                >
                  <QuizAnswerFeedback
                    answer={visibleAnswer}
                    explanation={visibleExplanation}
                    result={result}
                    secretHint={visibleSecretHint}
                  />
                </div>
                <Button
                  className={cn('min-h-10', !result && 'invisible')}
                  onClick={next}
                  disabled={!result || quizInteractionLocked}
                  aria-hidden={!result || undefined}
                  inert={!result || undefined}
                >
                  下一题
                </Button>
              </CardFooter>
            )}
          </ContentFrame>
        </div>
      )}
    </div>
  )
}
