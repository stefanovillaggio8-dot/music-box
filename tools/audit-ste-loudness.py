#!/usr/bin/env python3
"""Measure the published Ste catalog in bounded shards; never change music."""
import argparse
import hashlib
import json
import math
import re
import subprocess
import tempfile
import urllib.parse
import urllib.request
from pathlib import Path
from statistics import median

ROOT=Path(__file__).resolve().parents[1]
OWNER="stefanovillaggio8-dot"
SOURCES={"audio":("music-box-brani","main"),"app":("music-box","main"),"mobile":("music-box","mobile-audio")}
APP_FILES={"tRuyFtXGNQA","kopi-luwak","un-uomo","dimmi-chi-sei","ultimo-banco","falene"}
def read(path):
    return json.loads((ROOT/path).read_text(encoding="utf-8"))
def request(url,limit):
    with urllib.request.urlopen(urllib.request.Request(url,headers={"User-Agent":"MusicBox-Ste-Loudness-Audit/1.0"}),timeout=90) as response:
        data=response.read(limit+1)
    if len(data)>limit:raise ValueError("Response exceeds size limit")
    return data
def manifest():
    state=read("stato.json")
    copied=set(state.get("miei",{}).get("Ste",[]))
    deleted=set(state.get("eliminati",[]))
    gym={t for p in read("playlist.json") if p.get("name","").casefold()=="gym" and p.get("nascostaDa","Ste")=="Ste" for t in p.get("tracks",[])}
    gym.update(x.split(".",1)[-1] for x in state.get("soloInPlaylist",[]) if x.startswith("Ste."))
    source=(ROOT/"app.js").read_text(encoding="utf-8")
    start=source.index("const BUILTIN = [")
    end=source.index("\n];",start)
    rows={}
    def add(row,origin):
        file=row.get("file","")
        if not re.fullmatch(r"songs/[A-Za-z0-9_-]+\.mp3",file):return
        id="b-"+Path(file).stem
        if row.get("profile","Ste")!="Ste" and id not in copied:return
        # The public tombstones can lag another device (e.g. track-162 is
        # still reported playing). Audit these recordings without restoring them.
        tombstoned=any("Ste."+x in deleted for x in (id,id.removeprefix("b-").replace("youtube-","yt-",1)))
        # Gym-only items are not a normalization target; never select bass copies.
        if id in gym:return
        rows[id]={"id":id,"file":file,"title":row.get("title",""),"artist":row.get("artist",""),"source":origin+"/"+file,"published_tombstone":tombstoned}
    pattern=r'\{\s*title:\s*("(?:[^"\\]|\\.)*"),\s*file:\s*("(?:[^"\\]|\\.)*"),\s*artist:\s*("(?:[^"\\]|\\.)*")([^{}]*?)\}'
    for m in re.finditer(pattern,source[start:end]):
        title,file,artist=(json.loads(m[k]) for k in (1,2,3))
        p=re.search(r'profile:\s*"([^"]+)"',m[4])
        origin="app" if Path(file).stem.removeprefix("youtube-") in APP_FILES else "audio"
        add({"title":title,"file":file,"artist":artist,"profile":p[1] if p else "Ste"},origin)
    for row in read("online-imports.json"):
        add(row,"app" if Path(row.get("file","")).stem.removeprefix("youtube-") in APP_FILES else "mobile")
    return sorted(rows.values(),key=lambda x:x["source"])
def tree(origin):
    repo,branch=SOURCES[origin]
    url=f"https://api.github.com/repos/{OWNER}/{repo}/git/trees/{branch}?recursive=1"
    result=json.loads(request(url,20_000_000))
    if result.get("truncated"):raise ValueError("Source tree is truncated")
    return {x["path"]:x["sha"] for x in result["tree"] if x.get("type")=="blob"}
def run(args):
    return subprocess.run(args,capture_output=True,text=True,check=True,timeout=180)
def analyze(row,sha,index,baseline):
    origin,file=row["source"].split("/",1)
    repo,branch=SOURCES[origin]
    data=request(f"https://raw.githubusercontent.com/{OWNER}/{repo}/{branch}/"+urllib.parse.quote(file),24_000_000)
    actual=hashlib.sha1(b"blob "+str(len(data)).encode()+b"\x00"+data).hexdigest()
    if actual!=sha:raise ValueError("Published MP3 changed during audit")
    with tempfile.NamedTemporaryFile(suffix=".mp3") as temp:
        temp.write(data);temp.flush()
        duration=float(run(["ffprobe","-v","error","-show_entries","format=duration","-of","default=nw=1:nk=1",temp.name]).stdout)
        if not math.isfinite(duration) or duration<=0:raise ValueError("Invalid duration")
        meta=index.get(row["source"],{})
        if meta.get("sha")==sha and abs(float(meta.get("duration",duration))-duration)>1.5:raise ValueError("Duration differs from matching indexed source")
        cached=baseline.get((row["source"],sha))
        if cached and all(math.isfinite(cached.get(k,float("nan"))) for k in ("lufs","true_peak_dbtp","lra")):
            values={k:cached[k] for k in ("lufs","true_peak_dbtp","lra")}
        else:
            p=run(["ffmpeg","-nostdin","-hide_banner","-nostats","-i",temp.name,"-af","loudnorm=I=-14:TP=-1:LRA=11:print_format=json","-f","null","-"])
            d=json.loads(p.stderr[p.stderr.rfind("{"):p.stderr.rfind("}")+1])
            values={"lufs":float(d["input_i"]),"true_peak_dbtp":float(d["input_tp"]),"lra":float(d["input_lra"])}
        if not all(math.isfinite(v) for v in values.values()):raise ValueError("Invalid loudness")
    return dict(row,sha=sha,duration=duration,reused=bool(cached),candidate=values["lufs"]<-15,**values)
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--shard",type=int,required=True)
    parser.add_argument("--count",type=int,required=True)
    parser.add_argument("--output",type=Path,required=True)
    a=parser.parse_args()
    if not 0<=a.shard<a.count:raise ValueError("Invalid shard")
    catalog=manifest()
    if not catalog:raise ValueError("Empty Ste catalog")
    selected=catalog[a.shard::a.count]
    index=read("dj-deep-analysis.json")["entries"]
    baseline={(r["source"],r["sha"]):r for r in read("audits/ste-loudness-initial.json")["tracks"] if r.get("sha")}
    trees={};results=[]
    for row in selected:
        origin,file=row["source"].split("/",1)
        try:
            if origin not in trees:trees[origin]=tree(origin)
            sha=trees[origin].get(file)
            if not sha:raise ValueError("File absent from published source tree")
            result=analyze(row,sha,index,baseline)
        except Exception as exc:
            result=dict(row,error=str(exc))
        results.append(result)
        print(json.dumps(result,ensure_ascii=False,allow_nan=False),flush=True)
    a.output.parent.mkdir(parents=True,exist_ok=True)
    report={"scope":"published Ste catalog, Gym excluded","catalog_count":len(catalog),"shard":a.shard,"shard_count":a.count,"tracks":results}
    a.output.write_text(json.dumps(report,ensure_ascii=False,indent=2,allow_nan=False),encoding="utf-8")
    if any("error" in r for r in results):raise SystemExit("Some recordings remain unverified")
if __name__=="__main__":main()
