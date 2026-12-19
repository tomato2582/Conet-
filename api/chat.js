module.exports=async(req,res)=>{

 res.setHeader('Cache-Control','no-store')
 if(req.method!=='POST'||!req.headers['content-type']?.startsWith('application/json'))return res.status(405).end()
 const {model,messages,check,think,search,limit}=req.body||{}
 const routes=new Map([
 ['orKey',['openrouter','https://openrouter.ai/api/v1']],
 ['ocKey',['orca','https://api.orcarouter.ai/v1']],
 ['nvKey',['nvidia','https://integrate.api.nvidia.com/v1']],
 ['dsKey',['deepseek','https://api.deepseek.com']]
 ])
 const source=req.body?.provider||({'openrouter/free':'orKey','orcarouter/free':'ocKey','nvidia/nemotron-3.5-super-vl-120b-a12b':'nvKey','deepseek-flash':'dsKey','deepseek-v4-pro':'dsKey'})[model]
 if(!routes.has(source))return res.status(400).end()
 const [service,base]=routes.get(source)
 const free=service==='openrouter'
 const deep=['deepseek-flash','deepseek-v4-pro']
 // NVIDIA API Catalog の /models には料金・入出力形式の情報が無いため、ID から会話用でないモデルを除外する
 const nvidiaSkip=/(embed|rerank|retriev|guard|safety|reward|moderation|parse|ocr|clip|asr|tts|whisper|parakeet|canary|riva|deplot|kosmos|flux|diffusion|sdxl|bge|grounding|detector|segment|esm2|molmim|diffdock|genmol|alphafold|openfold|proteinmpnn|evo2|maisi|vista3d|audio2face|fourcastnet|corrdiff)/i
 const nvidiaVision=/(?:^|[\/_.-])(?:vl|vlm|vila|neva)(?:$|[\/_.-])|vision|multimodal|llama-4|gemma-[34]|cosmos-reason|kimi-k2[.]5/i
 let verified
 function allowed(id,x){
 const price=x.pricing??{}
 const zero=v=>v===0||typeof v==='string'&&/^0+(?:[.]0+)?$/.test(v.trim())
 if(x.is_free===false||x.paid===true||x.is_paid===true||x.chat===false)return false
 if(typeof price!=='object'||Array.isArray(price)||Object.values(price).some(v=>v!=null&&!zero(v)))return false
 const priced=zero(price.prompt)&&zero(price.completion)
 if(free){
 if(!priced||id.startsWith('openrouter/')&&id!=='openrouter/free')return false
 if(id!=='openrouter/free'&&!id.endsWith(':free')&&x.is_free!==true)return false
 }
 if(service==='nvidia')return !nvidiaSkip.test(id)
 if(!priced&&x.is_free!==true&&!(service==='orca'&&id==='orcarouter/free'))return false
 if(Array.isArray(x.endpoints)&&!x.endpoints.some(e=>typeof e==='string'&&/chat\/completions\/?$/.test(e)))return false
 if(/(?:^|[\/_.-])(embed(?:ding|dings)?|rerank(?:er)?|moderation|tts|whisper)(?:$|[\/_.:-])/i.test(id))return false
 return true
 }
 if(req.body.catalog&&service==='deepseek')return res.json({models:deep.map((id,i)=>({id,name:i?'DeepSeek V4 Pro':'DeepSeek Flash',rate:'有料',image:!i,chat:true,reason:true}))})
 if(!req.body.catalog&&(typeof model!=='string'||!model.trim()||model.length>512))return res.status(400).end()
 if(service==='deepseek'&&!deep.includes(model))return res.status(400).end()
 if(service!=='deepseek'&&!(check&&free)){
 const headers={Accept:'application/json'}
 if(req.headers.authorization)headers.Authorization=req.headers.authorization
 try{
 const get=path=>fetch(base+path,{headers,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000)})
 let r=await get(free&&headers.Authorization?'/models/user':'/models')
 if(free&&headers.Authorization&&[404,405].includes(r.status))r=await get('/models')
 if(!r.ok)return res.status(r.status).end()
 const data=await r.json(),items=data.data??data.models??data
 if(!Array.isArray(items))return res.status(502).end()
 const models=items.map(x=>{
 if(!x)return null
 const id=typeof x==='string'?x:x.id||x.model
 if(typeof id!=='string'||!id.trim())return null
 const arch=x.architecture||{},input=arch.input_modalities||x.input_modalities,output=arch.output_modalities||x.output_modalities
 if(!allowed(id,x))return null
 if(Array.isArray(output)&&!output.includes('text')||Array.isArray(input)&&!input.includes('text'))return null
 if(free&&(!Array.isArray(output)||!Array.isArray(input)))return null
 const rate='無料'
 const image=Array.isArray(input)?input.includes('image'):service==='nvidia'&&nvidiaVision.test(id)?true:['openrouter/free','deepseek-flash','nvidia/nemotron-3.5-super-vl-120b-a12b'].includes(id)?true:['orcarouter/free','deepseek-v4-pro'].includes(id)?false:null
 return {id,name:typeof x.name==='string'?x.name:id,rate,image,chat:Array.isArray(output)?output.includes('text'):null,reason:Array.isArray(x.supported_parameters)?x.supported_parameters.includes('reasoning'):null}
 }).filter(Boolean)
 if(req.body.catalog)return res.json({models})
 verified=models.find(m=>m.id===model)
 if(check&&service==='nvidia'){
 if(!req.headers.authorization)return res.status(401).end()
 const target=verified||models.find(m=>/nemotron|llama|qwen|gemma|mistral|deepseek|phi/i.test(m.id))||models[0]
 if(!target)return res.json({ok:true,listing:true,count:0,inference:false})
 try{
 const probe={model:target.id,messages:[{role:'user',content:'Reply OK'}],max_tokens:16,stream:false}
 const p=await fetch(base+'/chat/completions',{redirect:'error',method:'POST',headers:{Authorization:req.headers.authorization,'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify(probe),signal:AbortSignal.timeout(40000)})
 if([401,403].includes(p.status))return res.status(p.status).end()
 const answer=p.ok?await p.json().catch(()=>null):null
 return res.json({ok:true,listing:true,count:models.length,inference:!!answer?.choices?.length,model:target.id,status:p.status})
 }catch{return res.json({ok:true,listing:true,count:models.length,inference:false,model:target.id})}
 }
 if(!verified)return res.status(422).end()
 }catch{return res.status(502).end()}
 }

 if(!req.headers.authorization)return res.status(401).end()
 if(!check&&(!Array.isArray(messages)||!messages.length))return res.status(400).end()
 if(!check&&(model==='orcarouter/free'||model==='deepseek-v4-pro'||verified&&verified.image!==true)&&messages.some(m=>typeof m?.content!=='string'))return res.status(400).end()
 const options={redirect:'error',headers:{Authorization:req.headers.authorization,'Content-Type':'application/json'}}
 try{
 if(check&&service==='orca'){
 const probe={model,messages:[{role:'user',content:'Reply OK'}],stream:false,max_tokens:16}
 const r=await fetch(base+'/chat/completions',{...options,method:'POST',body:JSON.stringify(probe),signal:AbortSignal.timeout(45000)})
 if(!r.ok)return res.status(r.status).end()
 return res.json({ok:!!(await r.json()).choices?.length})
 }
 if(check){
 const r=await fetch(base+(free?'/key':'/user/balance'),{...options,signal:AbortSignal.timeout(12000)})
 if(!r.ok)return res.status(r.status).end()
 const info=await r.json()
 return res.status(!free&&info.is_available===false?402:200).json({ok:free?!!info.data:!!info.balance_infos})
 }
 const body={model,messages,stream:true}
 if([1024,2048,4096,8192].includes(limit))body.max_tokens=limit
 if(free){
 body.provider={max_price:{prompt:0,completion:0,request:0,image:0}}
 if(verified.reason===true&&model!=='openrouter/free')body.reasoning={enabled:!!think}
 }
 if(service==='nvidia'&&/nemotron-3|qwen3|qwen4/i.test(model))body.chat_template_kwargs={enable_thinking:!!think}
 if(service==='deepseek'){
 body.thinking={type:think?'enabled':'disabled'}
 if(think)body.reasoning_effort=['low','high','max'].includes(req.body.effort)?req.body.effort:'high'
 body.stream_options={include_usage:true}
 if(search&&!req.body.searchReady)return res.status(409).end()
 }
 const job=req.body.job
 let saveResult,wait,stopPath,readMarker
 const cancelId=job||req.body.cancelId
 if(cancelId&&process.env.BLOB_READ_WRITE_TOKEN){
 const folder=require('../owner').folder(req)
 if(!folder||typeof cancelId!=='string'||!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(cancelId))return res.status(400).end()
 stopPath=folder+cancelId+'.stop'
 readMarker=(await import('@vercel/blob')).get
 }
 const live=!job||req.body.live===true
 if(job){
 const folder=require('../owner').folder(req)
 if(!folder||!Array.isArray(req.body.extra||[])||(req.body.extra||[]).length>15)return res.status(400).end()
 if(typeof job!=='string'||!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(job)||!process.env.BLOB_READ_WRITE_TOKEN)return res.status(400).end()
 const {waitUntil}=await import('@vercel/functions')
 const {put}=await import('@vercel/blob')
 wait=waitUntil
 saveResult=result=>put(folder+job+'.json',JSON.stringify({...result,time:Date.now()}),{access:'private',addRandomSuffix:false,contentType:'application/json'})
 }
 const pool=[req.headers.authorization,...(job?req.body.extra||[]:[]).map(k=>'Bearer '+k)]
 function explain(code){
 const note={400:'モデルが入力形式や設定を受け付けませんでした',401:'APIキーが無効です',402:'残高またはアカウントの利用条件を確認してください',403:'利用権限またはデータ設定を確認してください',404:'利用可能な接続先がありません。配信状況やプライバシー設定を確認してください',413:'入力上限を超えました',429:'利用上限または混雑です。時間をおいて再試行してください',502:'提供元の応答エラーです',503:'モデルが一時的に利用できません'}[code]
 return model+' ('+code+') '+(note||'モデルの提供元でエラーが発生しました')
 }
 function begin(){
 res.setHeader('Content-Type','text/event-stream; charset=utf-8')
 res.setHeader('Cache-Control','no-store, no-transform')
 res.setHeader('X-Accel-Buffering','no')
 emit({phase:'waiting'})
 }
 function emit(data){
 if(!live||res.destroyed||res.writableEnded)return
 try{res.write('data: '+(typeof data==='string'?data:JSON.stringify(data))+'\n\n');res.flush?.()}catch{}
 }
 async function run(){
 const stop=new AbortController()
 const signal=AbortSignal.any([stop.signal,AbortSignal.timeout(275000)])
 let checking=false
 async function checkStop(){
 if(checking||signal.aborted)return
 checking=true
 try{
 const marker=await readMarker(stopPath,{access:'private',useCache:false})
 if(marker){stop.abort();await marker.stream?.cancel()}
 }catch{}finally{checking=false}
 }
 const timer=stopPath?setInterval(checkStop,3000):null
 if(!job)res.once?.('close',()=>{if(!res.writableEnded)stop.abort()})
 const result={content:''}
 let finished=false,reasoning=false,finishCode
 function accept(line){
 if(!line.startsWith('data:'))return
 const str=line.slice(5).trim()
 if(!str)return
 if(str==='[DONE]'){finished=true;return}
 const event=JSON.parse(str)
 if(event.error){result.error=explain(Number(event.error.code)||502);finished=true;return}
 const choice=event.choices?.[0],d=choice?.delta||choice?.message||{}
 if(choice?.finish_reason)finishCode=choice.finish_reason
 if(event.usage){result.usage=event.usage;emit({usage:event.usage})}
 if(d.reasoning_content||d.reasoning||d.reasoning_details?.length||d.thinking){
 if(!reasoning)emit({phase:'thinking'})
 reasoning=true
 }
 if(d.tool_calls?.some(t=>t.function?.name?.includes('search'))||d.web_search_results)emit({phase:'searching'})
 if(typeof d.content==='string'&&d.content){
 reasoning=false
 result.content+=d.content
 emit({choices:[{delta:{content:d.content}}]})
 }
 }
 try{
 for(const Authorization of pool){
 signal.throwIfAborted()
 const upstream=await fetch(base+'/chat/completions',{...options,headers:{...options.headers,Authorization},method:'POST',body:JSON.stringify(body),signal})
 if(!upstream.ok){
 if([400,413,422].includes(upstream.status)){
 const reason=await upstream.text().catch(()=>'')
 if(upstream.status===413||/context_length_exceeded|context window|maximum context|context length|too many (input )?tokens|input (is )?too long|prompt (is )?too long/i.test(reason)){
 if(!job)return res.status(413).end()
 result.error='モデルの入力上限を超えたため、内容を省略せず生成を中止しました。長い入力に対応するモデルを選んでください。'
 break
 }
 }
 if(!job)return res.status(upstream.status).end()
 result.error=explain(upstream.status)
 if([401,402,403,429,500,502,503,504].includes(upstream.status))continue
 break
 }
 delete result.error
 if(!job)begin()
 if(upstream.headers.get('content-type')?.includes('application/json')){
 accept('data: '+await upstream.text());finished=true
 }else{
 const decoder=new TextDecoder()
 let tail=''
 for await(const chunk of upstream.body){
 signal.throwIfAborted()
 if(!job&&res.destroyed)return
 const lines=(tail+decoder.decode(chunk,{stream:true})).split('\n')
 tail=lines.pop()
 for(const line of lines)accept(line)
 if(finished)break
 }
 if(!finished)accept(tail+decoder.decode())
 }
 if(result.error)break
 if(!finished&&!finishCode)result.error='回答の受信が途中で終了しました'
 else if(finishCode==='length')result.error='出力上限に達しました'
 else if(!result.content||['error','content_filter'].includes(finishCode))result.error='回答を取得できませんでした'
 break
 }
 }catch{result.error=stop.signal.aborted?'生成を停止しました':signal.aborted?'生成時間の上限に達しました':'APIとの通信が途切れました'}
 finally{clearInterval(timer)}
 if(result.error)emit({error:result.error})
 emit('[DONE]')
 if(live&&!res.destroyed&&!res.writableEnded)res.end()
 if(saveResult)await saveResult(result)
 }
 if(job){
 if(live)begin()
 const heartbeat=live?setInterval(()=>emit({heartbeat:true}),12000):null
 const task=run().finally(()=>clearInterval(heartbeat))
 wait(task)
 if(!live)return res.status(202).json({job})
 await task
 }else await run()
 }catch{if(!res.headersSent)res.status(502);if(!res.writableEnded&&!res.destroyed)res.end()}
}
