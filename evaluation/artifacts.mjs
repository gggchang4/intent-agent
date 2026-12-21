import {readFileSync,writeFileSync} from 'node:fs';
import {hash} from './benchmark.mjs';

// Hash the bytes actually parsed for this run, including the trailing newline.
export function recognitionPolicies(){
  const bytes=readFileSync(new URL('../demo/joint-policy.json',import.meta.url));
  return {policies:JSON.parse(bytes.toString('utf8')),policyHash:hash(bytes)};
}

export function publishFile(file,value,check=process.argv.includes('--check')){
  const path=new URL(file,import.meta.url);
  const body=Buffer.from(typeof value==='string'?value:JSON.stringify(value,null,2)+'\n');
  if(check){
    if(!readFileSync(path).equals(body))throw Error(file+' changed');
  }else writeFileSync(path,body);
  return body;
}

export function publishDevelopment(stage,development,check){
  const policies=Object.fromEntries(development.map(d=>[d.id,d.selected]));
  for(const [file,data] of [[`archive/${stage}/${stage}-dev.json`,development],['../demo/'+stage+'-policy.json',policies]]){
    console.log(file,hash(publishFile(file,data,check)));
  }
}

export function publishReport(stage,report,html,check){
  publishFile(`archive/${stage}/${stage}-results.json`,report,check);
  publishFile(stage+'.html',html,check);
}
