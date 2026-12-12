import test from 'node:test'
import assert from 'node:assert/strict'
import {operate,segments} from '../filesystem.mjs'
const signal=()=>new AbortController().signal
function fixture(){
 let content='seed',permission='granted',aborted=false
 const file={kind:'file',name:'note.txt',async getFile(){return new Blob([content])},async createWritable(){let next;return {async write(v){next=v},async close(){content=next},async abort(){aborted=true}}}}
 const root={kind:'directory',name:'fixture',async queryPermission(){return permission},async *values(){yield file},async getFileHandle(n){assert.equal(n,'note.txt');return file}}
 return {root,content:()=>content,deny:()=>{permission='denied'},aborted:()=>aborted}
}
test('scoped paths reject absolute and escape paths',()=>{
 for(const p of ['../x','a/../b','/etc/passwd','C:/x','a\\b','a//b','./x','a/\0'])assert.throws(()=>segments(p))
 assert.deepEqual(segments('src/a.txt'),['src','a.txt'])
})
test('list/read/write and revocation',async()=>{
 const f=fixture()
 assert.deepEqual((await operate(f.root,'list',{},signal(),'read')).entries,[{path:'note.txt',kind:'file',size:4}])
 assert.equal((await operate(f.root,'read',{path:'note.txt'},signal(),'read')).content,'seed')
 await assert.rejects(operate(f.root,'write',{path:'note.txt',content:'x'},signal(),'read'),/read-only/)
 assert.equal((await operate(f.root,'write',{path:'note.txt',content:'changed'},signal(),'readwrite')).bytes,7)
 assert.equal(f.content(),'changed')
 f.deny();await assert.rejects(operate(f.root,'read',{path:'note.txt'},signal(),'read'),/revoked/)
})
test('size and cancelled writes fail before commit',async()=>{
 const f=fixture(),a=new AbortController();a.abort()
 await assert.rejects(operate(f.root,'write',{path:'note.txt',content:'bad'},a.signal,'readwrite'))
 await assert.rejects(operate(f.root,'write',{path:'note.txt',content:'x'.repeat(262145)},signal(),'readwrite'),/256/)
 assert.equal(f.content(),'seed')
})
