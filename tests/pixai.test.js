// api/pixai.js と pixai.js の自動テスト（外部APIは呼ばない）
const test=require('node:test'),assert=require('node:assert/strict')
const handler=require('../api/pixai.js'),page=require('../pixai.js')
const json=(d,status=200)=>new Response(JSON.stringify(d),{status,headers:{'content-type':'application/json'}})
let calls=[]
const mock=fn=>{calls=[];global.fetch=async(url,init={})=>{calls.push({url:String(url),init});return fn(String(url),init)}}
function run(body,auth='Bearer good'){
 return new Promise(done=>{
 let code=200
 const res={setHeader(){},status(c){code=c;return res},json(j){done({code,data:j})},end(){done({code})}}
 handler({method:'POST',headers:{'content-type':'application/json',...(auth?{authorization:auth}:{})},body},res)
 })
}
const first=text=>({action:'create',...page.request(page.FIRST,text)})

test('指定された設定が、そのままAPI v2の形で送られる',async()=>{
 mock(()=>json({id:'3000000000000000000',status:'waiting'},201))
 const r=await run(first('1girl, solo'))
 assert.deepEqual(r.data,{id:'3000000000000000000',status:'waiting'})
 assert.equal(calls.length,1)
 assert.equal(calls[0].url,'https://api.pixai.art/v2/image/create')
 const b=JSON.parse(calls[0].init.body)
 assert.match(b.negativePrompt,/^\(bad quality,worst quality,low quality,bad anatomy,bad hand:1\.3\), nsfw, .*artist name$/)
 delete b.negativePrompt
 assert.deepEqual(b,{modelVersionId:'1828511480573127483',prompt:'1girl, solo',width:1400,height:1088,batchSize:4,promptHelper:'disable',sampling:{method:'Euler',steps:10,cfgScale:3.5},loras:[{modelId:'1791912011059424257',weight:.7},{modelId:'1954126759977479051',weight:.7}]})
})
test('作成は自動でやり直さない。届いたか分からないときは unknown を返す',async()=>{
 mock(()=>new Response('gateway',{status:504}))
 let r=await run(first('a'));assert.equal(r.data.unknown,true);assert.equal(calls.length,1)
 mock(()=>{throw Error('reset')})
 r=await run(first('a'));assert.equal(r.data.unknown,true);assert.equal(calls.length,1)
})
test('断られた理由を日本語で返す',async()=>{
 mock(()=>json({code:'INSUFFICIENT_BALANCE',message:'x'},403))
 const r=await run(first('a'));assert.equal(r.code,403);assert.match(r.data.error,/クレジットが足りません/);assert.ok(!r.data.unknown)
})
test('キーなしでは作成しない。形の違う設定は送らない',async()=>{
 mock(()=>json({}))
 assert.equal((await run(first('a'),'')).code,401)
 for(const change of [{model:'x'},{width:'1400'},{loras:[{id:'1791912011059424257',weight:3}]}]){const b=first('a');Object.assign(b.settings,change);assert.equal((await run(b)).code,400)}
 assert.equal((await run(first('Prompt: '))).code,400)
 assert.equal(calls.length,0)
})
test('完了したタスク：URLがない画像は media/batch で補う',async()=>{
 mock(u=>u.includes('/task/')?json({status:'completed',paidQuota:4200,outputs:{seed:'9',mediaIds:['1000001','1000002'],mediaUrls:[null,'https://i/2']}}):json([{id:'1000001',urls:[{variant:'THUMBNAIL',url:'https://i/t'},{variant:'PUBLIC',url:'https://i/1'}]}]))
 const r=await run({action:'task',id:'3000000000000000000'})
 assert.deepEqual(r.data.urls,['https://i/1','https://i/2']);assert.equal(r.data.cost,4200)
})
test('作った直後の404は順番待ちとして扱う',async()=>{
 mock(()=>json({code:'NOT_FOUND'},404))
 assert.deepEqual((await run({action:'task',id:'3000000000000000000'})).data,{status:'waiting',missing:true})
})
test('共有ボタンの短縮URLからLoRAを探し、モデルに合う版を先に出す',async()=>{
 const v=(id,base)=>({id,modelId:'1783699585926255419',modelTitle:'L',name:id,modelType:'MULTI_LORA',loraBaseModelType:base,status:'available'})
 mock(u=>u.startsWith('https://s.pix.ai/')?new Response(null,{status:302,headers:{location:'https://pixai.art/model/1783699585926255419?utm=1'}}):json([v('1000003','MMDIT26B_MODEL'),v('1000002','SDXL_MODEL'),v('1000001','SDXL_MODEL')]))
 const r=await run({action:'find',text:'https://s.pix.ai/RXnOeix',usage:'LORA',base:'SDXL_MODEL'},'')
 assert.deepEqual(r.data.items.map(x=>x.id),['1000002','1000001','1000003'])
 mock(()=>json([v('1000002','SDXL_MODEL')]))
 await run({action:'find',text:'https://pixai.art/ja/model/1783699585926255419-hyper-sdxl',usage:'LORA'},'')
 assert.match(calls[0].url,/generation-model\/1783699585926255419\/versions$/)
 assert.equal((await run({action:'find',text:'https://example.com/a',usage:'LORA'},'')).code,400)
})
test('コードブロックのネガティブ行を分け、設定のネガティブに足す',()=>{
 assert.deepEqual(page.split('Prompt: 1girl, (smile:1.2)\nblue eyes\n\nNegative prompt: hat, text'),{prompt:'1girl, (smile:1.2)\nblue eyes',negative:'hat, text'})
 assert.deepEqual(page.split('1girl, negative space'),{prompt:'1girl, negative space',negative:''})
 const s={...page.FIRST,negative:'lowres'}
 assert.equal(page.request(s,'a\nネガティブ：hat').settings.negative,'lowres, hat')
 assert.equal(page.request({...s,mode:'lite',can:{negative:true,noNegative:['lite']}},'a').settings.negative,undefined)
})
