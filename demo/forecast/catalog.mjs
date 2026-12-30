import {isApp} from '../observation/visits.mjs';

// App identifiers are data keys, never contact addresses or external URLs.
export const appIdentifier = id => isApp(id) && /^[\p{L}\p{N}_.:+@/-]+$/u.test(id) &&
  !/^[a-z]+:\/\//iu.test(id) && !/^[^@]+@[^@]+\.[^@]+$/u.test(id);

// Omission keeps the observation-based pool. An empty directory allows no apps.
export function validateCatalog(installedApps){
  if(installedApps===undefined)return undefined;
  if(!Array.isArray(installedApps))throw Error('installedApps 必须是应用 ID 数组');
  const catalog=new Set();
  for(const id of installedApps){
    if(typeof id!=='string'||!id.trim())throw Error('installedApps 中的应用 ID 必须是非空字符串');
    if(appIdentifier(id.trim()))catalog.add(id.trim());
  }
  return [...catalog];
}
