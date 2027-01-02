"""Build pipeline/config/tanker_baseline.json: past weeks of US tanker positions, so the tanker watch
(pipeline/tankers.py) knows a usual week from its first run. Run by hand; the pipeline never does.

    python scripts/tanker_baseline.py CACHE_DIR 2026.11.19 2026.12.30

Source: adsb.lol's public daily archive (github.com/adsblol/globe_history_YYYY, ODbL 1.0). A day is
about 3.3 GB, but it holds 48 half-hour snapshot files (heatmap/NN.bin.ttf, readsb's format), and the
first 450 KB of each has every aircraft's position at that moment: about 20 MB a day. Aircraft types
come from wiedehopf/tar1090-db. Days already in CACHE_DIR are not fetched again.
"""
import csv, gzip, json, struct, subprocess, sys, zlib  # noqa: E401
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "pipeline"))
import tankers  # noqa: E402

MB = 450_000
DB = "https://raw.githubusercontent.com/wiedehopf/tar1090-db/csv/aircraft.csv.gz"


def types(cache):
    f = cache / "aircraft.csv.gz"
    if not f.exists():
        subprocess.run(["curl", "-sfL", "-o", str(f), DB], check=True)
    rows = csv.reader(gzip.open(f, "rt", encoding="utf-8", errors="replace"), delimiter=";")
    return {int(r[0], 16) for r in rows if len(r) > 2 and tankers.is_us_tanker({"hex": r[0], "t": r[2]})}


def sh(*a): return subprocess.run(["curl","-sf","--max-time","40","--retry","2",*a],capture_output=True).stdout
def parse(raw,T):
    d=zlib.decompressobj(47).decompress(raw); n=len(d)//16; rows={};stamp=None;started=0;tot=0
    for i in range(n):
        h,la,lo,al,gs=struct.unpack_from("<iiihh",d,i*16)
        if h==0x0e7f7c9d:
            started+=1
            t=(la&0xffffffff)*4294967.296+(lo&0xffffffff)/1000
            stamp=stamp or t; continue
        if not started or started>4 or la>=(1<<30): continue
        hx=h&0xffffff
        if h&(1<<24): continue
        tot+=1
        if hx in T: rows[hx]=[la/1e6,lo/1e6,al*25 if al!=-123 else 0,gs/10]
    return stamp,started,tot,rows
def parts(d,kind):
    tag=f"v{d}-planes-readsb-{kind}-0"; out=[]; off=0
    for x in("aa","ab","ac"):
        U=f"https://github.com/adsblol/globe_history_{d[:4]}/releases/download/{tag}/{tag}.tar.{x}"
        r=subprocess.run(["curl","-sL","--max-time","30","-r","0-0","-D","-","-o","/dev/null","-w","\nEFF %{http_code} %{url_effective}",U],capture_output=True,text=True).stdout
        eff=[l for l in r.splitlines() if l.startswith("EFF ")][-1].split(" ",2)
        if eff[1]!="206": break
        n=int([l for l in r.splitlines() if l.lower().startswith("content-range")][-1].rsplit("/",1)[1])
        out.append((off,n,eff[2])); off+=n
    return out,off
def rd(P,a,n):
    o=b""
    for off,sz,u in P:
        lo,hi=max(a,off),min(a+n,off+sz)
        if lo<hi: o+=sh("-r",f"{lo-off}-{hi-off-1}",u)
    return o
def hdr(h):
    return h[:100].rstrip(b"\0").decode(), int(h[124:136].rstrip(b"\0 ") or b"0",8)
def walk(P,o,end,stop):
    files=[]
    while len(files)<48 and o<end:
        h=rd(P,o,512)
        if len(h)<512 or h[257:262]!=b"ustar": break
        nm,sz=hdr(h)
        if nm.endswith(".bin.ttf"): files.append((nm[-10:-8],o+512,sz))
        elif stop and nm.startswith("./traces/"): break
        o+=512+(sz+511)//512*512
    return files
def dense(P,o,n=1<<20):
    """offset of a trace header near o, else None (inside the snapshots)"""
    b=rd(P,o,n)
    for i in range(0,len(b)-511,512):
        if b[i+257:i+262]==b"ustar" and b[i:i+9]==b"./traces/": return o+i
def day(d,T):
    cand=[]
    for kind in("prod","staging"):
        P,end=parts(d,kind)
        if not P: continue
        files=walk(P,0,1.6e9,True)
        if files: break
        cand.append((P,end))
    else:
        files=[]
        for P,end in cand:                      # aircraft files first: search for where they stop
            lo,hi=0,(end-(1<<21))//512*512
            if dense(P,hi): continue
            while hi-lo>(1<<20):
                m=(lo+hi)//2//512*512; x=dense(P,m)
                if x is None: hi=m
                else: lo=x
            at=dense(P,lo) or lo
            files=walk(P,at,end,False)
            if files: break
    if not files: return None
    files.sort()
    with ThreadPoolExecutor(6) as ex: raws=list(ex.map(lambda f:rd(P,f[1],min(MB,f[2])),files))
    snaps=[]
    for f,r in zip(files,raws):
        try: st,k,tot,rows=parse(r,T)
        except Exception as e: print(d,f[0],"bad",e); continue
        snaps.append({"slot":int(f[0]),"t":st,"slices":k,"all":tot,"ac":{f"{h:06x}":v for h,v in rows.items()}})
    return {"day":d,"snaps":snaps}

def main():
    cache, a, b = Path(sys.argv[1]), *(date(*map(int, x.split("."))) for x in sys.argv[2:4])
    cache.mkdir(parents=True, exist_ok=True)
    T = types(cache)
    days = [(a + timedelta(days=i)).strftime("%Y.%m.%d") for i in range((b - a).days + 1)]
    for d in days:
        p = cache / f"{d}.json"
        if not p.exists():
            r = day(d, T)
            if r and len(r["snaps"]) >= 40:
                p.write_text(json.dumps(r))
            else:
                print(d, "not available")
    st = {"seen": {}, "moves": [], "days": {}, "cover": {}, "low": {}, "pos": {}}
    for d in days:
        p = cache / f"{d}.json"
        if not p.exists():
            continue
        st["days"].setdefault(d.replace(".", "-"), {})
        for s in sorted(json.loads(p.read_text())["snaps"], key=lambda s: s["slot"]):
            if s["all"]:
                tankers.cover(st, s["t"])
            for h, v in s["ac"].items():
                tankers.note(st, h, v[0], v[1], s["t"], "", v[2])
                last = s["t"]
    tankers.trim(st, last)
    st["credit"] = "adsb.lol contributors, daily archive, ODbL 1.0 (https://opendatacommons.org/licenses/odbl/1-0/)"
    tankers.SEED.write_text(json.dumps(st, separators=(",", ":"), sort_keys=True) + "\n", encoding="utf-8")
    print(len(st["days"]), "days,", len(st["moves"]), "moves,", tankers.SEED.stat().st_size // 1024, "KB")


if __name__ == "__main__":
    main()
