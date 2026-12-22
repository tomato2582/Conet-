// 回答の Markdown（見出し・太字・箇条書き・表・引用・リンク・コード）を画面用に組み立てる
// ・HTML文字列は一切作らず、テキストノードと決まった要素だけを使う（回答内のHTMLはただの文字として表示）
// ・画像生成用プロンプトを壊さないため、\( などのエスケープと _ による強調は変換しない
// ・画像の自動読み込みはしない（外部へのアクセスを発生させないため、リンクとして表示）
const ConetMarkdown=(()=>{
 const OPEN=/^(\s*)(`{3,}|~{3,})([^`]*)$/,INLINE_OPEN=/^(.*?\S.*?)(`{3,})([\w#+.-]*)\s*$/
 const HEAD=/^ {0,3}(#{1,6})[ \t\u3000]+(\S.*)$/,RULE=/^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/
 const ITEM=/^([ \t]*)([-*+]|\d{1,4}[.)])([ \t]+)(\S.*)$/,QUOTE=/^ {0,3}> ?/
 const indentOf=s=>s.match(/^[ \t]*/)[0].replace(/\t/g,'    ').length
 const cells=line=>{
  const out=[];let cell='',code=false,s=line.trim()
  if(s[0]==='|')s=s.slice(1)
  if(s.endsWith('|')&&!s.endsWith('\\|'))s=s.slice(0,-1)
  for(let i=0;i<s.length;i++){
   if(s[i]==='`')code=!code
   if(s[i]==='\\'&&s[i+1]==='|'){cell+='|';i++}
   else if(s[i]==='|'&&!code){out.push(cell.trim());cell=''}
   else cell+=s[i]
  }
  out.push(cell.trim());return out
 }
 const isDivider=s=>s!==undefined&&s.includes('-')&&s.includes('|')&&/^[\s|:-]+$/.test(s)&&cells(s).every(c=>/^:?-+:?$/.test(c))
 const isTable=(line,next)=>line.includes('|')&&isDivider(next)&&cells(line).length===cells(next).length
 // 行の開始がコードブロックなら {lead,mark,lang,indent}
 function fence(line){
  let m=line.match(OPEN)
  if(m)return {lead:'',mark:m[2],lang:m[3].trim(),indent:m[1].length}
  if((line.match(/`{3,}/g)||[]).length===1&&(m=line.match(INLINE_OPEN)))return {lead:m[1],mark:m[2],lang:m[3],indent:0}
  return null
 }
 // 閉じの行なら、閉じより前にある本文を返す
 function closes(line,mark){
  const m=line.match(mark[0]==='~'?/^(\s*)(~{3,})\s*$/:/^([^`]*)(`{3,})\s*$/)
  return m&&m[2].length>=mark.length?m[1]:null
 }
 // 文字列を独立したブロックに分ける。from/to は元の文字列での位置
 function blocks(text){
  const lines=String(text).split('\n'),out=[],at=[];let pos=0
  for(const l of lines){at.push(pos);pos+=l.length+1}
  const add=(type,a,b,data)=>out.push({type,from:at[a],to:b<lines.length?at[b]:text.length,...data})
  let i=0
  while(i<lines.length){
   const line=lines[i],start=i
   if(!line.trim()){i++;continue}
   const f=fence(line)
   if(f){
    const body=[];let closed=false;i++
    for(;i<lines.length;i++){
     const rest=closes(lines[i],f.mark)
     if(rest!==null){if(rest.trim())body.push(rest);closed=true;i++;break}
     body.push(f.indent?lines[i].replace(new RegExp('^[ \\t]{0,'+f.indent+'}'),''):lines[i])
    }
    add('code',start,i,{lead:f.lead,lang:f.lang,code:body.join('\n'),closed});continue
   }
   let m=line.match(HEAD)
   if(m){i++;add('heading',start,i,{level:m[1].length,text:m[2].replace(/[ \t]+#+[ \t]*$/,'')});continue}
   if(RULE.test(line)){i++;add('rule',start,i);continue}
   if(QUOTE.test(line)){
    const body=[]
    while(i<lines.length&&QUOTE.test(lines[i]))body.push(lines[i++].replace(QUOTE,''))
    add('quote',start,i,{text:body.join('\n')});continue
   }
   if(isTable(line,lines[i+1])){
    const head=cells(line),align=cells(lines[i+1]).map(c=>c.endsWith(':')?(c[0]===':'?'center':'right'):''),rows=[]
    for(i+=2;i<lines.length&&lines[i].trim()&&lines[i].includes('|')&&!fence(lines[i]);i++)rows.push(cells(lines[i]))
    add('table',start,i,{head,align,rows});continue
   }
   m=line.match(ITEM)
   if(m){i=list(lines,i,add);continue}
   const body=[]
   for(;i<lines.length&&lines[i].trim();i++){
    if(i>start&&(fence(lines[i])||HEAD.test(lines[i])||RULE.test(lines[i])||QUOTE.test(lines[i])||ITEM.test(lines[i])||isTable(lines[i],lines[i+1])))break
    body.push(lines[i])
   }
   add('text',start,i,{text:body.join('\n')})
  }
  return out
 }
 function list(lines,i,add){
  const start=i,first=lines[i].match(ITEM),base=indentOf(lines[i]),ordered=/\d/.test(first[2]),items=[]
  let item=null
  while(i<lines.length){
   const line=lines[i]
   if(!line.trim()){
    // 空行の後も、同じ種類の項目か字下げした続きなら同じリストとして扱う
    let j=i;while(j<lines.length&&!lines[j].trim())j++
    const next=lines[j],m=next?.match(ITEM)
    if(next===undefined||!(indentOf(next)>base+1||m&&indentOf(next)>=base&&/\d/.test(m[2])===ordered))break
    for(;i<j;i++)item.lines.push('')
    continue
   }
   const m=line.match(ITEM),depth=indentOf(line)
   if(m&&depth<=base+1){
    if(depth<base||/\d/.test(m[2])!==ordered||RULE.test(line))break
    item={number:ordered?Number.parseInt(m[2]):0,width:m[1].length+m[2].length+Math.min(m[3].length,4),lines:[m[4]]};items.push(item);i++;continue
   }
   if(depth<=base&&(fence(line)||HEAD.test(line)||RULE.test(line)||QUOTE.test(line)||isTable(line,lines[i+1])))break
   const f=fence(line),cut=l=>l.replace(new RegExp('^[ \\t]{0,'+item.width+'}'),'')
   item.lines.push(cut(line));i++
   if(f)while(i<lines.length){const end=closes(lines[i],f.mark)!==null;item.lines.push(cut(lines[i++]));if(end)break}
  }
  add('list',start,i,{ordered,items:items.map(x=>({number:x.number,text:x.lines.join('\n')}))})
  return i
 }
 const make=(tag,cls)=>{const n=document.createElement(tag);if(cls)n.className=cls;return n}
 const TOKEN=/(`+)([^\n]*?[^`\n])\1(?!`)|\*\*\*(\S(?:[^\n]*?\S)?)\*\*\*|\*\*(\S(?:[^\n]*?\S)?)\*\*|~~(\S(?:[^\n]*?\S)?)~~|\*(\S(?:[^*\n]*?\S)?)\*|!?\[([^\]\n]*)\]\((https?:\/\/[^\s()]+(?:\([^\s()]*\)[^\s()]*)*)\)|https?:\/\/[^\s<>"'`|*（）「」『』【】、。，．！？]+|<br ?\/?>/gi
 function link(url,label){
  const a=make('a');a.href=url;a.target='_blank';a.rel='noopener noreferrer';a.textContent=label||url;return a
 }
 function inline(parent,text,depth=0){
  let last=0,m
  const re=new RegExp(TOKEN.source,'gi')
  while((m=re.exec(text))){
   const at=m.index,[all,,code,both,bold,strike,italic,label,url]=m
   let node,end=at+all.length
   if(code!==undefined){node=make('code');node.textContent=code}
   else if(both!==undefined||bold!==undefined||strike!==undefined||italic!==undefined){
    // 2*3*4 のような掛け算は強調にしない
    if(italic!==undefined&&(/[\w*]/.test(text[at-1]||'')||/[\w*]/.test(text[end]||''))||depth>4){re.lastIndex=at+1;continue}
    node=make(strike!==undefined?'del':italic!==undefined?'em':'strong')
    let inner=node;if(both!==undefined){inner=make('em');node.append(inner)}
    inline(inner,both??bold??strike??italic,depth+1)
   }else if(url!==undefined)node=link(url,label)
   else if(/^<br/i.test(all))node=make('br')
   else{
    let u=all.replace(/[.,;:!?]+$/,'');if(u.endsWith(')')&&!u.includes('('))u=u.slice(0,-1)
    if(u.length<11){continue}
    node=link(u);end=at+u.length;re.lastIndex=end
   }
   if(at>last)parent.append(text.slice(last,at))
   parent.append(node);last=end
  }
  if(last<text.length)parent.append(text.slice(last))
  return parent
 }
 // ブロック1つ分の要素を作る。codeBlock(lang,code,open) は画面側のコード欄を作る関数
 function node(b,codeBlock,live,depth=0){
  if(b.type==='code'){
   const pre=codeBlock(b.lang,b.code,live&&!b.closed)
   if(!b.lead)return pre
   const box=make('div'),p=make('p','mdText');box.append(inline(p,b.lead),pre);return box
  }
  if(b.type==='heading'){const h=make('h'+Math.min(6,b.level+1),'mdHead md'+b.level);return inline(h,b.text)}
  if(b.type==='rule')return make('hr')
  if(b.type==='quote'){const q=make('blockquote');fill(q,b.text,codeBlock,live,depth+1);return q}
  if(b.type==='table'){
   const wrap=make('div','mdTable'),table=make('table'),head=make('thead'),body=make('tbody'),row=(list,tag)=>{
    const tr=make('tr')
    b.head.forEach((_,i)=>{const c=make(tag);if(b.align[i])c.style.textAlign=b.align[i];tr.append(inline(c,list[i]??''))})
    return tr
   }
   wrap.tabIndex=0;head.append(row(b.head,'th'));for(const r of b.rows)body.append(row(r,'td'))
   table.append(head,body);wrap.append(table);return wrap
  }
  if(b.type==='list'){
   const box=make(b.ordered?'ol':'ul')
   if(b.ordered&&b.items[0].number!==1)box.start=b.items[0].number
   for(const it of b.items){
    const li=make('li'),task=it.text.match(/^\[([ xX])\]\s+/)
    if(task){li.className='mdTask';li.append(task[1]===' '?'☐ ':'☑ ')}
    fill(li,task?it.text.slice(task[0].length):it.text,codeBlock,live,depth+1);box.append(li)
   }
   return box
  }
  return inline(make('p','mdText'),b.text)
 }
 function fill(parent,text,codeBlock,live,depth=0){
  if(depth>8){parent.append(text);return parent}
  const all=blocks(text)
  // 1段落だけの項目は、余白が付かないようそのまま入れる
  all.forEach((b,i)=>{if(!i&&depth&&b.type==='text')inline(parent,b.text);else parent.append(node(b,codeBlock,live,depth))})
  return parent
 }
 return {blocks,node,fill,inline}
})()
if(typeof module!=='undefined')module.exports=ConetMarkdown
