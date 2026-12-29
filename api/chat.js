// /api/chat — すべてのAI提供元への中継（ストリーミング・バックグラウンド実行・接続確認・モデル一覧）
// 詳しい仕様は docs/ARCHITECTURE.md を参照
const crypto=require('crypto')
// モデル一覧のキャッシュ（同じ関数インスタンス内で再利用）。毎回の送信で /models を取りに行くと
// OpenRouter が混雑した時に送信そのものが失敗するため、10分は再利用し、失敗時は6時間以内の古い一覧で代用する
const catalogCache=globalThis.__conetCatalog||(globalThis.__conetCatalog=new Map())
const CATALOG_FRESH=10*60*1000,CATALOG_STALE=6*60*60*1000
const TRANSIENT=[408,425,429,500,502,503,504,520,522,524,529]
// テストでは CONET_RETRY_SCALE=0 で待ち時間を無くす
const sleep=ms=>new Promise(r=>setTimeout(r,ms*Number(process.env.CONET_RETRY_SCALE??1)))
const digest=s=>crypto.createHash('sha256').update(String(s||'')).digest('hex').slice(0,32)
// Gemini：無料枠のあるモデル（公式の料金ページで「Free Tier」が Free of charge のもの）。半日ごとに読み直す
const GEMINI_FREE_FALLBACK=['gemini-3.8-flash','gemini-3.6-flash','gemini-3.5-flash-lite','gemini-3.1-flash-lite','gemini-3-flash-preview','gemini-helium','gemini-4-hydrogen']
const geminiFreeCache=globalThis.__conetGeminiFree||(globalThis.__conetGeminiFree={time:0,ids:null})
function parseGeminiFree(text){
 const ids=new Set()
 for(const part of String(text).split(/\n## /).slice(1)){
 const m=part.match(/Input price\s*<\/t[hd]>\s*<t[hd]>\s*([\s\S]*?)\s*<\/t[hd]>/)
 if(!m||!/free of charge/i.test(m[1]))continue
 for(const [,id] of part.matchAll(/\*\[`([a-z0-9.-]+)`\]/g))ids.add(id)
 }
 return ids
}
async function geminiFreeIds(){
 if(geminiFreeCache.ids&&Date.now()-geminiFreeCache.time<12*60*60*1000)return geminiFreeCache.ids
 try{
 const r=await fetch('https://ai.google.dev/gemini-api/docs/pricing.md.txt',{redirect:'follow',signal:AbortSignal.timeout(8000)})
 if(r.ok){const ids=parseGeminiFree(await r.text());if(ids.size){geminiFreeCache.ids=ids;geminiFreeCache.time=Date.now();return ids}}
 }catch{}
 return geminiFreeCache.ids||new Set(GEMINI_FREE_FALLBACK)
}
// モデルIDの版表記（-001・-latest・-preview-09-2026 など）を外して料金ページの名前とそろえる
const geminiBase=id=>{let t=String(id).replace(/^models\//,''),prev;do{prev=t;t=t.replace(/-(?:\d{3}|latest|preview(?:-\d{2}-\d{4})?|exp(?:-\d{4})?)$/,'')}while(t!==prev);return t}
const geminiSkip=/(tts|live|transcribe|image|embedding|robotics|audio|aqa|imagen|veo|lyria|decision|computer-use|genie|omni)/i
// NVIDIA：公式カタログ（build.nvidia.com と同じ公開情報）で、無料で使える会話モデルかを確かめる。半日ごとに読み直す
// 返り値は Map（記号を除いた名前 → {free,chat}）。読めない・形が変わったときは null（この照合をしない）
const NGC_URL='https://api.ngc.nvidia.com/v2/search/catalog/resources/ENDPOINT?q='+encodeURIComponent(JSON.stringify({query:'orgName:qc69jvmznzxy',page:0,pageSize:300}))
const ngcCache=globalThis.__conetNgc||(globalThis.__conetNgc={time:0,map:null})
const plainName=s=>String(s).split('/').pop().toLowerCase().replace(/[^a-z0-9]/g,'')
async function nvidiaCatalog(){
 if(ngcCache.map&&Date.now()-ngcCache.time<12*60*60*1000)return ngcCache.map
 try{
 const r=await fetch(NGC_URL,{headers:{Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(8000)})
 if(r.ok){
 const d=await r.json(),map=new Map()
 for(const g of d.results||[])for(const x of g.resources||[]){
 const tags=(x.labels||[]).filter(l=>l?.key==='general').flatMap(l=>l.values||[]).map(v=>String(v).toLowerCase())
 map.set(plainName(x.name),{free:tags.includes('free endpoint'),chat:tags.includes('chat')})
 }
 if(map.size>=20&&!(d.resultPageTotal>1)){ngcCache.map=map;ngcCache.time=Date.now();return map}
 }
 }catch{}
 return ngcCache.map
}
// OpenRouter：モデルごとの直近の成功率（%）。10分は再利用する。分からないときは null
const uptimeCache=globalThis.__conetUptime||(globalThis.__conetUptime=new Map())
async function uptimeOf(id){
 const had=uptimeCache.get(id)
 if(had&&Date.now()-had.time<10*60*1000)return had.rate
 let rate=null
 try{
 const r=await fetch('https://openrouter.ai/api/v1/models/'+id+'/endpoints',{headers:{Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(6000)})
 if(!r.ok)return null
 // 接続先が複数あるときは、いちばん良いものに合わせる
 for(const e of (await r.json()).data?.endpoints||[]){
 const seen=[e.uptime_last_30m,e.uptime_last_1d].filter(v=>typeof v==='number')
 if(seen.length)rate=Math.max(rate??0,Math.min(...seen))
 }
 }catch{return null}
 uptimeCache.set(id,{time:Date.now(),rate})
 return rate
}
const WEAK=90
// Cloudflare Workers AI：有料の支払い方法が必要なモデル（公式の料金ページの注記）。半日ごとに読み直す
const CF_PAID_FALLBACK=['@cf/moonshotai/kimi-k2.6','@cf/moonshotai/kimi-k2.7-code','@cf/zai-org/glm-5.2','@cf/zai-org/glm-5.3','@cf/zai-org/glm-5.3-flash','@cf/deepseek-ai/deepseek-v4-flash-0731','@cf/deepseek-ai/deepseek-v4.1-flash-1017','@cf/deepseek-ai/deepseek-v4.1-flash-1214','@cf/deepseek-ai/deepseek-v4-pro-0813','@cf/thinkingmachines/inkling-2-small']
const cfPaidCache=globalThis.__conetCfPaid||(globalThis.__conetCfPaid={time:0,ids:null})
function parseCfPaid(text){
 const note=String(text).match(/require a paid billing method[^\n]*/i)
 return new Set(note?note[0].match(/@(?:cf|hf)\/[\w.\/-]+/g)||[]:[])
}
async function cfPaidIds(){
 if(cfPaidCache.ids&&Date.now()-cfPaidCache.time<12*60*60*1000)return cfPaidCache.ids
 try{
 const r=await fetch('https://developers.cloudflare.com/workers-ai/platform/pricing/index.md',{redirect:'follow',signal:AbortSignal.timeout(8000)})
 if(r.ok){const ids=parseCfPaid(await r.text());if(ids.size){cfPaidCache.ids=ids;cfPaidCache.time=Date.now();return ids}}
 }catch{}
 return cfPaidCache.ids||new Set(CF_PAID_FALLBACK)
}
// Cloudflare のキーは「アカウントID:APIトークン」。接続先のURLと認証ヘッダーに分ける
function cfAccess(auth){
 const m=/^Bearer\s+([0-9a-f]{32}):([\w-]{20,200})$/i.exec(auth||'')
 return m?{base:'https://api.cloudflare.com/client/v4/accounts/'+m[1]+'/ai',auth:'Bearer '+m[2]}:null
}
const CF_KEY_HELP='Cloudflare はアカウントID（32文字）とAPIトークンの両方を登録してください'
// モデル一覧（公式の Models Search）を、このアプリの形にする
async function cfModels(access,paid){
 const r=await fetch(access.base+'/models/search?task='+encodeURIComponent('Text Generation')+'&per_page=200',{headers:{Authorization:access.auth,Accept:'application/json'},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(12000)})
 if(!r.ok){
 const raw=await r.text().catch(()=>'')
 return {r,status:r.status===400&&/authentication|9106|invalid.{0,20}token/i.test(raw)?401:r.status,raw}
 }
 const items=((await r.json()).result||[]).filter(x=>typeof x?.name==='string').map(x=>{
 const prop=Object.fromEntries((x.properties||[]).map(p=>[p.property_id,p.value]))
 const rate=unit=>{const v=(Array.isArray(prop.price)?prop.price:[]).find(p=>p.unit===unit)?.price;return typeof v==='number'?v:null}
 const effort=prop.reasoning_effort||{}
 return {id:x.name,name:x.name.split('/').pop(),paid:paid.has(x.name)||String(prop.require_workers_paid)==='true',
 ended:!!prop.planned_deprecation_date&&Date.parse(prop.planned_deprecation_date)<Date.now(),
 vision:String(prop.vision)==='true',reasoning:String(prop.reasoning)==='true',must:effort.mandatory===true,efforts:Array.isArray(effort.supported_efforts),
 context:Number(prop.context_window)||undefined,price:{in:rate('per M input tokens'),out:rate('per M output tokens'),cache:rate('per M cached input tokens')}}
 })
 return {r,status:200,items}
}
// ModelScope：一覧はIDだけなので、画像に対応するか等はモデル情報の「タスク」で確かめる（半日ごと）
const msTaskCache=globalThis.__conetMsTasks||(globalThis.__conetMsTasks=new Map())
async function msTask(id){
 const c=msTaskCache.get(id)
 if(c&&Date.now()-c.time<12*60*60*1000)return c.task
 try{
 const r=await fetch('https://modelscope.ai/api/v1/models/'+id.split('/').map(encodeURIComponent).join('/'),{redirect:'follow',signal:AbortSignal.timeout(6000)})
 if(!r.ok&&r.status!==404)return ''
 const task=r.ok?String((await r.json()).Data?.Tasks?.[0]?.Name||''):''
 msTaskCache.set(id,{time:Date.now(),task})
 return task
 }catch{return ''}
}
// 提供元のエラーメッセージを短く安全な文字列にする（キーらしき文字列は伏せる）
function upstreamMessage(raw){
 let text=''
 try{let j=typeof raw==='string'?JSON.parse(raw):raw;if(Array.isArray(j))j=j[0];text=j?.error?.metadata?.raw||j?.error?.message||j?.errors?.[0]?.message||j?.message||j?.detail||(typeof j?.error==='string'?j.error:'')}catch{text=typeof raw==='string'?raw:''}
 if(typeof text!=='string')text=JSON.stringify(text)
 return text.replace(/(sk|nvapi|tvly|ms)-[\w-]{6,}/gi,'***').replace(/\s+/g,' ').trim().slice(0,240)
}
function retryDelay(response,attempt){
 const after=Number(response?.headers?.get?.('retry-after'))
 if(after>0&&after<=8)return after*1000
 return [800,2500,5000][attempt]||5000
}
module.exports=async(req,res)=>{

 res.setHeader('Cache-Control','no-store')
 if(req.method!=='POST'||!req.headers['content-type']?.startsWith('application/json'))return res.status(405).end()
 const {model,messages,check,think,search,limit}=req.body||{}
 // 続きの生成：直前の回答の末尾（resume）と、その時点でコードブロックが開いているか（resumeFence）
 const resume=typeof req.body?.resume==='string'&&req.body.resume?req.body.resume.slice(-12000):''
 const routes=new Map([
 ['orKey',['openrouter','https://openrouter.ai/api/v1']],
 ['ocKey',['orca','https://api.orcarouter.ai/v1']],
 ['nvKey',['nvidia','https://integrate.api.nvidia.com/v1']],
 ['dsKey',['deepseek','https://api.deepseek.com']],
 ['vgKey',['vercel','https://ai-gateway.vercel.sh/v1']],
 ['gmKey',['gemini','https://generativelanguage.googleapis.com/v1beta/openai']],
 ['plKey',['pollinations','https://gen.pollinations.ai/v1']],
 ['cfKey',['cloudflare','']],
 ['msKey',['modelscope','https://api-inference.modelscope.ai/v1']],
 ['opKey',['openrouter-paid','https://openrouter.ai/api/v1']]
 ])
 const source=req.body?.provider||({'openrouter/free':'orKey','orcarouter/free':'ocKey','nvidia/nemotron-3.5-super-vl-120b-a12b':'nvKey','deepseek-flash':'dsKey','deepseek-v4-pro':'dsKey'})[model]
 if(!routes.has(source))return res.status(400).end()
 const [service,base]=routes.get(source)
 const free=service==='openrouter'
 const deep=['deepseek-flash','deepseek-v4-pro']
 // OpenRouter 推奨のアプリ識別ヘッダー（混雑時の扱いや統計に使われる）
 // Cloudflare はアカウントごとにURLが違うので、キーから接続先と認証ヘッダーを作る
 const target=auth=>{
 if(service!=='cloudflare')return {url:base+'/chat/completions',auth}
 const a=cfAccess(auth)
 return a?{url:a.base+'/v1/chat/completions',auth:a.auth}:null
 }
 // 有料の OpenRouter は無料側と別の接続先にして、無料側の料金上限はそのまま残す
 const paidRouter=service==='openrouter-paid'
 const appHeaders=free||paidRouter?{'HTTP-Referer':'https://conet-panda.vercel.app','X-Title':'Conet'}:{}
 // 設定では直らない失敗：一覧にあるが呼び出せない（gone）／提供元で一時停止中（down）
 function kindOf(status,raw=''){
 if(/DEGRADED function|function cannot be invoked|function (?:is )?(?:not ready|inactive|unavailable)|no (?:healthy|available) (?:instances|workers|replicas)/i.test(raw))return 'down'
 // ModelScope は呼び出せないモデルに 400 や 401 を返す
 if(service==='modelscope'&&/has no provider supported|model does not exist or you do not have access/i.test(raw))return 'gone'
 if(status===404&&!(free&&/data policy|privacy|guardrail|no endpoints/i.test(raw)))return 'gone'
 return ''
 }
 // NVIDIA API Catalog の /models には料金・入出力形式の情報が無いため、ID から会話用でないモデルを除外する
 const nvidiaSkip=/(embed|rerank|retriev|guard|safety|reward|moderation|parse|ocr|clip|asr|tts|whisper|parakeet|canary|riva|deplot|kosmos|flux|diffusion|sdxl|bge|grounding|detector|segment|esm2|molmim|diffdock|genmol|alphafold|openfold|proteinmpnn|evo2|maisi|vista3d|audio2face|fourcastnet|corrdiff)/i
 const nvidiaVision=/(?:^|[\/_.-])(?:vl|vlm|vila|neva)(?:$|[\/_.-])|vision|multimodal|llama-4|gemma-[34]|cosmos-reason|kimi-k2[.]5/i
 // 一覧に載っていても、ふつうの会話には使えないモデル。理由を返す（使えるなら空文字）
 function unfit(id,x){
 if(/[-:]batch$/i.test(id))return 'まとめて処理する専用'
 if(/(?:^|[\/_.-])(?:decision|decider|gliner\d*|pii)(?:$|[\/_.:-])/i.test(id))return '分類・検出専用'
 if(/starcoder/i.test(id))return 'コード補完専用'
 if(service==='cloudflare'){
 if(x.paid)return '有料プランが必要'
 if(x.ended)return '提供終了'
 if(/guard|safeguard|translat|indictrans|m2m100|sqlcoder|embed|rerank|-lora(?:$|-)/i.test(id))return '会話用ではない'
 }
 // ModelScope：公開一覧には呼び出せないモデルも載る。実際に使えた提供元（DeepSeek・Qwen公式）だけを残す
 if(service==='modelscope'&&!/^(deepseek-ai|Qwen)\//.test(id))return 'APIで使えない'
 if(service==='modelscope'&&/judger|sqlcoder|xiyansql|image-edit|qwen-image|embed|rerank|guard|-asr|-tts/i.test(id))return '会話用ではない'
 if(service==='vercel'){
 const output=x.modalities?.output
 if(Array.isArray(output)&&output.includes('image'))return '画像生成用'
 if(/guard|moderation/i.test(id))return '安全判定用'
 if(/^morph\//i.test(id))return 'コード編集専用'
 if(/hy-mt|translat/i.test(id))return '翻訳専用'
 }
 // 受け付ける設定がツールの指定だけのモデルは、文章を返さない
 const params=x.supported_parameters
 if((free||service==='openrouter-paid')&&Array.isArray(params)&&params.length&&params.every(p=>/^(parallel_)?tool(s|_choice|_calls)$/.test(p)))return 'ツール呼び出し専用'
 return ''
 }
 let verified
 function allowed(id,x){
 if(service==='vercel')return (x.type??'language')==='language'&&!x.deprecated_at
 // Gemini：無料枠のある会話モデルだけ（Gemma は無料）
 if(service==='gemini')return x.free===true&&!geminiSkip.test(id)
 // ModelScope：「:auto」などが付くIDは外部の提供元へ回すもの（別の鍵と料金が必要）なので出さない
 if(service==='modelscope')return !id.includes(':')
 // Cloudflare：自社で動かしているモデル（@cf/・@hf/）だけ。外部会社のモデルは別料金
 if(service==='cloudflare')return /^@(cf|hf)\//.test(id)
 // Pollinations：有料クレジット専用・エージェント・特化型・停止中を除く。コミュニティ（第三者運営）は完全無料のものだけ
 if(service==='pollinations'){
 if(x.category!=='text'||x.paid_only===true||x.agent||x.is_specialized||x.health?.status==='down')return false
 if(Array.isArray(x.supported_endpoints)&&!x.supported_endpoints.includes('/v1/chat/completions'))return false
 if(Array.isArray(x.input_modalities)&&x.input_modalities.includes('audio'))return false
 return !x.community||pollinationsFree(x)
 }
 // OpenRouter 有料：料金がかかる文章モデルだけ（振り分け用の料金不定モデルと終了済みは除く）
 if(service==='openrouter-paid'){
 const p=Number(x.pricing?.prompt),c=Number(x.pricing?.completion)
 if(!(p>=0&&c>=0&&p+c>0)||x.expiration_date&&Date.parse(x.expiration_date)<Date.now())return false
 return !/(?:^|[\/_.-])(embed(?:ding|dings)?|rerank(?:er)?|moderation|tts|whisper)(?:$|[\/_.:-])/i.test(id)
 }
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
 // Pollinations：生成の単価がすべて0なら完全無料（それ以外は 🌱 クエストクレジットを消費）
 function pollinationsFree(x){
 const p=x.pricing||{}
 return Object.entries(p).filter(([k])=>k!=='currency').every(([,v])=>Number(v)===0)
 }
 // 残りクレジット（Vercel AI Gateway・Pollinations）／残高（DeepSeek）
 async function balanceOf(auth){
 try{
 if(service==='openrouter-paid'){
 const get=async path=>{const r=await fetch(base+path,{headers:{Authorization:auth,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(6000)});return r.ok?(await r.json()).data:null}
 // クレジット残高が読めないキーでは、キーに設定した上限の残りを使う
 const c=await get('/credits')
 let amount=c?Number(c.total_credits)-Number(c.total_usage):NaN
 if(!Number.isFinite(amount)){const k=await get('/key');amount=typeof k?.limit_remaining==='number'?k.limit_remaining:NaN}
 return Number.isFinite(amount)?{amount,currency:'USD'}:null
 }
 if(service==='pollinations'){
 const r=await fetch('https://gen.pollinations.ai/account/balance',{headers:{Authorization:auth,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(6000)})
 if(!r.ok)return null
 const amount=Number((await r.json()).balance)
 return Number.isFinite(amount)?{amount,currency:'USD'}:null
 }
 if(service==='vercel'){
 const r=await fetch(base+'/credits',{headers:{Authorization:auth,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(6000)})
 if(!r.ok)return null
 const c=await r.json()
 const amount=Number(c.balance)
 return Number.isFinite(amount)?{amount,currency:'USD',used:Number(c.total_used)||null}:null
 }
 if(service==='deepseek'){
 const r=await fetch(base+'/user/balance',{headers:{Authorization:auth,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(6000)})
 if(!r.ok)return null
 const info=(await r.json()).balance_infos?.[0]
 const amount=Number(info?.total_balance)
 return info&&Number.isFinite(amount)?{amount,currency:info.currency||'USD'}:null
 }
 }catch{}
 return null
 }
 if(check&&service==='vercel'){
 if(!req.headers.authorization)return res.status(401).end()
 const r=await fetch(base+'/credits',{headers:{Authorization:req.headers.authorization,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(12000)}).catch(()=>null)
 if(!r)return res.status(502).end()
 if(!r.ok)return res.status(r.status).end()
 const c=await r.json().catch(()=>({}))
 return res.json({ok:true,balance:{amount:Number(c.balance),currency:'USD'}})
 }
 if(check&&paidRouter){
 if(!req.headers.authorization)return res.status(401).end()
 const r=await fetch(base+'/key',{headers:{Authorization:req.headers.authorization,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(12000)}).catch(()=>null)
 if(!r)return res.status(502).end()
 if(!r.ok)return res.status(r.status).end()
 const balance=await balanceOf(req.headers.authorization).catch(()=>null)
 return res.json({ok:true,...(balance?{balance}:{})})
 }
 // Gemini：キーでモデル一覧を読めれば認証OK
 if(check&&service==='gemini'){
 if(!req.headers.authorization)return res.status(401).end()
 const r=await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=50',{headers:{'x-goog-api-key':req.headers.authorization.replace(/^Bearer\s+/i,''),Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(12000)}).catch(()=>null)
 if(!r)return res.status(502).end()
 if(!r.ok){const raw=await r.text().catch(()=>'');return res.status(r.status===400&&/API[_ ]KEY|api key/i.test(raw)?401:r.status).end()}
 return res.json({ok:true})
 }
 // Cloudflare：モデル一覧を読めれば認証OK
 if(check&&service==='cloudflare'){
 const access=cfAccess(req.headers.authorization)
 if(!access)return res.status(401).json({error:CF_KEY_HELP})
 const found=await cfModels(access,new Set()).catch(()=>null)
 if(!found)return res.status(502).end()
 return found.items?res.json({ok:true}):res.status(found.status).end()
 }
 // ModelScope：Magicubeを使わない利用者情報の窓口でトークンを確かめる
 if(check&&service==='modelscope'){
 if(!req.headers.authorization)return res.status(401).end()
 const r=await fetch('https://modelscope.ai/openapi/v1/users/me',{headers:{Authorization:req.headers.authorization,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(12000)}).catch(()=>null)
 if(!r)return res.status(502).end()
 return r.ok?res.json({ok:true}):res.status(r.status).end()
 }
 // Pollinations：キーの有効性と残りクレジット
 if(check&&service==='pollinations'){
 if(!req.headers.authorization)return res.status(401).end()
 const r=await fetch('https://gen.pollinations.ai/account/key',{headers:{Authorization:req.headers.authorization,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(12000)}).catch(()=>null)
 if(!r)return res.status(502).end()
 if(!r.ok)return res.status(r.status).end()
 const balance=await balanceOf(req.headers.authorization)
 return res.json({ok:true,...(balance?{balance}:{})})
 }
 if(req.body.catalog&&service==='deepseek')return res.json({models:deep.map((id,i)=>({id,name:i?'DeepSeek V4 Pro':'DeepSeek Flash',rate:'有料',image:!i,chat:true,reason:true}))})
 if(!req.body.catalog&&(typeof model!=='string'||!model.trim()||model.length>512))return res.status(400).end()
 if(service==='deepseek'&&!deep.includes(model))return res.status(400).end()
 if(service!=='deepseek'&&!(check&&free)){
 const headers={Accept:'application/json',...appHeaders}
 if(req.headers.authorization)headers.Authorization=req.headers.authorization
 const cacheKey=service+':'+digest(headers.Authorization)
 async function listModels(){
 const cached=catalogCache.get(cacheKey)
 if(!req.body.catalog&&!check&&cached&&Date.now()-cached.time<CATALOG_FRESH)return {items:cached.items}
 let status=502,detail=''
 for(let attempt=0;attempt<3;attempt++){
 let r=null
 try{
 const get=path=>fetch(base+path,{headers,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(12000)})
 if(service==='gemini'){
 // Gemini の一覧は OpenAI 互換の窓口では詳細が出ないため、本来の API から読む（キーが必要）
 if(!headers.Authorization)return {status:401}
 const [free,g]=await Promise.all([geminiFreeIds(),fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000',{headers:{'x-goog-api-key':headers.Authorization.replace(/^Bearer\s+/i,''),Accept:'application/json'},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(12000)})])
 r=g
 if(r.ok){
 const items=((await r.json()).models||[]).filter(x=>Array.isArray(x.supportedGenerationMethods)&&x.supportedGenerationMethods.includes('generateContent')).map(x=>{
 const id=String(x.name||'').replace(/^models\//,'')
 return {id,name:x.displayName||id,free:free.has(id)||free.has(geminiBase(id))||/^gemma-/.test(id),gemini:true,thinking:x.thinking===true,out:Number(x.outputTokenLimit)||undefined}
 })
 catalogCache.set(cacheKey,{time:Date.now(),items})
 return {items}
 }
 // 400 は無効なキーのときだけ 401 として扱い、それ以外（地域の制限など）は理由をそのまま伝える
 const raw=await r.text().catch(()=>'')
 status=r.status===400&&/API[_ ]KEY|api key/i.test(raw)?401:r.status
 detail=/location is not supported/i.test(raw)?'この地域からは Gemini API を利用できません':status===401?'':upstreamMessage(raw)
 if([401,403].includes(status))return {status,detail}
 if(!TRANSIENT.includes(status))break
 if(attempt<2)await sleep(retryDelay(r,attempt))
 continue
 }
 if(service==='cloudflare'){
 const access=cfAccess(headers.Authorization)
 if(!access)return {status:401,detail:CF_KEY_HELP}
 const found=await cfModels(access,await cfPaidIds())
 r=found.r;status=found.status
 if(found.items){catalogCache.set(cacheKey,{time:Date.now(),items:found.items});return {items:found.items}}
 detail=status===404||/7003|could not route/i.test(found.raw)?'アカウントIDを確認してください':status===401?'':upstreamMessage(found.raw)
 if([401,403,404].includes(status)||!TRANSIENT.includes(status))break
 if(attempt<2)await sleep(retryDelay(r,attempt))
 continue
 }
 r=await get((free||paidRouter)&&headers.Authorization?'/models/user':service==='vercel'&&headers.Authorization?'/models?include_availability':'/models')
 if(service==='vercel'&&headers.Authorization&&!r.ok&&r.status!==401&&r.status!==403)r=await get('/models')
 if((free||paidRouter)&&headers.Authorization&&[404,405].includes(r.status))r=await get('/models')
 if(r.ok){
 const data=await r.json(),items=data.data??data.models??data
 if(Array.isArray(items)){
 catalogCache.set(cacheKey,{time:Date.now(),items})
 if(catalogCache.size>200)catalogCache.delete(catalogCache.keys().next().value)
 return {items}
 }
 status=502
 }else{
 status=r.status
 if([401,403].includes(status))return {status}
 if(!TRANSIENT.includes(status))break
 }
 }catch{status=502}
 if(attempt<2)await sleep(retryDelay(r,attempt))
 }
 if(cached&&Date.now()-cached.time<CATALOG_STALE)return {items:cached.items,stale:true}
 return {status,detail}
 }
 try{
 const listed=await listModels()
 if(!listed.items){
 // 一覧が取れなくても、無料と明示されたIDなら送信を続ける（推論の有無などは送らない）
 const knownFree=!req.body.catalog&&!check&&(free?model==='openrouter/free'||/:free$/.test(model):service==='nvidia'?!nvidiaSkip.test(model):model==='orcarouter/free')
 if(!knownFree||[401,403].includes(listed.status))return res.status(listed.status||502).json({error:'モデル一覧を取得できませんでした（'+(listed.status||502)+'）'+(listed.detail?'　'+listed.detail:'')})
 verified={id:model,image:null,reason:null,unlisted:true}
 }else{
 const items=listed.items,hidden={}
 // NVIDIA：終了したモデルも一覧に残るので、公式カタログと照合する。照合の誤りで送信まで止めないよう、一覧と接続確認だけで使う
 let ngc=service==='nvidia'&&(req.body.catalog||check)?await nvidiaCatalog():null
 if(ngc){
 const ids=items.map(x=>typeof x==='string'?x:x?.id).filter(id=>typeof id==='string'&&!nvidiaSkip.test(id)&&!unfit(id,{}))
 if(ids.filter(id=>ngc.has(plainName(id))).length<ids.length/2)ngc=null
 }
 const closed=id=>{if(!ngc)return '';const c=ngc.get(plainName(id));return !c?'提供終了の可能性':!c.free?'無料枠なし':!c.chat?'会話用ではない':''}
 const models=items.map(x=>{
 if(!x)return null
 const id=typeof x==='string'?x:x.id||x.model
 if(typeof id!=='string'||!id.trim())return null
 const arch=x.architecture||{},input=arch.input_modalities||x.input_modalities||x.modalities?.input,output=arch.output_modalities||x.output_modalities||x.modalities?.output
 if(!allowed(id,x))return null
 const why=unfit(id,x)||closed(id)
 if(why){hidden[id]=why;return null}
 if(Array.isArray(output)&&!output.includes('text')||Array.isArray(input)&&!input.includes('text'))return null
 if(free&&(!Array.isArray(output)||!Array.isArray(input)))return null
 const rate=service==='vercel'||paidRouter?'有料':'無料'
 if(service==='gemini')return {id,name:x.name,rate,image:/^gemini-/.test(id)?true:null,chat:true,reason:x.thinking,out:x.out}
 if(service==='cloudflare')return {id,name:x.name,rate,image:x.vision,chat:true,reason:x.reasoning,effort:x.efforts,context:x.context,price:x.price,...(x.must?{must:true}:{})}
 if(service==='modelscope')return {id,name:id.split('/').pop(),rate,image:null,chat:true,reason:/qwen[34]|glm-[45]/i.test(id)}
 if(service==='pollinations'){
 const perM=v=>{const n=Number(v);return Number.isFinite(n)?Math.round(n*1e6*10000)/10000:null}
 const p=x.pricing||{}
 return {id,name:typeof x.title==='string'?x.title:id,rate,image:Array.isArray(input)?input.includes('image'):null,chat:true,reason:x.reasoning===true||(Array.isArray(x.supported_parameters)&&x.supported_parameters.includes('reasoning_effort')),effort:Array.isArray(x.supported_parameters)?x.supported_parameters.includes('reasoning_effort'):false,out:Number(x.top_provider?.max_completion_tokens)||undefined,price:{in:perM(p.promptTextTokens),out:perM(p.completionTextTokens),cache:perM(p.promptCachedTokens)},credit:pollinationsFree(x)?'free':'quest',community:x.community===true,...(x.health?.status==='degraded'?{weak:Math.round(Number(x.health.success_rate)||0)}:{})}
 }
 // Vercel：100万トークンあたりの料金と、このキー（チーム）で使えるか（無料クレジット可／有料クレジットのみ）
 const perM=v=>{const n=Number(v);return Number.isFinite(n)?Math.round(n*1e6*10000)/10000:null}
 const price=service==='vercel'?{in:perM(x.pricing?.input),out:perM(x.pricing?.output),cache:perM(x.pricing?.input_cache_read)}:paidRouter?{in:perM(x.pricing?.prompt),out:perM(x.pricing?.completion),cache:perM(x.pricing?.input_cache_read)}:undefined
 const elig=x.model_eligibility
 const credit=service!=='vercel'||!elig?undefined:elig.status==='eligible'?'free':'paid'
 const image=Array.isArray(input)?input.includes('image'):service==='nvidia'&&nvidiaVision.test(id)?true:['openrouter/free','deepseek-flash','nvidia/nemotron-3.5-super-vl-120b-a12b'].includes(id)?true:['orcarouter/free','deepseek-v4-pro'].includes(id)?false:null
 return {id,name:typeof x.name==='string'?x.name:id,rate,image,chat:Array.isArray(output)?output.includes('text'):null,reason:Array.isArray(x.supported_parameters)?x.supported_parameters.includes('reasoning'):Array.isArray(x.tags)?x.tags.includes('reasoning'):null,out:Number(x.top_provider?.max_completion_tokens||x.max_completion_tokens||(service==='vercel'?x.max_tokens:0))||undefined,...(x.reasoning?.mandatory===true?{must:true}:{}),price,credit,creditNote:typeof elig?.reason==='string'?elig.reason.slice(0,120):undefined}
 }).filter(Boolean)
 if(req.body.catalog){
 if(service==='modelscope'){
 await Promise.all(models.map(async m=>{m.task=await msTask(m.id);if(m.task)m.image=/image-text|multimodal|visual/i.test(m.task)}))
 for(let i=models.length-1;i>=0;i--){const t=models[i].task;delete models[i].task;if(t&&!/text-generation|text2text|image-text|multimodal|chat/i.test(t)){hidden[models[i].id]='会話用ではない';models.splice(i,1)}}
 }
 if(free)await Promise.all(models.slice(0,60).map(async m=>{const rate=await uptimeOf(m.id);if(rate!==null&&rate<WEAK)m.weak=Math.round(rate)}))
 return res.json({models,hidden})
 }
 verified=models.find(m=>m.id===model)
 // 画像を送るときだけ、画像に対応するかを確かめる
 if(service==='modelscope'&&verified&&Array.isArray(messages)&&messages.some(m=>Array.isArray(m?.content)))verified.image=/image-text|multimodal|visual/i.test(await msTask(model))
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
 if(!verified&&hidden[model])return res.status(422).json({error:model+' は会話に使えないモデルです（'+hidden[model]+'）。「モデル選択」から外してください',unavailable:'gone'})
 if(!verified)return res.status(422).json({error:service==='vercel'?'Vercel AI Gateway の会話モデルとして確認できません':service==='gemini'?'Gemini の無料枠で使える会話モデルとして確認できません':paidRouter?'OpenRouter の有料の会話モデルとして確認できません':'無料の会話モデルとして確認できません'})
 }
 }catch{return res.status(502).json({error:'モデル一覧を取得できませんでした'})}
 }

 if(!req.headers.authorization)return res.status(401).end()
 if(!check&&(!Array.isArray(messages)||!messages.length))return res.status(400).end()
 if(!check&&(model==='orcarouter/free'||model==='deepseek-v4-pro'||verified&&!verified.unlisted&&verified.image!==true)&&messages.some(m=>typeof m?.content!=='string'))return res.status(400).end()
 const options={redirect:'error',headers:{...appHeaders,Authorization:req.headers.authorization,'Content-Type':'application/json'}}
 try{
 // 動作確認：短い依頼を1回だけ送り、呼び出せるかを返す
 if(req.body.probe===true){
 try{
 const to=target(req.headers.authorization)
 if(!to)return res.json({status:401,kind:'key',detail:CF_KEY_HELP})
 const p=await fetch(to.url,{...options,headers:{...options.headers,Authorization:to.auth},method:'POST',body:JSON.stringify({model,messages:[{role:'user',content:'Reply OK'}],max_tokens:16,stream:false}),signal:AbortSignal.timeout(40000)})
 const raw=p.ok?'':await p.text().catch(()=>'')
 if([401,403].includes(p.status)&&!kindOf(p.status,raw))return res.json({status:p.status,kind:'key',detail:upstreamMessage(raw)})
 return res.json({status:p.status,kind:p.ok?'ok':kindOf(p.status,raw)||(TRANSIENT.includes(p.status)?'busy':'error'),detail:upstreamMessage(raw)})
 }catch{return res.json({status:0,kind:'busy',detail:'応答がありませんでした'})}
 }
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
 const b=!free&&info.balance_infos?.[0]
 return res.status(!free&&info.is_available===false?402:200).json({ok:free?!!info.data:!!info.balance_infos,...(b&&Number.isFinite(Number(b.total_balance))?{balance:{amount:Number(b.total_balance),currency:b.currency||'USD'}}:{})})
 }
 const body={model,messages,stream:true}
 // 自動で作り直す回数の上限。画面側の自動継続では、残り回数（maxRounds）だけに抑える
 const AUTO_ROUNDS=Number.isInteger(req.body.maxRounds)?Math.max(0,Math.min(4,req.body.maxRounds)):4,AUTO_WINDOW=150000,CONTINUE_TAIL=6000
 const OPTIONAL=[['reasoning'],['stream_options'],['max_tokens'],['chat_template_kwargs'],['reasoning_effort']]
 const RETHINK_PROMPT='【重要】前回は考える過程が長すぎて、回答を書く前に出力上限に達しました。今回は考える過程を数行に留め、すぐに回答本文を書いてください。下の検討メモはあなた自身がすでに考えた内容です。これを踏まえて、回答を最後まで書き終えることを最優先してください。'
 // 最後のユーザー発言に注記を足した messages を作る（画像付きの発言にも対応）
 function withNote(list,note){
 const copy=list.slice(),last={...copy.at(-1)}
 last.content=Array.isArray(last.content)?[...last.content,{type:'text',text:note}]:String(last.content??'')+'\n\n'+note
 copy[copy.length-1]=last
 return copy
 }
 const CONTINUE_PROMPT='あなたの直前の回答は出力上限で途切れました。途切れた位置の直後の文字から、続きだけをそのまま出力してください。前置き・挨拶・説明・すでに書いた部分の繰り返しは書かないでください。コードブロックの途中で途切れた場合は ``` を新しく書かず、コードの続きをそのまま書いてください。'
 if([1024,2048,4096,8192,16384,32768].includes(limit))body.max_tokens=limit
 if(free){
 body.provider={max_price:{prompt:0,completion:0,request:0,image:0}}

 }
 if(free)body.stream_options={include_usage:true}
 // 提供元の1回あたりの出力上限を超える値は送らない（超えると黙って打ち切る提供元がある）
 const cap=verified?.out>0?verified.out:0
 if(cap&&body.max_tokens>cap)body.max_tokens=cap
 // Cloudflare は指定しないと回答が短く切れるので、必ず上限を送る（入力の余地を残して文脈の4分の1まで）
 if(service==='cloudflare'&&!body.max_tokens)body.max_tokens=Math.min(16384,Math.floor((verified?.context||32000)/4))
 // 思考の量：モデル別の指定（off/low/medium/high）。共通設定のときは従来どおり思考モードのオン／オフだけを伝える
 const thinkLevel=['off','low','medium','high'].includes(req.body.thinkLevel)?req.body.thinkLevel:''
 const thinking=thinkLevel?thinkLevel!=='off':!!think
 if((free||paidRouter||service==='vercel')&&verified?.reason===true&&model!=='openrouter/free'){
 // 思考をオフにできないモデル（LFMなど。一覧の reasoning.mandatory）には「オフ」を送らない
 if(!thinking){if(!verified.must)body.reasoning={enabled:false}}
 else body.reasoning=thinkLevel?{effort:thinkLevel}:{enabled:true}
 }
 if(service==='nvidia'&&/nemotron-3|qwen3|qwen4/i.test(model))body.chat_template_kwargs={enable_thinking:thinking}
 // Gemini・Pollinations はモデル別に思考の量を選んだときだけ伝える（共通設定のときはモデル標準）
 if(service==='gemini'&&thinkLevel&&verified?.reason)body.reasoning_effort=thinkLevel==='off'?'none':thinkLevel
 if(service==='pollinations'&&verified?.effort&&['low','medium','high'].includes(thinkLevel))body.reasoning_effort=thinkLevel
 if(service==='pollinations'||paidRouter)body.stream_options={include_usage:true}
 if(service==='cloudflare'){
 body.stream_options={include_usage:true}
 // モデル別に選んだときだけ伝える。思考をオフにできないモデルには「オフ」を送らない
 if(verified?.reason&&thinkLevel==='off'&&!verified.must)body.chat_template_kwargs={enable_thinking:false}
 if(verified?.effort&&['low','medium','high'].includes(thinkLevel))body.reasoning_effort=thinkLevel
 }
 if(service==='modelscope'){
 body.stream_options={include_usage:true}
 if(verified?.reason&&thinkLevel==='off')body.chat_template_kwargs={enable_thinking:false}
 }
 if(service==='deepseek'){
 body.thinking={type:think?'enabled':'disabled'}
 if(think)body.reasoning_effort=['low','high','max'].includes(req.body.effort)?req.body.effort:'high'
 body.stream_options={include_usage:true}
 if(search&&!req.body.searchReady)return res.status(409).end()
 }
 function continuing(prior){
 const tail=prior.length>CONTINUE_TAIL?'（前半は省略）…'+prior.slice(-CONTINUE_TAIL):prior
 body.messages=[...messages,{role:'assistant',content:tail},{role:'user',content:CONTINUE_PROMPT}]
 if(body.thinking){body.thinking={type:'disabled'};delete body.reasoning_effort}
 }
 if(resume)continuing(resume)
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
 function explain(code,detail='',kind=''){
 if(kind==='down')return model+' (一時停止中・'+code+') 提供元でこのモデルが一時的に停止しています（不調・メンテナンス中）。設定の問題ではありません。時間をおくか、別のモデルを選んでください'+(detail?'　詳細: '+detail:'')
 if(kind==='gone')return model+' (呼び出し不可・'+code+') このモデルは一覧に載っていますが、現在APIから呼び出せません（未公開・提供終了・準備中など）。設定の問題ではないため、別のモデルを選んでください'+(detail?'　詳細: '+detail:'')
 const note={400:'モデルが入力形式や設定を受け付けませんでした',401:'APIキーが無効です',402:'残高またはアカウントの利用条件を確認してください',403:'利用権限またはデータ設定を確認してください',404:'利用可能な接続先がありません。配信状況やプライバシー設定を確認してください',408:'提供元の応答が時間内に始まりませんでした',413:'入力上限を超えました',429:'利用上限または混雑です。時間をおいて再試行してください',500:'提供元の内部エラーです',502:'提供元の応答エラーです',503:'モデルが一時的に利用できません',504:'提供元の応答がタイムアウトしました'}[code]
 let hint=''
 if(free&&code===404&&/data policy|privacy|guardrail|no endpoints/i.test(detail))hint='　OpenRouter の Settings → Privacy で無料モデル向けのデータ方針を許可すると使える場合があります。'
 else if(free&&code===429&&/per-day|daily/i.test(detail))hint='　無料モデルの1日の上限に達しました（日本時間9時ごろリセット）。'
 else if(free&&code===429)hint='　無料モデルは混雑しやすいため、少し待つか別のモデルを選んでください。'
 else if(service==='gemini'&&code===429)hint=/limit: 0/i.test(detail)?'　このモデルはあなたのキーでは無料枠の対象外です。別のモデルを選んでください。':'　Gemini の無料枠の上限です（1分あたり・1日あたりの回数制限。1日分は日本時間の夕方にリセット）。'
 else if(service==='cloudflare'&&code===429&&/neuron|daily/i.test(detail))hint='　Cloudflare の無料枠（1日1万Neurons）を使い切りました。日本時間の午前9時にリセットされます。'
 else if(service==='cloudflare'&&/\bagree\b/i.test(detail))hint='　このモデルは初回に利用規約への同意が必要です。Cloudflare の Playground で一度「agree」と送ってください。'
 else if(service==='modelscope'&&code===429)hint='　ModelScope の Magicube が足りないか、混雑しています。Magicube は ModelScope にログインすると1日200もらえます（当日限り）。'
 else if(service==='modelscope'&&[401,403].includes(code))hint='　ModelScope は Alibaba Cloud アカウントの連携と本人確認が必要です。modelscope.ai のトークンかも確認してください。'
 else if(paidRouter&&code===402)hint='　OpenRouter のクレジットが足りません。openrouter.ai/credits で残高を確認してください（残高が少ないときは、最大出力トークンを下げると使える場合があります）。'
 else if(service==='pollinations'&&code===402)hint='　Pollinations の 🌱クエストクレジットが足りません。enter.pollinations.ai の Quests で無料で増やせます。'
 return model+' ('+code+') '+(note||'モデルの提供元でエラーが発生しました')+(detail?'　詳細: '+detail:'')+hint
 }
 let begun=false
 function begin(){
 res.setHeader('Content-Type','text/event-stream; charset=utf-8')
 res.setHeader('Cache-Control','no-store, no-transform')
 res.setHeader('X-Accel-Buffering','no')
 begun=true
 emit({phase:'waiting'})
 }
 function emit(data){
 if(!live||!begun||res.destroyed||res.writableEnded)return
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
 const spent={in:0,out:0,cached:0,cost:0}
 const DAILY=/per-day|daily|PerDay|limit: 0|free_tier/i
 let roundUse=null,roundCost=0,streamCode=0,streamRetry=false,routed=''
 // 1回の受信が終わったら使用量を合計に加える
 function settle(){
 if(roundUse){
 const u=roundUse,num=v=>Number(v)||0,hit=num(u.prompt_cache_hit_tokens??u.prompt_tokens_details?.cached_tokens)
 spent.in+=num(u.prompt_tokens);spent.out+=num(u.completion_tokens);spent.cached+=hit
 result.usage={...u,prompt_tokens:spent.in,completion_tokens:spent.out,...(spent.cached?{prompt_cache_hit_tokens:spent.cached}:{})}
 emit({usage:result.usage})
 }
 spent.cost+=roundCost;roundUse=null;roundCost=0
 }
 const stripped=new Set()
 let rethinks=0,finished=false,reasoning=false,finishCode,nativeCode='',genId='',roundStart=0,usedKey='',rounds=0,reasoningText='',thinkStart=0,thinkMs=0,sent=false
 const REASON_CAP=30000
 // 思考（推論）テキストを受け取ったらそのまま画面へ流す
 function think(text){
 if(!text)return
 if(!thinkStart)thinkStart=Date.now()
 if(!reasoning)emit({phase:'thinking'})
 reasoning=true;sent=true
 if(reasoningText.length<REASON_CAP)reasoningText+=text.slice(0,REASON_CAP-reasoningText.length)
 emit({reasoning:text})
 }
 // 自動継続の直後は、前回の末尾と重なる書き出しや、開いたままのコードブロックを開き直す ``` を取り除く
 let guard=resume?'':null
 const fenceBase=req.body.resumeFence===true?1:0
 function trimJoin(text){
 let t=text
 if((fenceBase+(result.content.match(/```/g)||[]).length)%2===1)t=t.replace(/^\s*```[^\n`]*\n/,'')
 const end=(resume+result.content).slice(-600)
 for(let k=Math.min(t.length,end.length);k>=12;k--)if(end.endsWith(t.slice(0,k))){t=t.slice(k);break}
 return t
 }
 function release(){if(guard===null)return;const t=trimJoin(guard);guard=null;answer(t)}
 function answer(text){
 if(!text)return
 if(guard!==null){guard+=text;if(guard.length<200)return;text=trimJoin(guard);guard=null;if(!text)return}
 if(thinkStart&&!thinkMs){thinkMs=Date.now()-thinkStart;emit({thinkMs})}
 reasoning=false;sent=true
 result.content+=text
 emit({choices:[{delta:{content:text}}]})
 }
 // 本文の先頭に <think>…</think> を書くモデル（Qwen系など）は思考部分を分けて扱う
 let tagMode=null,pending=''
 function content(text){
 if(tagMode===false)return answer(text)
 pending+=text
 if(tagMode===null){
 const t=pending.replace(/^\s+/,'')
 if(!t||'<think>'.startsWith(t))return
 if(!t.startsWith('<think>')){tagMode=false;const all=pending;pending='';return answer(all)}
 tagMode=true;pending=t.slice(7)
 }
 const end=pending.indexOf('</think>')
 if(end>=0){
 think(pending.slice(0,end))
 const rest=pending.slice(end+8).replace(/^\s+/,'')
 pending='';tagMode=false
 return answer(rest)
 }
 const keep=Math.min(8,pending.length)
 think(pending.slice(0,pending.length-keep))
 pending=pending.slice(pending.length-keep)
 }
 function flush(){
 if(pending){
 const rest=pending;pending=''
 if(tagMode===true)think(rest);else answer(rest)
 }
 release()
 }
 function accept(line){
 if(!line.startsWith('data:'))return
 const str=line.slice(5).trim()
 if(!str)return
 if(str==='[DONE]'){finished=true;return}
 let event
 // 壊れた1行だけで回答全体を捨てない
 try{event=JSON.parse(str)}catch{return}
 if(!event||typeof event!=='object')return
 if(event.error){
 const raw=JSON.stringify(event),detail=upstreamMessage(raw)
 streamCode=Number(event.error.code)||502
 const kind=kindOf(streamCode,raw)
 result.error=explain(streamCode,detail,kind);if(kind)result.unavailable=kind
 streamRetry=!kind&&TRANSIENT.includes(streamCode)&&!DAILY.test(detail)
 finished=true;return
 }
 if(typeof event.model==='string'&&/\/free$/.test(model))routed=event.model
 const choice=event.choices?.[0],d=choice?.delta||choice?.message||{}
 if(choice?.finish_reason)finishCode=choice.finish_reason
 if(choice?.native_finish_reason)nativeCode=String(choice.native_finish_reason)
 if(typeof event.id==='string'&&event.id)genId=event.id
 if(event.usage){
 // 途中経過を何度も送る提供元があるため、足し合わせずに最後の値を使う（合計は1回の受信が終わるたびに確定）
 roundUse=event.usage;roundTokens=event.usage.completion_tokens
 }
 const gw=Number(event.usage?.cost??event.provider_metadata?.gateway?.cost??event.providerMetadata?.gateway?.cost)
 if(Number.isFinite(gw)&&gw>0)roundCost=gw
 const thought=typeof d.reasoning_content==='string'&&d.reasoning_content?d.reasoning_content:typeof d.reasoning==='string'&&d.reasoning?d.reasoning:Array.isArray(d.reasoning_details)?d.reasoning_details.map(x=>typeof x?.text==='string'?x.text:typeof x?.summary==='string'?x.summary:'').join(''):typeof d.thinking==='string'?d.thinking:''
 if(thought)think(thought)
 else if(d.reasoning_details?.length||d.thinking){if(!thinkStart)thinkStart=Date.now();if(!reasoning)emit({phase:'thinking'});reasoning=true}
 if(d.tool_calls?.some(t=>t.function?.name?.includes('search'))||d.web_search_results)emit({phase:'searching'})
 if(typeof d.content==='string'&&d.content)content(d.content)
 }
 const began=Date.now()
 let roundTokens=null
 // 使用量が届かず本文が長いときは、OpenRouter の生成記録で出力トークン数と終了理由を確かめる
 async function generationStats(){
 if(!free||!genId||roundTokens!=null||!cap||result.content.length-roundStart<cap*0.8)return
 for(let i=0;i<3;i++){
 await sleep(900*(i+1))
 try{
 const r=await fetch(base+'/generation?id='+encodeURIComponent(genId),{headers:{...options.headers,Authorization:usedKey},signal:AbortSignal.timeout(8000)})
 if(r.ok){const g=(await r.json()).data||{};roundTokens=g.native_tokens_completion??g.tokens_completion??null;if(g.native_finish_reason)nativeCode=String(g.native_finish_reason);return}
 }catch{}
 }
 }
 const roundUsage=()=>Number(roundTokens)||0
 const LENGTH_CODES=/^(length|max_tokens|max_output_tokens|max_completion_tokens)$/i
 try{
 for(let round=0;;round++){
 let cut=false
 keys:for(const Authorization of pool){
 for(let attempt=0;attempt<3;attempt++){
 signal.throwIfAborted()
 // 応答ヘッダーが90秒届かない・受信が150秒止まった場合は、その接続を打ち切る
 const head=new AbortController(),stall=new AbortController()
 const headTimer=setTimeout(()=>head.abort(),90000)
 let upstream
 try{
 const to=target(Authorization)
 if(!to){clearTimeout(headTimer);result.error=CF_KEY_HELP;if(!job&&!begun)return res.status(401).json({error:result.error});continue keys}
 upstream=await fetch(to.url,{...options,headers:{...options.headers,Authorization:to.auth},method:'POST',body:JSON.stringify(body),signal:AbortSignal.any([signal,head.signal,stall.signal])})
 }catch(e){
 clearTimeout(headTimer)
 if(signal.aborted)throw e
 result.error=head.signal.aborted?explain(408):'APIに接続できませんでした（通信エラー）'
 if(attempt<2){emit({phase:'retrying',attempt:attempt+2});await sleep(retryDelay(null,attempt));continue}
 if(!job&&!begun)return res.status(head.signal.aborted?504:502).json({error:result.error})
 continue keys
 }
 clearTimeout(headTimer)
 if(!upstream.ok){
 const raw=await upstream.text().catch(()=>'')
 const detail=upstreamMessage(raw)
 // Gemini は無効なキーを 400 で返すので、キーの問題として扱う
 const code=upstream.status===400&&/API[_ ]KEY[_ ]INVALID|API key not valid|API key expired/i.test(raw)?401:upstream.status
 const kind=kindOf(code,raw)
 // 呼び出せない・停止中のモデルは、設定を外しても別のキーでも直らないので、すぐ知らせる
 if(kind){
 result.error=explain(code,detail,kind);result.unavailable=kind
 if(!job&&!begun)return res.status(code).json({error:result.error,unavailable:kind})
 break keys
 }
 // 思考の指定（オフ・量）を受け付けないモデルは、指定を外して1度だけ送り直す
 // 400/422（入力上限以外）は、任意の指定を1つずつ外して送り直す（思考の指定 → 使用量の要求 → 最大出力 → 思考切替）
 if([400,422].includes(code)&&!/context|too long|too many/i.test(raw)){
 const step=OPTIONAL.find(([k])=>!stripped.has(k)&&body[k]!==undefined)
 if(step){stripped.add(step[0]);delete body[step[0]];emit({phase:'adjusting'});attempt--;continue}
 }
 if([400,413,422].includes(code)&&(code===413||/context_length_exceeded|context window|maximum context|context length|too many (input )?tokens|input (is )?too long|prompt (is )?too long/i.test(raw))){
 if(!job&&!begun)return res.status(413).json({error:'モデルの入力上限を超えました'})
 result.error='モデルの入力上限を超えたため、内容を省略せず生成を中止しました。長い入力に対応するモデルを選んでください。'
 break keys
 }
 result.error=explain(code,detail)
 // 一時的な混雑・障害は同じキーで少し待って再試行（1日の上限到達は除く）
 if(TRANSIENT.includes(code)&&attempt<2&&!DAILY.test(detail)){
 emit({phase:'retrying',attempt:attempt+2,status:code})
 await sleep(retryDelay(upstream,attempt))
 continue
 }
 if(!job&&!begun)return res.status(code).json({error:result.error})
 if([401,402,403,429,500,502,503,504].includes(code))continue keys
 break keys
 }
 delete result.error;streamRetry=false
 if(!job&&!begun)begin()
 let last=Date.now()
 const watch=setInterval(()=>{if(Date.now()-last>150000)stall.abort()},5000)
 try{
 if(upstream.headers.get('content-type')?.includes('application/json')){
 accept('data: '+await upstream.text());finished=true
 }else{
 const decoder=new TextDecoder()
 let tail=''
 for await(const chunk of upstream.body){
 last=Date.now()
 signal.throwIfAborted()
 if(!job&&res.destroyed)return
 const lines=(tail+decoder.decode(chunk,{stream:true})).split('\n')
 tail=lines.pop()
 for(const line of lines)accept(line)
 if(finished)break
 }
 if(!finished)accept(tail+decoder.decode())
 }
 }catch(e){
 if(signal.aborted)throw e
 if(!sent&&attempt<2){emit({phase:'retrying',attempt:attempt+2});await sleep(retryDelay(null,attempt));continue}
 result.error=stall.signal.aborted?'提供元からの受信が150秒止まったため中止しました（途中までの回答を保存しました）':'回答の受信が途中で終了しました'
 }finally{clearInterval(watch);settle()}
 // 何も表示していないうちに提供元の一時的なエラーが流れてきたら、待って送り直す（続けて駄目なら次のキー）
 if(streamRetry&&!sent){
 finished=false;finishCode=undefined;nativeCode='';roundTokens=null;tagMode=null;pending=''
 if(attempt<2){emit({phase:'retrying',attempt:attempt+2,status:streamCode});await sleep(retryDelay(null,attempt));continue}
 continue keys
 }
 flush()
 if(result.error)break keys
 usedKey=Authorization
 if(!LENGTH_CODES.test(finishCode||'')&&!LENGTH_CODES.test(nativeCode))await generationStats()
 if(!finished&&!finishCode)result.error='回答の受信が途中で終了しました'
 // 上限で切れた合図は提供元ごとに違う。finish_reason が stop でも、出力トークン数が上限に届いていれば切れたとみなす
 else if(LENGTH_CODES.test(finishCode||'')||LENGTH_CODES.test(nativeCode)||(body.max_tokens||cap)&&roundUsage()>=(body.max_tokens||cap)*0.97)cut=true
 else if(!result.content||['error','content_filter'].includes(finishCode))result.error=reasoningText&&!result.content?'思考の途中で終了し、回答本文を受け取れませんでした。最大出力トークンを増やすか思考を弱めてください':'回答を取得できませんでした'
 break keys
 }
 }
 if(!cut)break
 // 思考だけで上限に達し、回答本文が1文字も無い場合：ここまでの思考メモを渡し、思考を切って回答だけを書かせる
 if(!result.content&&!resume&&reasoningText&&round<AUTO_ROUNDS&&Date.now()-began<AUTO_WINDOW&&rethinks<2){
 rethinks++
 body.messages=withNote(messages,RETHINK_PROMPT+'\n【これまでの検討メモ（末尾）】\n'+reasoningText.slice(-4000))
 // 思考をオフにできないモデルがあるため、思考の設定は変えずに「すぐ回答を書く」指示と検討メモで作り直す
 if(!verified?.must&&(body.reasoning?.enabled===true||body.reasoning?.effort))body.reasoning={effort:'low'}
 if(body.thinking){body.thinking={type:'disabled'};delete body.reasoning_effort}
 rounds=round+1;roundStart=0;genId=''
 finished=false;finishCode=undefined;nativeCode='';roundTokens=null;sent=false;tagMode=null;pending='';guard=null
 emit({phase:'rethinking',round:rethinks})
 continue
 }
 // 出力上限で切れたら、同じ回答の続きを自動で生成してつなげる（提供元の上限より長い回答に対応）
 if(!result.content||round>=AUTO_ROUNDS||Date.now()-began>AUTO_WINDOW){
 result.error=round?'出力上限に達しました（自動で'+round+'回続きを生成しましたが、まだ途中です）。「続きを書く」でさらに続けられます':'出力上限に達しました。「続きを書く」で続きを生成できます（制作設定の「出力」でこのモデルの最大出力トークンを増やすと途切れにくくなります）'
 break
 }
 continuing(resume+result.content)
 rounds=round+1;roundStart=result.content.length;genId=''
 finished=false;finishCode=undefined;nativeCode='';roundTokens=null;sent=false;tagMode=null;pending='';guard=''
 emit({phase:'continuing',round:round+1})
 }
 }catch{result.error=stop.signal.aborted?'生成を停止しました':signal.aborted?'生成時間の上限に達しました':'APIとの通信が途切れました'}
 finally{clearInterval(timer)}
 if(reasoningText){result.reasoning=reasoningText;result.thinkMs=thinkMs||(thinkStart?Date.now()-thinkStart:0)}
 // 切れ方の診断（画面の回答下に小さく表示）
 result.meta={finish:finishCode||'',native:nativeCode||'',tokens:roundTokens??null,cap:body.max_tokens||cap||null,rounds,rethinks,thought:reasoningText.length,...(routed&&routed!==model?{model:routed.slice(0,120)}:{})}
 // Vercel：今回の消費（提供元の報告、無ければ料金表×トークン数）。クレジット制は利用後の残りも添える
 if(service==='vercel'||paidRouter||service==='pollinations'||service==='cloudflare'){
 const p=verified?.price||{}
 const est=((spent.in-spent.cached)*(p.in||0)+spent.cached*(p.cache??p.in??0)+spent.out*(p.out||0))/1e6
 const cost=spent.cost||est
 if(cost>0||spent.in||spent.out)result.meta.cost={usd:Math.round(cost*1e7)/1e7,estimated:!spent.cost,in:spent.in,out:spent.out,...(service==='cloudflare'?{unit:'neurons'}:{})}
 }
 // ModelScope：消費はモデルの大きさで変わるため、呼び出した回数だけを伝える
 if(service==='modelscope'&&result.content)result.meta.cost={usd:0,unit:'magicube',calls:rounds+1,estimated:true}
 if((service==='vercel'||paidRouter||service==='deepseek'||service==='pollinations')&&(spent.in||spent.out||result.content)){
 const b=await balanceOf(usedKey||pool[0])
 if(b)result.meta.balance=b
 }
 emit({meta:result.meta})
 if(result.error)emit({error:result.error,...(result.unavailable?{unavailable:result.unavailable}:{})})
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
