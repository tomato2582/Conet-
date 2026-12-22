// 会話の保存（IndexedDB conet-chats）。会話1件＝1レコードなので、複数のタブで開いても他の会話を上書きしない
// レコード：{id, at（並び順）, rev（書き込みごとに変わる印）, json（会話の中身）}
const ConetStore=(()=>{
 let db=null,mode='wait',hooks={},channel=null
 const saved=new Map(),touched=new Map()
 const said=c=>c.filter(m=>m.role==='user').map(m=>m.content)
 // 同じ会話が2か所で変わったとき、どちらを残すか：発言が多い方。枝分かれしていれば両方
 function resolve(a,b){
  const x=said(a),y=said(b),n=Math.min(x.length,y.length)
  for(let i=0;i<n;i++)if(x[i]!==y[i])return 'both'
  if(x.length!==y.length)return x.length>y.length?'a':'b'
  return a.at(-1)?.job&&!b.at(-1)?.job?'b':'a'
 }
 const usable=c=>Array.isArray(c)&&c.length>0&&c.every(m=>m&&typeof m==='object'&&typeof m.content==='string')
 function parse(raw){try{const v=JSON.parse(raw||'[]');return Array.isArray(v)?v.filter(usable):[]}catch{return []}}
 function copyOf(chat){
  const c=JSON.parse(JSON.stringify(chat)),title=c[0].chatTitle||c[0].content.trim().slice(0,60)
  c[0].chatId=crypto.randomUUID();c[0].chatTitle=title+'（別のタブの内容）'
  return c
 }
 const mark=raw=>{let h=0;for(let i=0;i<raw.length;i++)h=(h*31+raw.charCodeAt(i))|0;return raw.length+':'+h}
 function open(){
  return new Promise((ok,no)=>{
   const timer=setTimeout(()=>no(Error('timeout')),8000),req=indexedDB.open('conet-chats',1)
   req.onupgradeneeded=()=>req.result.createObjectStore('chats',{keyPath:'id'})
   req.onerror=()=>{clearTimeout(timer);no(req.error)}
   req.onsuccess=()=>{
    clearTimeout(timer);db=req.result
    db.onversionchange=()=>{db?.close();db=null};db.onclose=()=>{db=null}
    ok(db)
   }
  })
 }
 function all(){return new Promise((ok,no)=>{const r=db.transaction('chats').objectStore('chats').getAll();r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)})}
 const row=(chat,at)=>({id:chat[0].chatId,at,rev:crypto.randomUUID(),json:JSON.stringify(chat)})
 // v46 までの保存場所（localStorage）から移す。元のデータは、次に開いて移行済みと確かめてから消す
 async function migrate(rows){
  const raw=localStorage.conet
  if(!raw)return rows
  const id=mark(raw)
  if(localStorage.conetMoved===id){localStorage.removeItem('conet');return rows}
  const known=new Map(rows.map(r=>[r.id,r])),puts=[],used=new Set(),now=Date.now()
  parse(raw).forEach((c,i)=>{
   if(!c[0].chatId||used.has(c[0].chatId))c[0].chatId=crypto.randomUUID()
   used.add(c[0].chatId)
   const had=known.get(c[0].chatId)
   if(!had)return puts.push(row(c,now-i))
   const pick=resolve(c,JSON.parse(had.json))
   if(pick==='both')puts.push(row(copyOf(c),now-i))
   else if(pick==='a'&&said(c).length>said(JSON.parse(had.json)).length)puts.push(row(c,had.at))
  })
  await new Promise((ok,no)=>{const tx=db.transaction('chats','readwrite');for(const p of puts)tx.objectStore('chats').put(p);tx.oncomplete=ok;tx.onabort=()=>no(tx.error)})
  const after=await all(),ids=new Map(after.map(r=>[r.id,r.rev]))
  if(!puts.every(p=>ids.get(p.id)===p.rev))throw Error('verify')
  // 容量がいっぱいで印を書けないときは、移行を確かめてあるので元のデータを消して空ける
  try{localStorage.conetMoved=id}catch{localStorage.removeItem('conet')}
  return after
 }
 async function load(h){
  hooks=h
  const body=async()=>{await open();return migrate(await all())}
  try{
   const rows=await(navigator.locks?navigator.locks.request('conet-chats-load',body):body())
   mode='db'
   const list=[]
   for(const r of rows.sort((a,b)=>b.at-a.at)){
    const c=JSON.parse(r.json);if(!usable(c))continue
    saved.set(r.id,{json:r.json,rev:r.rev,at:r.at});list.push(c)
   }
   if(typeof BroadcastChannel!=='undefined'){channel=new BroadcastChannel('conet-chats');channel.onmessage=e=>pull(e.data)}
   return list
  }catch(e){
   console.warn('conet-store',e?.name||e)
   mode='local'
   if(localStorage.conetMoved&&!localStorage.conet)hooks.error?.('会話の保存領域を開けませんでした。会話は消えていません。ページを再読み込みしてください。')
   return parse(localStorage.conet)
  }
 }
 // すぐに書き込みを始める（ページを閉じる直前でも間に合うように、開いてある接続を使う）
 function save(chats){
  if(mode==='wait')return false
  if(mode==='local'){try{localStorage.conet=JSON.stringify(chats);return true}catch{return false}}
  const live=new Set(),puts=[],dels=[]
  for(const c of chats){
   if(!c.length)continue
   if(!c[0].chatId||live.has(c[0].chatId))c[0].chatId=crypto.randomUUID()
   const id=c[0].chatId,json=JSON.stringify(c),s=saved.get(id),at=touched.get(id)??s?.at??Date.now()
   live.add(id)
   if(s&&s.json===json&&s.at===at)continue
   const p={id,at,json,rev:crypto.randomUUID(),base:s?.rev}
   puts.push(p);saved.set(id,{json,rev:p.rev,at})
  }
  for(const [id,s] of saved)if(!live.has(id)){dels.push([id,s]);saved.delete(id)}
  if(puts.length||dels.length)commit(puts,dels)
  return true
 }
 function commit(puts,dels,again=true){
  const undo=e=>{
   for(const p of puts)if(saved.get(p.id)?.rev===p.rev)saved.set(p.id,{json:'',rev:p.base,at:p.at})
   for(const [id,s] of dels)if(!saved.has(id))saved.set(id,s)
   hooks.error?.(e?.name==='QuotaExceededError'?'端末の空き容量が足りず、会話を保存できませんでした。端末の空きを増やすか、履歴を整理してください。':'会話を保存できませんでした。ページを閉じる前に、もう一度お試しください。')
  }
  let tx
  try{tx=db.transaction('chats','readwrite')}
  catch(e){
   // iOS などで接続が切れることがあるので、開き直して1回だけやり直す
   if(!again)return undo(e)
   return void open().then(()=>commit(puts,dels,false),undo)
  }
  const store=tx.objectStore('chats'),look=[]
  for(const {base,...p} of puts){
   const get=store.get(p.id)
   get.onsuccess=()=>{
    const cur=get.result
    if(cur&&cur.rev!==base&&cur.rev!==p.rev){
     const theirs=JSON.parse(cur.json),pick=resolve(JSON.parse(p.json),theirs)
     if(pick==='b'){look.push(p.id);return}
     if(pick==='both'){const c=copyOf(theirs);store.put(row(c,cur.at));look.push(c[0].chatId)}
    }
    store.put(p)
   }
  }
  for(const [id] of dels)store.delete(id)
  tx.oncomplete=()=>{channel?.postMessage([...puts.map(p=>p.id),...dels.map(d=>d[0]),...look]);if(look.length)pull(look)}
  tx.onabort=()=>undo(tx.error)
 }
 // 別のタブが変えた会話を読み直す。このタブで生成中・編集中の会話には触らない
 async function pull(ids){
  if(mode!=='db'||!Array.isArray(ids))return
  let rows
  try{
   if(!db)await open()
   const store=db.transaction('chats').objectStore('chats')
   rows=await Promise.all(ids.map(id=>new Promise((ok,no)=>{const r=store.get(id);r.onsuccess=()=>ok([id,r.result]);r.onerror=()=>no(r.error)})))
  }catch{return}
  let list=hooks.get().slice();const changed=[],removed=[]
  for(const [id,r] of rows){
   const mine=list.find(c=>c[0]?.chatId===id),s=saved.get(id)
   if(mine&&(hooks.busy(mine)||r&&r.rev===s?.rev))continue
   const clean=!mine||s&&JSON.stringify(mine)===s.json
   if(!r){
    if(mine&&clean){list=list.filter(c=>c!==mine);removed.push(mine)}
    saved.delete(id);continue
   }
   if(!clean)continue
   const fresh=JSON.parse(r.json);if(!usable(fresh))continue
   if(mine){mine.splice(0,mine.length,...fresh);changed.push(mine)}else{list.push(fresh);changed.push(fresh)}
   saved.set(id,{json:r.json,rev:r.rev,at:r.at});touched.delete(id)
  }
  if(!changed.length&&!removed.length)return
  const at=c=>touched.get(c[0]?.chatId)??saved.get(c[0]?.chatId)?.at??Date.now()
  list.sort((a,b)=>at(b)-at(a))
  hooks.set(list,changed,removed)
 }
 return {load,save,resolve,usable,touch:c=>touched.set(c[0].chatId,Date.now())}
})()
if(typeof module!=='undefined')module.exports=ConetStore
