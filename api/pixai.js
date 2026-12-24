// PixAI（画像生成）API v2 への中継。キーは保存せず、送信ごとにヘッダーで受け取る
//   {action:'create', prompt, settings}  → {id,status}          クレジットを消費する。自動で再送しない
//   {action:'task', id}                  → {status,ids,urls,cost,seed,error}
//   {action:'caps', model}               → そのモデルで選べる設定
//   {action:'find', text, usage, base}   → モデル・LoRA の検索（URL・短縮URL・ID・キーワード）
//   {action:'check'}                     → キーの確認（消費なし）
const API='https://api.pixai.art/v2'
const isId=v=>typeof v==='string'&&/^\d{6,25}$/.test(v)
const num=(v,min,max)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max

async function call(path,auth,body,timeout=25000){
 const r=await fetch(API+path,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(timeout),
 headers:{...(auth?{Authorization:auth}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})})
 const text=await r.text();let data=null;try{data=JSON.parse(text)}catch{}
 return {ok:r.ok,status:r.status,data}
}
function explain({status,data}){
 const code=typeof data?.code==='string'?data.code:'',raw=typeof data?.message==='string'?data.message.slice(0,200):''
 const known={
 INSUFFICIENT_BALANCE:'PixAIのクレジットが足りません',
 WAITING_NUM_EXCEEDED:'PixAIの順番待ちがいっぱいです（同時に10件まで）。少し待ってからお試しください',
 LORA_NUM_EXCEEDED:'LoRAの数が、加入中のプランの上限を超えています',
 NSFW_PROMPT_REJECTED:'PixAIの審査で、このプロンプトは受け付けられませんでした。表現を変えてお試しください',
 IMAGE_SIZE_NOT_ALLOWED:'このモデルでは使えないサイズです。PixAI設定でサイズを選び直してください',
 AUDIENCE_UNAVAILABLE:'このモデルでは「重点」を使えません',
 }[code]
 if(known)return known
 const by={401:'PixAIのAPIキーを確認してください',403:'PixAIがこの操作を許可しませんでした（プランやキーの権限を確認してください）',404:'モデルまたはLoRAが見つかりません（非公開の可能性もあります）',422:'PixAIが設定を受け付けませんでした',400:'PixAIが設定を受け付けませんでした',429:'PixAIが混雑しています。少し待ってからお試しください'}
 return (by[status]||'PixAIの応答エラー（'+status+'）')+(raw&&status!==401?'：'+raw:'')
}
// 画面から届いた設定のうち、API v2 の項目だけを正しい形で送る
function createBody(prompt,s){
 if(typeof prompt!=='string'||!prompt.trim())return {error:'プロンプトが空です'}
 if(prompt.length>10000)return {error:'プロンプトが長すぎます'}
 if(!s||!isId(s.model))return {error:'モデルを選んでください'}
 if(!Number.isInteger(s.width)||!Number.isInteger(s.height)||!num(s.width,64,10240)||!num(s.height,64,10240))return {error:'サイズを選んでください'}
 const b={modelVersionId:s.model,prompt:prompt.trim(),width:s.width,height:s.height,batchSize:s.batch===4?4:1,
 promptHelper:['enable','low','medium'].includes(s.helper)?s.helper:'disable'}
 if(typeof s.negative==='string'&&s.negative.trim())b.negativePrompt=s.negative.trim().slice(0,4096)
 if(['lite','standard','pro','ultra'].includes(s.mode))b.mode=s.mode
 if(typeof s.style==='string'&&/^[a-z0-9-]{2,60}$/.test(s.style))b.style={type:'preset',key:s.style}
 if(['male','female'].includes(s.focus))b.modelFocus=s.focus
 if(Number.isSafeInteger(s.seed)&&s.seed>=0)b.seed=s.seed
 if(s.sampling){
 const x={}
 if(typeof s.sampling.method==='string'&&s.sampling.method&&s.sampling.method.length<40)x.method=s.sampling.method
 if(Number.isInteger(s.sampling.steps)&&num(s.sampling.steps,1,100))x.steps=s.sampling.steps
 if(num(s.sampling.cfg,0,30))x.cfgScale=s.sampling.cfg
 if(Object.keys(x).length)b.sampling=x
 }
 if(Array.isArray(s.loras)&&s.loras.length){
 if(s.loras.length>15||!s.loras.every(l=>isId(l?.id)&&num(l.weight,0,1)))return {error:'LoRAの設定を確認してください'}
 b.loras=s.loras.map(l=>({modelId:l.id,weight:l.weight,...(l.auto===false?{triggerWords:''}:{})}))
 }
 return {body:b}
}
const open=o=>o?.access?.state!=='LOCKED'
function capsOf(version,caps,config){
 const c=caps?.cases?.default,type=version?.modelType||caps?.modelType||'',sizes=[],seen=new Set()
 const add=(w,h,ratio,range,locked)=>{if(!(w&&h)||seen.has(w+'x'+h))return;seen.add(w+'x'+h);sizes.push({w,h,ratio,range,locked:!!locked})}
 for(const r of config?.ranges||[])for(const p of r.presets||[])add(p.width,p.height,p.ratioLabel,r.name,p.accessStatus==='membership_required')
 for(const o of c?.size?.options||[])add(o.value?.width,o.value?.height,o.ratio,o.range,!open(o))
 const old=['SDXL_MODEL','SD_V1_MODEL'].includes(type)
 const modes=(c?.inferenceProfile?.options||[]).filter(o=>['lite','standard','pro','ultra'].includes(o.value))
 return {model:version?.id,name:version?.modelTitle||'',version:version?.name||'',type,sizes,
 negative:c?!!c.negativePrompt:old,maxPrompt:c?.prompt?.limits?.maxLength||4096,defaultNegative:c?.negativePrompt?.default||'',
 defaultMode:c?.inferenceProfile?.default||'',
 modes:modes.map(o=>({value:o.value,noNegative:!!o.exclusiveWith?.includes('negativePrompt')})),
 style:!old&&!!c?.styleKey,focus:!!c?.modelFocus,
 sampling:old?{methods:(c?.samplingMethod?.options||[]).map(o=>o.value),method:c?.samplingMethod?.default||'',steps:c?.samplingSteps?.default||25,maxSteps:c?.samplingSteps?.limits?.max||50,cfg:c?.cfgScale?.default||5,minCfg:c?.cfgScale?.limits?.min||1,maxCfg:c?.cfgScale?.limits?.max||15}:null}
}
const item=v=>v?.id&&{id:v.id,model:v.modelId,name:v.modelTitle||'',version:v.name||'',type:v.modelType||'',base:v.loraBaseModelType||'',trigger:v.extra?.triggerWords||'',thumb:/^https:\/\//.test(v.media?.thumbnailUrl||'')?v.media.thumbnailUrl:''}
async function versions(id,auth){
 const r=await call('/generation-model/'+id+'/versions',auth)
 return {r,list:r.ok&&Array.isArray(r.data)?r.data.filter(v=>!v.status||v.status==='available'):[]}
}
async function find({text,usage,base},auth){
 text=text.trim()
 // 共有ボタンの短縮URL
 if(/^https?:\/\/s\.pix\.ai\/[\w-]+$/i.test(text)){
 const r=await fetch(text.replace(/^http:/i,'https:'),{redirect:'manual',signal:AbortSignal.timeout(10000)})
 text=r.headers.get('location')||''
 }
 const link=text.match(/pixai\.art\/(?:[a-z-]+\/)?model\/(\d+)[^/?#\s]*(?:\/(\d+))?/i),bare=isId(text)?text:''
 if(link||bare){
 const one=link?link[2]:bare
 if(one){
 const v=await call('/generation-model-version/'+one,auth)
 if(v.ok)return {items:[item(v.data)].filter(Boolean)}
 if(v.status===401)return {fail:v}
 }
 const {r,list}=await versions(link?link[1]:bare,auth)
 if(!r.ok)return {fail:r}
 // 使うモデルに合う版を先に、その中では新しい順
 const fit=v=>usage==='LORA'&&base&&v.loraBaseModelType===base?0:1
 return {items:list.map((v,i)=>[fit(v),i,v]).sort((a,b)=>a[0]-b[0]||a[1]-b[1]).map(x=>item(x[2])).filter(Boolean)}
 }
 if(/^https?:/i.test(text))return {error:'PixAIのモデル・LoRAページのURLを入れてください'}
 const q=new URLSearchParams({usageType:usage,keyword:text.slice(0,256),size:'20'})
 if(usage==='LORA'&&base)q.set('loraBaseModelTypes',base)
 const r=await call('/generation-model/search?'+q,auth)
 if(!r.ok)return {fail:r}
 return {items:(r.data?.data||[]).map(x=>item({...x.latestAvailableVersion,modelTitle:x.title,media:x.media})).filter(x=>x&&(usage!=='LORA'||!base||x.base===base))}
}
async function task(id,auth){
 const r=await call('/task/'+id,auth)
 // 作った直後は 404 になることがある
 if(r.status===404)return {status:'waiting',missing:true}
 if(!r.ok)return {fail:r}
 const d=r.data||{},ids=(d.outputs?.mediaIds||[]).filter(isId),urls=ids.map((_,i)=>d.outputs?.mediaUrls?.[i]||'')
 if(d.status==='completed'&&urls.some(u=>!u)){
 const m=await call('/media/batch?ids='+ids.join(','),auth).catch(()=>null)
 if(m?.ok&&Array.isArray(m.data))ids.forEach((x,i)=>{urls[i]||=m.data.find(y=>y.id===x)?.urls?.find(u=>u.variant==='PUBLIC')?.url||''})
 }
 return {status:d.status,ids,urls:urls.map(u=>/^https:\/\//.test(u)?u:''),cost:d.paidQuota,seed:d.outputs?.seed,error:d.taskStatusMsgI18n?.defaultMessage?.slice(0,300)}
}
module.exports=async(req,res)=>{
 res.setHeader('Cache-Control','no-store')
 if(req.method!=='POST'||!req.headers['content-type']?.startsWith('application/json'))return res.status(405).end()
 const b=req.body||{},auth=req.headers.authorization
 if(auth&&!/^Bearer [\x21-\x7e]{3,4000}$/.test(auth))return res.status(400).json({error:'APIキーの形式を確認してください'})
 if(!auth&&!['caps','find'].includes(b.action))return res.status(401).json({error:'PixAIのAPIキーを登録してください'})
 const fail=r=>res.status(r.status).json({error:explain(r),code:typeof r.data?.code==='string'?r.data.code:undefined})
 try{
 if(b.action==='create'){
 const made=createBody(b.prompt,b.settings)
 if(made.error)return res.status(400).json({error:made.error})
 const r=await call('/image/create',auth,made.body,50000)
 // 5xx は受け付けられたか分からないので、画面側で「結果不明」として扱う
 if(!r.ok)return r.status>=500?res.status(502).json({unknown:true,error:explain(r)}):fail(r)
 if(!isId(r.data?.id))return res.status(502).json({unknown:true,error:'PixAIの返答を読み取れませんでした'})
 return res.json({id:r.data.id,status:r.data.status})
 }
 if(b.action==='task'){
 if(!isId(b.id))return res.status(400).json({error:'タスクの番号が正しくありません'})
 const t=await task(b.id,auth);return t.fail?fail(t.fail):res.json(t)
 }
 if(b.action==='check'){
 const r=await call('/task/1000000000000000000',auth)
 return r.ok||r.status===404?res.json({ok:true}):fail(r)
 }
 if(b.action==='caps'){
 if(!isId(b.model))return res.status(400).json({error:'モデルの番号が正しくありません'})
 const [v,c,z]=await Promise.all([call('/generation-model-version/'+b.model,auth),call('/generation-model/'+b.model+'/capabilities',auth).catch(()=>null),call('/generation-model/'+b.model+'/size-config',auth).catch(()=>null)])
 if(!v.ok)return fail(v)
 return res.json(capsOf(v.data,c?.ok?c.data:null,z?.ok?z.data:null))
 }
 if(b.action==='find'){
 if(typeof b.text!=='string'||!b.text.trim()||b.text.length>500)return res.status(400).json({error:'URLか名前を入力してください'})
 const f=await find({text:b.text,usage:b.usage==='MODEL'?'MODEL':'LORA',base:/^[A-Z0-9_]+$/.test(b.base||'')?b.base:''},auth)
 if(f.error)return res.status(400).json({error:f.error})
 return f.fail?fail(f.fail):res.json({items:f.items})
 }
 return res.status(400).json({error:'不明な操作です'})
 }catch{
 return res.status(502).json({unknown:b.action==='create',error:b.action==='create'?'PixAIに届いたか確認できませんでした':'PixAIに接続できませんでした'})
 }
}
module.exports.createBody=createBody
module.exports.capsOf=capsOf
