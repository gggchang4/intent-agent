import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
// The pre-migration workspace included changes beyond Git HEAD.
export const frozenManifest='3dd0180c756a3c4a99b09dc25de9da8ddbba78da82a238fedb45bf60fbda26be';

export async function frozenDemo(root,entry){
  const manifest=readFileSync(join(root,'freeze.json'));
  if(digest(manifest)!==frozenManifest)throw Error('Unexpected pre-migration freeze.json');
  const {sha}=JSON.parse(manifest);
  if(!/^[\w-]+\.mjs$/.test(entry)||!sha['demo/'+entry])throw Error('Unknown frozen module');
  // Validate dependencies and fitted policies too, before importing any code.
  for(const [name,expected] of Object.entries(sha)){
    if(!/^demo\/[^/]+\.(mjs|json)$/.test(name))continue;
    if(digest(readFileSync(join(root,name)))!==expected)throw Error('Frozen module changed: '+name);
  }
  return import(pathToFileURL(join(root,'demo',entry)).href);
}
