// ローカル確認用サーバー（Vercel を使わずに画面と /api/* を動かす）
//   node scripts/dev-server.js            … 本物の提供元APIへ中継（自分のキーが必要）
//   node scripts/dev-server.js --mock     … 偽のAI応答で動作確認（キーは何でもよい。"bad" は無効扱い）
//   PORT=4000 で番号を変更できます。バックグラウンド生成（Vercel Blob）はローカルでは使えないため、
//   画面の「アプリ設定 → バックグラウンドで生成」をオフにして確認してください。
const http=require('http'),fs=require('fs'),path=require('path')
const root=path.join(__dirname,'..'),port=Number(process.env.PORT||4000),mock=process.argv.includes('--mock')
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.png':'image/png','.webmanifest':'application/manifest+json','.json':'application/json'}

if(mock){
 const real=global.fetch,wait=ms=>new Promise(r=>setTimeout(r,ms))
 const models={data:[
 {id:'mock/paid',name:'Mock Paid',pricing:{prompt:'0.000001',completion:'0.000002'},architecture:{input_modalities:['text'],output_modalities:['text']},supported_parameters:[]},
 {id:'mock/thinker:free',name:'Mock Thinker (free)',pricing:{prompt:'0',completion:'0'},architecture:{input_modalities:['text','image'],output_modalities:['text']},supported_parameters:['reasoning']},
 {id:'mock/mustthink:free',name:'Mock Must Think (cannot turn off, like LFM)',pricing:{prompt:'0',completion:'0'},architecture:{input_modalities:['text'],output_modalities:['text']},supported_parameters:['reasoning'],reasoning:{mandatory:true},top_provider:{max_completion_tokens:8192}},
 {id:'mock/markdown:free',name:'Mock Markdown',pricing:{prompt:'0',completion:'0'},architecture:{input_modalities:['text'],output_modalities:['text']},supported_parameters:[]},
 {id:'mock/busy:free',name:'Mock Busy (429→OK)',pricing:{prompt:'0',completion:'0'},architecture:{input_modalities:['text'],output_modalities:['text']},supported_parameters:[]},
 {id:'mock/overthinker:free',name:'Mock Overthinker (thinks until cap)',pricing:{prompt:'0',completion:'0'},architecture:{input_modalities:['text'],output_modalities:['text']},supported_parameters:['reasoning'],top_provider:{max_completion_tokens:20}},
 {id:'mock/coder:free',name:'Mock Coder (stops at cap like LFM)',pricing:{prompt:'0',completion:'0'},architecture:{input_modalities:['text'],output_modalities:['text']},supported_parameters:[],top_provider:{max_completion_tokens:20}},
 {id:'mock/policy:free',name:'Mock Policy (404)',pricing:{prompt:'0',completion:'0'},architecture:{input_modalities:['text'],output_modalities:['text']},supported_parameters:[]},
 {id:'mock/long:free',name:'Mock Long (slow long answer)',pricing:{prompt:'0',completion:'0'},architecture:{input_modalities:['text'],output_modalities:['text']},supported_parameters:[]},
 {id:'mock/degraded:free',name:'Mock Degraded (400 DEGRADED)',pricing:{prompt:'0',completion:'0'},architecture:{input_modalities:['text'],output_modalities:['text']},supported_parameters:[]},
 {id:'mock/gone:free',name:'Mock Gone (404 page not found)',pricing:{prompt:'0',completion:'0'},architecture:{input_modalities:['text'],output_modalities:['text']},supported_parameters:[]}]}
 const json=(d,status=200)=>new Response(JSON.stringify(d),{status,headers:{'content-type':'application/json'}})
 let busy=0,vgSpent=0
 const pixTasks=new Map(),pixVersion=(id,modelTitle,name,modelType,loraBaseModelType,triggerWords)=>({id,modelId:'9'+id.slice(1),modelTitle,name,modelType,loraBaseModelType,status:'available',extra:{triggerWords}})
 const pixModels=[pixVersion('1828511480573127483','Shiitake-Mix','v1.0','SDXL_MODEL'),pixVersion('2084181602237314823','Tsubaki 3.5','v1','MMDIT26B_MODEL'),pixVersion('1111111111111111111','Mock LoRA XL','v2','MULTI_LORA','SDXL_MODEL','mock style'),pixVersion('2222222222222222222','Mock LoRA Tsubaki','v1','USER_MULTI_LORA','MMDIT26B_MODEL')]
 function pixai(u,init,auth){
 const {pathname:p,searchParams:s}=new URL(u),sdxl=!p.includes('2084181602237314823'),ok={state:'AVAILABLE'}
 if(u.includes('s.pix.ai'))return new Response(null,{status:302,headers:{location:'https://pixai.art/model/9111111111111111111?utm_source=copy_web'}})
 if(p.endsWith('/image/create')){
 const b=JSON.parse(init.body);console.log('PIXAI '+init.body)
 if(/nsfw/.test(b.prompt))return json({code:'NSFW_PROMPT_REJECTED',status:422,message:'rejected'},422)
 if(/poor/.test(b.prompt))return json({code:'INSUFFICIENT_BALANCE',status:403,message:'no credits'},403)
 if(/lost/.test(b.prompt))return new Response('upstream error',{status:504})
 const id=String(3000000000000000000n+BigInt(pixTasks.size));pixTasks.set(id,{n:0,b});return json({id,status:'waiting',outputs:{mediaIds:[],mediaUrls:[]}},201)
 }
 if(p.includes('/task/')){
 const id=p.split('/').pop(),t=pixTasks.get(id);if(!t)return json({code:'NOT_FOUND',status:404,message:'not found'},404)
 t.n++
 if(t.n===1)return json({code:'NOT_FOUND',status:404,message:'not found'},404)
 if(t.n===2)return json({id,status:'running',outputs:{mediaIds:[],mediaUrls:[]}})
 if(/fail/.test(t.b.prompt))return json({id,status:'failed',taskStatusMsgI18n:{defaultMessage:'mock failure'}})
 const ids=Array.from({length:t.b.batchSize},(_,i)=>String(BigInt(id)*10n+BigInt(i)).slice(0,20))
 return json({id,status:'completed',paidQuota:4200,outputs:{seed:'12345',mediaIds:ids,mediaUrls:ids.map((x,i)=>i?'https://images-ng.pixai.art/images/orig/'+x:null)}})
 }
 if(p.endsWith('/media/batch'))return json(s.get('ids').split(',').map(id=>({id,urls:[{variant:'PUBLIC',url:'https://images-ng.pixai.art/images/orig/'+id}]})))
 if(p.endsWith('/capabilities'))return json({cases:{default:{prompt:{limits:{maxLength:sdxl?4096:10000}},negativePrompt:{},batchSize:{},size:{options:[]},...(sdxl?{samplingMethod:{options:['Euler a','Euler','DDIM'].map(value=>({value,access:ok})),default:'Euler a'},samplingSteps:{default:20,limits:{min:1,max:50}},cfgScale:{default:5,limits:{min:1,max:15}}}:{styleKey:{},modelFocus:{},inferenceProfile:{options:[{value:'pro',access:ok},{value:'ultra',access:ok}],default:'pro'}})}}})
 if(p.endsWith('/size-config'))return json({ranges:sdxl?[{name:'M',presets:[{width:992,height:1280,ratioLabel:'7:9',accessStatus:'available'},{width:1024,height:1024,ratioLabel:'1:1',accessStatus:'available'}]},{name:'L',presets:[{width:1088,height:1400,ratioLabel:'7:9',accessStatus:'membership_required'}]}]:[{name:'L',presets:[{width:1104,height:1824,ratioLabel:'3:5',accessStatus:'available'},{width:1280,height:1600,ratioLabel:'4:5',accessStatus:'available'}]}]})
 if(p.endsWith('/search'))return json({data:pixModels.filter(v=>(s.get('usageType')==='LORA')===/LORA/.test(v.modelType)&&(!s.get('loraBaseModelTypes')||v.loraBaseModelType===s.get('loraBaseModelTypes'))).map(v=>({id:v.modelId,title:v.modelTitle,latestAvailableVersion:v}))})
 const id=p.replace('/versions','').split('/').pop(),v=pixModels.find(v=>v.id===id||p.endsWith('/versions')&&v.modelId===id)
 return v?json(p.endsWith('/versions')?[v]:v):json({code:'MODEL_NOT_FOUND',status:404,message:'Model not found'},404)
 }
 global.fetch=async(url,init={})=>{
 const u=String(url)
 if(!/openrouter\.ai|nvidia\.com|orcarouter|deepseek\.com|ai-gateway\.vercel\.sh|googleapis\.com|ai\.google\.dev|pollinations\.ai|pixai\.art|s\.pix\.ai|cloudflare\.com|modelscope\.ai/.test(u))return real(url,init)
 const auth=init.headers?.Authorization||''
 const gkey=init.headers?.['x-goog-api-key']||''
 if(auth.endsWith(' bad'))return json({error:{message:'invalid key'}},401)
 // PixAI（画像生成）：順番待ち→生成中→完了。プロンプトに fail / nsfw / poor を含めると、それぞれの失敗を返す
 if(/pixai\.art|s\.pix\.ai/.test(u))return pixai(u,init,auth)
 // Gemini：料金ページ（無料枠の判定）とモデル一覧
 if(u.includes('ai.google.dev'))return new Response('# pricing\n## Gemini Free {#a}\n*[`gemini-mock-flash`](/x)*\n<th>\nInput price\n</th>\n<th>\nFree of charge\n</th>\n## Gemini Paid {#b}\n*[`gemini-mock-pro`](/x)*\n<th>\nInput price\n</th>\n<th>\nNot available\n</th>\n',{status:200})
 if(u.includes('generativelanguage.googleapis.com/v1beta/models')){
 if(gkey==='bad')return json({error:{code:400,message:'API key not valid. Please pass a valid API key.',status:'INVALID_ARGUMENT'}},400)
 return json({models:[
 {name:'models/gemini-mock-flash',displayName:'Gemini Mock Flash',outputTokenLimit:65536,supportedGenerationMethods:['generateContent'],thinking:true},
 {name:'models/gemini-mock-pro',displayName:'Gemini Mock Pro (paid only)',outputTokenLimit:65536,supportedGenerationMethods:['generateContent'],thinking:true},
 {name:'models/gemini-mock-flash-tts',displayName:'Gemini Mock TTS',supportedGenerationMethods:['generateContent']},
 {name:'models/gemma-mock-27b-it',displayName:'Gemma Mock 27B',outputTokenLimit:8192,supportedGenerationMethods:['generateContent']}]})
 }
 // Pollinations：完全無料・🌱クエストクレジット・有料専用・停止中・コミュニティ
 if(u.includes('pollinations.ai')){
 if(u.endsWith('/v1/models'))return json({object:'list',data:[
 {id:'pollinations/mock-free',title:'Polli Mock Free',category:'text',community:false,paid_only:false,input_modalities:['text'],output_modalities:['text'],supported_endpoints:['/v1/chat/completions'],pricing:{currency:'pollen',promptTextTokens:'0',completionTextTokens:'0'},health:{status:'healthy'}},
 {id:'openai/mock-nano',title:'Mock Nano (quest)',category:'text',community:false,paid_only:false,input_modalities:['text','image'],output_modalities:['text'],supported_endpoints:['/v1/chat/completions'],supported_parameters:['reasoning_effort'],reasoning:true,pricing:{currency:'pollen',promptTextTokens:'0.00000015',completionTextTokens:'0.0000009'},health:{status:'healthy'}},
 {id:'anthropic/mock-paid',title:'Mock Paid only',category:'text',community:false,paid_only:true,input_modalities:['text'],output_modalities:['text'],supported_endpoints:['/v1/chat/completions'],pricing:{currency:'pollen',promptTextTokens:'0.000003',completionTextTokens:'0.000015'},health:{status:'healthy'}},
 {id:'meta/mock-down',title:'Mock Down',category:'text',community:false,paid_only:false,input_modalities:['text'],output_modalities:['text'],supported_endpoints:['/v1/chat/completions'],pricing:{currency:'pollen',promptTextTokens:'0.0000001',completionTextTokens:'0.0000001'},health:{status:'down'}},
 {id:'community/someone/mock-priced',title:'Community priced',category:'text',community:true,paid_only:false,input_modalities:['text'],output_modalities:['text'],supported_endpoints:['/v1/chat/completions'],pricing:{currency:'pollen',promptTextTokens:'0.0000001',completionTextTokens:'0.0000001'},health:{status:'healthy'}},
 {id:'flux',title:'Image model',category:'image',paid_only:false,input_modalities:['text'],output_modalities:['image'],pricing:{currency:'pollen'},health:{status:'healthy'}}]})
 if(u.endsWith('/account/key'))return json({valid:true})
 if(u.endsWith('/account/balance'))return json({balance:Number((0.25-vgSpent).toFixed(6))})
 }
 if(u.includes('ai-gateway.vercel.sh')){
 if(u.includes('/models'))return json({object:'list',data:[
 {id:'openai/gpt-mock-mini',name:'GPT Mock mini',type:'language',max_tokens:16000,tags:['reasoning'],modalities:{input:['text','image'],output:['text']},pricing:{input:'0.00000015',output:'0.0000006'},...(auth?{model_eligibility:{status:'eligible'}}:{})},
 {id:'anthropic/claude-mock',name:'Claude Mock',type:'language',max_tokens:64000,tags:[],modalities:{input:['text'],output:['text']},pricing:{input:'0.000003',output:'0.000015'},...(auth?{model_eligibility:{status:'ineligible',reason:'Requires paid credits'}}:{})}]})
 if(u==='https://openrouter.ai/api/v1/credits')return json({data:{total_credits:10,total_usage:4}})
 if(u.endsWith('/credits'))return json({balance:(4.9-vgSpent).toFixed(6),total_used:(0.1+vgSpent).toFixed(6)})
 }
 // ModelScope：一覧・モデル情報・トークン確認（会話は下の共通の偽応答を使う）
 if(u.includes('modelscope.ai/openapi/'))return json({success:true})
 if(u.includes('modelscope.ai/api/v1/models/'))return json({Data:{Tasks:[{Name:'text-generation'}]}})
 if(u.includes('api-inference.modelscope.ai')&&u.endsWith('/models'))return json({data:[{id:'Qwen/Qwen3-chat'},{id:'Qwen/Qwen3-chat:auto'},{id:'Qwen/CompassJudger'}]})
 // Cloudflare：料金ページの注記とモデル一覧（会話は下の共通の偽応答を使う）
 if(u.includes('developers.cloudflare.com'))return new Response('Some models require a paid billing method. This applies to `@cf/mock/paid`.')
 if(u.includes('api.cloudflare.com')&&u.includes('/models/search')){
 const price={property_id:'price',value:[{unit:'per M input tokens',price:0.1},{unit:'per M output tokens',price:0.3}]}
 return json({success:true,result:[{name:'@cf/mock/chat',properties:[price,{property_id:'context_window',value:'128000'},{property_id:'vision',value:'true'}]},{name:'@cf/mock/paid',properties:[price]},{name:'@cf/mock/thinker',properties:[price,{property_id:'reasoning',value:'true'}]}]})
 }
 // 公開情報：OpenRouterの成功率と、NVIDIAの公式カタログ
 if(/openrouter\.ai.*\/endpoints$/.test(u))return json({data:{endpoints:[{uptime_last_30m:u.includes('busy')?20:100,uptime_last_1d:99}]}})
 if(u.includes('api.ngc.nvidia.com'))return json({resultPageTotal:1,results:[{resources:[...Array.from({length:20},(_,i)=>({name:'other-'+i,labels:[]})),{name:'mock-chat',labels:[{key:'general',values:['chat','Free Endpoint']}]},{name:'mock-chat2',labels:[{key:'general',values:['Chat','Free Endpoint']}]},{name:'mock-paid',labels:[{key:'general',values:['chat','Partner Endpoint']}]}]}]})
 if(/integrate\.api\.nvidia\.com.*\/models$/.test(u))return json({data:['a/mock-chat','a/mock-chat2','a/mock-paid','a/mock-ended','a/mock-decider-v1'].map(id=>({id}))})
 if(/\/models(\/user)?$/.test(u))return json(models)
 if(u.endsWith('/key'))return json({data:{label:'mock'}})
 if(u.endsWith('/user/balance'))return json({is_available:true,balance_infos:[{currency:'USD',total_balance:'9.87'}]})
 if(!u.endsWith('/chat/completions'))return json({},404)
 const body=JSON.parse(init.body)
 if(body.model==='mock/degraded:free')return json({detail:"Function id 'mock': DEGRADED function cannot be invoked"},400)
 if(body.model==='mock/gone:free')return new Response('404 page not found',{status:404})
 if(!body.stream)return json({choices:[{message:{content:'OK'}}]})
 if(body.model==='mock/policy:free')return json({error:{message:'No endpoints found matching your data policy (Free model publication)'}},404)
 if(body.model==='mock/mustthink:free'&&body.reasoning?.enabled===false)return json({error:{message:'Reasoning is mandatory for this endpoint and cannot be disabled.'}},400)
 if(body.model==='mock/busy:free'&&busy++%2===0)return json({error:{message:'Provider returned error: rate limited upstream'}},429)
 const think=body.reasoning?.enabled||body.thinking?.type==='enabled'
 const encoder=new TextEncoder()
 const stream=new ReadableStream({async start(c){
 const send=o=>c.enqueue(encoder.encode('data: '+JSON.stringify(o)+'\n\n'))
 c.enqueue(encoder.encode(': OPENROUTER PROCESSING\n\n'))
 await wait(700)
 if(think)for(const t of ['ユーザーは挨拶をしている。','\n返事は短く、','明るい雰囲気で。','\n日本語で答える。','\n例も1つ添えると親切かもしれない。'])
 {send({choices:[{delta:{reasoning:t}}]});await wait(450)}
 if(body.model==='mock/overthinker:free'){
 const last=JSON.stringify(body.messages.at(-1).content)
 if(/考える過程が長すぎて/.test(last)){for(const t of ['思考メモを踏まえた','回答本文です。']){send({choices:[{delta:{content:t}}]});await wait(400)}send({choices:[{delta:{},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:5}})}
 else{for(const t of ['ええと、','まず考える。','さらに考える…']){send({choices:[{delta:{reasoning:t}}]});await wait(400)}send({choices:[{delta:{},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:20}})}
 c.enqueue(encoder.encode('data: [DONE]\n\n'));c.close();return
 }
 const resumed=/^あなたの直前の回答は出力上限/.test(body.messages.at(-1)?.content||'')
 if(body.model==='mock/coder:free'&&resumed){
 for(const t of ['```js\n  console.lo','g(i)\n}\nconsole.log("done")\n```\n','続きの説明です。']){send({choices:[{delta:{content:t}}]});await wait(500)}
 send({choices:[{delta:{},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:5}})
 c.enqueue(encoder.encode('data: [DONE]\n\n'));c.close();return
 }
 if(body.model==='mock/coder:free'){
 for(const t of ['コードです。\n\n```python\n','def a():\n','    return 1\n','```\n\n次も：\n```js\n','const x = 1\n','for (let i = 0; i < 3; i++) {\n','  console.log(i)\n'])
 {send({choices:[{delta:{content:t}}]});await wait(600)}
 send({choices:[{delta:{},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:20}})
 c.enqueue(encoder.encode('data: [DONE]\n\n'));c.close();return
 }
 if(body.model==='mock/markdown:free'){
 const doc='# 春の桜プラン\n\nおすすめは**早朝**です。*静か*で、~~混雑~~もありません。詳しくは[公式サイト](https://example.com/a_(b))へ。\n\n## 持ち物\n\n1. 飲み物\n   - お茶\n   - `水筒`\n2. 敷物\n\n   大きめが便利です。\n3. カメラ\n\n| 時間 | 場所 | 混雑 |\n|---|:-:|--:|\n| 6:00 | 川沿い | 低 |\n| 9:00 | 公園 | 高 |\n\n> 雨の日は屋内へ。\n\n---\n\nプロンプト：\n```text\n1girl, (masterpiece:1.2), hatsune miku \\(vocaloid\\), long_hair\n```\n2*3*4 は24、<b>タグ</b>はそのまま。\n'
 for(let i=0;i<doc.length;i+=9){send({choices:[{delta:{content:doc.slice(i,i+9)}}]});await wait(25)}
 send({choices:[{delta:{},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:20}})
 c.enqueue(encoder.encode('data: [DONE]\n\n'));c.close();return
 }
 if(body.model==='mock/long:free'){
 for(let i=1;i<=80;i++){send({choices:[{delta:{content:i+'行目：長い回答のテストです。スクロールの追従を確認します。\n\n'}}]});await wait(120)}
 send({choices:[{delta:{},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:20}})
 c.enqueue(encoder.encode('data: [DONE]\n\n'));c.close();return
 }
 if(u.includes('ai-gateway')||u.includes('pollinations'))vgSpent+=0.00135
 for(const t of ['こんにちは！','モックの応答です。\n\n','```js\nconsole.log("hi")\n```\n','以上です。']){send({choices:[{delta:{content:t}}]});await wait(300)}
 send({choices:[{delta:{},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:20}})
 c.enqueue(encoder.encode('data: [DONE]\n\n'));c.close()
 }})
 return new Response(stream,{headers:{'content-type':'text/event-stream'}})
 }
}

http.createServer((req,res)=>{
 const url=new URL(req.url,'http://localhost')
 const api=url.pathname.match(/^\/api\/([a-z]+)$/)
 if(api){
 const file=path.join(root,'api',api[1]+'.js')
 if(!fs.existsSync(file)){res.statusCode=404;return res.end()}
 let data='';req.on('data',c=>data+=c)
 req.on('end',()=>{
 try{req.body=data&&req.headers['content-type']?.startsWith('application/json')?JSON.parse(data):{}}catch{req.body={}}
 req.query=Object.fromEntries(url.searchParams)
 res.status=c=>{res.statusCode=c;return res}
 res.json=j=>{if(!res.headersSent)res.setHeader('Content-Type','application/json');res.end(JSON.stringify(j))}
 Promise.resolve(require(file)(req,res)).catch(e=>{console.error(e);if(!res.headersSent)res.statusCode=500;res.end()})
 })
 return
 }
 const file=path.join(root,path.normalize(url.pathname==='/'?'/index.html':url.pathname))
 if(!file.startsWith(root)||!fs.existsSync(file)||fs.statSync(file).isDirectory()){res.statusCode=404;return res.end()}
 res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream')
 fs.createReadStream(file).pipe(res)
}).listen(port,()=>console.log('Conet dev server: http://localhost:'+port+(mock?'  (mock AI)':'')))
