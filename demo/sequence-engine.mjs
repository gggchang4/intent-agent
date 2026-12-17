import {readFileSync} from 'node:fs';
import {population,userSequence,fixedApplicable} from './sequence.mjs';
import {applicable} from './memory-policy.mjs';
import rules from './sequence-policy.json' with {type:'json'};
import {fitRecognizer,jointStream} from './joint.mjs';

export const intentProfiles=Object.freeze(['fingertip','act2']);

// All sessions start from a pristine stream with a stable policy. Only replay can fork.
function sessionFrom(initial) {
  let stream = initial.fork();
  const user = {
    advance: event => stream.advance(event),
    reset() { stream = initial.fork(); }
  };
  return {user, fork: () => stream.fork()};
}

export function intentSession(model, config) {
  return sessionFrom(jointStream(model, config));
}

function defaultPolicy(profile) {
  // Keep loading lazy so training and explicit baselines work before fit writes the files.
  function read(name) {
    const all = JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
    if (!all || !Object.hasOwn(all, profile)) throw Error('Missing intent policy: ' + name + ' / ' + profile);
    return all[profile];
  }
  const policy = read('./joint-policy.json');
  const next = read('./next-policy.json');
  return {...policy, next};
}

export function intentEngine(profile, trainingUsers, config) {
  if (!intentProfiles.includes(profile)) throw Error('Unknown intent profile');
  const policy = config ?? defaultPolicy(profile);
  const initial = jointStream(fitRecognizer(trainingUsers), policy);
  return {openUser: () => sessionFrom(initial).user};
}

// Each source has its own event vocabulary and training prior. Call openUser once
// per user. The caller supplies only a completed context, then confirms the result.
export function selectSequence({base,personal,evidence},profile) {
  if(!Object.hasOwn(rules,profile))throw Error('Unknown sequence profile');
  const use=applicable(evidence,rules[profile]);
  return {base,always:personal,fixed:evidence&&fixedApplicable(evidence)?personal:base,
    adaptive:use?personal:base};
}
export function sequenceEngine(profile,training) {
  const prior=population(training);
  return {
    openUser(){
      const stream=userSequence(prior);
      return {
        predict(input,{personalization=true}={}){
          const proposal=stream.propose(input);
          const {adaptive,base}=selectSequence(proposal,profile);
          const predictions=personalization?adaptive:base;
          return {predictions,used:predictions[0]!==base[0],
            evidence:personalization?proposal.evidence:null};
        },
        observe:stream.observe
      };
    }
  };
}
