// Only the trusted maintenance process sees keys. Readers receive SQL projections.
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { buildQuestions, pickQuestion } from '../frontend/src/features/quiz/quiz-engine.ts'
import { buildGraph, explore, remainingPath, shuffled } from '../frontend/src/features/games/graph.ts'
import { archiveFacts, balancedFacts } from '../frontend/src/features/games/guess.ts'
import { recordStableKey } from '../frontend/src/lib/record-identity.ts'
import { stripMarkup, extractParticipantIds, extractMarkupReferences } from '../frontend/src/lib/markup.ts'
import { createAdminRequest, loadAdminDotEnv } from './admin-runtime.mjs'

export const blueprint = [
  { type:'choice', count:8, points:5 }, { type:'judge', count:2, points:5 },
  { type:'fill', count:2, points:5 }, { type:'links', count:2, points:10 },
  { type:'pair', count:2, points:10 },
]

function ordinary(records,people) {
  const bySource = new Map(records.map(r=>['record:'+recordStableKey(r),r]))
  return buildQuestions(records,people,[]).flatMap(template=>{
    const q=pickQuestion([template])
    const row=bySource.get(q.sourceId)
    if(!row || q.body.length<9 || q.body.length>420 || !q.answer.trim() ||
       q.answer.length>64 || q.choices.some(s=>s.length>80) || /\[\[|\]\]/.test(q.body))return []
    let body=q.body
    if(q.blankReference){
      if(!body.includes(q.answer))return []
      body=body.replaceAll(q.answer,'____')
    }
    if(q.sideText)body+='\n记录人　'+q.sideText
    if(q.type==='fill' && q.content==='author' && !/^[a-z]{2,8}$/i.test(row.author))return []
    if(q.content==='date' && body.includes(q.answer))return []
    const question={type:q.type,prompt:q.prompt,body,options:q.choices}
    const answer=q.choices.length ? String(q.choices.indexOf(q.answer)) : q.answer
    if(answer==='-1')return []
    return [{question,answer,group:row.archiveId,sources:[row.archiveId]}]
  })
}

const option = p=>({id:p.id,name:p.name})
// Preserve marked names even when an event falls near the end of a long record.
function excerpt(record){
  const body=stripMarkup(record.content).trim()
  if(body.length<=120)return body
  const spans=[]
  for(const marker of extractMarkupReferences(record.content).personMarkers){
    const name=stripMarkup(marker.label).trim()
    const i=body.indexOf(name)
    if(name&&i>=0)spans.push([Math.max(0,i-16),Math.min(body.length,i+name.length+16)])
  }
  let end=0,text=''
  for(const [left,right] of spans.sort((a,b)=>a[0]-b[0])){
    if(right<=end)continue
    text+=(left>end?'…':'')+body.slice(Math.max(left,end),right)
    end=right
  }
  return text && text.length<=220 ? text+(end<body.length?'…':'') : ''
}

function connections(graph,random){
  const list=[]
  const ids=[...graph.appearances.keys()]
  const marked=new Map()
  for(const id of ids){
    for(const r of graph.appearances.get(id)){
      if(!marked.has(r))marked.set(r,[])
      marked.get(r).push(id)
    }
  }
  for(const start of shuffled(ids,random)){
    const {distances}=explore(graph,start)
    const goals=shuffled([...distances].filter(([,n])=>n>=2 && n<=4),random)
    for(const [end,steps] of goals.slice(0,5)){
      const route=remainingPath(graph,start,end,[])
      const rows=new Set(route.map(s=>s.record))
      const names=new Set([start,...route.map(s=>s.to)])
      // Include alternate shortest routes when they fit the fixed board.
      for(const mid of shuffled(graph.edges.get(start).keys(),random)){
        if(names.has(mid))continue
        const tail=remainingPath(graph,mid,end,[])
        if(tail.length!==steps-1)continue
        rows.add(graph.edges.get(start).get(mid)[0])
        names.add(mid)
        for(const edge of tail){rows.add(edge.record);names.add(edge.to)}
        break
      }
      for(const r of shuffled(marked.keys(),random)){
        if(rows.size>=steps+4)break
        const members=marked.get(r)
        if(members.length>=2 && members.some(id=>names.has(id)))rows.add(r)
      }
      for(const id of shuffled(ids,random)){
        if(names.size>=8)break
        names.add(id)
      }
      const fixed=shuffled(rows,random)
      const question={type:'links',start,end,steps,
        people:shuffled(names,random).map(id=>option(graph.names.get(id))),
        records:fixed.map((r,i)=>({number:i+1,date:r.date,body:excerpt(r)}))}
      if(question.records.some(r=>!r.body.trim()))continue
      const answer=route.flatMap(s=>[String(fixed.indexOf(s.record)),s.to]).slice(0,-1)
      list.push({question,answer,group:[start,end].sort().join('/'),sources:fixed.map(r=>r.archiveId),
        members:fixed.map(r=>marked.get(r).filter(id=>names.has(id)))})
    }
  }
  return list
}

// Enumerate injections, not just three independent best matches.
export function assignments(people,groups){
  const options=groups.map(group=>people.filter(p=>group.every(f=>f.evidence.has(p))))
  const answers=[]
  for(const a of options[0])for(const b of options[1])for(const c of options[2]){
    if(a!==b&&b!==c&&a!==c)answers.push([a,b,c])
  }
  return answers
}

function pairings({students,facts},random){
  const items=new Map()
  if(students.length<5)return []
  for(let draw=0;draw<240&&items.size<40;draw++){
    const people=shuffled(students,random).slice(0,6)
    // A frozen clue must have a record source. Profile-only hints belong to free play.
    const questions=balancedFacts(people,facts.filter(f=>f.category!=='profile'),random)
    const eligible=people.map(p=>{
      const group=[]
      let matching=people
      for(const f of shuffled(questions,random)){
        if(group.some(g=>g.category===f.category))continue
        if(!f.evidence.has(p))continue
        const next=matching.filter(x=>f.evidence.has(x))
        if(next.length<matching.length){
          group.push(f)
          matching=next
        }
        if(matching.length===1||group.length===3)break
      }
      return group
    }).filter(g=>g.length>=2)
    if(eligible.length<3)continue
    const groups=shuffled(eligible,random).slice(0,3)
    const clues=groups.flat()
    if(new Set(clues.map(f=>f.category)).size<4 || clues.filter(f=>f.category==='contact').length>2)continue
    const solutions=assignments(people,groups)
    if(solutions.length!==1)continue
    const answer=solutions[0].map(p=>p.id)
    const group='pair:'+answer.slice().sort().join('/')
    const sources=groups.flatMap((fs,i)=>fs.flatMap(f=>f.evidence.get(solutions[0][i]).map(r=>r.archiveId)))
    const question={type:'pair',people:people.map(option),clues:groups.map(fs=>fs.map(f=>f.text))}
    items.set(group,{question,answer,group,sources:[...new Set(sources)]})
  }
  return [...items.values()]
}

export function compileBank(input,random=Math.random){
  const rows=input.records.filter(r=>r.archiveId&&r.chapter==='main'&&r.hidden===false && r.content)
  const ids=new Set(rows.flatMap(r=>extractParticipantIds(r.content)))
  const people=input.people.filter(p=>p.name && (ids.has(p.id)||ids.has(p.archiveId)))
  const graph=buildGraph(rows,people,false)
  const pairs=pairings(archiveFacts(rows,input.people),random)
  const items=[...ordinary(rows,people),...connections(graph,random),...pairs]
  for(const section of blueprint){
    if(new Set(items.filter(i=>i.question.type===section.type).map(i=>i.group)).size<section.count)
      throw Error('Insufficient distinct sources for '+section.type)
  }
  return {version:randomUUID(),rules:blueprint,items}
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  if(process.argv.length>3 || (process.argv[2] && process.argv[2]!=='--install'))throw Error('Expected --install or no arguments')
  await loadAdminDotEnv(process.cwd())
  const {SUPABASE_URL:url,SUPABASE_SERVICE_ROLE_KEY:serviceRoleKey}=process.env
  if(!url||!serviceRoleKey)throw Error('Missing local admin configuration')
  const request=createAdminRequest({url,serviceRoleKey})
  const rpc=body=>request('/rest/v1/rpc/manage_exam_bank',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  const bank=compileBank(await rpc({bank:null}))
  console.log('Candidate bank',bank.version,bank.items.length)
  if(process.argv[2]==='--install'){
    const result=await rpc({bank})
    if(result!==bank.version)throw Error('Unexpected bank version')
    console.log('Installed for future papers only.')
  }
}
