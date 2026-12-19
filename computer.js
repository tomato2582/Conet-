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
