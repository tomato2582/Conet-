// markdown.js の自動テスト（ブロック分けだけ。画面の組み立てはブラウザで確認する）
const test=require('node:test'),assert=require('node:assert/strict')
const {blocks}=require('../markdown.js')
const kinds=t=>blocks(t).map(b=>b.type)

test('見出し・段落・箇条書き・コード・表・引用・区切り線を分ける',()=>{
 assert.deepEqual(kinds('# 見出し\n本文\n\n- a\n- b\n\n```js\nx\n```\n| A | B |\n|---|---|\n| 1 | 2 |\n\n> 引用\n\n---\n終わり'),['heading','text','list','code','table','quote','rule','text'])
})
test('番号付きリストは、入れ子と空行をまたいで1つにまとまる',()=>{
 const [b,...rest]=blocks('1. 一\n   - 子\n\n2. 二\n\n   続き\n3. 三')
 assert.equal(rest.length,0);assert.deepEqual(b.items.map(x=>x.number),[1,2,3]);assert.match(b.items[0].text,/^一\n- 子/);assert.match(b.items[1].text,/続き/)
})
test('書きかけのコードブロックは closed:false',()=>{
 const b=blocks('説明\n```py\nprint(1)').at(-1);assert.equal(b.type,'code');assert.equal(b.closed,false);assert.equal(b.code,'print(1)')
})
test('コードブロックの中の記号は解釈しない',()=>{
 const [b,...rest]=blocks('```\n# x\n- y\n| a | b |\n|---|---|\n```');assert.equal(rest.length,0);assert.equal(b.code,'# x\n- y\n| a | b |\n|---|---|')
})
test('文章の途中から始まるコードブロックも分ける',()=>{
 const [b]=blocks('コード：```js\na\n```');assert.equal(b.lead,'コード：');assert.equal(b.lang,'js');assert.equal(b.code,'a')
})
test('画像生成用プロンプトとハッシュタグはそのままの段落',()=>{
 const t='1girl, (masterpiece:1.2), miku \\(vocaloid\\), long_hair\n#タグ';const [b,...rest]=blocks(t);assert.equal(rest.length,0);assert.equal(b.type,'text');assert.equal(b.text,t)
})
test('位置（from/to）で元の文章に戻せる',()=>{
 const t='前\n\n```\nx\n```\n後\n- a\n';for(const b of blocks(t))assert.ok(t.slice(b.from,b.to).trim().length>0)
})
