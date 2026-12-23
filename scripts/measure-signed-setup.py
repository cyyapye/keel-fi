"""One-shot diagnostic on a disposable hosted VM. No release evidence."""
from collections import Counter
from pathlib import Path
import json
import os
import platform
import re
import runpy
import subprocess
import sys
import time

def sizes():
    by_type=Counter()
    for f in Path('/var/lib/apt/lists').glob('*Packages*'):
        if f.is_symlink() or not f.is_file(): continue
        a=re.search(r'binary-(amd64|i386|all)_Packages',f.name)
        if not a: continue
        group='static' if '_dists_noble_' in f.name else 'rolling'
        by_type[group+'-'+a[1]]+=f.stat().st_size
    return dict(by_type)

def fields(lines):
    counts=Counter()
    events={}
    progress={}
    start=None
    stages=['keel-apt-update','keel-apt-install','keel-apt-dpkg','keel-apt-done']
    seen=[]
    previous=-1
    for line in lines.splitlines():
        item=json.loads(line)
        text=item['MESSAGE']
        if not isinstance(text,str): continue
        t=int(item['__MONOTONIC_TIMESTAMP'])
        if t<previous:raise ValueError('non-monotonic journal')
        previous=t
        if text=='keel-apt-update':start=t
        if start is None:continue
        sec=round((t-start)/1e6,3)
        if text in {'keel-apt-update','keel-apt-install','keel-apt-dpkg','keel-apt-done'}:
            seen.append((text,t))
            events[text[9:]]=sec
        m=re.match(r'(Get|Hit|Ign|Err):[0-9]+ ',text)
        if m:
            phase='install' if 'install' in events else 'update'
            a=re.search(r' (amd64|i386|all) Packages',text)
            counts[phase+'-'+m[1]+('-'+a[1] if a else '')]+=1
            progress.setdefault('first-'+phase,sec)
            progress['last-'+phase]=sec
        if text.startswith('Fetched '):
            label='archives' if 'install' in events else 'lists'
            progress['fetched-'+label]=sec
            m=re.match(r'Fetched ([0-9,.]+) (kB|MB|GB|B) ',text)
            if m: progress['bytes-'+label]=m[1]+m[2]
        for marker in ('Reading package lists','Reading state information','Building dependency tree','Preparing to unpack','Setting up ','Processing triggers for '):
            if text.startswith(marker):
                key=marker.split()[0]+('-install' if 'install' in events else '-update')
                progress.setdefault('first-'+key,sec)
                progress['last-'+key]=sec
    if [k for k,t in seen]!=stages or any(a[1]>=b[1] for a,b in zip(seen,seen[1:])):
        raise ValueError('missing or ambiguous package service timing')
    return {'counts':counts,'progress':progress,'events':events}

def main():
    assert len(sys.argv)==2 and sys.argv[1] in ('gz','packed','compact')
    assert os.environ['GITHUB_EVENT_NAME']=='workflow_dispatch' and os.environ['GITHUB_REF']=='refs/heads/codex/measure-linux-package-stages'
    assert os.environ['GITHUB_REPOSITORY']=='cyyapye/keel-fi'
    m=runpy.run_path('scripts/ci-disposable-linux.py')
    m['require_hosted_vm'](os.environ,platform.system(),platform.machine(),platform.freedesktop_os_release(),os.getuid())
    start=m['start_package_index']
    opts=list(m['UPDATE_OPTIONS'])
    opts[opts.index('-qq')]='-q'
    if sys.argv[1]=='compact':
        opts[opts.index('Acquire::CompressionTypes::Order::=gz')]='Acquire::CompressionTypes::Order::=xz'
    if sys.argv[1]!='gz':opts.extend(('-o','Acquire::GzipIndexes=true'))
    start.__globals__['UPDATE_OPTIONS']=tuple(opts)
    *_, mirrors, unit=m['package_plan'](False,browser=True,prepare=True,early_index=True)
    assert re.fullmatch('keel-index-[a-f0-9]{64}\\.service',unit)
    out={'trial':sys.argv[1],'before':sizes(),'mirror':'default' if not mirrors else 'split-index' if 'type:index' in mirrors else 'split-suites'}
    clock=time.monotonic()
    start(rootless=False,browser=True)
    m['advise_setup_files'](False,parallel=True)
    m['require_package_index'](unit)
    out['duration']=round(time.monotonic()-clock,3)
    out['after']=sizes()
    log=subprocess.check_output(['sudo','-n','journalctl','--quiet','--no-pager','--boot','--unit',unit,'--output=json','--output-fields=MESSAGE','--lines=1000'],timeout=5)
    out.update(fields(log))
    for package in m['CHROMIUM_PACKAGES']:
        status=subprocess.check_output(['dpkg-query','-W','-f=${db:Status-Status}',package],timeout=3)
        if status!=b'installed':raise ValueError('missing browser dependency')
    check=subprocess.run(['apt-get','install','-s','--no-install-recommends',*m['CHROMIUM_PACKAGES']],check=True,capture_output=True,timeout=12)
    if any(line.startswith((b'Inst ',b'Remv ')) for line in check.stdout.splitlines()):
        raise ValueError('browser dependencies not current')
    print(json.dumps({'packageProbe':out},sort_keys=True))
if __name__=='__main__':main()
