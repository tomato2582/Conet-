// store.js の自動テスト（同じ会話が2か所で変わったときの選び方。保存そのものはブラウザで確認する）
const test=require('node:test'),assert=require('node:assert/strict')
const {resolve,usable}=require('../store.js')
const chat=(...said)=>said.flatMap(t=>[{role:'user',content:t},{role:'assistant',content:'r'}])

test('続きがある方を残し、枝分かれしたら両方残す',()=>{
 assert.equal(resolve(chat('a','b'),chat('a')),'a')
 assert.equal(resolve(chat('a'),chat('a','b')),'b')
 assert.equal(resolve(chat('a','b'),chat('a','c')),'both')
 assert.equal(resolve(chat('a'),chat('a')),'a')
})
test('生成中の側より、完了した側を残す',()=>{
 const running=chat('a');running.at(-1).job='x'
 assert.equal(resolve(running,chat('a')),'b');assert.equal(resolve(chat('a'),running),'a')
})
test('壊れた会話は受け付けない',()=>{
 for(const c of [null,[],[{role:'user'}],['x'],{}])assert.ok(!usable(c))
 assert.ok(usable(chat('a')))
})
