// Verify the entire original workspace and the inputs to both replays.
// Only an aggregate digest leaves the local directory of personal recordings.
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const root=fileURLToPath(new URL('../',import.meta.url));
const [logs,archive,flag]=process.argv.slice(2);
assert.ok(logs&&archive&&['--write','--check'].includes(flag));
const sha=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
const freeze=join(archive,'freeze.json'),expected='4b9fa96b77e446c4fdf82b3ef61a2eacc40670b53d69e8069a295eb106428ef1';
assert.equal(sha(freeze),expected);
const original=JSON.parse(readFileSync(freeze));
for(const [name,hash] of Object.entries(original.sha)){
  assert.equal(sha(join(archive,name)),hash,name);
  assert.equal(sha(join(root,name)),hash,name);
}
for(const [name,hash] of Object.entries(original.cache))
  assert.equal(sha(join(root,'evaluation/cache',name)),hash,name);

const dir=join(root,'evaluation'),output='capability-manifest.json';
const names=readdirSync(dir).filter(n=>/^capability[.-]/.test(n)&&n!==output);
for(const d of ['act2','finger'])for(const f of ['manifest.json','midpoints.jsonl','predictions.jsonl'])
  names.push('cache/capability/'+d+'/'+f);
names.push('cache/capability/entry-default.jsonl');
const files=Object.fromEntries(names.sort().map(n=>[n,sha(join(dir,n))]));
const inputs=readdirSync(logs,{recursive:true,withFileTypes:true}).filter(d=>d.isFile()&&/\.jsonl?$/.test(d.name))
  .map(d=>relative(logs,join(d.parentPath,d.name)).replaceAll('\\','/')).sort();
assert.equal(inputs.length,37214);
const checksum=createHash('sha256');
for(const entry of inputs)checksum.update(JSON.stringify([entry,sha(join(logs,entry))])+'\n');
const summary={frozen_at:original.at,head:original.head,freeze_sha256:expected,engine:original.engineVersion,
  model:original.model,prompt:original.prompt,unchanged_files:Object.keys(original.sha).length,
  unchanged_caches:Object.keys(original.cache).length,personal_files:inputs.length,
  personal_sha256:checksum.digest('hex')};
const manifest={...summary,files};
const path=join(dir,output);
if(flag==='--write'){
  assert.ok(!existsSync(path),'Never overwrite a recorded run.');
  writeFileSync(path,JSON.stringify(manifest,null,2)+'\n');
}else assert.deepEqual(manifest,JSON.parse(readFileSync(path)));
console.log(summary);
