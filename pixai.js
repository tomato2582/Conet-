// PixAI（画像生成）：コードブロックの下の「PIXAIで生成」ボタン、結果の表示、制作設定の画面
// 結果は回答の m.pix に、画像そのものは conet-images（キー pix-<mediaId>）に保存する。
// クレジットを二重に使わないため、作成の送信は自動でやり直さない。番号（task）を受け取った後の確認は何度でもやり直す。
const ConetPix=(()=>{
 // 最初の設定。設定画面で変えると localStorage conetPix に保存され、次からはそれを使う
 const FIRST={model:'1828511480573127483',modelName:'Shiitake-Mix',type:'SDXL_MODEL',maxPrompt:4096,
 width:1400,height:1088,batch:4,mode:'',style:'',focus:'',helper:'disable',seed:'',
 negative:'(bad quality,worst quality,low quality,bad anatomy,bad hand:1.3), nsfw, lowres, bad anatomy, bad hands, text, error, missing fingers, extra digit, fewer digits, cropped, worst quality, low quality, normal quality, jpeg artifacts, signature, watermark, username, blurry, artist name',
 sampling:{method:'Euler',steps:10,cfg:3.5},
 loras:[{id:'1791912011059424257',name:'Hyper SDXL',version:'cod-4steps-CFG',base:'SDXL_MODEL',trigger:'',weight:.7,auto:true},
 {id:'1954126759977479051',name:'ha5',version:'ha7',base:'SDXL_MODEL',trigger:'ha5,(masterpiece, best quality, amazing quality, ultra detailed, highly detailed, high detail density, professional artwork, vibrant colors,cute youthful girl, sketch style, clean lines, clear sharp lines, highly detailed outline)',weight:.7,auto:true}],
 can:{negative:true,noNegative:[],style:false,focus:false}}
 const MODELS=[['2084181602237314823','Tsubaki 3.5'],['2088487252071792482','Tsubaki 3.5 Flash'],['2024383379556065549','Tsubaki.3'],['2050048243034896798','Tsubaki.3 Flash'],['1983308862240288769','Tsubaki.2'],['1861558740588989558','Haruka v2'],['1954632828118619567','Hoshino v2'],['1828511480573127483','Shiitake-Mix']]
 const STYLES={'anime-watercolor-impasto':'Watercolor Glow','art-crayon':'Art Crayon','bold-line-soft-color':'Glint & Gloom','chibi':'Chibi','classic-japanese':'Classic Anime','clean-flat-illustration':'Clean Flat-Illustration','colored-pencil-grain':'Chromatic Pencil','cool-warm-oil-contrast':'Seasonal Glow','desaturated-cool':'Cool Softlight','flat-anime-pastel':'Pastel Flat','glossy-glass-anime':'Glassy Anime','grey-blocks-lineless':'Grey Wash','hard-line-monochrome-accent':'Sharp Ink','high-contrast-retro-vivid':'Neon Vivid','holographic':'Hyper Pop','korean-style':'Polished Manhwa','lineart-watercolor-airy':'Luminous Wash','low-saturation-expressive-eyes':'Muted & Transparent','lucid-dreamy':'Lucid Dreamy','luminous-retro-impasto':'Luminous Impasto','minimal-flat-color':'Minimal Flat','modern-oil-glamour':'Modern Glam Anime','moe-pastel':'Moe Pastel','oil-watercolor-blend':'Water-Infused Oil','painterly-doodle':'Tender Brushstroke','paper-watercolor':'Soft Aqueous','pencil-sketch':'Pencil Sketch','poster-graffiti':'Neon Poster','retro-comic-fusion':'Retro Fusion','retro-oil-glamour':'Retro Glam Anime','retro-tv-anime':'90s Retro-Cell','semi-realistic':'Semi-Real','stable-vaporwave':'Neon Vaporwave','tinted-sketch':'Tinted Sketch','vintage-collage':'Vintage Collage'}
 const clone=v=>JSON.parse(JSON.stringify(v))
 function load(){
 try{const s=JSON.parse(localStorage.conetPix||'null');if(s?.model&&s.width&&Array.isArray(s.loras))return {...clone(FIRST),...s}}catch{}
 return clone(FIRST)
 }
 // コードブロックの中に「Negative prompt:」の行があれば、そこから後はネガティブとして分ける
 function split(text){
 const m=/^[ \t]*(?:negative(?:[ _-]?prompts?)?|ネガティブ(?:プロンプト)?)[ \t]*[:：][ \t]*/im.exec(text)
 const head=(m?text.slice(0,m.index):text).trim().replace(/^(?:positive[ _-]?)?prompts?[ \t]*[:：]\s*/i,'')
 return {prompt:head.trim(),negative:m?text.slice(m.index+m[0].length).trim():''}
 }
 // 保存した設定から、選んだモデルで使える項目だけを取り出す
 function request(s,text){
 const {prompt,negative}=split(text),can=s.can||{},neg=can.negative!==false&&!(can.noNegative||[]).includes(s.mode)
 return {prompt,settings:{model:s.model,width:s.width,height:s.height,batch:s.batch,helper:s.helper,mode:s.mode||undefined,
 negative:neg?[s.negative,negative].filter(Boolean).join(', ').slice(0,4096):undefined,
 style:can.style&&s.style||undefined,focus:can.focus&&s.focus||undefined,seed:s.seed===''||s.seed==null?undefined:Number(s.seed),
 sampling:s.sampling||undefined,loras:s.loras.map(l=>({id:l.id,weight:l.weight,auto:l.auto}))}}
 }
 const shape=(w,h)=>w===h?'正方形':w>h?'横長':'縦長'
 const summary=s=>s.modelName+' ・ '+s.width+'×'+s.height+' ・ '+s.batch+'枚'+(s.loras.length?' ・ LoRA '+s.loras.length:'')
 const hash=t=>{let h=0;for(let i=0;i<t.length;i++)h=(h*31+t.charCodeAt(i))|0;return t.length+':'+h}
 if(typeof document==='undefined')return {FIRST,split,request}

 const make=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n}
 const bars=new Set(),sending=new Set(),following=new Set()
 async function ask(payload,key=vault.pixKey){
 let r
 try{r=await fetch('/api/pixai',{method:'POST',headers:{'Content-Type':'application/json',...(key?{Authorization:'Bearer '+key}:{})},body:JSON.stringify(payload)})}
 catch{throw Object.assign(Error('通信できませんでした'),{status:0,unknown:true})}
 const d=await r.json().catch(()=>null)
 if(!r.ok||!d)throw Object.assign(Error(d?.error||'PixAIの応答エラー（'+r.status+'）'),{status:r.status,unknown:d?!!d.unknown:true})
 return d
 }
 const messages=()=>chats.flatMap(c=>[...c,...(c[0]?.editBackup?.tail||[])])
 // 別のタブの変更などで会話が入れ替わることがあるので、毎回さがし直す
 function locate(k){for(const m of messages()){const e=m.pix?.find(p=>p.k===k);if(e)return {m,e}}return null}
 function update(k,change){
 const at=locate(k);if(!at)return null
 Object.assign(at.e,change);persist();redrawBars(at.m);return at
 }
 function redrawBars(m){for(const b of [...bars]){if(!b.node.isConnected)bars.delete(b);else if(b.m===m)b.draw()}}

 async function generate(m,code){
 if(!loaded)return
 if(!vault.pixKey)return open(()=>generate(m,code),'PixAIのAPIキーを登録すると生成できます。')
 const s=load(),req=request(s,code),id=hash(code)
 if(running(m,id))return
 if(!req.prompt){notice.textContent='コードブロックが空です。';return}
 if(req.prompt.length>(s.maxPrompt||4096)){notice.textContent='プロンプトが長すぎます（'+req.prompt.length.toLocaleString()+'文字 / 上限 '+(s.maxPrompt||4096).toLocaleString()+'文字）。';return}
 const k=crypto.randomUUID();sending.add(k)
 ;(m.pix||=[]).push({k,code:id,at:Date.now(),state:'send',w:s.width,h:s.height,n:s.batch,set:summary(s)})
 persist();redrawBars(m)
 try{
 const d=await ask({action:'create',...req})
 update(k,{state:'wait',task:d.id});follow(k)
 }catch(e){
 if(e.status===401)open(()=>generate(m,code),e.message)
 update(k,e.unknown?{state:'unknown',error:e.message}:{state:'fail',error:e.message})
 }finally{sending.delete(k)}
 }
 const running=(m,id)=>m.pix?.some(p=>p.code===id&&['send','wait','run'].includes(p.state))
 const sleep=ms=>new Promise(ok=>setTimeout(ok,ms))
 const shown=()=>document.hidden?new Promise(ok=>document.addEventListener('visibilitychange',ok,{once:true})):null
 async function follow(k){
 if(following.has(k))return
 following.add(k)
 const start=Date.now();let missing=0,errors=0
 try{
 for(;;){
 await shown()
 const at=locate(k);if(!at?.e.task||!['wait','run'].includes(at.e.state))return
 let t
 try{t=await ask({action:'task',id:at.e.task});errors=0}
 catch(e){
 if([400,401,403].includes(e.status)||++errors>=8){update(k,{paused:e.message});return}
 await sleep(Math.min(20000,3000*errors));continue
 }
 if(t.missing&&++missing>40){update(k,{state:'unknown',error:'PixAIで見つかりませんでした'});return}
 if(t.status==='completed'){await keep(k,t);return}
 if(t.status==='failed'||t.status==='cancelled'){update(k,{state:'fail',error:t.status==='failed'?'PixAIで生成に失敗しました（消費したクレジットは戻ります）'+(t.error?'：'+t.error:''):'PixAIで取り消されました'});return}
 const state=t.status==='running'?'run':'wait'
 if(at.e.state!==state||at.e.paused)update(k,{state,paused:undefined})
 const age=Date.now()-start;await sleep(age<60000?3000:age<600000?6000:20000)
 }
 }finally{following.delete(k)}
 }
 const dataUrl=blob=>new Promise((ok,no)=>{const r=new FileReader();r.onload=()=>ok(r.result);r.onerror=()=>no(r.error);r.readAsDataURL(blob)})
 async function store(id,url){
 const name='pix-'+id
 if(await photos(name).catch(()=>null))return name
 const r=await fetch(url,{credentials:'omit'});if(!r.ok)throw Error('image')
 const blob=await r.blob();if(!blob.type.startsWith('image/'))throw Error('image')
 await photos(name,await dataUrl(blob));return name
 }
 // PixAI側の画像はいずれ消えるので、できたらすぐこの端末に保存する
 async function keep(k,t){
 const files=await Promise.all(t.ids.map((id,i)=>t.urls[i]?store(id,t.urls[i]).catch(()=>null):null))
 const at=update(k,{state:t.ids.length?'done':'fail',ids:t.ids,urls:t.urls,files,cost:t.cost,seed:t.seed,paused:undefined,...(t.ids.length?{}:{error:'画像が返ってきませんでした'})})
 if(!at)releasePhotos([{pix:[{files}]}])
 }
 async function rescue(k){
 if(following.has(k))return
 following.add(k)
 try{
 const at=locate(k);if(!at)return
 const files=await Promise.all(at.e.ids.map((id,i)=>at.e.files?.[i]||(at.e.urls[i]?store(id,at.e.urls[i]).catch(()=>null):null)))
 if(JSON.stringify(files)!==JSON.stringify(at.e.files))update(k,{files})
 }finally{following.delete(k)}
 }
 // 画面を閉じている間に終わった生成を受け取る
 function resume(){
 if(!loaded)return
 for(const m of messages())for(const e of m.pix||[]){
 if(e.state==='send'&&!sending.has(e.k)){
 const left=90000-(Date.now()-e.at)
 if(left>0)setTimeout(resume,left+500)
 else{const k=e.k;update(k,{state:'unknown',error:'送信中に画面が閉じられました'})}
 }else if(['wait','run'].includes(e.state)&&e.task&&vault.pixKey)follow(e.k)
 else if(e.state==='done'&&e.files?.some(f=>!f))rescue(e.k)
 }
 }

 function card(m,e){
 const box=make('div','pixCard')
 const remove=()=>{
 if(!confirm(e.state==='done'?'この生成結果をConetから削除しますか？':'この表示を消しますか？'))return
 const at=locate(e.k);if(!at)return
 at.m.pix=at.m.pix.filter(p=>p.k!==e.k);if(!at.m.pix.length)delete at.m.pix
 persist();releasePhotos([{pix:[e]}]);redrawBars(at.m)
 }
 const foot=make('div','pixFoot'),x=action('削除',remove)
 if(e.state==='done'){
 const grid=make('div','pixGrid'+(e.ids.length>1?' many':''))
 e.ids.forEach((id,i)=>{
 const cell=make('div','pixCell'),img=new Image();img.alt='PixAIで生成した画像 '+(i+1);img.style.aspectRatio=e.w+'/'+e.h;img.decoding='async'
 const get=make('a','pixSave','保存 ↓')
 const show=url=>{img.src=url;get.href=url;const ext=(/^data:image\/(\w+)/.exec(url)||[])[1]||'webp';get.download='pixai-'+id+'.'+ext.replace('jpeg','jpg');if(!url.startsWith('data:'))get.target='_blank',get.rel='noopener noreferrer'}
 const name=e.files?.[i]
 if(name)photos(name).then(u=>{if(u||e.urls[i])show(u||e.urls[i])}).catch(()=>{if(e.urls[i])show(e.urls[i])});else if(e.urls[i])show(e.urls[i])
 img.onclick=()=>{if(img.src){full.src=img.src;viewer.showModal()}}
 cell.append(img,get);grid.append(cell)
 })
 box.append(grid)
 foot.append(make('small','',[e.cost!=null?e.cost.toLocaleString()+' クレジット消費':'',e.set,e.seed?'シード '+e.seed:''].filter(Boolean).join(' ・ ')),x)
 box.append(foot)
 if(e.files?.some(f=>!f))box.append(make('small','pixWarn','この端末に保存できていない画像があります。PixAI側の画像はいずれ消えるので、「保存」から残してください。'))
 }else{
 const text={send:'PixAIに送信中…',wait:'順番待ち…',run:'生成中…',fail:e.error,unknown:e.error+'。クレジットの二重消費を防ぐため、自動では送り直していません。PixAIのクレジット残高を確認してから、もう一度押してください。'}[e.state]
 const live=['send','wait','run'].includes(e.state)
 const line=make('div','pixState'+(live?' live':' bad'),e.paused?'確認を中断しました：'+e.paused:text);line.setAttribute('role','status')
 foot.append(make('small','',e.set))
 if(e.paused)foot.append(action('もう一度確認',()=>{update(e.k,{paused:undefined});follow(e.k)}))
 if(!live||e.paused)foot.append(x)
 box.append(line,foot)
 }
 return box
 }
 function bar(m,code,orphans,again){
 const node=make('div','pix'),id=code===null?null:hash(code)
 const draw=()=>{
 node.replaceChildren()
 const mine=(m.pix||[]).filter(p=>orphans?orphans(p):p.code===id)
 if(code!==null){
 const row=make('div','pixRow'),busyNow=running(m,id),go=action(busyNow?'生成中…':mine.length?'PIXAIでもう一度生成':'PIXAIで生成',()=>generate(m,code))
 go.className='pixGo';go.disabled=busyNow
 const gear=action('',()=>open());gear.className='pixGear';gear.innerHTML=icon('gear');gear.title='PixAI設定';gear.setAttribute('aria-label','PixAI設定')
 row.append(go,gear,make('small','pixNow',summary(load())));node.append(row)
 }
 if(!again)for(const e of mine)node.append(card(m,e))
 }
 bars.add({node,m,draw});draw();return node
 }
 // 完成した回答のコードブロックの下にボタンと結果を付ける
 function attach(el,m){
 const seen=new Set()
 for(const pre of el.querySelectorAll('pre')){
 const code=pre.querySelector('code')?.textContent||''
 if(!code.trim())continue
 const again=seen.has(hash(code));seen.add(hash(code));pre.after(bar(m,code,null,again))
 }
 // 「続きを書く」などでコードの中身が変わった後も、前の結果を残す
 const orphans=p=>!seen.has(p.code)
 if(m.pix?.some(orphans))el.append(bar(m,null,orphans))
 }

 // ---- 制作設定の画面 ----
 let dlg,s,caps,after,seq=0
 const $=n=>dlg.querySelector('[data-p='+n+']')
 function build(){
 dlg=make('dialog');dlg.id='pixPrefs';dlg.setAttribute('aria-label','PixAI設定')
 dlg.innerHTML=`<div class=row><b>PixAI 設定</b><button class=end data-p=close>閉じる</button></div>
<p data-p=lead></p>
<label>APIキー<div class=row><input type=password data-p=key autocomplete=off autocapitalize=none spellcheck=false placeholder="PixAI APIキー"><button data-p=check>接続確認</button></div></label>
<small data-p=keyInfo role=status></small>
<p><a href="https://pixai.art/profile/edit/api" target=_blank rel=noreferrer>キー取得 ↗</a>　個人のキーはPixAIメンバーシップで作れます。キーはこのブラウザに暗号化して保存します。</p>
<label>モデル<select data-p=model></select></label>
<div class=row><input data-p=findModel placeholder="他のモデル：URL・ID・名前" autocapitalize=none spellcheck=false aria-label="他のモデルを探す"><button data-p=goModel>探す</button></div><div data-p=modelHits class=pixHits></div>
<small data-p=capsInfo role=status></small>
<label>サイズ<select data-p=size></select></label>
<label>枚数<select data-p=batch><option value=1>1枚</option><option value=4>4枚</option></select></label>
<label data-p=modeBox>品質<select data-p=mode></select></label>
<div data-p=sampleBox class=pixCols><label>ステップ<input type=number data-p=steps inputmode=numeric></label><label>サンプリング方法<select data-p=method></select></label><label>CFGスケール<input type=number step=0.1 data-p=cfg inputmode=decimal></label></div>
<label data-p=negBox>ネガティブプロンプト<textarea data-p=negative rows=4 maxlength=4096></textarea></label>
<h4>LoRA</h4><div data-p=loras></div>
<div class=row><input data-p=findLora placeholder="LoRAを追加：URL・ID・名前" autocapitalize=none spellcheck=false aria-label="LoRAを探す"><button data-p=goLora>探す</button></div><small data-p=loraInfo role=status></small><div data-p=loraHits class=pixHits></div>
<label data-p=styleBox>画風<select data-p=style></select></label>
<label data-p=focusBox>重点<select data-p=focus><option value="">標準</option><option value=female>女性キャラ向け</option><option value=male>男性キャラ向け</option></select></label>
<label>プロンプトの自動書き足し<select data-p=helper><option value=disable>オフ（コードブロックのまま）</option><option value=low>控えめ（追加料金）</option><option value=medium>標準（追加料金）</option></select></label>
<label>シード値<input data-p=seed inputmode=numeric placeholder="空欄で毎回ランダム" maxlength=16></label>
<p>顔修正・シフト・高速生成は、PixAIの新しいAPI（v2）に項目がないため送りません。ここで保存した設定を、次からも毎回使います。</p>
<div class="row pixBottom"><small data-p=warn role=alert></small><button class=end data-p=save>保存</button></div>`
 document.body.append(dlg)
 $('close').onclick=()=>dlg.close()
 dlg.onclose=()=>{$('key').value='';after=null}
 $('style').append(new Option('指定なし',''),...Object.entries(STYLES).map(([v,t])=>new Option(t,v)))
 $('model').onchange=()=>choose($('model').value,$('model').selectedOptions[0].textContent)
 $('mode').onchange=negState
 $('check').onclick=async()=>{
 const key=$('key').value.trim()||vault.pixKey;if(!key){$('keyInfo').textContent='キーを入力してください';return}
 $('check').disabled=true;$('keyInfo').textContent='確認中…'
 try{await ask({action:'check'},key);$('keyInfo').textContent='✓ 認証成功（クレジットは消費していません）'}catch(e){$('keyInfo').textContent=e.message}
 finally{$('check').disabled=false}
 }
 const search=(input,button,hits,info,usage,pick)=>{
 const go=async()=>{
 const text=$(input).value.trim();if(!text)return $(input).focus()
 $(button).disabled=true;$(info).textContent='探しています…';$(hits).replaceChildren()
 try{
 const d=await ask({action:'find',text,usage,base:usage==='LORA'?s.type:''},$('key').value.trim()||vault.pixKey)
 const items=d.items.filter(x=>usage==='LORA'?/LORA/.test(x.type):/MODEL/.test(x.type)&&!/LORA|VIDEO/.test(x.type))
 $(info).textContent=items.length?'':d.items.length?(usage==='LORA'?'これはLoRAではありません。':'これはモデルではありません。'):'見つかりませんでした。'
 for(const x of items){
 const b=make('button','pixHit');if(x.thumb){const i=new Image();i.src=x.thumb;i.alt='';i.loading='lazy';i.referrerPolicy='no-referrer';b.append(i)}
 const fits=usage!=='LORA'||x.base===s.type,t=make('span','',x.name+(x.version?'（'+x.version+'）':''));if(!fits)t.append(make('small','','⚠ 今のモデルとは種類が違います'))
 b.append(t);b.onclick=()=>{pick(x);$(hits).replaceChildren();$(input).value='';$(info).textContent=''};$(hits).append(b)
 }
 }catch(e){$(info).textContent=e.message}
 finally{$(button).disabled=false}
 }
 $(button).onclick=go;$(input).onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();go()}}
 }
 search('findModel','goModel','modelHits','capsInfo','MODEL',x=>choose(x.id,x.name))
 search('findLora','goLora','loraHits','loraInfo','LORA',x=>{
 if(s.loras.some(l=>l.id===x.id)){$('loraInfo').textContent='追加済みです。';return}
 if(s.loras.length>=15){$('loraInfo').textContent='LoRAは15個までです。';return}
 s.loras.push({id:x.id,name:x.name,version:x.version,base:x.base,trigger:x.trigger,weight:.7,auto:true});drawLoras()
 })
 $('save').onclick=save
 }
 function drawLoras(){
 $('loras').replaceChildren(...s.loras.map(l=>{
 const box=make('div','pixLora'),head=make('div','row'),range=make('input'),out=make('output','',l.weight.toFixed(2))
 const drop=action('外す',()=>{s.loras=s.loras.filter(x=>x!==l);drawLoras()});drop.className='end'
 head.append(make('strong','',l.name+(l.version?'（'+l.version+'）':'')),drop)
 range.type='range';range.min=0;range.max=1;range.step=.05;range.value=l.weight;range.setAttribute('aria-label',l.name+'の強さ')
 range.oninput=()=>{l.weight=Number(range.value);out.textContent=l.weight.toFixed(2)}
 const row=make('div','row');row.append(make('span','','強さ'),range,out);box.append(head,row)
 if(l.trigger){
 const lab=make('label','pixTrig'),c=make('input');c.type='checkbox';c.checked=l.auto!==false;c.onchange=()=>{l.auto=c.checked}
 lab.append(c,make('span','','トリガーワードを自動で足す'));lab.title=l.trigger;box.append(lab,make('small','pixWords',l.trigger))
 }
 if(l.base&&s.type&&l.base!==s.type)box.append(make('small','pixWarn','⚠ 今のモデルとは種類が違うため使えません（'+l.base.replace('_MODEL','')+'用）'))
 return box
 }))
 }
 function negState(){
 const off=!s.can.negative||s.can.noNegative.includes($('mode').value)
 $('negative').disabled=off;$('negative').placeholder=off?'このモデル・品質では使えません（送りません）':''
 }
 function paint(){
 const names=new Map(MODELS);if(!names.has(s.model))names.set(s.model,s.modelName)
 $('model').replaceChildren(...[...names].map(([v,t])=>new Option(t,v)));$('model').value=s.model
 const sizes=new Map()
 const RANK=['M','L','XL','2K'],rank=r=>RANK.indexOf(r)<0?9:RANK.indexOf(r)
 for(const z of [...(caps?.sizes||[])].sort((a,b)=>rank(a.range)-rank(b.range)))for(const [w,h] of z.w===z.h?[[z.w,z.h]]:[[z.w,z.h],[z.h,z.w]])
 sizes.set(w+'x'+h,z.range+' ・ '+shape(w,h)+(w===h?'':' '+z.ratio)+' ・ '+w+'×'+h+(z.locked?'・要メンバー':''))
 const now=s.width+'x'+s.height;if(!sizes.has(now))sizes.set(now,shape(s.width,s.height)+' ・ '+s.width+'×'+s.height)
 $('size').replaceChildren(...[...sizes].map(([v,t])=>new Option(t,v)));$('size').value=now
 $('batch').value=s.batch;$('negative').value=s.negative||'';$('helper').value=s.helper;$('seed').value=s.seed??''
 const modes=caps?.modes||(s.mode?[{value:s.mode}]:[])
 $('mode').replaceChildren(new Option('モデル標準',''),...modes.map(x=>new Option(x.value,x.value)));$('mode').value=s.mode||'';$('modeBox').hidden=!modes.length
 $('sampleBox').hidden=!s.sampling
 if(s.sampling){
 const list=caps?.sampling?.methods?.length?caps.sampling.methods:[s.sampling.method]
 $('method').replaceChildren(...(list.includes(s.sampling.method)?list:[s.sampling.method,...list]).map(x=>new Option(x||'モデル標準',x)));$('method').value=s.sampling.method
 $('steps').value=s.sampling.steps;$('cfg').value=s.sampling.cfg
 }
 $('styleBox').hidden=!s.can.style;$('style').value=s.style||'';$('focusBox').hidden=!s.can.focus;$('focus').value=s.focus||''
 drawLoras();negState()
 }
 // 画面の入力を s に写す（モデルを変えても入力中の内容を失わないように）
 function collect(){
 const [w,h]=$('size').value.split('x').map(Number)
 Object.assign(s,{width:w,height:h,batch:Number($('batch').value),mode:$('mode').value,negative:$('negative').value,helper:$('helper').value,seed:$('seed').value.trim(),style:$('style').value,focus:$('focus').value})
 if(s.sampling)s.sampling={method:$('method').value,steps:Number($('steps').value),cfg:Number($('cfg').value)}
 }
 async function choose(id,name){
 collect();const back=clone(s);s.model=id;s.modelName=name
 if(!await readCaps(true)&&s.model===id){s=back;paint()}
 }
 async function readCaps(changed){
 const n=++seq,id=s.model;$('capsInfo').textContent='このモデルで選べる設定を確認中…';$('save').disabled=true
 try{
 const c=await ask({action:'caps',model:id},$('key').value.trim()||vault.pixKey)
 if(n!==seq)return true
 collect();caps=c
 s.type=c.type;s.maxPrompt=c.maxPrompt;if(c.name)s.modelName=c.name
 s.can={negative:c.negative,noNegative:c.modes.filter(m=>m.noNegative).flatMap(m=>m.value===c.defaultMode?[m.value,'']:[m.value]),style:c.style,focus:c.focus}
 if(changed){
 if(!c.modes.some(m=>m.value===s.mode))s.mode=''
 s.sampling=c.sampling?s.sampling&&(!c.sampling.methods.length||c.sampling.methods.includes(s.sampling.method))?s.sampling:{method:c.sampling.method,steps:c.sampling.steps,cfg:c.sampling.cfg}:null
 // 同じ向き・近い縦横比と大きさのサイズを選ぶ
 const all=c.sizes.flatMap(z=>[[z.w,z.h],[z.h,z.w]]),far=([w,h])=>Math.abs(Math.log(w/h)-Math.log(s.width/s.height))*4+Math.abs(Math.log(w*h/(s.width*s.height)))
 if(all.length)[s.width,s.height]=all.sort((a,b)=>far(a)-far(b))[0]
 }
 $('capsInfo').textContent='';paint();return true
 }catch(e){
 if(n!==seq)return true
 $('capsInfo').textContent=changed?'モデルを変更できませんでした：'+e.message:'選べる設定の一覧を取得できませんでした（保存済みの設定はそのまま使えます）：'+e.message
 return false
 }finally{if(n===seq)$('save').disabled=false}
 }
 async function save(){
 collect();const bad=t=>{$('warn').textContent=t}
 bad('')
 if(s.seed!==''&&!/^\d{1,15}$/.test(s.seed))return bad('シード値は数字だけで入力してください')
 if(s.sampling){
 const c=caps?.sampling||{maxSteps:50,minCfg:1,maxCfg:15}
 if(!Number.isInteger(s.sampling.steps)||s.sampling.steps<1||s.sampling.steps>c.maxSteps)return bad('ステップは1〜'+c.maxSteps+'で入力してください')
 if(!(s.sampling.cfg>=c.minCfg&&s.sampling.cfg<=c.maxCfg))return bad('CFGスケールは'+c.minCfg+'〜'+c.maxCfg+'で入力してください')
 }
 if(s.loras.some(l=>l.base&&s.type&&l.base!==s.type))return bad('モデルと種類が違うLoRAを外してください')
 const key=$('key').value.trim(),next=after
 if(key&&!/^[\x21-\x7e]+$/.test(key))return bad('APIキーの形式を確認してください')
 if(next&&!key&&!vault.pixKey)return bad('APIキーを入力してください')
 $('save').disabled=true
 try{
 if(key&&key!==vault.pixKey)await keepKeys({...vault,pixKey:key})
 localStorage.conetPix=JSON.stringify(s)
 }catch{return bad('設定を保存できませんでした。端末の空き容量を確認してください')}
 finally{$('save').disabled=false}
 dlg.close();for(const b of [...bars])if(b.node.isConnected)b.draw();else bars.delete(b)
 resume();if(next)next();else notice.textContent='PixAI設定を保存しました'
 }
 async function forget(){
 if(!confirm('保存したPixAIのAPIキーを削除しますか？'))return
 await keepKeys({...vault,pixKey:''});$('keyInfo').textContent='キーを削除しました';$('key').placeholder='PixAI APIキー'
 }
 function open(next,lead=''){
 if(prefs.inert){notice.textContent='キーを読み込み中です。少し待ってから開いてください。';return}
 if(!dlg)build()
 if(dlg.open){after=next||after;$('lead').textContent=lead;$('lead').hidden=!lead;return}
 s=load();caps=null;after=next||null
 $('lead').textContent=lead;$('lead').hidden=!lead;$('warn').textContent='';$('loraInfo').textContent='';$('modelHits').replaceChildren();$('loraHits').replaceChildren();$('findModel').value=$('findLora').value=''
 $('key').placeholder=vault.pixKey?'保存済み ・ 変更するときだけ入力':'PixAI APIキー'
 $('keyInfo').replaceChildren();if(vault.pixKey)$('keyInfo').append('✓ キーは保存済みです　',action('削除',forget))
 $('save').textContent=after?'保存して生成':'保存'
 paint();dlg.showModal();dlg.scrollTop=0;readCaps(false)
 }
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)resume()})
 return {attach,open:()=>open(),resume}
})()
if(typeof module!=='undefined')module.exports=ConetPix
