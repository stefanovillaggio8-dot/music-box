#!/usr/bin/env python3
"""Read-only EBU R128 audit of actual published MP3s. No files are rewritten."""
import json
import hashlib
import tempfile
import urllib.request
import urllib.parse
import re
import subprocess
from pathlib import Path
from statistics import median

ROOT = Path(__file__).resolve().parents[1]
def measure(file):
    proc = subprocess.run(
        ["ffmpeg", "-nostdin", "-hide_banner", "-nostats", "-i", str(file),
         "-af", "loudnorm=I=-14:TP=-1:LRA=11:print_format=json", "-f", "null", "-"],
        capture_output=True, text=True, timeout=180, check=True)
    data = json.loads(proc.stderr[proc.stderr.rfind("{"):proc.stderr.rfind("}")+1])
    return {"lufs": float(data["input_i"]), "true_peak_dbtp": float(data["input_tp"]),
            "lra": float(data["input_lra"])}

def measure_published(file, index):
    # The playback app routes numbered MP3s to music-box-brani/main.
    # Require the analysis index's blob SHA to match the actual recording.
    key = "audio/" + file
    meta = index.get(key, {})
    if meta.get("status") != "ok" or not meta.get("sha"):
        raise ValueError("No verified source index entry: " + key)
    url = "https://raw.githubusercontent.com/stefanovillaggio8-dot/music-box-brani/main/" + urllib.parse.quote(file)
    request = urllib.request.Request(url, headers={"User-Agent": "MusicBox-Loudness-Audit/1.0"})
    with urllib.request.urlopen(request, timeout=90) as response:
        data = response.read(24000001)
    if not 8192 <= len(data) <= 24000000:
        raise ValueError("Invalid source length: " + key)
    sha = hashlib.sha1(b"blob " + str(len(data)).encode() + b"\x00" + data).hexdigest()
    if sha != meta["sha"]:
        raise ValueError("Source SHA differs from index: " + key)
    with tempfile.NamedTemporaryFile(suffix=".mp3") as tmp:
        tmp.write(data)
        tmp.flush()
        result = measure(tmp.name)
    return dict(result, sha=sha, source=key)

def main():
    source = (ROOT / "app.js").read_text(encoding="utf-8")
    index = json.loads((ROOT / "dj-deep-analysis.json").read_text(encoding="utf-8"))["entries"]
    moda, ref = {}, {}
    for line in source.splitlines():
        p = re.search(r'file:\s*"(songs/[^"]+\.mp3)"', line)
        title = re.search(r'title:\s*"([^"]+)"', line)
        artist = re.search(r'artist:\s*"([^"]+)"', line)
        if not (p and title and artist) or not re.fullmatch(r"songs/track-\d+\.mp3", p[1]):
            continue
        row = {"file": p[1], "title": title[1], "artist": artist[1]}
        if "modà" in artist[1].casefold():
            moda[p[1]] = row
        elif 'profile: "Ste"' in line:
            ref[p[1]] = row
    # Representative reference subset, not claimed to be a full-library average.
    refs = list(ref.values())
    step = max(1, len(refs)//16)
    rows = []
    for group, items in [("moda", list(moda.values())), ("reference", refs[::step][:16])]:
        for row in items:
            result = dict(row, group=group)
            try:
                measured = measure_published(row["file"], index)
                from math import isfinite
                if not all(isfinite(measured[k]) for k in ("lufs", "true_peak_dbtp", "lra")):
                    raise ValueError("Non-finite loudness measurement")
                result.update(measured)
            except (OSError, ValueError, subprocess.SubprocessError) as exc:
                result["error"] = (exc.stderr[-1000:] if isinstance(exc, subprocess.CalledProcessError) and exc.stderr else str(exc))
            rows.append(result)
    from math import isfinite
    reference = [r["lufs"] for r in rows if r["group"]=="reference" and isfinite(r.get("lufs", float("nan")))]
    target = median(reference) if reference else None
    for row in rows:
        if target is not None and row["group"]=="moda" and isfinite(row.get("lufs", float("nan"))) and isfinite(row.get("true_peak_dbtp", float("nan"))):
            # A proposed linear gain cannot exceed -1 dBTP; report residual gap.
            row["suggested_gain_db"] = round(max(0, min(target-row["lufs"], -1-row["true_peak_dbtp"])), 2)
    result = {"reference_median_lufs": target, "tracks": rows}
    print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))
    if target is None or not any(r["group"]=="moda" and "lufs" in r for r in rows):
        raise SystemExit("No Modà tracks could be measured")

if __name__ == "__main__":
    main()
