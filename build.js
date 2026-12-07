import {mkdirSync,cpSync,writeFileSync,readFileSync,readdirSync} from 'node:fs';
import {join,relative,extname} from 'node:path';
const assets={};
function include(dir){
 for(const f of readdirSync(dir,{withFileTypes:true})){
  const path=join(dir,f.name);
  if(f.isDirectory()){include(path);continue}
  const mime={'.png':'image/png','.xml':'application/xml','.txt':'text/plain; charset=utf-8','.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.webp':'image/webp','.jpg':'image/jpeg','.svg':'image/svg+xml','.woff2':'font/woff2'}[extname(path)];
  assets['/'+relative('public',path)]=[mime,readFileSync(path).toString('base64')];
 }
}
include('public');
mkdirSync('dist/server',{recursive:true});cpSync('.openai','dist/.openai',{recursive:true});
writeFileSync('dist/server/index.js','const assets='+JSON.stringify(assets)+';\n'+readFileSync('worker.js','utf8'));
