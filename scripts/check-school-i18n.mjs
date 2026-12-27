import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createTranslator } from '../client/src/i18n/translate.js';
const { parse } = createRequire(new URL('../client/package.json',import.meta.url))('@babel/parser');
const dir = new URL('../client/src/',import.meta.url);
const labels = new Set();
function walk(node) {
  if(!node || typeof node !== 'object') return;
  if(node.type === 'JSXElement' && node.openingElement.attributes.some(a=>a.name?.name==='data-noi18n')) return;
  if(node.type === 'JSXText' || (node.type==='JSXAttribute' && ['placeholder','title','aria-label','alt','subtitle'].includes(node.name.name))) {
    const value=(node.type==='JSXText'?node.value:node.value?.value)?.trim().replace(/\s+/g,' ');
    if(value && /[a-zäöüß]/i.test(value)) labels.add(value);
  }
  for(const [k,v] of Object.entries(node)) if(!['loc','extra','comments'].includes(k)) walk(v);
}
for (const name of readdirSync(dir,{recursive:true}).filter(s=>s.endsWith('.jsx'))) {
  walk(parse(readFileSync(new URL(name,dir),'utf8'),{sourceType:'module',plugins:['jsx']}).program);
}
for(const lang of ['en','fr']){
  const data=JSON.parse(readFileSync(new URL('i18n/'+lang+'.json',dir),'utf8'));
  const t=createTranslator(data);
  const missing=[...labels].filter(k=>!(k in data.words) && t(k)===k);
  const broken=data.patterns.filter(([k,v])=>{
    const params=[...v.matchAll(/\{(\d+)\}/g)].map(m=>Number(m[1]));
    const count=k.split('{}').length-1;
    return params.some(n=>n<1||n>count)||new Set(params).size!==count;
  });
  console.log(JSON.stringify({lang,total:labels.size,keys:Object.keys(data.words).length,patterns:data.patterns.length,broken,missing}));
}
