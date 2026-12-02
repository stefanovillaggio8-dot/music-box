#!/usr/bin/env python3
"""Render and verify louder candidate copies, never overwrite published MP3s."""
import argparse
import array
import hashlib
import json
import math
import subprocess
import tempfile
import urllib.parse
import urllib.request
from pathlib import Path

TARGET = -12.0
CEILING = -1.5

def run(args):
    return subprocess.run(args, check=True, capture_output=True)

def loudness(path, target=TARGET, peak=CEILING):
    p=run(["ffmpeg","-nostdin","-hide_banner","-nostats","-i",str(path),
           "-af",f"loudnorm=I={target}:TP={peak}:LRA=11:print_format=json","-f","null","-"])
    s=p.stderr.decode(errors="replace")
    return json.loads(s[s.rfind("{"):s.rfind("}")+1])

def duration(path):
    return float(run(["ffprobe","-v","error","-show_entries","format=duration",
                      "-of","default=nw=1:nk=1",str(path)]).stdout)

def samples(path,at):
    b=run(["ffmpeg","-nostdin","-v","error","-ss",str(at),"-i",str(path),
           "-t","2","-ac","1","-ar","4000","-f","f32le","-"]).stdout
    a=array.array("f");a.frombytes(b);return a

def alignment(a,b):
    # Correlation of the same audible waveform, allowing at most 20ms
    # of codec/seek rounding. Silence is not evidence.
    best=(-1.0,0)
    for lag in range(-80,81,4):
        pairs=[(a[i],b[i+lag]) for i in range(80,min(len(a),len(b))-80,4)]
        xx=sum(x*x for x,y in pairs);yy=sum(y*y for x,y in pairs)
        if min(xx,yy)<1e-6:continue
        score=sum(x*y for x,y in pairs)/math.sqrt(xx*yy)
        if score>best[0]:best=(score,lag)
    return {"correlation":round(best[0],5),"lag_ms":best[1]/4}

def make(row,out):
    file=row["file"]
    if not file.startswith("songs/track-") or "/" in file.removeprefix("songs/"):
        raise ValueError("Unexpected source")
    url="https://raw.githubusercontent.com/stefanovillaggio8-dot/music-box-brani/main/"+urllib.parse.quote(file)
    with urllib.request.urlopen(urllib.request.Request(url,headers={"User-Agent":"MusicBox-Volume-Verification/1.0"}),timeout=90) as r:
        data=r.read(24000001)
    sha=hashlib.sha1(b"blob "+str(len(data)).encode()+b"\x00"+data).hexdigest()
    if sha!=row["sha"]:raise ValueError("Published source changed after measurement")
    with tempfile.TemporaryDirectory() as tmp:
        source=Path(tmp)/"source.mp3";source.write_bytes(data)
        before=loudness(source)
        original_i=float(before["input_i"]);original_tp=float(before["input_tp"])
        wanted=TARGET-original_i
        # Leave extra peak margin for lossy MP3 encoding.
        linear=min(wanted,CEILING-.7-original_tp)
        mode="linear"
        if linear>=wanted-.6:
            filt=f"volume={linear:.3f}dB"
        else:
            mode="two-pass loudness"
            filt=(f"loudnorm=I={TARGET}:TP={CEILING-.7}:LRA=11:"
                  f"measured_I={before['input_i']}:measured_TP={before['input_tp']}:"
                  f"measured_LRA={before['input_lra']}:measured_thresh={before['input_thresh']}:"
                  f"offset={before['target_offset']}:linear=false")
        target=out/Path(file).name
        # Preserve native sample rate/channels and source metadata.
        rate=run(["ffprobe","-v","error","-select_streams","a:0","-show_entries","stream=sample_rate",
                  "-of","default=nw=1:nk=1",str(source)]).stdout.decode().strip()
        run(["ffmpeg","-nostdin","-v","error","-y","-i",str(source),"-map","0:a:0","-map_metadata","0",
             "-af",filt,"-ar",rate,"-c:a","libmp3lame","-q:a","0","-write_xing","1",str(target)])
        after=loudness(target)
        new_i=float(after["input_i"]);new_tp=float(after["input_tp"])
        original_duration=duration(source);new_duration=duration(target)
        checks=[alignment(samples(source,original_duration*p),samples(target,original_duration*p)) for p in (.2,.5,.75)]
        verified=(math.isfinite(new_i) and new_i>=original_i+2 and abs(new_i-TARGET)<=2
                  and new_tp<=-1 and abs(new_duration-original_duration)<=.08
                  and all(c["correlation"]>=.90 and abs(c["lag_ms"])<=20 for c in checks))
        result=dict(file=file,title=row["title"],source_sha=sha,mode=mode,before_lufs=original_i,
                    after_lufs=new_i,after_true_peak_dbtp=new_tp,duration_difference=round(new_duration-original_duration,5),
                    alignment=checks,verified=verified)
        if not verified:target.unlink()
        return result

def main():
    p=argparse.ArgumentParser()
    p.add_argument("audit",type=Path);p.add_argument("output",type=Path)
    args=p.parse_args();args.output.mkdir(parents=True,exist_ok=True)
    rows=json.loads(args.audit.read_text(encoding="utf-8"))["tracks"]
    selected=[r for r in rows if r.get("sha") and r.get("lufs",0)<-15]
    results=[]
    for row in selected:
        try:results.append(make(row,args.output))
        except Exception as exc:
            (args.output/Path(row["file"]).name).unlink(missing_ok=True)
            results.append(dict(file=row["file"],title=row["title"],verified=False,error=str(exc)))
    report={"target_lufs":TARGET,"results":results}
    (args.output/"report.json").write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding="utf-8")
    print(json.dumps(report,ensure_ascii=False,indent=2))
    if not selected or not all(r["verified"] for r in results):raise SystemExit("Some volume candidates failed verification")

if __name__=="__main__":main()
