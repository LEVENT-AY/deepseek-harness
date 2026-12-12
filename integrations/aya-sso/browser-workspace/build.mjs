import {readFileSync,writeFileSync} from 'node:fs'
const read=name=>readFileSync(new URL(name,import.meta.url),'utf8')
const fs=read('filesystem.mjs').replace(/^export \{ operate, segments \}\s*$/m,'')
const client=read('client-body.js')
writeFileSync(new URL('client.js',import.meta.url),'window.__ModuleLoader__.load({id:"aya-browser-workspace",factory:(require)=>{\n'+fs+'\n'+client+'\n}});\n')
