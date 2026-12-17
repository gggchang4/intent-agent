import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createShadow,shadowDelay} from './shadow.mjs';

const args=process.argv.slice(2);
export const shadow=args.includes('--shadow');
export const targets=args.filter(arg=>arg!=='--validation' && arg!=='--shadow' &&
  !(shadow&&arg.startsWith('--delay-ms=')));

function startShadow() {
  if(!targets.length)throw Error('--shadow 需要指定采集项目');
  const memory='validation/memory.json';
  const history=JSON.parse(readFileSync(new URL(memory,import.meta.url),'utf8'));
  const run=createShadow({history,delayMs:shadowDelay(args)});
  const root=fileURLToPath(new URL('shadow-runs/',import.meta.url));
  mkdirSync(root,{recursive:true});
  const path=join(mkdtempSync(join(root,'run-')),'results.json');
  console.log('影子采集',path);
  return {...run,async finish(){
    const results=await run.finish();
    writeFileSync(path,JSON.stringify({memory,...results},null,2)+'\n',{flag:'wx'});
    console.log('影子采集',results.summary);
  }};
}

// 影子模式不初始化归档目录。
const runner=shadow?startShadow():(await import('./measure.mjs')).startMeasurement();
export const {measure,done}=runner;
export const finish=async()=>runner.finish?.();
