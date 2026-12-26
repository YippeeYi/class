import assert from 'node:assert/strict'
import { buildGraph, connectionRound, explore, moves } from '../frontend/src/features/games/graph.ts'
import { compareGuess, guessRound, roster } from '../frontend/src/features/games/guess.ts'
import { insertEvent, maskedText, timelineRound } from '../frontend/src/features/games/chronology.ts'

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
const undated=['','2024','2024-04','2025-02-29','2024-04-31','2024-13-03'].map(date=>({...ab,date,writtenDate:'2024-01-01'}))
assert.equal(timelineRound(undated,false).length,0)
assert.equal(timelineRound(records,false).some(r=>r.hidden),false)
assert.equal(timelineRound(records,true).some(r=>r.hidden),true)
const many=Array.from({length:25},(_,i)=>row(i,[],'2024-02-29'))
assert.equal(new Set(timelineRound(many,false)).size,10)
const first=row('1',[],'2024-01-01'),last=row('3',[],'2024-12-31')
for(const position of [0,1,2,3,4]){
  const result=insertEvent([first,ab,ab,last],row('new',[]),position)
  assert.equal(result.correct,position>=1 && position<=3)
  assert.deepEqual(result.timeline.map(r=>r.date),[first.date,ab.date,ab.date,ab.date,last.date])
}
for(const date of ['2024年1月10日','2024 年 1 月 10 日','2024 / 01 / 10','二〇二四年一月十号','2024-01-10','1/10','１月１０日','周三','星期四']){
  assert.equal(maskedText({content:'[[red:'+date+']]活动'}),'〔日期〕活动')
}
console.log('Game rules passed: scoped evidence, solvable paths, deductions, date masking, exact days and ties.')
