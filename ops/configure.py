"""Generate local credentials for an isolated deployment. Existing credentials are never replaced."""
import argparse
import os
import secrets
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
KEYS = ("MYSQL_ROOT_PASSWORD", "INGEST_DB_PASSWORD", "ENGINE_DB_PASSWORD", "WEB_DB_PASSWORD",
        "RABBIT_PASSWORD", "INTAKE_TOKEN", "ENGINE_TOKEN", "WEB_PASSWORD",
        "WEB_RELIEF_PASSWORD", "WEB_VIEWER_PASSWORD")

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--env-file", type=Path, default=ROOT / ".env")
    parser.add_argument("--demo", action="store_true", help="Load the fictional SIM rules on a new database")
    args = parser.parse_args()
    values = {name: secrets.token_hex(24) for name in KEYS}
    values.update(WEB_USER="dispatcher", RABBIT_USER="dispatch", DEMO_DATA=str(int(args.demo)))
    if args.env_file.exists():
        raise SystemExit(f"Configuration exists: {args.env_file}. Reuse it or choose --env-file.")
    with os.fdopen(os.open(args.env_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8", newline="\n") as f:
        f.writelines(f"{key}={value}\n" for key, value in values.items())
    print(f"Configuration saved to {args.env_file}. Store it with deployment secrets.")

if __name__ == "__main__":
    main()
