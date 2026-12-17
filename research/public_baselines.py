"""Public-data probes. Uses only the Python standard library, keeps inputs in memory."""
import csv
import io
import re
import json
import time
import tarfile
import hashlib
import urllib.request
from datetime import datetime
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

FINGER = 'https://raw.githubusercontent.com/tsinghua-fib-lab/FingerTip-20K/e73a4dac3bd13ea32b7836525ff074a69cb047ea/total.csv'
ACT = 'https://raw.githubusercontent.com/npuNancy/Act2Intention/a6cc115a3bc8b0a15a328a2a6d9f1be66b6a4e2f/data/trajectory/test/RR_test_ood/'
TASK = 'https://mobile-task-annotation.github.io/download_files/Logs_Info.csv'
LS = 'https://raw.githubusercontent.com/aliannejadi/LSApp/master/lsapp.tsv.gz'

def get(url):
    for n in range(3):
        try:
            with urllib.request.urlopen(url, timeout=32) as handle:
                b=handle.read(24_000_001)
                if len(b)>24_000_000: raise ValueError('unexpected public file size')
                return b
        except OSError:
            if n==2: raise
            time.sleep(2**n)

def csv_rows(b):
    return list(csv.DictReader(io.StringIO(b.decode('utf-8-sig'))))

def digest(data):
    return hashlib.sha256(data).hexdigest()

def score(paths, different=False, intervals=None):
    # A path contains successive (session, ground-truth discrete label) pairs in chronological order.
    # A new session stops the previous chain. Past frequencies survive.
    total=0
    seen=0
    hit=Counter()
    aggregate=Counter()
    by_gap=defaultdict(Counter)
    for pos,path in enumerate(paths):
        counts=Counter()
        transitions=defaultdict(Counter)
        prev=None
        local=Counter()
        m=0
        for idx,(session,label) in enumerate(path):
            if prev is not None and session==prev[0]:
                a=prev[1]
                if idx>=5:
                    # All predictors are fixed before the transition and the new target is revealed.
                    freq=[k for k,_ in counts.most_common() if not different or k!=a]
                    cond=[k for k,_ in transitions[a].most_common() if not different or k!=a]
                    ranked=cond+[k for k in freq if k not in cond]
                    for key,candidates in [('frequency',freq),('transition',ranked)]:
                        for top in (1,3):
                            local[key+'_'+str(top)]+=int(label in candidates[:top])
                    if not different: local['last_1']+=int(label==a)
                    if intervals is not None:
                        # The future gap stratifies the scores only. No predictor receives it.
                        gap=(intervals[pos][idx]-intervals[pos][idx-1]).total_seconds()
                        group=by_gap['up_to_30min' if gap<=1800 else 'over_30min']
                        group['n']+=1
                        group['last_1']+=int(label==a)
                        group['transition_1']+=int(label in ranked[:1])
                        group['frequency_1']+=int(label in freq[:1])
                    local['new_to_user']+=int(label not in counts)
                    local['no_transition_yet']+=int(not cond)
                    m+=1
                transitions[a][label]+=1
            counts[label]+=1
            prev=(session,label)
        if m:
            seen+=1
            total+=m
            hit.update(local)
            for k,v in local.items(): aggregate[k]+=v/m
    return {'evaluated_users':seen,'n':total,'hits':dict(hit),'gap_diagnostics':dict(by_gap),
        'micro_pct':{k:round(v/total*100,2) for k,v in hit.items()},
        'macro_pct':{k:round(v/seen*100,2) for k,v in aggregate.items()}}

def fingertip():
    b=get(FINGER)
    rows=csv_rows(b)
    groups=defaultdict(list)
    for r in rows:
        assert r['intentClass'].strip()
        groups[r['user_id']].append((datetime.strptime(r['time'],'%Y%m%d_%H%M%S'),r['intentClass']))
    assert all(len(set(t for t,v in seq))==len(seq) for seq in groups.values())
    paths=[[(0,y) for t,y in sorted(seq)] for seq in groups.values()]
    return {'file':FINGER,'sha256':digest(b),'records':len(rows),
            'users':len(groups),'app_values':len({r['app'] for r in rows}),
            'intent_classes':len({r['intentClass'] for r in rows}),**score(paths,
            intervals=[[t for t,y in sorted(seq)] for seq in groups.values()])}

def act2():
    page=get('https://github.com/npuNancy/Act2Intention/tree/main/data/trajectory/test/RR_test_ood').decode()
    files=sorted(set(re.findall(r'trajectory_[a-f0-9]+[.]csv[.]json',page)))
    assert len(files)==10
    with ThreadPoolExecutor(3) as pool:
        raw=list(pool.map(get,[ACT+name for name in files]))
    users=[json.loads(b) for b in raw]
    paths=[]
    ties=0
    intervals=[]
    for seq in users:
        p=[]
        stamps=[]
        session=0
        for r in seq:r['datetime']=datetime.fromisoformat(r['datetime'])
        d=Counter(r['datetime'] for r in seq)
        for r in sorted(seq,key=lambda a:a['datetime']):
            if d[r['datetime']]>1:
                ties+=1
                session+=1
                continue
            assert r['event'].strip()
            stamps.append(r['datetime'])
            p.append((session,r['event']))
        paths.append(p)
        intervals.append(stamps)
    return {'folder':ACT,'sha256_sequence':digest(b''.join(raw)),'files':len(users),
            'events':sum(map(len,users)),'steps':sum(len(r['steps']) for seq in users for r in seq),
            'event_labels':len({r['event'] for seq in users for r in seq}),'tied_records_excluded':ties,**score(paths,intervals=intervals)}

def boundaries():
    b=get(TASK)
    rows=csv_rows(b)
    groups=defaultdict(list)
    for r in rows:
        r['short']='/' in r['Time']
        r['time']=datetime.strptime(r['Time'],'%d/%m/%Y %H:%M' if r['short'] else '%Y-%m-%d %H:%M:%S')
        r['minute']=r['time'].replace(second=0)
        groups[r['User_id']].append(r)
    table=Counter()
    minute_table=Counter()
    ties=missing=0
    for seq in groups.values():
        seq.sort(key=lambda r:r['time'])
        coarse={r['minute'] for r in seq if r['short']}
        times=Counter(r['time'] for r in seq)
        minutes=Counter(r['minute'] for r in seq)
        def ambiguous(r):
            return times[r['time']]>1 or (r['minute'] in coarse and minutes[r['minute']]>1)
        for a,z in zip(seq,seq[1:]):
            if ambiguous(a) or ambiguous(z):
                ties+=1
                continue
            if not a['App_id'].strip() or not z['App_id'].strip():
                missing+=1
                continue
            assert a['Task_ID'] and z['Task_ID']
            key=('same_app' if a['App_id']==z['App_id'] else 'new_app')+('_same_task' if a['Task_ID']==z['Task_ID'] else '_new_task')
            table[key]+=1
            if minutes[a['minute']]==minutes[z['minute']]==1:minute_table[key]+=1
    assert sum(table.values())+ties+missing==len(rows)-len(groups)
    return {'file':TASK,'sha256':digest(b),'n':len(rows),'users':len(groups),
        'tasks':len({(r['User_id'],r['Task_ID']) for r in rows}),'ambiguous_pairs_excluded':ties,
        'missing_pair_excluded':missing,'pairs':sum(table.values()),'table':dict(table),
        'minute_only_table':dict(minute_table)}

def lsapp():
    b=get(LS)
    opened=defaultdict(list)
    raw=Counter()
    segment=Counter()
    broken=defaultdict(set)
    with tarfile.open(fileobj=io.BytesIO(b),mode='r:gz') as ar:
        member=ar.getmember('lsapp.tsv')
        assert member.isfile() and member.size<350_000_000
        stream=io.TextIOWrapper(ar.extractfile(member),encoding='utf8')
        reader=csv.reader(stream,delimiter='\t')
        assert next(reader)==['user_id','session_id','timestamp','app_name','event_type']
        for user,session,t,app,event in reader:
            raw[event]+=1
            if event=='Broken':
                segment[user]+=1
                broken[user].add(t)
            if event!='Opened':continue
            token=(session,segment[user])
            seq=opened[user]
            if seq and seq[-1]==(t,token,app):continue
            seq.append((t,token,app))
    paths=[]
    ambiguous=0
    for user,items in opened.items():
        by_time=defaultdict(set)
        for t,token,app in items:by_time[t].add((token,app))
        seq=[]
        barrier=0
        for t,values in sorted(by_time.items()):
            if len(values)!=1 or t in broken[user]:
                ambiguous+=1
                barrier+=1
                continue
            token,app=next(iter(values))
            pair=((token,barrier),app)
            if not seq or pair!=seq[-1]:seq.append(pair)
        paths.append(seq)
    return {'file':LS,'sha256':digest(b),'rows':sum(raw.values()),'event_types':dict(raw),
        'users':len(opened),'ambiguous_seconds':ambiguous,'retained':sum(map(len,paths)),**score(paths,True)}

if __name__=='__main__':
    jobs={'fingertip':fingertip,'act2_ood':act2,'task_boundaries':boundaries,'lsapp':lsapp}
    with ThreadPoolExecutor(4) as pool:
        futures={k:pool.submit(f) for k,f in jobs.items()}
        report={}
        for k,f in futures.items():
            report[k]=f.result()
            print(k,report[k].get('n'),report[k].get('micro_pct',report[k].get('table')),flush=True)
    Path(__file__).with_suffix('.json').write_text(json.dumps(report,indent=2,ensure_ascii=False)+'\n',encoding='utf-8')
