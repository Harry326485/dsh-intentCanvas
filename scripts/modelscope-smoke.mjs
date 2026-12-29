// Technical smoke test: real IntentService + ModelScope async API; no GUI/LLM automation.
// Set MODELSCOPE_API_KEY in the process environment. Never persist the key.
import { registerHooks } from 'node:module'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { resolve, join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL) {
    const ts = new URL(specifier.slice(0, -3) + '.ts', context.parentURL)
    if (existsSync(fileURLToPath(ts))) return nextResolve(ts.href, context)
  }
  return nextResolve(specifier, context)
}})
const { IntentService } = await import('../src/intent/service.ts')
const { applyMutation } = await import('../src/intent/operations.ts')
const { emptyDocument } = await import('../src/intent/model.ts')
const out = resolve('artifacts/modelscope-20261111')
await mkdir(out, { recursive: true })
const key = process.env.MODELSCOPE_API_KEY
const base = 'https://api-inference.modelscope.cn/'
const model = 'Qwen/Qwen-Image-2.1-Turbo'
const session = 'technical-four-turn-20261111'
const service = new IntentService({ home: join(out, 'isolated-home') })
const json = async (name, value) => writeFile(join(out, name), JSON.stringify(value, null, 2), 'utf8')
const safe = value => String(value).replaceAll(key || '__NO_KEY__', '[REDACTED]').replace(/Bearer\s+[^\s"']+/g, 'Bearer [REDACTED]')
const readJson = async name => { try { return JSON.parse(await readFile(join(out, name), 'utf8')) } catch (e) { if(e.code==='ENOENT') return undefined; throw e } }
const tag = (label, phrase, category, scope = 'style', locked = false) => ({ label, phrase, category, scope, locked })
const defaults = [
  tag('水彩', 'watercolor painting with visible paper texture', 'style', 'style', true),
  tag('低饱和暖色', 'low-saturation warm color palette', 'color', 'style', true),
  tag('柔和光线', 'soft diffused daylight', 'lighting'),
  tag('无文字', 'no text, no letters, no captions, no watermark', 'detail'),
]
const rounds = [
  {name:'fox',request:'儿童故事插画：一只狐狸站在森林入口。保持这组插画的水彩质感、低饱和暖色与柔和光线，画面不要文字。',tags:[tag('狐狸','one fox','subject','scene'),tag('森林入口','at the entrance to a forest','scene','scene')]},
  {name:'owl-river',request:'下一张同系列插画：主体换成河边的一只猫头鹰，保持系列风格，狐狸不再出现。',tags:[tag('猫头鹰','one owl, with no fox in the picture','subject','scene'),tag('河边','beside a river','scene','scene')]},
  {name:'owl-moonlight',request:'同系列的猫头鹰停在树枝上；仅这一张改为月夜光线，水彩质感和低饱和暖色保持，画面不要文字。',tags:[tag('猫头鹰','one owl','subject','scene'),tag('树枝','perched on a tree branch','scene','scene'),tag('月夜光线','moonlit night lighting, not daylight','lighting','scene')]},
  {name:'rabbit-restored',request:'最后一张同系列插画：一只兔子在蘑菇旁，恢复最初柔和的日间光线，保持水彩质感、低饱和暖色；不出现猫头鹰，画面不要文字。',tags:[tag('兔子','one rabbit, with no owl in the picture','subject','scene'),tag('蘑菇旁','next to mushrooms','scene','scene')]},
]

async function checkCore() {
  let d = applyMutation(emptyDocument(), {kind:'add', draft:tag('水彩','watercolor','style','style',true)}, {id:()=> 'locked'}).document
  assert.equal(applyMutation(d,{kind:'setLocked',tagId:'locked',locked:false}).changed,false)
  assert.equal(applyMutation(d,{kind:'setLocked',tagId:'locked',locked:false},{force:true}).changed,true)
  const s = new IntentService({home:join(out,'checks-home')})
  const sid = `checks-${randomUUID()}`
  const before = await s.document(sid)
  if(!before.tags.length) await s.mutate(sid,{kind:'add',draft:tag('水彩','watercolor','style','style',true)})
  await assert.rejects(s.compile(sid,'不要水彩'),/locked/i)
  await assert.rejects(s.validateGeneration(sid,'uncompiled'),/uncompiled/i)
  const p = await s.compile(sid,'a fox')
  await s.mutate(sid,{kind:'add',draft:tag('低饱和','muted colors','color')})
  await assert.rejects(s.validateGeneration(sid,p.compiled.prompt),/stale/i)
  await json('core-checks.json',{at:new Date().toISOString(),passed:5,checks:['Agent unlock rejected','User-authorized unlock accepted','Locked contradiction blocked','Uncompiled prompt rejected','Stale prompt rejected']})
}
await checkCore()
if(process.argv.includes('--check-only')) { console.log('Core checks passed: 5'); process.exit(0) }
if(!key) throw new Error('MODELSCOPE_API_KEY is required')
if((await service.document(session)).tags.length===0) {
  for(const draft of defaults) await service.mutate(session,{kind:'add',draft,origin:'user'})
}
async function api(path, method='GET', body) {
  const response = await fetch(new URL(path,base),{
    method,redirect:'error',signal:AbortSignal.timeout(90000),
    headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json',...(method==='POST'?{'X-ModelScope-Async-Mode':'true'}:{'X-ModelScope-Task-Type':'image_generation'})},
    ...(body?{body:JSON.stringify(body)}:{})
  })
  const text = await response.text()
  if(!response.ok) throw new Error(safe(`HTTP ${response.status}: ${text.slice(0,1500)}`))
  try { return JSON.parse(text) } catch { throw new Error('API returned invalid JSON') }
}
for(const [i,r] of rounds.entries()) {
  const filename = `round-${i+1}.json`
  let record = await readJson(filename)
  if(record?.status==='SUCCEED' && record.image && existsSync(join(out,record.image))) {
    const bytes = await readFile(join(out,record.image))
    assert.equal(createHash('sha256').update(bytes).digest('hex'), record.sha256)
    console.log(`Round ${i+1}: already complete and hash verified`)
    continue
  }
  if(record?.status==='FAILED' || record?.status==='SUBMITTING') throw new Error(`Round ${i+1} requires review; no automatic resubmission`)
  if(!record) {
    for(const draft of r.tags) {
      const {result} = await service.mutate(session,{kind:'add',draft,origin:'user'})
      if(!result.changed) throw new Error(result.reason)
    }
    const compiled = await service.compile(session,r.request)
    const accepted = await service.validateGeneration(session,compiled.compiled.prompt)
    const prompt = accepted.prompt
    assert.ok(prompt.includes('watercolor painting'))
    assert.ok(prompt.includes('low-saturation warm color palette'))
    assert.equal(prompt.includes('soft diffused daylight'),i!==2)
    assert.equal(prompt.includes('moonlit night lighting'),i===2)
    record={round:i+1,name:r.name,model,mode:'text-to-image; no reference image; no GUI or automatic intent extraction',request:r.request,prompt,revision:accepted.revision,tagVersion:accepted.tagVersion,tags:accepted.tags,tagIds:accepted.tagIds,status:'SUBMITTING',submittedAt:new Date().toISOString(),requestFields:['model','prompt'],seed:'not specified',size:'provider default'}
    await json(filename,record)
    await writeFile(join(out,`round-${i+1}-prompt.txt`),prompt,'utf8')
    const submitted=await api('v1/images/generations','POST',{model,prompt})
    if(!submitted.task_id) { record.status='FAILED';record.error='Missing task_id';await json(filename,record);throw new Error('Missing task_id') }
    record.taskId=submitted.task_id;record.status='PENDING';await json(filename,record)
    console.log(`Round ${i+1}: task submitted`)
  }
  const deadline=Date.now()+12*60*1000
  let result
  while(Date.now()<deadline) {
    result=await api(`v1/tasks/${encodeURIComponent(record.taskId)}`)
    const status=result.task_status
    record.status=status || 'UNKNOWN';record.lastPolledAt=new Date().toISOString()
    record.pollCount=(record.pollCount||0)+1
    await json(filename,record)
    if(status==='SUCCEED') break
    if(['FAILED','CANCELED','CANCELLED'].includes(status)) {
      record.error=safe(JSON.stringify(result).slice(0,2000));await json(filename,record);throw new Error(`Round ${i+1} failed: ${record.error}`)
    }
    if(record.pollCount%6===1) console.log(`Round ${i+1}: ${status}`)
    await delay(5000)
  }
  if(result?.task_status!=='SUCCEED') throw new Error(`Round ${i+1} polling timeout; task preserved; rerun to resume polling`)
  const url=result.output_images?.[0]
  if(typeof url!=='string'||new URL(url).protocol!=='https:') throw new Error('Missing valid HTTPS image URL')
  // Download public/signed output URL without forwarding API credentials.
  const response=await fetch(url,{signal:AbortSignal.timeout(90000)})
  if(!response.ok) throw new Error(`Image download HTTP ${response.status}`)
  const image=Buffer.from(await response.arrayBuffer())
  if(image.length>30*1024*1024) throw new Error('Image too large')
  const extension=image[0]===137&&image[1]===80?'png':image[0]===255&&image[1]===216?'jpg':undefined
  if(!extension) throw new Error('Unrecognized image signature')
  record.image=`round-${i+1}-${r.name}.${extension}`
  await writeFile(join(out,record.image),image)
  record.sha256=createHash('sha256').update(image).digest('hex');record.bytes=image.length
  record.completedAt=new Date().toISOString();record.elapsedSeconds=(Date.parse(record.completedAt)-Date.parse(record.submittedAt))/1000
  await service.attachPromptImages(session,record.revision,[`sha256:${record.sha256}`])
  const snapshot=await service.snapshot(session)
  record.remainingTags=snapshot.tags
  record.sceneCleared=snapshot.tags.every(t=>t.scope!=='scene'||t.locked)
  assert.equal(record.sceneCleared,true)
  record.status='SUCCEED'
  await json(filename,record)
  await json('session-snapshot.json',snapshot)
  console.log(`Round ${i+1}: saved ${record.image}, ${record.elapsedSeconds.toFixed(1)}s; scene cleared`)
}
console.log('Four-round live technical test complete')
