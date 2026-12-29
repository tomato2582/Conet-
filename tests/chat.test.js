// api/chat.js の自動テスト（外部APIは呼ばず、fetch を差し替えて検証する）
// 実行: npm test
process.env.CONET_RETRY_SCALE='0'
const test=require('node:test'),assert=require('node:assert/strict')
const handler=require('../api/chat.js')

const sse=events=>events.map(e=>'data: '+(typeof e==='string'?e:JSON.stringify(e))+'\n\n').join('')
const stream=(events,status=200)=>new Response(sse(events),{status,headers:{'content-type':'text/event-stream'}})
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}})
const orModels={data:[
 {id:'meta/llama-free:free',name:'Llama free',pricing:{prompt:'0',completion:'0'},architecture:{input_modalities:['text'],output_modalities:['text']},supported_parameters:['reasoning']},
 {id:'paid/model',pricing:{prompt:'0.001',completion:'0.002'},architecture:{input_modalities:['text'],output_modalities:['text']}}]}

let calls=[]
function mock(fn){calls=[];global.fetch=async(url,init={})=>{calls.push({url,init});return fn(url,init,calls.length)}}
function call(body,auth='Bearer good'){
 return new Promise(done=>{
 let out='',code=200
 const res={headersSent:false,destroyed:false,writableEnded:false,headers:{},
 setHeader(k,v){res.headers[k.toLowerCase()]=v},
 status(c){code=c;return res},
 end(x){if(x)out+=x;res.writableEnded=true;done({code,out,res})},
 json(j){out=JSON.stringify(j);res.writableEnded=true;done({code,out,res})},
 write(x){out+=x;res.headersSent=true},once(){}}
 handler({method:'POST',headers:{'content-type':'application/json',...(auth?{authorization:auth}:{})},body},res)
 })
}
const events=out=>out.split('\n\n').filter(l=>l.startsWith('data: ')).map(l=>l.slice(6)).map(l=>l==='[DONE]'?l:JSON.parse(l))
const text=out=>events(out).map(e=>e.choices?.[0]?.delta?.content||'').join('')
const reasoning=out=>events(out).map(e=>e.reasoning||'').join('')
let n=0
const freshKey=()=>'Bearer key'+(++n) // キャッシュを分けるため毎回別のキーにする

test('OpenRouter: 一覧が一時的に失敗しても再試行して送信できる',async()=>{
 let listCalls=0
 mock(url=>{
 if(url.includes('/models')){listCalls++;return listCalls<3?json({},503):json(orModels)}
 return stream([{choices:[{delta:{content:'こんにちは'}}]},{choices:[{delta:{},finish_reason:'stop'}]},'[DONE]'])
 })
 const r=await call({provider:'orKey',model:'meta/llama-free:free',messages:[{role:'user',content:'hi'}]},freshKey())
 assert.equal(r.code,200)
 assert.equal(listCalls,3)
 assert.equal(text(r.out),'こんにちは')
})

test('OpenRouter: 2回目はモデル一覧をキャッシュから使う',async()=>{
 const key=freshKey()
 mock(url=>url.includes('/models')?json(orModels):stream([{choices:[{delta:{content:'A'},finish_reason:'stop'}]},'[DONE]']))
 await call({provider:'orKey',model:'meta/llama-free:free',messages:[{role:'user',content:'hi'}]},key)
 mock(url=>url.includes('/models')?json(orModels):stream([{choices:[{delta:{content:'B'},finish_reason:'stop'}]},'[DONE]']))
 const r=await call({provider:'orKey',model:'meta/llama-free:free',messages:[{role:'user',content:'hi'}]},key)
 assert.equal(calls.filter(c=>c.url.includes('/models')).length,0)
 assert.equal(text(r.out),'B')
})

test('OpenRouter: 一覧が全く取れなくても :free のモデルなら送信を続ける',async()=>{
 mock(url=>url.includes('/models')?json({},503):stream([{choices:[{delta:{content:'OK'},finish_reason:'stop'}]},'[DONE]']))
 const r=await call({provider:'orKey',model:'x/y:free',messages:[{role:'user',content:'hi'}]},freshKey())
 assert.equal(text(r.out),'OK')
 const sent=JSON.parse(calls.find(c=>c.url.endsWith('/chat/completions')).init.body)
 assert.equal(sent.reasoning,undefined)
})

test('OpenRouter: 有料モデルは一覧失敗時に送信しない',async()=>{
 mock(()=>json({},503))
 const r=await call({provider:'orKey',model:'paid/model',messages:[{role:'user',content:'hi'}]},freshKey())
 assert.equal(r.code,503)
 assert.match(JSON.parse(r.out).error,/モデル一覧/)
})

test('OpenRouter: アプリ識別ヘッダーを付ける',async()=>{
 mock(url=>url.includes('/models')?json(orModels):stream([{choices:[{delta:{content:'A'},finish_reason:'stop'}]},'[DONE]']))
 await call({provider:'orKey',model:'meta/llama-free:free',messages:[{role:'user',content:'hi'}]},freshKey())
 const h=calls.find(c=>c.url.endsWith('/chat/completions')).init.headers
 assert.equal(h['X-Title'],'Conet')
 assert.ok(h['HTTP-Referer'])
})

test('混雑(429)は待って再試行し、成功すれば普通に返す',async()=>{
 let chats=0
 mock(url=>{
 if(url.includes('/models'))return json(orModels)
 chats++
 return chats===1?json({error:{message:'Rate limited'}},429):stream([{choices:[{delta:{content:'再試行OK'},finish_reason:'stop'}]},'[DONE]'])
 })
 const r=await call({provider:'orKey',model:'meta/llama-free:free',messages:[{role:'user',content:'hi'}]},freshKey())
 assert.equal(chats,2)
 assert.equal(text(r.out),'再試行OK')
})

test('1日の上限(429 per-day)は再試行せず、理由を返す',async()=>{
 let chats=0
 mock(url=>{
 if(url.includes('/models'))return json(orModels)
 chats++
 return json({error:{message:'Rate limit exceeded: free-models-per-day'}},429)
 })
 const r=await call({provider:'orKey',model:'meta/llama-free:free',messages:[{role:'user',content:'hi'}]},freshKey())
 assert.equal(chats,1)
 assert.equal(r.code,429)
 assert.match(JSON.parse(r.out).error,/1日の上限/)
})

test('OpenRouter 404 (データ方針) はプライバシー設定の案内を出す',async()=>{
 mock(url=>url.includes('/models')?json(orModels):json({error:{message:'No endpoints found matching your data policy'}},404))
 const r=await call({provider:'orKey',model:'meta/llama-free:free',messages:[{role:'user',content:'hi'}]},freshKey())
 assert.equal(r.code,404)
 assert.match(JSON.parse(r.out).error,/Privacy/)
})

test('思考テキスト(reasoning)を画面向けに転送し、本文と分ける',async()=>{
 mock(url=>url.includes('/models')?json(orModels):stream([
 {choices:[{delta:{reasoning:'まず考える。'}}]},
 {choices:[{delta:{reasoning:'次に確認。',reasoning_details:[{text:'次に確認。'}]}}]},
 {choices:[{delta:{content:'答えです'}}]},
 {choices:[{delta:{},finish_reason:'stop'}]},'[DONE]']))
 const r=await call({provider:'orKey',model:'meta/llama-free:free',think:true,messages:[{role:'user',content:'hi'}]},freshKey())
 assert.equal(reasoning(r.out),'まず考える。次に確認。')
 assert.equal(text(r.out),'答えです')
 assert.ok(events(r.out).some(e=>e.phase==='thinking'))
 assert.ok(events(r.out).some(e=>typeof e.thinkMs==='number'))
 const sent=JSON.parse(calls.find(c=>c.url.endsWith('/chat/completions')).init.body)
 assert.deepEqual(sent.reasoning,{enabled:true})
})

test('<think>タグ形式の思考も分離する（チャンク境界をまたいでも）',async()=>{
 mock(url=>url.endsWith('/models')?json({data:[{id:'qwen/qwen3-235b-a22b'}]}):stream([
 {choices:[{delta:{content:'<thi'}}]},{choices:[{delta:{content:'nk>考え中'}}]},{choices:[{delta:{content:'です</th'}}]},
 {choices:[{delta:{content:'ink>\n\n本文'}}]},{choices:[{delta:{content:'です'},finish_reason:'stop'}]},'[DONE]']))
 const r=await call({provider:'nvKey',model:'qwen/qwen3-235b-a22b',messages:[{role:'user',content:'hi'}]},freshKey())
 assert.equal(reasoning(r.out),'考え中です')
 assert.equal(text(r.out),'本文です')
})

test('思考だけで出力上限に達した場合は分かりやすく伝える',async()=>{
 mock(url=>url.includes('/models')?json(orModels):stream([{choices:[{delta:{reasoning:'長い思考'}}]},{choices:[{delta:{},finish_reason:'length'}]},'[DONE]']))
 const r=await call({provider:'orKey',model:'meta/llama-free:free',think:true,messages:[{role:'user',content:'hi'}]},freshKey())
 assert.ok(events(r.out).some(e=>e.error?.startsWith('出力上限に達しました')))
})

test('NVIDIA: 不正なキーは接続確認で401',async()=>{
 mock((url,init)=>url.endsWith('/models')?json({data:[{id:'meta/llama-3.3-70b-instruct'}]}):init.headers.Authorization==='Bearer good'?json({choices:[{message:{content:'OK'}}]}):new Response('',{status:401}))
 const bad=await call({provider:'nvKey',check:true,model:'x'},'Bearer bad')
 assert.equal(bad.code,401)
 const good=await call({provider:'nvKey',check:true,model:'x'},'Bearer good')
 assert.equal(JSON.parse(good.out).inference,true)
})

test('NVIDIA: 埋め込み等の会話向けでないモデルは一覧から除く',async()=>{
 mock(()=>json({data:[{id:'meta/llama-3.3-70b-instruct'},{id:'nvidia/nv-embedqa-e5-v5'},{id:'meta/llama-guard-4-12b'}]}))
 const r=await call({provider:'nvKey',catalog:true},freshKey())
 assert.deepEqual(JSON.parse(r.out).models.map(m=>m.id),['meta/llama-3.3-70b-instruct'])
})

test('通信エラーは何も送っていなければ再試行する',async()=>{
 let chats=0
 mock(url=>{
 if(url.includes('/models'))return json(orModels)
 chats++
 if(chats===1)throw TypeError('fetch failed')
 return stream([{choices:[{delta:{content:'復帰'},finish_reason:'stop'}]},'[DONE]'])
 })
 const r=await call({provider:'orKey',model:'meta/llama-free:free',messages:[{role:'user',content:'hi'}]},freshKey())
 assert.equal(text(r.out),'復帰')
})

test('キーが無いと401',async()=>{
 mock(()=>json(orModels))
 assert.equal((await call({provider:'dsKey',model:'deepseek-flash',messages:[{role:'user',content:'hi'}]},null)).code,401)
})

test('受信開始後の再試行で失敗しても、ストリーム内のエラーとして返す',async()=>{
 let chats=0
 mock(url=>{
 if(url.includes('/models'))return json(orModels)
 chats++
 if(chats===1)return new Response(new ReadableStream({start(c){c.error(TypeError('reset'))}}),{headers:{'content-type':'text/event-stream'}})
 return json({error:{message:'down'}},400)
 })
 const r=await call({provider:'orKey',model:'meta/llama-free:free',messages:[{role:'user',content:'hi'}]},freshKey())
 assert.equal(r.code,200)
 assert.ok(events(r.out).some(e=>typeof e.error==='string'&&e.error.includes('(400)')))
 assert.ok(r.out.includes('[DONE]'))
})

test('出力上限で切れたら自動で続きを生成し、重なりと開き直しの ``` を取り除いてつなげる',async()=>{
 let round=0
 mock((url,init)=>{
 if(url.includes('/models'))return json(orModels)
 round++
 if(round===1)return stream([{choices:[{delta:{content:'説明です。\n```js\nconst a = 1\nconsole.log(a)\n'}}]},{choices:[{delta:{},finish_reason:'length'}]},'[DONE]'])
 const body=JSON.parse(init.body)
 assert.equal(body.messages.at(-2).role,'assistant')
 assert.match(body.messages.at(-1).content,/^あなたの直前の回答は出力上限/)
 return stream([{choices:[{delta:{content:'```js\nconsole.log(a)\n'}}]},{choices:[{delta:{content:'const b = 2\n```\n終わり。'}}]},{choices:[{delta:{},finish_reason:'stop'}]},'[DONE]'])
 })
 const r=await call({provider:'orKey',model:'meta/llama-free:free',messages:[{role:'user',content:'hi'}]},freshKey())
 assert.equal(text(r.out),'説明です。\n```js\nconst a = 1\nconsole.log(a)\nconst b = 2\n```\n終わり。')
 assert.ok(events(r.out).some(e=>e.phase==='continuing'&&e.round===1))
 assert.ok(!events(r.out).some(e=>e.error))
})

test('自動継続は回数に上限があり、超えたら「続きを書く」を案内する',async()=>{
 let n=0
 mock(url=>url.includes('/models')?json(orModels):stream([{choices:[{delta:{content:'部分'+(++n)+'。'}}]},{choices:[{delta:{},finish_reason:'length'}]},'[DONE]']))
 const r=await call({provider:'orKey',model:'meta/llama-free:free',messages:[{role:'user',content:'hi'}]},freshKey())
 assert.equal(n,5)
 assert.ok(events(r.out).some(e=>e.error?.startsWith('出力上限に達しました（自動で4回')))
})

const lfmModels={data:[{id:'liquid/lfm:free',name:'LFM',pricing:{prompt:'0',completion:'0'},architecture:{input_modalities:['text'],output_modalities:['text']},supported_parameters:[],top_provider:{max_completion_tokens:8192}}]}

test('提供元の上限より大きい最大出力は上限に合わせ、stop でも上限まで出力していれば続きを生成する',async()=>{
 const bodies=[]
 mock((url,init)=>{
 if(url.includes('/models'))return json(lfmModels)
 bodies.push(JSON.parse(init.body))
 if(bodies.length===1)return stream([{choices:[{delta:{content:'前半。'}}]},{choices:[{delta:{},finish_reason:'stop'}],usage:{prompt_tokens:5,completion_tokens:8192}},'[DONE]'])
 return stream([{choices:[{delta:{content:'後半。'}}]},{choices:[{delta:{},finish_reason:'stop'}],usage:{prompt_tokens:5,completion_tokens:30}},'[DONE]'])
 })
 const r=await call({provider:'orKey',model:'liquid/lfm:free',limit:32768,messages:[{role:'user',content:'hi'}]},freshKey())
 assert.equal(bodies[0].max_tokens,8192)
 assert.equal(bodies.length,2)
 assert.equal(text(r.out),'前半。後半。')
 assert.ok(!events(r.out).some(e=>e.error))
})

test('native_finish_reason が上限を示す場合も続きを生成する',async()=>{
 let n=0
 mock(url=>url.includes('/models')?json(lfmModels):stream(++n===1?[{choices:[{delta:{content:'A'}}]},{choices:[{delta:{},finish_reason:'stop',native_finish_reason:'MAX_TOKENS'}]},'[DONE]']:[{choices:[{delta:{content:'B'}}]},{choices:[{delta:{},finish_reason:'stop'}]},'[DONE]']))
 const r=await call({provider:'orKey',model:'liquid/lfm:free',messages:[{role:'user',content:'hi'}]},freshKey())
 assert.equal(text(r.out),'AB')
})

test('resume を受け取ると直前の回答の続きだけを返し、重なりとコードブロックの開き直しを除く',async()=>{
 let sent
 mock((url,init)=>{
 if(url.includes('/models'))return json(lfmModels)
 sent=JSON.parse(init.body)
 return stream([{choices:[{delta:{content:'```py\nprint("hello")\nprint(2)\n```\n完了'}}]},{choices:[{delta:{},finish_reason:'stop'}]},'[DONE]'])
 })
 const r=await call({provider:'orKey',model:'liquid/lfm:free',resume:'説明\n```py\nx = 0\nprint("hello")\n',resumeFence:true,messages:[{role:'user',content:'hi'}]},freshKey())
 assert.equal(sent.messages.at(-2).role,'assistant')
 assert.ok(sent.messages.at(-2).content.endsWith('print("hello")\n'))
 assert.equal(text(r.out),'print(2)\n```\n完了')
})

test('使用量が届かなくても、本文が長ければ生成記録で上限到達を確かめて続きを生成する',async()=>{
 let rounds=0,stats=0
 mock(url=>{
 if(url.includes('/models'))return json(lfmModels)
 if(url.includes('/generation?id='))return stats++,json({data:{native_tokens_completion:8192,native_finish_reason:'stop'}})
 rounds++
 return stream(rounds===1?[{id:'gen-1',choices:[{delta:{content:'あ'.repeat(7000)}}]},{id:'gen-1',choices:[{delta:{},finish_reason:'stop'}]},'[DONE]']:[{id:'gen-2',choices:[{delta:{content:'終わり'}}]},{id:'gen-2',choices:[{delta:{},finish_reason:'stop'}]},'[DONE]'])
 })
 const r=await call({provider:'orKey',model:'liquid/lfm:free',messages:[{role:'user',content:'hi'}]},freshKey())
 assert.equal(rounds,2);assert.equal(stats,1)
 assert.ok(text(r.out).endsWith('あ終わり'))
 const meta=events(r.out).find(e=>e.meta)?.meta
 assert.equal(meta.rounds,1)
})

const lfmThinking={data:[{...lfmModels.data[0],supported_parameters:['reasoning','include_reasoning']}]}

test('思考だけで上限に達したら、思考メモを渡して思考を短めにして回答を作り直す（思考オフは送らない）',async()=>{
 const bodies=[]
 mock((url,init)=>{
 if(url.includes('/models'))return json(lfmThinking)
 bodies.push(JSON.parse(init.body))
 if(bodies.length===1)return stream([{choices:[{delta:{reasoning:'まず要件を整理する。'}}]},{choices:[{delta:{},finish_reason:'length'}],usage:{completion_tokens:8192}},'[DONE]'])
 return stream([{choices:[{delta:{content:'回答本文です。'}}]},{choices:[{delta:{},finish_reason:'stop'}],usage:{completion_tokens:50}},'[DONE]'])
 })
 const r=await call({provider:'orKey',model:'liquid/lfm:free',think:true,messages:[{role:'user',content:'長い文章を書いて'}]},freshKey())
 assert.deepEqual(bodies[0].reasoning,{enabled:true})
 assert.deepEqual(bodies[1].reasoning,{effort:'low'})
 const last=bodies[1].messages.at(-1).content
 assert.ok(last.startsWith('長い文章を書いて'))
 assert.match(last,/考える過程が長すぎて/)
 assert.match(last,/まず要件を整理する。/)
 assert.equal(text(r.out),'回答本文です。')
 assert.ok(events(r.out).some(e=>e.phase==='rethinking'))
 assert.ok(!events(r.out).some(e=>e.error))
})

test('モデル別の思考の量を OpenRouter の reasoning に反映する',async()=>{
 const sent=[]
 mock((url,init)=>{if(url.includes('/models'))return json(lfmThinking);sent.push(JSON.parse(init.body));return stream([{choices:[{delta:{content:'ok'}}]},{choices:[{delta:{},finish_reason:'stop'}]},'[DONE]'])})
 const key=freshKey()
 await call({provider:'orKey',model:'liquid/lfm:free',think:true,thinkLevel:'low',messages:[{role:'user',content:'a'}]},key)
 await call({provider:'orKey',model:'liquid/lfm:free',think:true,thinkLevel:'off',messages:[{role:'user',content:'a'}]},key)
 await call({provider:'orKey',model:'liquid/lfm:free',think:false,messages:[{role:'user',content:'a'}]},key)
 assert.deepEqual(sent.map(b=>b.reasoning),[{effort:'low'},{enabled:false},{enabled:false}])
})

test('思考の指定を受け付けないモデルには、指定を外して送り直す',async()=>{
 const sent=[]
 mock((url,init)=>{
 if(url.includes('/models'))return json(lfmThinking)
 const b=JSON.parse(init.body);sent.push(b)
 if(b.reasoning)return json({error:{message:'Reasoning cannot be disabled for this model'}},400)
 return stream([{choices:[{delta:{content:'ok'}}]},{choices:[{delta:{},finish_reason:'stop'}]},'[DONE]'])
 })
 const r=await call({provider:'orKey',model:'liquid/lfm:free',think:false,messages:[{role:'user',content:'a'}]},freshKey())
 assert.equal(sent.length,2);assert.equal(sent[1].reasoning,undefined)
 assert.equal(text(r.out),'ok')
})

const vgModels={object:'list',data:[
 {id:'openai/gpt-x-mini',name:'GPT X mini',type:'language',max_tokens:32000,tags:['reasoning'],modalities:{input:['text','image'],output:['text']},pricing:{input:'0.00000015',output:'0.0000006'},model_eligibility:{status:'eligible'}},
 {id:'anthropic/claude-x',name:'Claude X',type:'language',max_tokens:64000,tags:[],modalities:{input:['text'],output:['text']},pricing:{input:'0.000003',output:'0.000015'},model_eligibility:{status:'ineligible',reason:'Requires paid credits'}},
 {id:'openai/image-x',name:'Image',type:'image',modalities:{input:['text'],output:['image']},pricing:{image:'0.04'}}]}

test('Vercel AI Gateway：一覧に料金と無料クレジット可否を付け、会話モデルだけを返す',async()=>{
 mock(url=>{assert.ok(url.startsWith('https://ai-gateway.vercel.sh/v1/models?include_availability'));return json(vgModels)})
 const r=await call({provider:'vgKey',catalog:true},freshKey())
 const {models}=JSON.parse(r.out)
 assert.equal(models.length,2)
 assert.deepEqual(models[0].price,{in:0.15,out:0.6,cache:null})
 assert.equal(models[0].credit,'free');assert.equal(models[1].credit,'paid');assert.equal(models[1].creditNote,'Requires paid credits')
 assert.equal(models[0].rate,'有料');assert.equal(models[0].out,32000)
})

test('Vercel AI Gateway：回答後に消費額と残りクレジットを返す',async()=>{
 mock(url=>{
 if(url.includes('/models'))return json(vgModels)
 if(url.endsWith('/credits'))return json({balance:'4.25',total_used:'0.75'})
 return stream([{choices:[{delta:{content:'こんにちは'}}]},{choices:[{delta:{},finish_reason:'stop'}],usage:{prompt_tokens:1000,completion_tokens:2000}},'[DONE]'])
 })
 const r=await call({provider:'vgKey',model:'openai/gpt-x-mini',messages:[{role:'user',content:'hi'}]},freshKey())
 const meta=events(r.out).find(e=>e.meta).meta
 assert.equal(meta.cost.usd,0.00135);assert.equal(meta.cost.estimated,true)
 assert.deepEqual(meta.balance,{amount:4.25,currency:'USD',used:0.75})
})

test('Vercel AI Gateway：接続確認で残りクレジットを返す',async()=>{
 mock(url=>{assert.ok(url.endsWith('/credits'));return json({balance:'5.00',total_used:'0'})})
 const r=await call({provider:'vgKey',check:true,model:''},freshKey())
 assert.equal(r.code,200);assert.equal(JSON.parse(r.out).balance.amount,5)
})

test('400 が続くときは任意の指定を1つずつ外して送り直す',async()=>{
 const sent=[]
 mock((url,init)=>{
 if(url.includes('/models'))return json(lfmThinking)
 const b=JSON.parse(init.body);sent.push(b)
 if(b.reasoning||b.stream_options)return json({error:{message:'Invalid request parameters'}},400)
 return stream([{choices:[{delta:{content:'ok'}}]},{choices:[{delta:{},finish_reason:'stop'}]},'[DONE]'])
 })
 const r=await call({provider:'orKey',model:'liquid/lfm:free',think:true,limit:4096,messages:[{role:'user',content:'a'}]},freshKey())
 assert.equal(sent.length,3)
 assert.equal(sent[0].usage,undefined)
 assert.ok(sent[2].reasoning===undefined&&sent[2].stream_options===undefined&&sent[2].max_tokens===4096)
 assert.equal(text(r.out),'ok')
})

test('NVIDIA: DEGRADED（提供元で停止中）は設定を外して送り直さず、一時停止中として返す',async()=>{
 let posts=0
 mock((url)=>{
 if(url.endsWith('/models'))return json({data:[{id:'nvidia/nemotron-3-ultra-550b-a55b'}]})
 posts++
 return json({detail:"Function id '948fe171': DEGRADED function cannot be invoked"},400)
 })
 const r=await call({provider:'nvKey',model:'nvidia/nemotron-3-ultra-550b-a55b',think:true,messages:[{role:'user',content:'a'}]},freshKey())
 assert.equal(posts,1)
 const j=JSON.parse(r.out)
 assert.equal(j.unavailable,'down')
 assert.ok(j.error.includes('一時停止中')&&!j.error.includes('入力形式'))
})

test('NVIDIA: 一覧にあるが 404 で呼び出せないモデルは「呼び出し不可」として返す',async()=>{
 mock((url)=>url.endsWith('/models')?json({data:[{id:'example/some-chat-model'}]}):new Response('404 page not found',{status:404}))
 const r=await call({provider:'nvKey',model:'example/some-chat-model',messages:[{role:'user',content:'a'}]},freshKey())
 const j=JSON.parse(r.out)
 assert.equal(r.code,404)
 assert.equal(j.unavailable,'gone')
 assert.ok(j.error.includes('呼び出し不可'))
})

test('OpenRouter 404（データ方針）は「呼び出し不可」扱いにしない',async()=>{
 mock((url)=>url.includes('/models')?json(orModels):json({error:{message:'No endpoints found matching your data policy'}},404))
 const r=await call({provider:'orKey',model:'meta/llama-free:free',messages:[{role:'user',content:'a'}]},freshKey())
 assert.equal(JSON.parse(r.out).unavailable,undefined)
})

test('動作確認(probe)は短い依頼を1回送り、結果の種類を返す',async()=>{
 const sent=[]
 mock((url,init)=>{
 if(url.endsWith('/models'))return json({data:[{id:'a/ok'},{id:'b/down'},{id:'c/gone'}]})
 const b=JSON.parse(init.body);sent.push(b)
 if(b.model==='b/down')return json({detail:'DEGRADED function cannot be invoked'},400)
 if(b.model==='c/gone')return new Response('404 page not found',{status:404})
 return json({choices:[{message:{content:'OK'}}]})
 })
 const key=freshKey(),probe=model=>call({provider:'nvKey',model,probe:true,messages:[{role:'user',content:'Reply OK'}]},key).then(r=>JSON.parse(r.out).kind)
 assert.deepEqual([await probe('a/ok'),await probe('b/down'),await probe('c/gone')],['ok','down','gone'])
 assert.ok(sent.every(b=>b.max_tokens===16&&b.stream===false))
})

const geminiPricing='# pricing\n## A {#a}\n*[`gemini-free-flash`](/x)*\n<th>\nInput price\n</th>\n<th>\nFree of charge\n</th>\n## B {#b}\n*[`gemini-paid-pro`](/x)*\n<th>\nInput price\n</th>\n<th>\nNot available\n</th>\n'
const geminiModels={models:[
 {name:'models/gemini-free-flash-001',displayName:'Free Flash',outputTokenLimit:65536,supportedGenerationMethods:['generateContent'],thinking:true},
 {name:'models/gemini-paid-pro',displayName:'Paid Pro',supportedGenerationMethods:['generateContent']},
 {name:'models/gemini-free-flash-tts',displayName:'TTS',supportedGenerationMethods:['generateContent']},
 {name:'models/gemma-9-it',displayName:'Gemma',supportedGenerationMethods:['generateContent']},
 {name:'models/text-embedding-9',displayName:'Embed',supportedGenerationMethods:['embedContent']}]}
function geminiMock(chat){
 return (url,init)=>{
 if(url.includes('ai.google.dev'))return new Response(geminiPricing)
 if(url.includes('/v1beta/models'))return json(geminiModels)
 return chat(url,init)
 }
}

test('Gemini: 無料枠のある会話モデルだけを一覧に出す（版表記・Gemma 対応、TTS・有料専用を除く）',async()=>{
 globalThis.__conetGeminiFree.time=0
 mock(geminiMock(()=>json({})))
 const r=await call({provider:'gmKey',catalog:true},freshKey())
 assert.deepEqual(JSON.parse(r.out).models.map(m=>m.id),['gemini-free-flash-001','gemma-9-it'])
 assert.ok(calls.some(c=>c.init.headers?.['x-goog-api-key']))
})

test('Gemini: OpenAI 互換の窓口へ送り、選んだ思考の量を reasoning_effort で伝える',async()=>{
 globalThis.__conetGeminiFree.time=0
 const sent=[]
 mock(geminiMock((url,init)=>{sent.push({url,body:JSON.parse(init.body)});return stream([{choices:[{delta:{content:'やあ'}}]},{choices:[{delta:{},finish_reason:'stop'}]},'[DONE]'])}))
 const r=await call({provider:'gmKey',model:'gemini-free-flash-001',thinkLevel:'off',messages:[{role:'user',content:'a'}]},freshKey())
 assert.equal(text(r.out),'やあ')
 assert.ok(sent[0].url.startsWith('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'))
 assert.equal(sent[0].body.reasoning_effort,'none')
})

test('Gemini: 有料専用モデルは送信しない',async()=>{
 globalThis.__conetGeminiFree.time=0
 mock(geminiMock(()=>json({})))
 const r=await call({provider:'gmKey',model:'gemini-paid-pro',messages:[{role:'user',content:'a'}]},freshKey())
 assert.equal(r.code,422)
})

test('Gemini: 無効なキー（400 API_KEY_INVALID）はキーの問題として扱い、設定を外して送り直さない',async()=>{
 globalThis.__conetGeminiFree.time=0
 let posts=0
 mock(geminiMock(()=>{posts++;return json([{error:{code:400,message:'API key not valid. Please pass a valid API key.',status:'INVALID_ARGUMENT'}}],400)}))
 const r=await call({provider:'gmKey',model:'gemini-free-flash-001',thinkLevel:'low',messages:[{role:'user',content:'a'}]},freshKey())
 assert.equal(posts,1)
 assert.equal(r.code,401)
 assert.ok(JSON.parse(r.out).error.includes('API key not valid'))
})

const pollModels={object:'list',data:[
 {id:'p/free',title:'Free',category:'text',paid_only:false,input_modalities:['text'],output_modalities:['text'],supported_endpoints:['/v1/chat/completions'],pricing:{currency:'pollen',promptTextTokens:'0',completionTextTokens:'0'},health:{status:'healthy'}},
 {id:'p/quest',title:'Quest',category:'text',paid_only:false,input_modalities:['text','image'],output_modalities:['text'],supported_endpoints:['/v1/chat/completions'],supported_parameters:['reasoning_effort'],reasoning:true,pricing:{currency:'pollen',promptTextTokens:'0.000001',completionTextTokens:'0.000002'},health:{status:'healthy'}},
 {id:'p/paid',title:'Paid',category:'text',paid_only:true,input_modalities:['text'],output_modalities:['text'],pricing:{currency:'pollen',promptTextTokens:'0.000003',completionTextTokens:'0.000015'},health:{status:'healthy'}},
 {id:'p/down',title:'Down',category:'text',paid_only:false,input_modalities:['text'],output_modalities:['text'],pricing:{currency:'pollen',promptTextTokens:'0.0000001'},health:{status:'down'}},
 {id:'community/x/priced',title:'Community',category:'text',community:true,paid_only:false,input_modalities:['text'],output_modalities:['text'],pricing:{currency:'pollen',promptTextTokens:'0.0000001'},health:{status:'healthy'}},
 {id:'community/x/free',title:'Community free',category:'text',community:true,paid_only:false,input_modalities:['text'],output_modalities:['text'],pricing:{currency:'pollen'},health:{status:'healthy'}},
 {id:'p/agent',title:'Agent',category:'text',agent:true,paid_only:false,input_modalities:['text'],output_modalities:['text'],pricing:{currency:'pollen'},health:{status:'healthy'}},
 {id:'flux',category:'image',paid_only:false,input_modalities:['text'],output_modalities:['image'],pricing:{currency:'pollen'}}]}

test('Pollinations: 完全無料と🌱無料クレジットのモデルだけを出し、有料専用・停止中・有料コミュニティ・エージェント・画像を除く',async()=>{
 mock(()=>json(pollModels))
 const r=await call({provider:'plKey',catalog:true},freshKey())
 const models=JSON.parse(r.out).models
 assert.deepEqual(models.map(m=>m.id+':'+m.credit),['p/free:free','p/quest:quest','community/x/free:free'])
 assert.deepEqual(models[1].price,{in:1,out:2,cache:null})
})

test('Pollinations: 🌱モデルは料金表から今回の消費を推定し、利用後の残りを返す',async()=>{
 const sent=[]
 mock((url,init)=>{
 if(url.endsWith('/v1/models'))return json(pollModels)
 if(url.endsWith('/account/balance'))return json({balance:0.2412})
 sent.push(JSON.parse(init.body))
 return stream([{choices:[{delta:{content:'ok'}}]},{choices:[{delta:{},finish_reason:'stop'}],usage:{prompt_tokens:1000,completion_tokens:500}},'[DONE]'])
 })
 const r=await call({provider:'plKey',model:'p/quest',thinkLevel:'low',messages:[{role:'user',content:'a'}]},freshKey())
 const meta=events(r.out).find(e=>e.meta).meta
 assert.equal(meta.cost.usd,0.002)
 assert.equal(meta.balance.amount,0.2412)
 assert.equal(sent[0].reasoning_effort,'low')
 assert.deepEqual(sent[0].stream_options,{include_usage:true})
})

test('Pollinations: 有料専用モデルは送信しない',async()=>{
 mock(()=>json(pollModels))
 const r=await call({provider:'plKey',model:'p/paid',messages:[{role:'user',content:'a'}]},freshKey())
 assert.equal(r.code,422)
})

// ---- v47 ----
const freeModel=(id,extra={})=>({id,name:id,pricing:{prompt:'0',completion:'0'},architecture:{input_modalities:['text'],output_modalities:['text']},supported_parameters:['reasoning'],...extra})
const done=[{choices:[{delta:{content:'OK'}}]},{choices:[{delta:{},finish_reason:'stop'}],usage:{prompt_tokens:100,completion_tokens:50}},'[DONE]']

test('思考をオフにできないモデル（reasoning.mandatory）には、オフを一度も送らない',async()=>{
 const sent=[]
 mock((url,init)=>{
 if(url.includes('/models'))return json({data:[freeModel('liquid/lfm-3:free',{reasoning:{mandatory:true}})]})
 sent.push(JSON.parse(init.body));return stream(done)
 })
 const key=freshKey(),ask=x=>call({provider:'orKey',model:'liquid/lfm-3:free',messages:[{role:'user',content:'a'}],...x},key)
 await ask({think:false});await ask({think:true,thinkLevel:'off'});await ask({think:true})
 assert.deepEqual(sent.map(b=>b.reasoning),[undefined,undefined,{enabled:true}])
 const list=await call({provider:'orKey',catalog:true},freshKey())
 assert.equal(JSON.parse(list.out).models[0].must,true)
})

test('使用量が途中で何度も届いても、最後の値だけを数える',async()=>{
 mock(url=>url.includes('/models')?json({data:[freeModel('a/b:free')]}):stream([...[10,20,30].map(t=>({choices:[{delta:{content:'a'}}],usage:{prompt_tokens:1000,completion_tokens:t}})),{choices:[{delta:{},finish_reason:'stop'}]},'[DONE]']))
 const r=await call({provider:'orKey',model:'a/b:free',messages:[{role:'user',content:'a'}]},freshKey())
 const usage=events(r.out).filter(e=>e.usage).at(-1).usage
 assert.equal(usage.prompt_tokens,1000);assert.equal(usage.completion_tokens,30)
})

test('自動継続したときの使用量は、すべての回の合計になる',async()=>{
 let i=0
 mock(url=>url.includes('/models')?json({data:[freeModel('a/b:free')]}):stream([{choices:[{delta:{content:'本文'+i+'。'.repeat(220)}}]},{choices:[{delta:{},finish_reason:i++?'stop':'length'}],usage:{prompt_tokens:100,completion_tokens:50}},'[DONE]']))
 const r=await call({provider:'orKey',model:'a/b:free',messages:[{role:'user',content:'a'}]},freshKey())
 const usage=events(r.out).filter(e=>e.usage).at(-1).usage
 assert.equal(usage.prompt_tokens,200);assert.equal(usage.completion_tokens,100)
})

test('本文の前に流れてきた一時的なエラーは再試行し、本文の後なら再試行しない',async()=>{
 let n=0
 const bad={error:{code:502,message:'Provider returned error'},choices:[{delta:{content:''},finish_reason:'error'}]}
 mock(url=>url.includes('/models')?json({data:[freeModel('a/b:free')]}):stream(n++?done:[bad]))
 let r=await call({provider:'orKey',model:'a/b:free',messages:[{role:'user',content:'a'}]},freshKey())
 assert.equal(n,2);assert.equal(text(r.out),'OK');assert.ok(!events(r.out).some(e=>e.error))
 n=0
 mock(url=>{if(url.includes('/models'))return json({data:[freeModel('a/b:free')]});n++;return stream([{choices:[{delta:{content:'途中'}}]},bad])})
 r=await call({provider:'orKey',model:'a/b:free',messages:[{role:'user',content:'a'}]},freshKey())
 assert.equal(n,1);assert.equal(text(r.out),'途中');assert.match(events(r.out).find(e=>e.error).error,/502/)
})

test('ストリームのエラーが続くときは3回で止め、理由を返す',async()=>{
 let n=0
 mock(url=>{if(url.includes('/models'))return json({data:[freeModel('a/b:free')]});n++;return stream([{error:{code:429,message:'rate limited upstream'}}])})
 const r=await call({provider:'orKey',model:'a/b:free',messages:[{role:'user',content:'a'}]},freshKey())
 assert.equal(n,3);assert.match(events(r.out).find(e=>e.error).error,/429/)
})

test('壊れた1行があっても、前後の本文を失わない',async()=>{
 mock(url=>url.includes('/models')?json({data:[freeModel('a/b:free')]}):stream([{choices:[{delta:{content:'前半'}}]},'{broken',{choices:[{delta:{content:'後半'}}]},{choices:[{delta:{},finish_reason:'stop'}]},'[DONE]']))
 const r=await call({provider:'orKey',model:'a/b:free',messages:[{role:'user',content:'a'}]},freshKey())
 assert.equal(text(r.out),'前半後半');assert.ok(!events(r.out).some(e=>e.error))
})

test('maxRounds で自動継続の回数を減らせる',async()=>{
 for(const [maxRounds,expected] of [[0,1],[2,3],[99,5]]){
 let n=0
 mock(url=>{if(url.includes('/models'))return json({data:[freeModel('a/b:free')]});return stream([{choices:[{delta:{content:'本文'+(n++)+'。'.repeat(220)}}]},{choices:[{delta:{},finish_reason:'length'}]},'[DONE]'])})
 await call({provider:'orKey',model:'a/b:free',maxRounds,messages:[{role:'user',content:'a'}]},freshKey())
 assert.equal(n,expected)
 }
})

test('自動選択（openrouter/free）は、実際に答えたモデルを meta で知らせる',async()=>{
 mock(url=>url.includes('/models')?json({data:[freeModel('openrouter/free')]}):stream([{model:'z-ai/glm-5.3:free',choices:[{delta:{content:'OK'},finish_reason:'stop'}]},'[DONE]']))
 const r=await call({provider:'orKey',model:'openrouter/free',messages:[{role:'user',content:'a'}]},freshKey())
 assert.equal(events(r.out).find(e=>e.meta).meta.model,'z-ai/glm-5.3:free')
})

test('Gemini: -preview の付いた無料モデルも一覧に出し、地域の制限はキーの問題と区別する',async()=>{
 const page='# pricing\n## Gemini 3 Flash Preview {#x}\n*[`gemini-3-flash-preview`](/x)*\n<th>\nInput price\n</th>\n<th>\nFree of charge\n</th>\n'
 globalThis.__conetGeminiFree.ids=null
 mock(url=>url.includes('ai.google.dev')?new Response(page):json({models:[{name:'models/gemini-3-flash-preview',displayName:'Gemini 3 Flash Preview',supportedGenerationMethods:['generateContent']}]}))
 let r=await call({provider:'gmKey',catalog:true},freshKey())
 assert.deepEqual(JSON.parse(r.out).models.map(m=>m.id),['gemini-3-flash-preview'])
 globalThis.__conetGeminiFree.ids=null
 mock(url=>url.includes('ai.google.dev')?new Response(page):json({error:{code:400,message:'User location is not supported for the API use.'}},400))
 r=await call({provider:'gmKey',catalog:true},freshKey())
 assert.equal(r.code,400);assert.match(JSON.parse(r.out).error,/地域/)
 globalThis.__conetGeminiFree.ids=null
})

// ---- 会話に使えないモデルを外す（v49） ----
const catalogOf=async(provider)=>JSON.parse((await call({provider,catalog:true},freshKey())).out)
test('Vercel：まとめて処理・画像生成・安全判定・翻訳・コード編集の専用モデルを、理由つきで外す',async()=>{
 const m=(id,output=['text'])=>({id,type:'language',modalities:{input:['text'],output},pricing:{input:'0.000001',output:'0.000001'}})
 mock(()=>json({data:[m('openai/gpt-5.5'),m('openai/gpt-5.5-batch'),m('google/gemini-x-image',['text','image']),m('meta/llama-guard-4-12b'),m('openai/gpt-oss-safeguard-20b'),m('tencent/hy-mt2-pro'),m('morph/morph-v3-fast')]}))
 const r=await catalogOf('vgKey')
 assert.deepEqual(r.models.map(x=>x.id),['openai/gpt-5.5'])
 assert.equal(Object.keys(r.hidden).length,6);assert.match(r.hidden['openai/gpt-5.5-batch'],/まとめて/)
})
test('専用モデルを選んだまま送ると、提供元に送らず理由を返す',async()=>{
 mock(()=>json({data:[{id:'openai/gpt-5.5-batch',type:'language'}]}))
 const r=await call({provider:'vgKey',model:'openai/gpt-5.5-batch',messages:[{role:'user',content:'a'}]},freshKey()),j=JSON.parse(r.out)
 assert.equal(r.code,422);assert.equal(j.unavailable,'gone');assert.match(j.error,/まとめて処理する専用/)
 assert.ok(!calls.some(c=>c.url.includes('chat/completions')))
})
test('OpenRouter：ツール専用を外し、成功率の低いモデルに印を付ける（LFMなど他のモデルはそのまま）',async()=>{
 const m=(id,params)=>({id,pricing:{prompt:'0',completion:'0'},architecture:{input_modalities:['text'],output_modalities:['text']},supported_parameters:params})
 mock(url=>url.endsWith('/endpoints')?json({data:{endpoints:[{uptime_last_30m:url.includes('/ultra:')?0:100,uptime_last_1d:url.includes('/ultra:')?22:99}]}}):json({data:[m('x/ultra:free',['reasoning','max_tokens']),m('liquid/lfm-3-1.7b:free',['reasoning','max_tokens']),m('x/toolcall:free',['tools','tool_choice']),m('x/plain:free',[])]}))
 const r=await catalogOf('orKey')
 assert.deepEqual(r.models.map(x=>[x.id,x.weak]),[['x/ultra:free',0],['liquid/lfm-3-1.7b:free',undefined],['x/plain:free',undefined]])
 assert.deepEqual(r.hidden,{'x/toolcall:free':'ツール呼び出し専用'})
})
const nvList=['g/chat-a','g/chat-b_1','g/chat-c','g/paid','g/ended','g/tool-x'].map(id=>({id}))
const ngcOf=list=>({resultPageTotal:1,results:[{resources:[...Array.from({length:20},(_,i)=>({name:'other-'+i})),...list.map(([name,...values])=>({name,labels:[{key:'general',values}]}))]}]})
const ngcReset=()=>{Object.assign(globalThis.__conetNgc,{time:0,map:null})}
test('NVIDIA：公式カタログと照合し、終了・無料枠なし・会話用でないものを外す。キーはカタログに送らない',async()=>{
 ngcReset()
 mock(url=>url.includes('api.ngc.nvidia.com')?json(ngcOf([['chat-a','chat','Free Endpoint'],['chat-b-1','Chat','Free Endpoint'],['chat-c','chat','Free Endpoint'],['paid','chat','Partner Endpoint'],['tool-x','Free Endpoint']])):json({data:nvList}))
 const r=await catalogOf('nvKey')
 assert.deepEqual(r.models.map(x=>x.id),['g/chat-a','g/chat-b_1','g/chat-c'])
 assert.deepEqual(r.hidden,{'g/paid':'無料枠なし','g/ended':'提供終了の可能性','g/tool-x':'会話用ではない'})
 assert.ok(!calls.find(c=>c.url.includes('ngc')).init.headers.Authorization)
 ngcReset()
})
test('NVIDIA：カタログが読めない・大半が一致しないときは外さない。送信もカタログでは止めない',async()=>{
 for(const reply of [()=>new Response('',{status:500}),()=>json(ngcOf([['chat-a','chat','Free Endpoint']]))]){
 ngcReset();mock(url=>url.includes('ngc')?reply():json({data:nvList}))
 assert.equal((await catalogOf('nvKey')).models.length,6)
 }
 ngcReset();mock(url=>url.endsWith('/models')?json({data:nvList}):stream([{choices:[{delta:{content:'やあ'}}]},{choices:[{delta:{},finish_reason:'stop'}]},'[DONE]']))
 const r=await call({provider:'nvKey',model:'g/ended',messages:[{role:'user',content:'a'}]},freshKey())
 assert.equal(text(r.out),'やあ');assert.ok(!calls.some(c=>c.url.includes('ngc')))
})

// ---- Cloudflare Workers AI（v50） ----
const CF_ID='0123456789abcdef0123456789abcdef',CF_TOKEN='t'.repeat(40),cfAuth=()=>'Bearer '+CF_ID+':'+CF_TOKEN
const cfPrice={property_id:'price',value:[{unit:'per M input tokens',price:0.1},{unit:'per M output tokens',price:0.3}]}
const cfProp=(id,value)=>({property_id:id,value})
const cfList={result:[
 {name:'@cf/a/chat',properties:[cfPrice,cfProp('context_window','24000')]},
 {name:'@cf/a/think',properties:[cfPrice,cfProp('reasoning','true'),cfProp('reasoning_effort',{mandatory:true,supported_efforts:['low','high']})]},
 {name:'@cf/a/paid',properties:[cfPrice]},
 {name:'@cf/a/old',properties:[cfProp('planned_deprecation_date','2020-01-01')]},
 {name:'@cf/meta/llama-guard-3-8b',properties:[]},
 {name:'openai/gpt-other',properties:[]}]}
const cfMock=()=>mock(url=>url.includes('developers.cloudflare.com')?new Response('Some models require a paid billing method. This applies to `@cf/a/paid`.'):url.includes('/models/search')?json(cfList):stream([{choices:[{delta:{content:'やあ'}}]},{choices:[{delta:{},finish_reason:'stop'}],usage:{prompt_tokens:1000000,completion_tokens:100}},'[DONE]']))
test('Cloudflare：有料・終了・会話用でないモデルを外し、接続先はアカウントIDから作る',async()=>{
 cfMock()
 const r=JSON.parse((await call({provider:'cfKey',catalog:true},cfAuth())).out)
 assert.deepEqual(r.models.map(m=>m.id),['@cf/a/chat','@cf/a/think'])
 assert.deepEqual(r.hidden,{'@cf/a/paid':'有料プランが必要','@cf/a/old':'提供終了','@cf/meta/llama-guard-3-8b':'会話用ではない'})
 assert.equal(r.models[1].must,true)
 const list=calls.find(c=>c.url.includes('/models/search'))
 assert.ok(list.url.startsWith('https://api.cloudflare.com/client/v4/accounts/'+CF_ID+'/ai/'));assert.equal(list.init.headers.Authorization,'Bearer '+CF_TOKEN)
})
test('Cloudflare：上限を必ず送り、オフにできないモデルにはオフを送らず、Neuronsの目安を返す',async()=>{
 cfMock()
 const auth=cfAuth()
 const r=await call({provider:'cfKey',model:'@cf/a/think',thinkLevel:'off',messages:[{role:'user',content:'a'}]},auth)
 assert.equal(text(r.out),'やあ')
 const c=calls.find(c=>c.url.endsWith('/ai/v1/chat/completions')),b=JSON.parse(c.init.body)
 assert.equal(c.init.headers.Authorization,'Bearer '+CF_TOKEN);assert.equal(b.max_tokens,8000);assert.equal(b.chat_template_kwargs,undefined)
 const cost=events(r.out).find(e=>e.meta).meta.cost
 assert.equal(cost.unit,'neurons');assert.equal(cost.usd,0.10003)
})
test('Cloudflare：アカウントIDがないキーは、外へ送らずに理由を返す',async()=>{
 cfMock()
 const r=await call({provider:'cfKey',check:true,model:''},'Bearer '+CF_TOKEN)
 assert.equal(r.code,401);assert.match(JSON.parse(r.out).error,/アカウントID/);assert.equal(calls.length,0)
})

// ---- ModelScope（v51） ----
const msMock=()=>mock(url=>url.includes('/openapi/')?json({},401):url.includes('/api/v1/models/')?json({Data:{Tasks:[{Name:url.includes('draw')?'text-to-image-synthesis':'image-text-to-text'}]}}):url.endsWith('/models')?json({data:[{id:'Qwen/Qwen3-v'},{id:'Qwen/Qwen3-v:auto'},{id:'Qwen/CompassJudger'},{id:'Qwen/draw'},{id:'zai-org/GLM-x'}]}):stream([{choices:[{delta:{content:'やあ'}}]},{choices:[{delta:{},finish_reason:'stop'}]},'[DONE]']))
test('ModelScope：外部提供元向けと会話用でないモデルを外し、画像対応を調べる',async()=>{
 msMock()
 const r=JSON.parse((await call({provider:'msKey',catalog:true},'Bearer ms-x')).out)
 assert.deepEqual(r.models.map(m=>m.id),['Qwen/Qwen3-v']);assert.equal(r.models[0].image,true)
 assert.deepEqual(Object.keys(r.hidden).sort(),['Qwen/CompassJudger','Qwen/draw','zai-org/GLM-x'])
})
test('ModelScope：会話は国際版へ送り、呼び出し回数を返す。無効なトークンは401',async()=>{
 msMock()
 const r=await call({provider:'msKey',model:'Qwen/Qwen3-v',thinkLevel:'off',messages:[{role:'user',content:'a'}]},'Bearer ms-x')
 assert.equal(text(r.out),'やあ')
 const c=calls.find(c=>c.url==='https://api-inference.modelscope.ai/v1/chat/completions')
 assert.deepEqual(JSON.parse(c.init.body).chat_template_kwargs,{enable_thinking:false})
 assert.equal(events(r.out).find(e=>e.meta).meta.cost.calls,1)
 assert.equal((await call({provider:'msKey',check:true,model:''},'Bearer ms-bad')).code,401)
})
test('ModelScope：呼び出せないモデルの401は、キーの間違いではなく使えないモデルとして伝える',async()=>{
 const gone='The model does not exist or you do not have access to it.'
 mock(url=>url.includes('/api/v1/models/')?json({Data:{}}):url.endsWith('/models')?json({data:[{id:'Qwen/x'}]}):json({error:{message:gone}},401))
 const r=await call({provider:'msKey',model:'Qwen/x',messages:[{role:'user',content:'a'}]},'Bearer ms-y')
 assert.match(r.out,/呼び出し不可/);assert.doesNotMatch(r.out,/APIキーが無効/)
 const p=await call({provider:'msKey',model:'Qwen/x',messages:[{role:'user',content:'a'}],probe:true},'Bearer ms-y')
 assert.equal(JSON.parse(p.out).kind,'gone')
})

// ---- OpenRouter 有料（v53） ----
const opModels={data:[['a/paid','0.000001','0.000002'],['a/free:free','0','0'],['openrouter/auto','-1','-1']].map(([id,p,c])=>({id,pricing:{prompt:p,completion:c},architecture:{input_modalities:['text'],output_modalities:['text']}}))}
const opMock=()=>mock(url=>url.endsWith('/credits')?json({data:{total_credits:10,total_usage:4}}):url.includes('/models')?json(opModels):stream([{choices:[{delta:{content:'やあ'}}]},{choices:[{delta:{},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:5,cost:0.01}},'[DONE]']))
test('OpenRouter有料：料金のあるモデルだけを出し、料金上限を付けずに送り、消費と残りを返す',async()=>{
 opMock()
 const list=JSON.parse((await call({provider:'opKey',catalog:true},'Bearer sk-p')).out)
 assert.deepEqual(list.models.map(m=>[m.id,m.rate,m.price.in]),[['a/paid','有料',1]])
 const r=await call({provider:'opKey',model:'a/paid',messages:[{role:'user',content:'a'}]},'Bearer sk-p')
 assert.equal(text(r.out),'やあ')
 assert.equal(JSON.parse(calls.find(c=>c.url.endsWith('/chat/completions')).init.body).provider,undefined)
 const meta=events(r.out).find(e=>e.meta).meta
 assert.equal(meta.cost.usd,0.01);assert.equal(meta.balance.amount,6)
})
test('OpenRouter無料側では、有料モデルを今までどおり送らない',async()=>{
 opMock()
 const r=await call({provider:'orKey',model:'a/paid',messages:[{role:'user',content:'a'}]},'Bearer sk-f')
 assert.equal(r.code,422);assert.ok(!calls.some(c=>c.url.endsWith('/chat/completions')))
})
