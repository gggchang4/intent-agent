import {owner} from '../memory/plan.mjs';

// A driver may append frames while a prediction is outstanding.
export function captureFrames(frames){
  const copy=structuredClone(frames);
  for(const f of copy)f.context.user_ref=owner;
  return copy;
}

export async function observeTap(device,wait,verify){
  let after=await device.observe(wait);
  if(!verify(after))after=await device.observe(1050);
  return {after,verified:!!verify(after)};
}

// Close the HDC channel before draining asynchronous predictions, even on failure.
export async function withDevice(device,collect,finish){
  try{
    return await collect(device);
  }finally{
    try{device.close()}finally{if(finish)await finish()}
  }
}
