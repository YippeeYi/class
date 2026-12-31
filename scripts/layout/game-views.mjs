export async function compareSidebars(page,capture,name){
  const original=page.viewportSize()
  const toggle=page.getByRole('button',{name:'切换侧栏'})
  const settled=()=>page.evaluate(async()=>{
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
    await Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations===1).map(a=>a.finished.catch(()=>{})))
  })
  for(const width of [1280,1440]){
    await page.setViewportSize({width,height:original.height})
    for(const state of ['collapsed','expanded']){
      await toggle.click()
      await page.locator('[data-slot=sidebar][data-state='+state+']').waitFor()
      await settled()
      await capture(name+'-sidebar-'+state+'-'+width)
    }
  }
  const body=page.locator('.quiz-body')
  if((process.env.GAME_SHOTS||process.env.EXAM_SHOTS)&&await body.count()){
    const height=await body.evaluate(el=>innerHeight+Math.max(0,el.scrollHeight-el.closest('[data-slot=scroll-area-viewport]').clientHeight))
    await page.setViewportSize({width:1440,height})
    await settled()
    await capture(name+'-sidebar-full-1440')
  }
  await page.setViewportSize(original)
  await settled()
}
