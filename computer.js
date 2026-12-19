;(()=>{
 const origin='https://luma-viewer-369.vercel.app'
 const dialog=document.createElement('dialog')
 dialog.innerHTML='<form method="dialog"><button style="float:right" aria-label="閉じる">✕</button></form><h2>Computer Use</h2><h3>Luma の写真に名前を付ける</h3><p>写真を選び、AIが入力した名前を確認して保存します。元のファイル名は変わりません。</p><p>DeepSeek Flash（有料）に縮小画像と命名指示を送ります。接続中はこのタブを開いたままにしてください。</p><p id="cuInfo"></p><button id="cuGo" style="background:#187664;color:white;border-radius:14px;padding:12px 18px;width:100%"></button><p style="font-size:14px">ホーム画面版の写真が見えないときは、普段使うLumaのメニューから「AIで名付け」を開いてください。</p>'
 document.body.append(dialog)
 const open=document.createElement('button')
 open.innerHTML=icon('layers')+'Computer Use'
 tabs.append(open)
 open.onclick=()=>{
 const connected=keys('dsKey').length
 cuGo.textContent=connected?'Luma を開いて接続':'DeepSeek のキーを設定'
 cuInfo.textContent=connected?'APIキーはConet内で使用します。':'API接続にDeepSeek公式キーが必要です。'
 dialog.showModal()
 }
 let child,port,controller
 cuGo.onclick=()=>{
 if(!keys('dsKey').length){dialog.close();settings(0);return}
 controller?.abort();port?.close()
 child=window.open(origin+'/#conet','_blank')
 if(!child){cuInfo.textContent='ポップアップを許可してください。';return}
 dialog.close()
 }
 window.addEventListener('message',e=>{
 if(!child||e.source!==child||e.origin!==origin||e.data!=='luma-ready')return
 port?.close()
 const channel=new MessageChannel()
 const link=port=channel.port1
 child.postMessage('conet-linked',origin,[channel.port2])
 const win=child
 link.onmessage=async({data})=>{
 if(data.stop){controller?.abort();return}
 if(controller||win.closed||link!==port)return
 const c=controller=new AbortController()
 let status=401
 try{
 for(const key of keys('dsKey')){
 const r=await fetch('/api/name',{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify(data.payload),signal:c.signal})
 status=r.status
 if(r.ok){link.postMessage({id:data.id,result:await r.json()});return}
 if(![401,402,403,429].includes(status))break
 }
 link.postMessage({id:data.id,status})
 }catch{link.postMessage({id:data.id,status:503})}finally{controller=null}
 }
 })
})()
// v35 改善：ボタンの折り返し表示・見やすさ・NVIDIA接続確認の表示
;(()=>{
 const style=document.createElement('style')
 style.textContent=`
main #tabs{flex-wrap:wrap;overflow:visible;row-gap:5px}
main #tabs button{flex:1 1 auto}
main #tabs:after{content:'';flex:100 1 0}
#toolShelf>div{flex-wrap:wrap;overflow:visible}
#toolShelf #ruleBar{flex-wrap:wrap;gap:6px}
#ruleBar button{white-space:normal;max-width:100%;text-align:left;line-height:1.35}
#randomBar{flex-wrap:wrap}
#composerControls{scrollbar-width:thin}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
#ruleBar button:active,#tabs button:active,#roll:active{transform:translateY(1px)}
#ruleBar button[aria-pressed=true]{font-weight:600}
#notice:empty{display:none}
#loadInfo{line-height:1.6}`
 document.body.append(style)
 for(const p of document.querySelectorAll('#panes p'))if(p.textContent.startsWith('NVIDIAは一覧取得のみ'))
  p.textContent='NVIDIAとOrcaRouterは、認証に加えて短いテスト応答まで確認します。NVIDIAは無料枠（回数制限あり）で使える会話モデルだけを一覧に出します。各自のキーを登録してください。履歴と設定はこのブラウザ内で共通です。'
 window.addKey=function(ds,key=''){
  const box=document.createElement('div')
  box.innerHTML='<div class=row><input type=password autocomplete=off placeholder="APIキー"><button>接続確認</button><button aria-label=削除>×</button></div><small role=status></small>'
  const [input,test,del,status]=box.querySelectorAll('input,button,small')
  input.value=key;input.oninput=()=>status.textContent=''
  del.onclick=()=>box.remove()
  test.onclick=async()=>{
   const k=input.value.trim()
   if(!k)return input.focus()
   status.textContent='確認中…';test.disabled=true;input.disabled=true
   try{
    const r=await post(k,{check:true,provider:ds,model:providers[ds][1]})
    const info=r.ok?await r.json().catch(()=>({})):{}
    status.textContent=r.ok&&info.ok
     ?(ds==='nvKey'
      ?(info.inference?'✓ 認証・応答とも確認OK（会話モデル '+info.count+'件）'
       :info.count===0?'△ 認証OK ・ 利用できる会話モデルがありません'
       :'△ 認証OK ・ テスト応答を得られませんでした'+(info.status?'（'+info.status+'）':''))
      :'✓ 認証成功')
     :r.status===402?'残高不足':r.status===401?'確認失敗 ・ APIキーが無効です':r.status===403?'確認失敗 ・ 利用権限がありません':'確認失敗 ・ '+r.status
   }catch{status.textContent='通信に失敗しました'}finally{test.disabled=input.disabled=false}
  }
  providers[ds][0].append(box)
 }
})()
