"""Count maintained runtime source, from an extracted delivery or an actual release ZIP."""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]

def component(name):
    path = PurePosixPath(name)
    if "target" in path.parts or "node_modules" in path.parts or not path.parts:
        return None
    service = path.parts[0]
    if service not in {"ingest","engine","web"}:
        return None
    if name.startswith(service + "/src/main/java/") and path.suffix == ".java":
        return service
    if name.startswith(service + "/db/") and path.suffix == ".sql" and not path.name.startswith("demo"):
        return service
    if name.startswith("web/src/main/resources/readiness/") and path.suffix == ".sql":
        return service
    if name.startswith("web/frontend/src/") and path.suffix in {".vue",".ts",".css",".js"}:
        return service
    if name == "web/frontend/index.html":
        return service
    return None

def measure(content):
    text = content.decode("utf-8-sig")
    inside = None
    lines = 0
    for physical in text.splitlines():
        line = physical.strip()
        if inside:
            if inside not in line:
                continue
            line = line.split(inside,1)[1].strip()
            inside = None
        while line.startswith(("/*","<!--")):
            end = "*/" if line.startswith("/*") else "-->"
            if end not in line:
                inside = end
                line = ""
                break
            line = line.split(end,1)[1].strip()
        if line and not line.startswith(("//","--")):
            lines += 1
    return lines

def audit(path):
    files = {}
    def record(name, data):
        key = component(name)
        if key:
            files[name] = {"service":key,"lines":measure(data),"sha256":hashlib.sha256(data).hexdigest()}
    if path.is_file():
        with ZipFile(path) as archive:
            for name in archive.namelist():
                if component(name):
                    record(name,archive.read(name))
    else:
        for service in ("web","ingest","engine"):
            for sub in ("src/main/java","db","src/main/resources/readiness","frontend/src"):
                for file in (path/service/sub).rglob("*"):
                    if file.is_file():
                        record(file.relative_to(path).as_posix(),file.read_bytes())
        entry=path/"web/frontend/index.html"
        if entry.is_file():
            record("web/frontend/index.html",entry.read_bytes())
    totals={s:sum(v["lines"] for v in files.values() if v["service"]==s) for s in ("ingest","engine","web")}
    return {"services":totals,"files":len(files),"total":sum(totals.values()),"detail":dict(sorted(files.items()))}

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("source",type=Path,nargs="?",default=ROOT)
    parser.add_argument("--output",type=Path)
    args=parser.parse_args()
    result=audit(args.source)
    if args.output:
        args.output.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding="utf-8")
    print(json.dumps({k:v for k,v in result.items() if k!="detail"},ensure_ascii=False))
