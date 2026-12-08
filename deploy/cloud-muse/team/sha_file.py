#!/usr/bin/env python3
"""One line per file that says which file it is: the whole sha256, the modification time and the size (feedback 1a56df70).

Bots that reconcile files by hand kept quoting different digests for the same file: one taken before the change, one cut to the
first 16 characters, one typed from memory. This prints the three facts together, so a reconciliation pastes the output as it is
and nobody has to assemble or shorten a digest.

  python3 sha_file.py <file> [<file> ...]
  python3 sha_file.py --json <file> [<file> ...]

Each line is `<64 hex characters>  <YYYY-MM-DD HH:MM:SS +0800>  <bytes> 字节  <path as given>`. A path that is not a file prints
`（不是文件或读不了）  <path>` and the exit code is 1; otherwise 0. It only reads the files.
"""
import datetime
import hashlib
import json
import os
import sys

CST = datetime.timezone(datetime.timedelta(hours=8))


def describe(path):
    """{"path", "sha256", "mtime", "bytes"} of one file, or None when it is not a readable file."""
    try:
        stat = os.stat(path)
        if not os.path.isfile(path):
            return None
        digest = hashlib.sha256()
        with open(path, "rb") as handle:
            for chunk in iter(lambda: handle.read(1 << 20), b""):
                digest.update(chunk)
    except OSError:
        return None
    stamp = datetime.datetime.fromtimestamp(stat.st_mtime, CST).strftime("%Y-%m-%d %H:%M:%S +0800")
    return {"path": path, "sha256": digest.hexdigest(), "mtime": stamp, "bytes": stat.st_size}


def main(argv):
    args = argv[1:]
    as_json = "--json" in args
    paths = [a for a in args if a != "--json"]
    if not paths:
        print(__doc__)
        return 2
    rows = [(p, describe(p)) for p in paths]
    if as_json:
        print(json.dumps([row if row else {"path": p, "error": "not a readable file"} for p, row in rows], ensure_ascii=False, indent=1))
    else:
        for p, row in rows:
            if row:
                print(f"{row['sha256']}  {row['mtime']}  {row['bytes']} 字节  {row['path']}")
            else:
                print(f"（不是文件或读不了）  {p}")
    return 0 if all(row for _p, row in rows) else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
