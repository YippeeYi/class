import assert from 'node:assert/strict'
import path from 'node:path'
import { createServer } from 'vite'
import { frontend, readFrontend } from './test-react-helpers.mjs'

const quiz = await readFrontend('src/pages/quiz-page.tsx') + await readFrontend('src/features/quiz/workspace.tsx')
const filterToggle = await readFrontend('src/components/archive/filter-toggle.tsx')
const engine = await readFrontend('src/features/quiz/quiz-engine.ts')
const markupContent = await readFrontend('src/components/archive/markup-content.tsx')
const styles = await readFrontend('src/styles/tailwind.css')
assert.match(engine, /type: 'choice'/, 'choice questions are missing')
assert.match(engine, /type: 'fill'/, 'fill questions are missing')
assert.match(engine, /type: 'judge'/, 'judge questions are missing')
assert.match(engine, /const sources = unique/, 'question sources must be selected uniformly')
assert.match(engine, /const contents = unique/, 'question content must be selected uniformly within a source')
assert.match(engine, /record.recordKind === 'date_entry'/, 'daily routine records must be excluded from quiz generation')
assert.match(engine, /personMarkers/, 'person questions must use the labels present in record markup')
assert.match(engine, /person\.aliases/, 'person aliases must remain available as choice distractors')
assert.match(engine, /dateChoicePool/, 'date questions must preserve the baseline distractor strategy')
assert.match(engine, /姓名拼音首字母/, 'author fill questions must ask for pinyin initials')
assert.match(engine, /judgeTemplate/, 'judge questions must be randomized from the source record')
assert.match(engine, /corrections/, 'judge questions must retain inline correction metadata')
assert.match(engine, /markupBody: record\.content\.trim\(\)/, 'quiz sources must retain shared markup')
assert.match(engine, /originalMarkup/, 'randomized judge questions must preserve safe layout markup')
assert.match(engine, /new Map\(questions\.map/, 'duplicate baseline sources must be collapsed')
assert.doesNotMatch(engine, /blankAnswer/, 'question state must not duplicate the selected display label')
assert.match(quiz, /normalizeText\(value\) === normalizeText\(current.answer\)/, 'answer normalization is missing')
assert.match(quiz, /buffer !== 'lamian'/, 'admin-only hidden quiz sequence was not preserved')
assert.match(quiz, /!admin\b/, 'hidden quiz data must be admin-gated')
assert.match(quiz, /loadQuizQuestions\(true\)/, 'secret questions must load only after unlock')
assert.match(quiz, /loadGameData\(full\)/)
assert.match(await readFrontend('src/services/data.ts'), /function loadRecordSet[\s\S]*loadSupplementalRecords\(\)[\s\S]*full \? loadSupplementalRecords\(\{ hidden: true/, 'scope must cover page entities')
assert.match(engine, /entryId = recordDisplayTitle\(record\)/, 'quiz source labels must use titles or dates')
assert.doesNotMatch(quiz, /fileName: item\.fileName/, 'quiz source labels must not expose supplement file names')
assert.match(quiz, /secretProgress/, 'secret fill questions must retain correct character positions')
assert.match(
  quiz,
  /loadQuizQuestions\(true\)[\s\S]*setSecret\(extra\)/,
  'the admin pool must become available after its data arrives',
)
assert.doesNotMatch(
  quiz,
  /preloadQuizImage|quizImagePreloadCache|preloadImageDimensionList/,
  'the dimension gate must not restore hidden original-image preloading',
)
assert.match(
  quiz,
  /useSignedAsset\(path, \{ variant: 'preview', width: 960 \}\)/,
  'an active hidden image must request only its compressed rendition',
)
assert.match(quiz, /<ImageViewer[\s\S]*initialUrl=\{resource\.src\}/, 'hidden images must reuse the shared large viewer')
assert.match(
  quiz,
  /useImageDimensions\(path, true, 960\)/,
  'secret images must reserve their intrinsic ratio before rendering the frame',
)
assert.match(quiz, /aspectRatio:/, 'secret image loading must use a stable frame')
assert.match(quiz, /pendingQuestionTop/, 'question changes must preserve the prompt viewport position')
assert.match(
  quiz,
  /pickQuestion\(candidates, Math.random, recent\)[\s\S]*setCurrent\(picked\)[\s\S]*setInput\(''\)[\s\S]*setResult\(null\)[\s\S]*setSecretProgress\(\[\]\)/,
  'moving to the next question must clear revealed answers, input, and secret progress together',
)
assert.match(quiz, /Intl\.Segmenter/, 'hidden answers must be split by grapheme clusters')
assert.match(quiz, /inputChars\.every/, 'hidden questions must require one fully correct attempt')
assert.match(quiz, /QuizMarkupContent/, 'question bodies must use the shared safe markup renderer')
assert.match(
  quiz,
  /blankReference=\{question\.blankReference\}/,
  'the selected person or quote entity and exact display label must reach the safe renderer',
)
assert.match(
  markupContent,
  /className="quiz-answer-blank-text" aria-hidden=\{!revealed\}>[\s\S]*\{answer\}/,
  'the same rendered answer glyphs must reserve the blank before and after reveal',
)
assert.doesNotMatch(
  markupContent,
  /Array\.from\(answer\)|quiz-blank-width/,
  'blank width must not be estimated from code-point count',
)
assert.match(
  styles,
  /\.quiz-answer-blank-text[\s\S]*color: transparent[\s\S]*\.quiz-answer-blank\.is-revealed \.quiz-answer-blank-text[\s\S]*color: currentColor/,
  'revealing an answer must only change paint, never layout geometry',
)
assert.match(markupContent, /parseQuizMarkup/, 'quiz prompts must use the shared AST safe mode')
assert.match(quiz, /全选可用/, 'the baseline reset-to-all filter action must be available')
assert.match(quiz, /data-question-type/, 'the question card must expose its current type for theming')
assert.match(styles, /data-question-type="fill"/, 'fill questions need a distinct low-saturation tone')
assert.match(styles, /data-question-type="judge"/, 'judge questions need a distinct low-saturation tone')
assert.match(
  quiz,
  /<ContentFrame\s+className="quiz-question-card overflow-hidden"/,
  'the question type surface must clip at the shared frame edge',
)
assert.match(
  await readFrontend('src/components/archive/content-frame.tsx'),
  /content-frame gap-0 py-0[\s\S]*min-h-0 flex-1/,
  'the shared frame must meet the card edge without a padding gap',
)
assert.match(quiz, /<ScrollArea key={id}/, 'each question must own an internal scroll viewport')
assert.match(quiz, /<CardFooter/, 'answer feedback and next-question controls must remain visible')
assert.doesNotMatch(
  quiz,
  /setSecret\(extra\)\s*setEnabledContent/,
  'unlocking the hidden pool must expose, but not automatically select, the hidden content filter',
)
assert.equal(
  (quiz.match(/<FilterToggle[\s\S]*?pressed=\{enabled(?:Types|Content)\.has\([^)]*\)\}/g) || [])
    .length,
  2,
  'question type and content filters must share the persistent filter toggle contract',
)
assert.match(filterToggle, /<Toggle[\s\S]*variant="outline"/, 'shared filters must compose the shadcn Toggle outline variant')

const vite = await createServer({
  configFile: false,
  root: frontend,
  resolve: { alias: { '@': path.join(frontend, 'src') } },
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'silent',
})
try {
  const { buildQuestions, pickQuestion } = await vite.ssrLoadModule(
    '/src/features/quiz/quiz-engine.ts',
  )
  const { fixedTimelineChartScale } = await vite.ssrLoadModule('/src/lib/timeline.ts')
  const { buildPieSectorPaths } = await vite.ssrLoadModule('/src/lib/stats.ts')
  const school = (id, date, extra = {}) => ({
    id, archiveId: id, content: `[[quote:q${id}|校内原话${id}]]`, author: 'p1',
    chapter: 'main', recordKind: 'entry', date, hidden: false, attachments: [], ...extra,
  })
  const sources = [
    ...[1, 2, 3, 4].map(i => school(String(i), '2021-10-0' + i)),
    school('year', '2021'), school('month', '2021-10'),
    school('after', '2031-04-11', { chapter: 'continuation' }),
    school('private', '2021-10-11', { hidden: true }),
    school('routine', '2021-10-12', { recordKind: 'date_entry' }),
  ]
  const ordinaryQuiz = buildQuestions(sources, [], sources.slice(-3).map(r => ({
    id: 'q' + r.id, recordFile: r.id, quote: '不参与题库' + r.id,
  })))
  assert.ok(ordinaryQuiz.some(q => q.type === 'choice' && q.content === 'quote'))
  assert.ok(ordinaryQuiz.some(q => q.content === 'date'))
  assert.doesNotMatch(JSON.stringify(ordinaryQuiz), /不参与题库|校内原话(private|routine)/)
  assert.match(JSON.stringify(ordinaryQuiz), /校内原话after/)
  for (const question of ordinaryQuiz.filter(q => q.content === 'date')) {
    for (const date of [question.answer, ...question.choices]) assert.match(date, /^(2021-10-0[1-4]|2031-04-11)$/)
  }
  const fullQuiz = JSON.stringify(buildQuestions(sources, [], [], true))
  assert.match(fullQuiz, /校内原话after/)
  assert.match(fullQuiz, /校内原话(private|routine)/)
  assert.doesNotMatch(fullQuiz, /校内原话routine/)
  const runtimeQuestions = [
    { id: 'a-person-choice', sourceId: 'a', content: 'person', type: 'choice' },
    { id: 'a-person-fill', sourceId: 'a', content: 'person', type: 'fill' },
    { id: 'a-quote-fill', sourceId: 'a', content: 'quote', type: 'fill' },
    { id: 'b-person-fill', sourceId: 'b', content: 'person', type: 'fill' },
    { id: 'c-date-choice', sourceId: 'c', content: 'date', type: 'choice' },
  ]
  const sequenceRandom = (values) => {
    let index = 0
    return () => values[index++ % values.length]
  }
  const sourceCounts = { a: 0, b: 0, c: 0 }
  const equalSourceRandom = sequenceRandom([0.01, 0, 0, 0.34, 0, 0, 0.67, 0, 0])
  for (let index = 0; index < 300; index += 1) {
    const picked = pickQuestion(runtimeQuestions, equalSourceRandom)
    sourceCounts[picked.sourceId] += 1
  }
  assert.deepEqual(sourceCounts, { a: 100, b: 100, c: 100 }, 'eligible sources need equal weight')
  assert.equal(
    pickQuestion(runtimeQuestions, () => 0).id,
    pickQuestion(runtimeQuestions, () => 0).id,
    'baseline sampling must not remove the previous question and distort source weights',
  )
  assert.deepEqual(fixedTimelineChartScale([0, 88], 100, 25), {
    max: 100,
    ticks: [0, 25, 50, 75, 100],
  })
  assert.deepEqual(fixedTimelineChartScale([126], 100, 25), {
    max: 150,
    ticks: [0, 25, 50, 75, 100, 125, 150],
  })
  const contiguousSectors = buildPieSectorPaths([
    { id: 'first', value: 1 },
    { id: 'second', value: 2 },
    { id: 'third', value: 3 },
  ])
  assert.equal(contiguousSectors.length, 3)
  const sectorStart = (path) => path.match(/^M 20 20 L (-?[\d.]+) (-?[\d.]+) A/)?.slice(1)
  const sectorEnd = (path) => path.match(/ 1 (-?[\d.]+) (-?[\d.]+) Z$/)?.slice(1)
  assert.deepEqual(
    sectorEnd(contiguousSectors[0].path),
    sectorStart(contiguousSectors[1].path),
    'adjacent daily pie sectors must reuse one exact SVG boundary',
  )
  assert.deepEqual(
    sectorEnd(contiguousSectors[2].path),
    sectorStart(contiguousSectors[0].path),
    'the final daily pie sector must close on the initial SVG boundary',
  )
  assert.match(
    buildPieSectorPaths([{ id: 'only', value: 4 }])[0].path,
    /A 19 19 0 1 1[\s\S]*A 19 19 0 1 1/,
    'single-author daily pies must render as one complete circle',
  )
  const centeredQuestions = buildQuestions(
    [
      {
        id: 'centered-record',
        fileName: 'centered-record.json',
        date: '2025-01-01',
        time: '',
        author: '甲',
        content: '[[center:请判断 [[person:p1|乙]] 的表现]]',
        attachments: [],
      },
    ],
    [
      { id: 'p1', name: '乙' },
      { id: 'p2', name: '丙' },
      { id: 'p3', name: '丁' },
      { id: 'p4', name: '戊' },
    ],
    [],
  )
  const centeredFill = centeredQuestions.find(
    (question) => question.content === 'person' && question.type === 'fill',
  )
  assert.match(
    centeredFill?.markupBody || '',
    /\[\[center:/,
    'center alignment markup must survive question generation',
  )
  assert.deepEqual(centeredFill?.blankReference, {
    kind: 'person',
    id: 'p1',
    label: '乙',
  })
  const originalRandom = Math.random
  Math.random = () => 0
  let identityQuestions
  try {
    identityQuestions = buildQuestions(
      [
        {
          id: 'identity-record',
          fileName: 'identity-record.json',
          date: '2025-01-02',
          time: '',
          author: '甲',
          content:
            '[[person:p1|乙]]和普通文字乙；[[person:p1|乙]][[person:p1|小乙]][[person:p2|乙]]。[[quote:q1|名言，甲。]]与普通文字名言，甲。；[[quote:q1|名言，甲。]][[quote:q2|名言，甲。]]',
          attachments: [],
        },
      ],
      [
        { id: 'p1', name: '乙', aliases: ['小乙'] },
        { id: 'p2', name: '乙' },
        { id: 'p3', name: '丙' },
        { id: 'p4', name: '丁' },
      ],
      [
        { id: 'q1', quote: '名言，甲。', content: '名言，甲。', recordFile: 'identity-record' },
        { id: 'q2', quote: '名言，甲。', content: '名言，甲。', recordFile: 'identity-record' },
        { id: 'q3', quote: '另一名言', content: '另一名言', recordFile: 'other' },
        { id: 'q4', quote: '第三名言', content: '第三名言', recordFile: 'other' },
        { id: 'q5', quote: '第四名言', content: '第四名言', recordFile: 'other' },
      ],
    )
  } finally {
    Math.random = originalRandom
  }
  const personTargets=identityQuestions.filter(q=>q.type==='fill'&&q.content==='person')
  assert.equal(new Set(personTargets.map(q=>q.id)).size,3)
  assert.equal(identityQuestions.filter(q=>q.content==='quote'&&q.type==='fill').length,2)
  assert(personTargets.every(q=>q.prompt==='原记录中被挖空的文字是什么？'))
  const {parseQuizMarkup,previewText}=await vite.ssrLoadModule('/src/lib/markup.ts')
  const blank=previewText(parseQuizMarkup(personTargets[0].markupBody,personTargets[0].blankReference))
  assert.match(blank,/____和普通文字乙；____小乙乙/)
  const long='Ab C，'.repeat(140)
  const expanded=buildQuestions([school('wide','2021-10-10',{content:'[[red:[[person:p1|'+long+']]]]与[[person:p1|小乙]] [[hide:[[person:private|不可见]]]]'})],
     ['小乙','同学','同学','小甲','小丙','小丁'].map((name,i)=>({name,id:'p'+(i+1)})),[])
  assert(expanded.some(q=>q.type==='fill'&&q.answer===long))
  assert(!expanded.some(q=>q.answer==='不可见'||q.choices.includes('不可见')))
  for(const q of expanded.filter(q=>q.type==='choice'))assert.equal(new Set(q.choices.map(x=>x.trim().toLowerCase())).size,4)
  const template=expanded.find(q=>q.type==='judge'&&q.content==='person')
  const changed=pickQuestion([template],()=>0)
  assert.equal(changed.answer,'错误')
  assert.notEqual(previewText(parseQuizMarkup(changed.markupBody,changed.blankReference)),previewText(parseQuizMarkup(changed.markupBody)))
  const conflict=buildQuestions([
    school('real1','2021-10-10',{author:'ab',content:'[[person:x|甲]]走进教室。'}),
    school('real2','2021-10-11',{author:'cd',content:'[[person:y|乙]]走进教室。'}),
    school('real3','2021-10-12',{author:'ef',content:'[[person:x|甲]]走进教室。'}),
  ],[{id:'x',name:'甲'},{id:'y',name:'乙'}],[])
  const proposed=conflict.find(q=>q.content==='person'&&q.type==='judge')
  assert.equal(pickQuestion([proposed],()=>0).answer,'正确')
  assert(!conflict.find(q=>q.content==='author'&&q.type==='judge').judgeTemplate.alternatives.includes('ef'))
  const identityPersonFill = identityQuestions.find(
    (question) => question.content === 'person' && question.type === 'fill',
  )
  const identityQuoteFill = identityQuestions.find(
    (question) => question.content === 'quote' && question.type === 'fill',
  )
  assert.deepEqual(identityPersonFill?.blankReference, {
    kind: 'person',
    id: 'p1',
    label: '乙',
  })
  assert.deepEqual(identityQuoteFill?.blankReference, {
    kind: 'quote',
    id: 'q1',
    label: '名言，甲。',
  })
} finally {
  await vite.close()
}

console.log('React quiz generation and timeline scale checks passed.')
