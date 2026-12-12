// Browser-only filesystem adapter, adapted from dsh-local-file-share 1.1.1
// (MIT, upstream 5a2133412ef9122834e989b64daa578e464fedf6; LICENSE.upstream).
// A directory handle is the root capability. No server paths or arbitrary JS.
const BYTE_LIMIT=256*1024, ENTRY_LIMIT=1000
function segments(path, rootOK=false) {
  if(typeof path!=='string'||path.length>4096||/[\x00-\x1f\\:]/.test(path)||path.startsWith('/')) throw Error('Expected a relative browser-folder path')
  if(path===''&&rootOK)return []
  const parts=path.split('/')
  if(parts.length>64||parts.some(p=>!p||p==='.'||p==='..'))throw Error('Path outside the authorized folder')
  return parts
}
async function directory(root, parts, create, signal) {
  let current=root
  for(const part of parts){signal.throwIfAborted();current=await current.getDirectoryHandle(part,{create})}
  return current
}
async function operate(root,op,args,signal,access) {
  signal.throwIfAborted()
  if(!root||root.kind!=='directory'||!['read','readwrite'].includes(access))throw Error('No folder authorized')
  if(op==='write'&&access!=='readwrite')throw Error('Browser folder is read-only')
  if(await root.queryPermission({mode:op==='write'?'readwrite':'read'})!=='granted')throw Error('Browser folder permission revoked')
  signal.throwIfAborted()
  if(op==='list'){
    const parts=segments(args.path??'',true), entries=[]
    let truncated=false
    async function walk(dir,prefix,depth){
      for await(const h of dir.values()){
        signal.throwIfAborted()
        if(entries.length>=ENTRY_LIMIT||depth>=64){truncated=true;return}
        const path=prefix?prefix+'/'+h.name:h.name
        segments(path)
        if(h.kind==='directory'){
          entries.push({path,kind:'directory'})
          if(args.recursive===true)await walk(h,path,depth+1)
          if(truncated)return
        }else if(h.kind==='file')entries.push({path,kind:'file',size:(await h.getFile()).size})
      }
    }
    await walk(await directory(root,parts,false,signal),parts.join('/'),0)
    return {entries,truncated}
  }
  const parts=segments(args.path), name=parts.pop()
  if(op==='read'){
    const dir=await directory(root,parts,false,signal)
    const file=await(await dir.getFileHandle(name)).getFile()
    const limit=Math.min(BYTE_LIMIT,Number.isSafeInteger(args.maxBytes)&&args.maxBytes>0?args.maxBytes:BYTE_LIMIT)
    const content=await file.slice(0,limit).text()
    signal.throwIfAborted()
    return {content,size:file.size,truncated:file.size>limit}
  }
  if(op!=='write')throw Error('Unsupported file operation')
  if(typeof args.content!=='string'||new TextEncoder().encode(args.content).length>BYTE_LIMIT)throw Error('Text write exceeds 256 KiB')
  // Existing parent directory only: avoid leaving new directory trees on abort.
  const dir=await directory(root,parts,false,signal)
  signal.throwIfAborted()
  const file=await dir.getFileHandle(name,{create:true})
  const stream=await file.createWritable()
  let committed=false
  try{
    signal.throwIfAborted()
    await stream.write(args.content)
    signal.throwIfAborted()
    if(await root.queryPermission({mode:'readwrite'})!=='granted')throw Error('Browser folder permission revoked')
    signal.throwIfAborted()
    await stream.close()
    committed=true
    return {path:args.path,bytes:new TextEncoder().encode(args.content).length}
  }finally{if(!committed)await stream.abort().catch(()=>{})}
}
export { operate, segments }
