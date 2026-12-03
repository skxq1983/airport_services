"""Start one packaged service without Docker. Configuration is isolated to the child process."""
import argparse
import os
import shutil
import subprocess
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
PORTS={"ingest":8081,"engine":8082,"web":8080}

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("service", choices=PORTS)
    ap.add_argument("--env-file", type=Path, default=ROOT/".env")
    ap.add_argument("--java",default="java")
    ap.add_argument("--jar-dir",type=Path,default=ROOT/"dist")
    ap.add_argument("--port",type=int)
    ap.add_argument("--bind", default="127.0.0.1")
    args=ap.parse_args()
    settings={}
    if args.env_file.exists():
        for line in args.env_file.read_text(encoding="utf-8-sig").splitlines():
            if line.strip() and not line.lstrip().startswith("#"):
                key,value=line.split("=",1)
                settings[key]=value
    settings.update(os.environ)
    service=args.service
    settings["DB_USER"]=settings.get("DB_USER",service+"_svc")
    settings["DB_PASSWORD"]=settings.get("DB_PASSWORD") or settings[service.upper()+"_DB_PASSWORD"]
    settings.setdefault("JDBC_URL","jdbc:mysql://127.0.0.1:3306/airport?connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true&allowPublicKeyRetrieval=true&sslMode=PREFERRED")
    settings.setdefault("ENGINE_URL","http://127.0.0.1:8082")
    settings["SERVER_PORT"]=str(args.port or PORTS[service])
    settings["SERVER_ADDRESS"]=args.bind
    jar=args.jar_dir/(service+".jar")
    if not jar.exists():
        raise SystemExit(f"Packaged JAR missing: {jar}. See README for the source build.")
    java=shutil.which(args.java) or args.java
    return subprocess.call([java,"-jar",str(jar.resolve())],env=settings)
if __name__=="__main__":
    raise SystemExit(main())
