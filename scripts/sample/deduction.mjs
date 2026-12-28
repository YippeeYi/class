// Single-person entries keep the connection fixture's ring intact.
export const classmates=Array.from('春夏秋冬风雨雷电金木水火石竹云雪',(c,i)=>({
  id:'d'+i,name:'小'+c,role:'student',archive_id:'dea19503-d90e-48a0-9542-'+String(500+i).padStart(12,'0')
}))
export const events=classmates.flatMap(({id,name},i)=>{
  const authors=['d12','d13','d14','d15'].filter((_,bit)=>i&(1<<bit))
  if(i%3===0)authors.push('d5')
  return [i%2===0?id:'anon',...authors].map((author,j)=>({
    archive_id:'dea19503-d90e-48a0-9542-'+String(600+i*10+j).padStart(12,'0'),
    chapter:'main',hidden:false,record_date:'2025-04-'+String(i+1).padStart(2,'0'),
    visible_order:600+i*10+j,author,source_kind:'digital',record_kind:'entry',
    content:'[[person:'+id+'|'+name+']]在板报上画了第'+(j+1)+'幅校园速写。'+
      (i&2?'画了教室。':'')+(i&4?'旁边写着作业。':'')+(i&8?'画了篮球。':'')+
      (i%3===0?'[[author:d5|署名]]':'')+(i%4===1?'[[quote:sketch-'+i+'-'+j+'|留一块地方画树。]]':'')
  }))
})
