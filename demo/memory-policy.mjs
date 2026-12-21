export function fixedApplicable({support, total, recent}) {
  return support >= 4 && support / total >= .65 && recent >= .65;
}

// Number of votes for the proposed outcome minus votes for the current first choice.
// Prior strength is in pseudo-observations, never an LLM confidence estimate.
export function advantage(e,{strength=0,recency=0}={}) {
  return (1-recency)*(e.support-e.rival)+recency*e.total*(e.recent-e.recentRival)
    -strength*e.priorMargin;
}
export function applicable(e,rule) {
  if(!e||!rule||rule.mode==='off')return false;
  if(rule.mode==='fixed')return fixedApplicable(e);
  return rule.mode==='relative' && e.support>=rule.min && advantage(e,rule)>0;
}

// When population scores are unavailable the original GUI ranking is retained,
// except when verified same-context choices consistently support its rival.
export function contradicts(e) {
  return e.rival>=2 && advantage(e)<=-2;
}
