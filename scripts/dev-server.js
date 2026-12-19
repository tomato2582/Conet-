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
 {id:'mock/thinker:free',name:'Mock Thinker (free)',pricing:{prompt:'0',completion:'0'},architecture:{input_modalities:['text','image'],output_modalities:['text']},supported_parameters:['reasoning']},
 {id:'mock/busy:free',name:'Mock Busy (429→OK)',pricing:{prompt:'0',completion:'0'},architecture:{input_modalities:['text'],output_modalities:['text']},supported_parameters:[]},
 {id:'mock/overthinker:free',name:'Mock Overthinker (thinks until cap)',pricing:{prompt:'0',completion:'0'},architecture:{input_modalities:['text'],output_modalities:['text']},supported_parameters:['reasoning'],top_provider:{max_completion_tokens:20}},
 {id:'mock/coder:free',name:'Mock Coder (stops at cap like LFM)',pricing:{prompt:'0',completion:'0'},architecture:{input_modalities:['text'],output_modalities:['text']},supported_parameters:[],top_provider:{max_completion_tokens:20}},
 {id:'mock/policy:free',name:'Mock Policy (404)',pricing:{prompt:'0',completion:'0'},architecture:{input_modalities:['text'],output_modalities:['text']},supported_parameters:[]}]}
 const json=(d,status=200)=>new Response(JSON.stringify(d),{status,headers:{'content-type':'application/json'}})
 let busy=0
 global.fetch=async(url,init={})=>{
 const u=String(url)
 if(!/openrouter\.ai|nvidia\.com|orcarouter|deepseek\.com/.test(u))return real(url,init)
 const auth=init.headers?.Authorization||''
 if(auth.endsWith(' bad'))return json({error:{message:'invalid key'}},401)
 if(/\/models(\/user)?$/.test(u))return json(models)
 if(u.endsWith('/key'))return json({data:{label:'mock'}})
 if(u.endsWith('/user/balance'))return json({is_available:true,balance_infos:[{}]})
 if(!u.endsWith('/chat/completions'))return json({},404)
 const body=JSON.parse(init.body)
 if(!body.stream)return json({choices:[{message:{content:'OK'}}]})
 if(body.model==='mock/policy:free')return json({error:{message:'No endpoints found matching your data policy (Free model publication)'}},404)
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
