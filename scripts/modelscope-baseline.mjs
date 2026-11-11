// No plugin imports: full chronological natural-language user history -> image API.
// MODELSCOPE_API_KEY must be supplied through the process environment.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

const source=resolve('artifacts/modelscope-20261111')
const matched=process.argv.includes('--matched-current')
const condition=matched?'no-plugin-matched-current':'no-plugin-full-user-history'
const out=join(source,matched?'baseline-matched-current':'baseline-full-history')
await mkdir(out,{recursive:true})
const originals=await Promise.all([1,2,3,4].map(async i=>JSON.parse(await readFile(join(source,`round-${i}.json`),'utf8'))))
const model='Qwen/Qwen-Image-2.1-Turbo'
assert.ok(originals.every(r=>r.model===model&&r.status==='SUCCEED'))
const instructions='下面是按时间排列的用户需求。请根据截至本轮的有效需求生成一张当前图片：保留尚未修改的要求，按最新要求处理发生的变化。只生成当前这一张图，不拼图、不添加说明文字。'
const plans=originals.map((r,i)=>{
 const phrases=r.tagIds.map(id=>r.tags.find(t=>t.id===id).phrase)
 const prompt=matched?phrases.join('; ')+'.\n\n'+r.request:instructions+'\n\n'+originals.slice(0,i+1).map((x,j)=>`第 ${j+1} 轮用户需求：${x.request}`).join('\n\n')
 if(matched)assert.ok(phrases.every(phrase=>prompt.includes(phrase)))
 return {round:i+1,name:r.name,model,request:r.request,...(matched?{matchedPhrases:phrases,source:'Frozen active phrases from original run; oracle current-intent, matched-content ablation'}:{history:originals.slice(0,i+1).map(x=>x.request)}),prompt}
})
const json=(name,value)=>writeFile(join(out,name),JSON.stringify(value,null,2),'utf8')
const load=async name=>{try{return JSON.parse(await readFile(join(out,name),'utf8'))}catch(e){if(e.code==='ENOENT')return;throw e}}
if(!existsSync(join(out,'protocol.json')))await json('protocol.json',{condition,definedAt:new Date().toISOString(),model,design:'Sequential exploratory technical comparison against earlier scripted IntentService run; one image per round, no cherry-picking; no claim of causal plugin benefit',input:matched?'Same active English phrases and current Chinese request as original condition, flattened into plain text; frozen original outputs provide oracle current state; no plugin runtime, no history inference, no GUI or chat LLM':'Same original Chinese user requests accumulated chronologically; generic context instruction; no tags, compiler, lock, manual summary, reference image, or chat LLM',seed:'not specified, same as earlier condition',size:'provider default, same as earlier condition',requestFields:['model','prompt'],plans})
for(const p of plans)await writeFile(join(out,`round-${p.round}-prompt.txt`),p.prompt,'utf8')
if(process.argv.includes('--prepare-only')){console.log('Prepared four full-history baseline prompts; no API calls');process.exit(0)}
const key=process.env.MODELSCOPE_API_KEY
if(!key)throw new Error('MODELSCOPE_API_KEY required')
const safe=s=>String(s).replaceAll(key,'[REDACTED]')
async function api(path,body){
 const response=await fetch(new URL(path,'https://api-inference.modelscope.cn/'),{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(90000),headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json',...(body?{'X-ModelScope-Async-Mode':'true'}:{'X-ModelScope-Task-Type':'image_generation'})},...(body?{body:JSON.stringify(body)}:{})})
 const text=await response.text()
 if(!response.ok)throw new Error(safe(`HTTP ${response.status}: ${text.slice(0,1200)}`))
 return JSON.parse(text)
}
for(const p of plans){
 const file=`round-${p.round}.json`
 let r=await load(file)
 if(r?.status==='SUCCEED'&&r.image&&existsSync(join(out,r.image))){assert.equal(createHash('sha256').update(await readFile(join(out,r.image))).digest('hex'),r.sha256);console.log(`Baseline ${p.round}: already complete and verified`);continue}
 if(r&&['SUBMITTING','FAILED'].includes(r.status))throw new Error(`Round ${p.round} needs manual review; never automatically resubmit`)
 if(!r){
   r={...p,condition,status:'SUBMITTING',submittedAt:new Date().toISOString(),seed:'not specified',size:'provider default',plugin:false}
   await json(file,r)
   const submitted=await api('v1/images/generations',{model,prompt:p.prompt})
   if(!submitted.task_id)throw new Error('Missing task_id; submission preserved for review')
   r.taskId=submitted.task_id;r.status='PENDING';await json(file,r)
   console.log(`Baseline ${p.round}: submitted`)
 }
 let result
 const deadline=Date.now()+12*60*1000
 while(Date.now()<deadline){
   result=await api(`v1/tasks/${encodeURIComponent(r.taskId)}`)
   r.apiStatus=result.task_status;r.pollCount=(r.pollCount||0)+1;r.lastPolledAt=new Date().toISOString()
   await json(file,r)
   if(result.task_status==='SUCCEED')break
   if(['FAILED','CANCELED','CANCELLED'].includes(result.task_status)){r.status='FAILED';r.error=safe(JSON.stringify(result));await json(file,r);throw new Error(`Baseline ${p.round} failed`)}
   if(r.pollCount%6===1)console.log(`Baseline ${p.round}: ${r.apiStatus}`)
   await delay(5000)
 }
 if(result?.task_status!=='SUCCEED')throw new Error('Polling timeout; rerun to resume existing task')
 const url=result.output_images?.[0]
 if(typeof url!=='string'||new URL(url).protocol!=='https:')throw new Error('Missing HTTPS output URL')
 const imageResponse=await fetch(url,{signal:AbortSignal.timeout(90000)}) // No API authorization forwarded.
 if(!imageResponse.ok)throw new Error(`Download HTTP ${imageResponse.status}`)
 const bytes=Buffer.from(await imageResponse.arrayBuffer())
 if(bytes.length>30*1024*1024)throw new Error('Output too large')
 const ext=bytes[0]===137&&bytes[1]===80?'png':bytes[0]===255&&bytes[1]===216?'jpg':undefined
 if(!ext)throw new Error('Unrecognized image signature')
 r.image=`round-${p.round}-${p.name}.${ext}`
 await writeFile(join(out,r.image),bytes)
 r.sha256=createHash('sha256').update(bytes).digest('hex');r.bytes=bytes.length;r.completedAt=new Date().toISOString();r.elapsedSeconds=(Date.parse(r.completedAt)-Date.parse(r.submittedAt))/1000;r.status='SUCCEED'
 await json(file,r)
 console.log(`Baseline ${p.round}: saved ${r.image}, ${r.elapsedSeconds.toFixed(1)}s`)
}
console.log('No-plugin full-history baseline complete')
