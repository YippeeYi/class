// Only the trusted maintenance process sees keys. Readers receive SQL projections.
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { buildQuestions, pickQuestion } from '../frontend/src/features/quiz/quiz-engine.ts'
import { buildGraph, explore, shuffled } from '../frontend/src/features/games/graph.ts'
import { archiveFacts, balancedFacts } from '../frontend/src/features/games/guess.ts'
import { recordStableKey } from '../frontend/src/lib/record-identity.ts'
import { parseQuizMarkup, previewText, connectionPreview, extractParticipantIds } from '../frontend/src/lib/markup.ts'
import { createAdminRequest, loadAdminDotEnv } from './admin-runtime.mjs'

export const blueprint = [
  { type:'choice', count:8, points:5 }, { type:'judge', count:2, points:5 },
  { type:'fill', count:2, points:5 }, { type:'links', count:2, points:10 },
  { type:'pair', count:2, points:10 },
]

// Blanks in the free quiz retain local answers for feedback. A paper never may.
function freeze(nodes) {
  return nodes.map(n=>{
    if(n.type==='blank')return {type:'text',value:'____'}
    if(n.type==='style')return {...n,children:freeze(n.children)}
    if(n.type==='table')return {...n,rows:n.rows.map(row=>row.map(freeze))}
    return n
  })
}
function content(nodes){
  const body=previewText(nodes)
  return nodes.some(n=>n.type!=='text') ? {body,preview:nodes} : {body}
}

function ordinary(records,people) {
  const bySource = new Map(records.map(r=>['record:'+recordStableKey(r),r]))
  return buildQuestions(records,people,[]).flatMap(template=>{
    const q=pickQuestion([template])
    const row=bySource.get(q.sourceId)
    if(!row || q.body.length<9 || q.body.length>420 || !q.answer.trim() ||
       q.answer.length>64 || q.choices.some(s=>s.length>80) || /\[\[|\]\]/.test(q.body))return []
    const nodes=freeze(parseQuizMarkup(q.markupBody||q.body,q.blankReference))
    if(q.sideText)nodes.push({type:'text',value:'\n记录人　'+q.sideText})
    const projected=content(nodes)
    const body=projected.body
    if(q.blankReference&&(!body.includes('____')||body.includes(q.answer)))return []
    if(q.type==='fill' && q.content==='author' && !/^[a-z]{2,8}$/i.test(row.author))return []
    if(q.content==='date' && body.includes(q.answer))return []
    const question={type:q.type,prompt:q.prompt,...projected,options:q.choices}
    const answer=q.choices.length ? String(q.choices.indexOf(q.answer)) : q.answer
    if(answer==='-1')return []
    return [{question,answer,group:row.archiveId,sources:[row.archiveId]}]
  })
}

const option = p=>({id:p.id,name:p.name})
// Independent bounded BFS over only frozen choices, with record indices as answer values.
export function shortestPath({question:q,members}) {
  const queue=[{id:q.start,path:[]}]
  const seen=new Set([q.start])
  for(const {id,path} of queue){
    for(const [index,group] of members.entries()){
      if(!group.includes(id))continue
      for(const next of group){
        if(seen.has(next)||!q.people.some(p=>p.id===next))continue
        const route=[...path,String(index)]
        if(next===q.end)return route
        seen.add(next)
        if(route.length<11)queue.push({id:next,path:[...route,next]})
      }
    }
  }
  return null
}

function connections(graph,random){
  const list=[]
  const summaries=new Map()
  for(const [id,records] of graph.appearances){
    for(const row of records){
      if(!summaries.has(row)){
        const summary=content(connectionPreview(row.content))
        summaries.set(row,{summary,key:row.date+'|'+summary.body.replace(/\s/g,''),ids:[]})
      }
      summaries.get(row).ids.push(id)
    }
  }
  // Use actual markers and require both endpoint names in the visible prefix.
  const adjacency=new Map()
  for(const [row,{summary,ids}] of summaries){
    const visible=ids.filter(id=>summary.body.includes(graph.names.get(id).name))
    for(const id of visible)for(const to of visible){
      if(id===to)continue
      if(!adjacency.has(id))adjacency.set(id,new Map())
      const edges=adjacency.get(id)
      if(!edges.has(to))edges.set(to,[])
      edges.get(to).push(row)
    }
  }
  const scoped={...graph,edges:adjacency}
  for(const start of shuffled(adjacency.keys(),random)){
    const {distances,parents}=explore(scoped,start)
    const goals=shuffled([...distances].filter(([,n])=>n>=2&&n<=4),random)
    for(const [end,d] of goals.slice(0,8)){
      const route=[end]
      while(route[0]!==start)route.unshift(parents.get(route[0]).from)
      const back=explore(scoped,end,new Set([start]))
      const routes=[]
      // Try different first hops, including a detour one hop beyond their shortest continuation.
      for(const mid of shuffled(adjacency.get(start).keys(),random)){
        if(!back.distances.has(mid))continue
        for(const next of shuffled(adjacency.get(mid).keys(),random)){
          if(!back.distances.has(next))continue
          const chain=[start,mid,next]
          while(chain.at(-1)!==end)chain.push(back.parents.get(chain.at(-1)).from)
          if(chain.length>7||new Set(chain).size!==chain.length||chain.join()===route.join())continue
          routes.push(chain)
          if(routes.length>=48)break
        }
        if(routes.length>=48)break
      }
      routes.sort((a,b)=>Number(a.length===d+1)-Number(b.length===d+1))
      for(const alternate of routes){
        const ids=new Set([...route,...alternate])
        const rows=new Map()
        let valid=true
        for(const path of [route,alternate])for(let j=1;j<path.length;j++){
          const edges=adjacency.get(path[j-1]).get(path[j])
          const row=edges.find(r=>rows.get(summaries.get(r).key)===r)||
            shuffled(edges,random).find(r=>!rows.has(summaries.get(r).key))
          if(!row){valid=false;break}
          rows.set(summaries.get(row).key,row)
        }
        if(!valid||rows.size<3)continue
        const fixed=shuffled(rows.values(),random)
        const question={type:'links',start,end,maxSteps:6,
          people:shuffled(ids,random).map(id=>option(graph.names.get(id))),
          records:fixed.map((r,i)=>({number:i+1,date:r.date,...summaries.get(r).summary}))}
        const item={question,group:[start,end].sort().join('/'),sources:fixed.map(r=>r.archiveId),
          members:fixed.map(r=>summaries.get(r).ids.filter(id=>ids.has(id)))}
        // A third marked candidate outside the excerpt could hide a shorter route.
        // Reject that draw instead of silently dropping the real edge from grading.
        if(item.members.some((group,i)=>group.some(id=>
          !question.records[i].body.includes(graph.names.get(id).name))))continue
        const answer=shortestPath(item)
        if(!answer||answer.length<3||answer.length>11)continue
        if(![route,alternate].every(path=>path.slice(1).every((id,i)=>
          item.members.some(group=>group.includes(id)&&group.includes(path[i])))))continue
        list.push({...item,answer})
        break
      }
      if(list.length>=120)return list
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
  return {version:randomUUID(),grader:3,rules:blueprint,items}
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
