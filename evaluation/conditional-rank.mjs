// Conditional logit with a fixed prior log score per candidate.
const dot=(a,b)=>a.reduce((sum,v,j)=>sum+v*b[j],0);

function prepare(examples){
  if(!Array.isArray(examples))throw TypeError('Expected an array of examples');
  const rows=[];
  let d;
  for(const {candidates,chosen} of examples){
    if(!Array.isArray(candidates)||!Number.isInteger(chosen)||chosen<0||chosen>=candidates.length)
      throw RangeError('Invalid chosen index');
    let top=-Infinity;
    for(const {offset,x} of candidates){
      if(!Number.isFinite(offset)||!Array.isArray(x))throw TypeError('Invalid candidate');
      d??=x.length;
      if(x.length!==d)throw RangeError('Feature dimensions must match');
      for(const value of x)if(!Number.isFinite(value))throw TypeError('Non-finite feature');
      top=Math.max(top,offset);
    }
    if(candidates.length===1)continue;
    // Subtracting the chosen features folds the target term into log-sum-exp.
    // Subtracting the largest offset changes the loss only by a constant.
    const target=candidates[chosen].x;
    rows.push(candidates.map(({offset,x})=>({offset:offset-top,x:x.map((v,j)=>v-target[j])})));
  }
  return {rows,d:d??0};
}

function evaluate(rows,w,l2,derivatives=false){
  let loss=l2*dot(w,w)/2;
  const g=derivatives?w.map(v=>l2*v):null;
  const h=derivatives?w.map((_,i)=>w.map((_,j)=>i===j?l2:0)):null;
  for(const row of rows){
    const logits=row.map(c=>c.offset+dot(w,c.x));
    const peak=Math.max(...logits);
    const mass=logits.map(z=>Math.exp(z-peak));
    const total=mass.reduce((a,b)=>a+b,0);
    loss+=peak+Math.log(total);
    if(!derivatives)continue;
    // Each choice set contributes its expected feature difference and covariance.
    const mean=Array(w.length).fill(0);
    for(let i=0;i<row.length;i++){
      const p=mass[i]/total;
      for(let j=0;j<w.length;j++)mean[j]+=p*row[i].x[j];
    }
    for(let j=0;j<w.length;j++)g[j]+=mean[j];
    for(let i=0;i<row.length;i++){
      const p=mass[i]/total,x=row[i].x;
      for(let j=0;j<w.length;j++){
        const scale=p*(x[j]-mean[j]);
        for(let k=0;k<=j;k++)h[j][k]+=scale*(x[k]-mean[k]);
      }
    }
  }
  return {loss,g,h};
}

// In-place Cholesky solve. Positive L2 makes the Hessian positive definite.
function solve(h,b){
  for(let i=0;i<b.length;i++){
    for(let j=0;j<=i;j++){
      let v=h[i][j];
      for(let k=0;k<j;k++)v-=h[i][k]*h[j][k];
      h[i][j]=i===j?Math.sqrt(v):v/h[j][j];
    }
    for(let j=0;j<i;j++)b[i]-=h[i][j]*b[j];
    b[i]/=h[i][i];
  }
  for(let i=b.length-1;i>=0;i--){
    for(let j=i+1;j<b.length;j++)b[i]-=h[j][i]*b[j];
    b[i]/=h[i][i];
  }
  return b;
}

// Minimize summed conditional cross-entropy + l2 * ||w||² / 2.
export function fitResidual(examples,{l2=5}={}){
  if(!Number.isFinite(l2)||l2<=0)throw RangeError('Expected positive finite l2');
  const {rows,d}=prepare(examples);
  let w=Array(d).fill(0);
  for(let iter=0;iter<80;iter++){
    const {loss,g,h}=evaluate(rows,w,l2,true);
    if(g.every(v=>Math.abs(v)<1e-9))return w;
    const step=solve(h,g.slice()),slope=dot(g,step);
    if(!(slope>0&&Number.isFinite(slope)))throw Error('Ill-conditioned rank fit');
    if(slope<1e-14)return w;
    let alpha=1;
    while(alpha>1e-14){
      const next=w.map((v,j)=>v-alpha*step[j]);
      const trial=evaluate(rows,next,l2).loss;
      if(trial<=loss-1e-4*alpha*slope+1e-14*(1+Math.abs(loss))){
        w=next;
        break;
      }
      alpha/=2;
    }
    if(alpha<=1e-14)break;
  }
  throw Error('Conditional rank fit did not converge');
}
