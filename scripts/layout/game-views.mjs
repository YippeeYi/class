import assert from 'node:assert/strict'

// Allow zero-offset focus and border rings, but no displaced or blurred shadows.
export async function flat(controls){
  const shadows=await controls.evaluateAll(nodes=>nodes.filter(el=>el.getClientRects().length).flatMap(el=>{
    const shadow=getComputedStyle(el).boxShadow
    return [...shadow.matchAll(/(-?[\d.]+)px (-?[\d.]+)px (-?[\d.]+)px/g)]
      .some(([,x,y,blur])=>Number(x)||Number(y)||Number(blur))?[shadow]:[]
  }))
  assert.deepEqual(shadows,[])
}

export async function stablePress(page,control){
  await control.hover()
  const geometry=()=>control.evaluate(async el=>{
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
    await Promise.all(el.getAnimations().map(a=>a.finished.catch(()=>{})))
    const {scale,translate,transform,borderWidth,fontWeight}=getComputedStyle(el)
    const {x,y,width,height}=el.getBoundingClientRect()
    return [scale,translate,transform,borderWidth,fontWeight,x,y,width,height,el.scrollHeight]
  })
  const before=await geometry()
  await page.mouse.down()
  try {
    assert.deepEqual(await geometry(),before)
    await flat(control)
  } finally {
    await page.mouse.move(0,0)
    await page.mouse.up()
  }
}

export async function checkFill(input){
  await input.focus()
  for(const text of ['', '中文', 'Example']){
    await input.fill(text)
    const box=await input.evaluate(el=>{
      const s=getComputedStyle(el)
      return [el.offsetHeight,...[s.paddingTop,s.paddingBottom,s.borderTopWidth,s.borderBottomWidth,s.lineHeight].map(parseFloat)]
    })
    const [height,top,bottom,start,end,line]=box
    assert.equal(height,44)
    assert.equal(top,bottom)
    assert.equal(top+bottom+start+end+line,height)
  }
  await input.dispatchEvent('keydown',{key:'Enter',isComposing:true,bubbles:true})
  assert.equal(await input.inputValue(),'Example')
  assert(await input.isEditable())
  await input.press('Shift+Enter')
  assert.equal(await input.inputValue(),'Example\n')
  assert(await input.evaluate(el=>el.offsetHeight>44 && el.offsetHeight<160))
  await input.fill('长答案\n'.repeat(12))
  assert(await input.evaluate(el=>el.offsetHeight===160 && el.scrollHeight>el.clientHeight))
  await input.fill('')
}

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
