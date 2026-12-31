import assert from 'node:assert/strict'
import { buildGraph, connectionChoices, connectionRound, explore, branches as exits, legalMove, moves, remainingPath, sharesRecord } from '../frontend/src/features/games/graph.ts'
import { archiveFacts, guessRound, partitions, plan } from '../frontend/src/features/games/guess.ts'
import {buildQuestions,pickQuestion} from '../frontend/src/features/quiz/quiz-engine.ts'
import {classmates,events} from './sample/deduction.mjs'
import { sampleArchive, people as samplePeople } from './sample/archive.mjs'

const people = Array.from('abcdefg', id=>({id,archiveId:'uuid-'+id,name:'合成'+id,role:id==='f'?'teacher':'student'}))
const row = (id,ids,date='2024-01-10',hidden=false)=>({
  id, date, hidden, author:'g',content: ids.map(p=>'[[person:'+p+'|同学]]').join('')+'活动'+id,
})
const scoped=['main','continuation','message','supplement'].flatMap((kind,i)=>[false,true].map(hidden=>{
 const key=kind+Number(hidden)
 return {...row(key,['a','b'],'2025-04-0'+(i+1),hidden),archiveId:key,author:'c',
  ...(i<2?{chapter:kind}:{recordType:kind}),
  content:'[[person:a|甲]][[person:b|乙]]'+key+'[[quote:q|原话'+key+']][[anno:注释内容|注]][[hide:[[person:d|私密]]]]'}
}))
for(const full of [false,true]){
 const expected=scoped.filter(r=>full||!r.hidden)
 const quiz=buildQuestions(scoped,people,[],full)
 const g=buildGraph(scoped,people,full)
 assert.deepEqual(g.edges.get('a').get('b'),expected)
 assert(!g.edges.has('c')&&!g.edges.has('d'))
 for(const r of scoped){
  const qs=quiz.filter(q=>q.sourceId.split(':').at(-1)===r.archiveId)
  const facts=archiveFacts([r],people,full)
  if(!expected.includes(r)){assert(!qs.length&&!facts.students.length);continue}
  for(const kind of ['author','person','quote'])assert(qs.some(q=>q.content===kind))
  assert.equal(facts.students.length,2)
  assert(facts.facts.some(f=>f.id==='author'&&f.evidence.get(people[2])?.includes(r)))
  assert(!qs.some(q=>q.answer==='私密'))
  if(r.recordType==='message')assert(!qs.some(q=>q.content==='date'))
 }
}
const variants=Array.from({length:15},(_,i)=>({id:String(i),sourceId:String(i%5),type:'fill',content:'person'}))
const recent=[]
for(let i=0;i<30;i++){
  const next=pickQuestion(variants,()=>0,recent.slice(-12))
  assert(!recent.slice(-4).some(q=>q.sourceId===next.sourceId))
  assert(!recent.slice(-12).some(q=>q.id===next.id))
  recent.push(next)
}
assert.equal(new Set(recent.map(q=>q.id)).size,15)
assert.equal(pickQuestion([variants[0]],()=>0,variants).id,'0')
assert.equal(pickQuestion([variants[0],variants[5]],()=>0,[variants[0]]).id,'5')
const ab = row('ab',['a','uuid-a','uuid-b','unknown'])
const records = [
  ab,row('ab2',['b','a']),row('bc',['b','c']),row('cd',['c','d'],'2024-02-20'),
  row('ae',['a','e']),row('af',['a','f']),row('private',['a','d','g'],'2025-12-01',true),
  {...row('only',['a']),content:'[[hide:[[person:g|隐去]]]]'},
]
const graph=buildGraph(records,people,false)
const full=buildGraph(records,people,true)
assert.equal(graph.edges.get('a').has('a'),false)
assert.equal(graph.edges.get('b').get('a').length,2)
assert.equal(graph.appearances.has('g'),false)
assert.equal(graph.appearances.has('unknown'),false)
assert.equal(explore(graph,'d').distances.get('a'),3)
assert.equal(explore(full,'d').distances.get('a'),1)
assert.equal(moves(graph,'a','d',[]).size,2)
assert.deepEqual(moves(graph,'a','d',[]).get(ab),['b'])
assert.equal(moves(graph,'a','d',[{from:'a',to:'b',record:ab}]).has(ab),false)
assert.deepEqual(connectionRound(buildGraph([],people,false)),[])
assert.deepEqual(connectionRound(buildGraph([ab],people,false)),[])
const ring=buildGraph(['ab','bc','cd','de','ef','fg','ga'].map(s=>row(s,[...s])),people,false)
assert.deepEqual(connectionRound(graph),[],'a tree has no pair with two viable branches at each end')
for(let i=0;i<50;i++){
  const path=connectionRound(ring,()=>i/50)
  const start=path[0].from, goal=path.at(-1).to
  assert.ok(path.length>=2 && path.length<=6)
  assert.equal(explore(ring,start).distances.get(goal),path.length)
  path.forEach(({to,record},j)=>assert.ok(moves(ring,start,goal,path.slice(0,j)).get(record).includes(to)))
}

// Ten equally spaced people. Duplicate records change path counts, never pair odds.
const ten=Array.from('0123456789',id=>({id,name:'同学'+id,role:'student'}))
const cycle=buildGraph([...ten.map(({id},i)=>row(id,[id,ten[(i+1)%10].id])),
  ...Array.from({length:10},(_,i)=>row('duplicate'+i,['0','1']))],ten,false)
let sampleSeed=709
const randomRoute=()=> (sampleSeed=sampleSeed*16807%2147483647)/2147483647
const frequencies={}, endpoints=new Map()
for(let i=0;i<20000;i++){
  const route=connectionRound(cycle,randomRoute)
  const key=[route[0].from,route.at(-1).to].sort().join()
  endpoints.set(key,(endpoints.get(key)??0)+1)
  frequencies[route.length]=(frequencies[route.length]??0)+1
}
assert.equal(endpoints.size,35)
for(const [distance,weight] of Object.entries({2:100,3:160,4:180,5:50}))
  assert(Math.abs(frequencies[distance]/20000-weight/490)<0.012)
console.log('Free links, 20,000 seeded draws across 35 endpoint groups',frequencies)

const single = buildGraph([ab,records[2]],people,false)
assert.equal(connectionRound(single).length,0)
assert.deepEqual(connectionRound(single,()=>0,connectionRound(single)),[])
const prior = connectionRound(ring,()=>0)
const changed = connectionRound(ring,()=>0,prior)
assert.notDeepEqual([prior[0].from,prior.at(-1).to].sort(),[changed[0].from,changed.at(-1).to].sort())
const bridge = row('bridge',['a','b','e'])
const fork = buildGraph([...records,bridge,row('ec',['e','c'])],people,false)
const initial = connectionChoices(fork,'a','d',[],()=>0.99)
assert.ok(initial.people.includes('b') && initial.people.includes('e'))
assert.ok(initial.records.includes(bridge))
assert.ok(sharesRecord(fork,'a','b',{...bridge}))
assert.ok(sharesRecord(fork,'a','e',bridge))
assert.ok(!sharesRecord(fork,'a','e',ab))
assert.ok(!sharesRecord(fork,'a','b',records[2]))
assert.deepEqual(remainingPath(graph,'a','d',[]).map(step=>step.to),['b','c','d'])
assert.deepEqual(remainingPath(full,'a','d',[]).map(step=>step.to),['d'])
assert.deepEqual(remainingPath(graph,'a','d',[{from:'a',to:'f',record:records[5]}]),[])
assert.equal(connectionChoices(buildGraph([ab],people,false),'a','b',[]).records.length,1)
assert.deepEqual(connectionChoices(buildGraph([],people,false),'a','b',[]),{people:[],records:[]})

// Exercise every offered pair recursively, including alternative evidence and detours.
function checkTurns(g,path,random) {
  const current=path.at(-1)?.to ?? 'a'
  if(current==='d')return
  const choices=connectionChoices(g,'a','d',path,random)
  assert.ok(choices.people.length<=4 && choices.records.length<=6)
  assert.equal(new Set(choices.people).size,choices.people.length)
  assert.equal(new Set(choices.records.map(r=>r.id)).size,choices.records.length)
  assert.ok(choices.records.every(r=>!r.hidden && choices.people.some(to=>sharesRecord(g,current,to,r))))
  assert.ok(choices.people.every(to=>choices.records.some(r=>sharesRecord(g,current,to,r))))
  const visited=new Set(['a',...path.map(step=>step.to)])
  const answer=remainingPath(g,'a','d',path)
  assert.equal(answer.at(-1)?.to,'d')
  assert.ok(choices.people.includes(answer[0].to))
  let accepted=0
  for(const to of choices.people){
    assert.ok(!visited.has(to) && to!=='g')
    for(const record of choices.records){
      const pair=sharesRecord(g,current,to,record)
      assert.equal(pair,g.appearances.get(current).includes(record) && g.appearances.get(to).includes(record))
      if(!pair||!legalMove(g,'a','d',path,to,record))continue
      accepted++
      checkTurns(g,[...path,{from:current,to,record}],random)
    }
  }
  assert.ok(accepted>0)
}
for(const g of [graph,fork])for(const n of [0,0.2,0.5,0.99])checkTurns(g,[],()=>n)

const branches=buildGraph(['ab','bd','ac','ce','ed','af','fg','ge'].map(k=>row(k,[...k])),people,false)
const orders=new Set()
for(const n of [0,0.25,0.99]){
 const choices=connectionChoices(branches,'a','d',[],()=>n)
 orders.add(choices.people.join())
 assert.deepEqual(choices.people.sort(),['b','c','f'])
}
assert(orders.size>1)
const dense=buildGraph(Array.from({length:9},(_,i)=>row(String(i),['a','b'])),people,false)
assert.equal(connectionChoices(dense,'a','b',[]).records.length,6)
for(const length of [3,5,6,8]){
 const chain=Array.from({length:length+1},(_,i)=>({id:String(i),name:'同学'+i}))
 const g=buildGraph(chain.slice(1).map((p,i)=>row(String(i),[String(i),p.id])),chain,false)
 assert.equal(explore(g,'0').distances.get(String(length)),length)
 assert.deepEqual(connectionRound(g,()=>0),[])
 assert.equal(remainingPath(g,'0',String(length),[]).length,length)
}
const sample=sampleArchive(false).tables.class_archive_records
for(const rows of [sample,sample.filter(row=>row.chapter==='main')]){
  const preview=buildGraph(rows,samplePeople,false)
  const canPlay=[...preview.edges.keys()].some(a=>[...preview.edges.keys()].some(b=>
    a!==b&&!preview.edges.get(a).has(b)&&exits(preview,a,b).size>=2&&exits(preview,b,a).size>=2))
  for(let i=0;i<20;i++)assert.equal(connectionRound(preview,()=>i/20).length>=2,canPlay)
}

const clique=row('abc',['a','b','c'])
const cd=row('cd',['c','d']),bc=row('bc',['b','c'])
const trap=buildGraph([clique,cd,row('dead',['a','e'])],people,false)
assert.equal(exits(trap,'a','d').size,1)
assert.equal(legalMove(trap,'a','d',[],'b',clique),false)
const escape=buildGraph([clique,cd,bc],people,false)
const moved=[{from:'a',to:'b',record:{...clique}}]
assert(legalMove(escape,'a','d',[],'b',clique))
assert(!legalMove(escape,'a','d',moved,'c',clique))
assert.deepEqual(connectionChoices(escape,'a','d',moved).records,[bc])
assert.deepEqual(remainingPath(escape,'a','d',moved).map(s=>s.record),[bc,cd])
assert.equal(exits(escape,'d','a').size,1)
assert.equal(exits(escape,'a','d').size,2)
assert.deepEqual(connectionChoices(escape,'a','d',remainingPath(escape,'a','d',[])),{people:[],records:[]})
const walkLong=[]
for(const id of 'gfedc'){
  const current=walkLong.at(-1)?.to??'a'
  const record=ring.edges.get(current).get(id)[0]
  assert(legalMove(ring,'a','c',walkLong,id,record))
  walkLong.push({from:current,to:id,record})
}
assert(walkLong.length>Math.max(...explore(ring,'a').distances.values()))
const pool=archiveFacts([...events,...records], [...classmates,...people])
assert(!pool.students.some(p=>p.id==='g'||p.id==='f'))
assert.equal(guessRound(archiveFacts(records,people)),null)
assert.equal(guessRound(archiveFacts(events.slice(0,2),classmates)),null)
const paired=archiveFacts([ab,records[1]],people).facts.find(f=>f.id==='peer:b')
assert.equal(paired.evidence.get(people[0]).length,2)
assert.equal(paired.referenceId,'b')
const factEvidence=group=>new Map(group.map(p=>[p,[ab]]))
const self={id:'self',text:'本人',evidence:factEvidence(people.slice(0,3))}
assert.deepEqual(partitions(people,[
  {...self,id:'peer:b',referenceId:'b'},
  {...self,id:'writer:a',referenceId:'a',evidence:factEvidence(people.slice(3))},self,
]),[self])
const clean=archiveFacts(events,classmates)
for(let i=0;i<32;i++){
  const round=guessRound(clean)
  assert(round)
  const {people:board,menu,target}=round
  assert(board.length>=8&&board.length<=10&&board.includes(target))
  assert(menu.every(f=>!board.some(p=>p.id===f.referenceId)))
  assert(menu.length>=5)
  assert(new Set(menu.map(f=>f.category)).size>=4)
  assert(menu.filter(f=>f.category==='contact').length*3<=menu.length)
  assert.equal(new Set(menu.map(f=>f.id)).size,menu.length)
  assert(menu.filter(f=>f.id.startsWith('writer:')).length<=1)
  const masks=menu.map(f=>board.filter(p=>f.evidence.has(p)))
  assert(masks.every(v=>v.length>=2&&v.length<=board.length-2))
  assert.equal(new Set(masks.map(m=>board.map(p=>Number(m.includes(p)===m.includes(board[0]))).join(''))).size,menu.length)
  assert(plan(board,menu,4))
  assert(menu.filter(f=>f.id.startsWith('peer:')).length<=1)
  const walk=(group,tree,used=[])=>{
    if(group.length===1)return
    const f=tree.shift()
    assert(f && used.length<4)
    if(used.length<3)assert(!used.includes(f.category))
    for(const yes of [true,false])walk(group.filter(p=>f.evidence.has(p)===yes),tree,[...used,f.category])
  }
  walk(board,plan(board,menu))
  assert.notEqual(guessRound(clean,target).target,target)
}
const evidence=archiveFacts([
  {...ab,author:'a',recordType:'supplement',content:ab.content+'教室[[hide:运动会]][[quote:sample|大家好]]'},
  {...ab,chapter:'continuation',content:ab.content+'班会'},
  {...ab,hidden:true,content:ab.content+'食堂'},
],people.map((p,i)=>i? p:{...p,alias:'笔名'}))
assert(evidence.facts.some(f=>f.id==='signed-supplement'))
assert(evidence.facts.some(f=>f.id==='alias' && f.category==='profile'))
assert.deepEqual(evidence.facts.filter(f=>f.category==='topic').map(f=>f.text),['出现在提到“教室”的记录中','出现在提到“班会”的记录中'])
assert(evidence.facts.some(f=>f.id==='quote' && f.category==='form'))
assert(!evidence.facts.some(f=>/说过|发言|参加过|他的名言/.test(f.text)))
const fixed=guessRound(clean,undefined,()=>0)
const other=guessRound(clean,fixed.target,()=>0)
assert.notEqual(other.target,fixed.target)
assert.deepEqual(other.menu.map(f=>f.id),fixed.menu.map(f=>f.id))
assert.deepEqual(other.people,fixed.people)
const twins=archiveFacts(classmates.map(p=>({author:'',content:'[[person:'+p.id+'|同学]]'})),classmates)
assert.equal(guessRound(twins),null)
console.log('Game rules passed: scoped evidence, solvable paths, distinct facts and four-question decision trees.')
