import assert from 'node:assert/strict'
import { buildGraph, connectionRound, explore, moves } from '../frontend/src/features/games/graph.ts'
import { compareGuess, guessRound, roster } from '../frontend/src/features/games/guess.ts'
import { sampleArchive, people as samplePeople } from './sample/archive.mjs'

const people = Array.from('abcdefg', id=>({id,archiveId:'uuid-'+id,name:'合成'+id,role:id==='f'?'teacher':'student'}))
const row = (id,ids,date='2024-01-10',hidden=false)=>({
  id, date, hidden, author:'g',content: ids.map(p=>'[[person:'+p+'|同学]]').join('')+'活动'+id,
})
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
assert.equal(connectionRound(buildGraph([ab],people,false)).length,1)
for(let i=0;i<50;i++){
  const path=connectionRound(graph,()=>i/50)
  const start=path[0].from, goal=path.at(-1).to
  assert.ok(path.length>=2 && path.length<=4)
  assert.equal(explore(graph,start).distances.get(goal),path.length)
  path.forEach(({to,record},j)=>assert.ok(moves(graph,start,goal,path.slice(0,j)).get(record).includes(to)))
}

const students=roster(graph)
assert.deepEqual(students.map(s=>s.person.id),['a','b','c','d','e'])
assert.equal(roster(full).length,6)
assert.equal(guessRound([]),null)
for(let i=0;i<students.length;i++){
  const {target,possible,evidence}=guessRound(students,undefined,()=>i/students.length)
  assert.ok(possible.length>1 && possible.includes(target))
  assert.ok(target.records.includes(evidence) && !evidence.hidden)
  assert.notEqual(guessRound(students,target).target,target)
  for(const other of students.filter(s=>s!==target)){
    const result=compareGuess(graph,other,target,possible)
    assert.ok(result.remaining.includes(target) && !result.remaining.includes(other))
    assert.equal(result.shared,other.records.filter(r=>target.records.includes(r)).length)
  }
}
const feedback=compareGuess(graph,students[0],students[3],students)
assert.deepEqual([feedback.distance,feedback.overlap,feedback.direction],[3,0,-1])

const sample=sampleArchive(false).tables.class_archive_records
for(const rows of [sample,sample.filter(row=>row.chapter==='main')]){
  const preview=buildGraph(rows,samplePeople,false)
  for(let i=0;i<20;i++)assert.ok(connectionRound(preview,()=>i/20).length>=2)
}

const facts=roster(buildGraph(sample.map(r=>({...r,date:r.record_date||''})),samplePeople,false))
for(let i=0;i<4;i++){
  const {target,possible,clue}=guessRound(facts,undefined,()=>i/4)
  assert.ok(target.records.length>=2 && possible.length>=2)
  let left=possible
  const used=[clue]
  for(const other of facts.filter(o=>o!==target)){
    const {hint,remaining}=compareGuess(buildGraph(sample,samplePeople,false),other,target,left,used,used.length)
    assert.ok(remaining.includes(target) && remaining.every(s=>left.includes(s)))
    if(hint){
      assert.ok(!used.includes(hint.text) && !hint.text.includes(target.person.name))
      assert.ok(target.records.includes(hint.record))
      used.push(hint.text)
    }
    left=remaining
  }
  assert.deepEqual(left,[target])
}
assert.equal(guessRound(students.slice(-2)),null)
const pair=compareGuess(graph,students[0],students[2],students)
assert.equal(pair.common,'合成b')
assert.equal(pair.last,'更晚')
assert.ok(pair.surname && pair.length && pair.letter)
assert.ok(!JSON.stringify([...students[0].facts.keys()]).includes('2025-12'))

const twins=roster(buildGraph([row('both',['a','b']),row('again',['a','b'],'2024-04')],people,false))
assert.equal(guessRound(twins),null,'sharing every record cannot set a fair target')
console.log('Game rules passed: scoped evidence, solvable paths and deductions.')
