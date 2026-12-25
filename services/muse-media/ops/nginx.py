"""Activate or withdraw only the dedicated Muse media reverse-proxy include."""

import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile


HOST = "muse.aigc-pipeline.cn"
MEDIA_PATH = Path("/etc/nginx/muse-media.locations.conf")

# Preserve source offsets. Braces in quoted values, comments and variable references
# do not delimit blocks. Nginx remains responsible for validating the full config.
TOKEN = re.compile(
    r'''#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|'''
    r'''(?:\\.|[$]\{\w+\}|[^\s{};'"\\$]|[$])+|\S'''
)


def site_directives(text):
    """Yield each directive's direct server, words and source span in a site file."""
    blocks = []
    words = []
    for match in TOKEN.finditer(text):
        token = match[0]
        if token.startswith("#"):
            continue
        if token == "}":
            if words or not blocks:
                raise ValueError("unexpected closing brace in Nginx site")
            blocks.pop()
        elif token in ("{", ";"):
            if not words:
                raise ValueError("missing Nginx directive")
            yield blocks[-1] if blocks else None, words, start, match.end()
            if token == "{":
                blocks.append(start if not blocks and words == ["server"] else None)
            words = []
        else:
            if not words:
                start = match.start()
            if token[0] in ("'", '"'):
                if len(token) == 1:
                    raise ValueError("unterminated quote in Nginx site")
                token = token[1:-1]
            words.append(token)
    if blocks or words:
        raise ValueError("incomplete Nginx site")


def render_site(text, activate):
    """Change only the media include in the unique Muse HTTPS server."""
    names = {}
    listeners = {}
    includes = []
    for server, words, start, end in site_directives(text):
        if words[0] == "include" and len(words) == 2 and Path(words[1]).name == MEDIA_PATH.name:
            if words[1] != str(MEDIA_PATH):
                raise ValueError(f"the media include must use the exact path {MEDIA_PATH}")
            includes.append((server, start, end))
        if server is None:
            continue
        if words[0] == "server_name":
            names.setdefault(server, []).append((words[1:], end))
        elif words[0] == "listen":
            tls = len(words) > 1 and words[1].split(":")[-1] == "443" and "ssl" in words[2:]
            listeners.setdefault(server, []).append(tls)

    targets = [(server, hosts, end) for server, entries in names.items() for hosts, end in entries
               if HOST in hosts and any(listeners.get(server, []))]
    if len(targets) != 1:
        raise ValueError(f"expected one HTTPS server for {HOST}")
    server, hosts, end = targets[0]
    if len(names[server]) != 1 or hosts != [HOST] or not all(listeners[server]):
        raise ValueError(f"expected a dedicated HTTPS server for {HOST}")
    if len(includes) > 1 or (includes and includes[0][0] != server):
        raise ValueError("duplicate or misplaced media include in Nginx site")
    if activate == bool(includes):
        return text
    if activate:
        directive = f"include {MEDIA_PATH};"
        # Keep any trailing comment attached to server_name.
        tail = re.match(r"[ \t]*(?:#[^\r\n]*)?(\r?\n)", text[end:])
        if not tail:
            return text[:end] + " " + directive + text[end:]
        end += tail.end()
        return text[:end] + "    " + directive + tail[1] + text[end:]
    _, start, end = includes[0]
    line = text.rfind("\n", 0, start) + 1
    tail = re.match(r"[ \t]*\r?\n", text[end:])
    if not text[line:start].strip() and tail:
        start, end = line, end + tail.end()
    elif text[:start].endswith("; "):
        start -= 1
    return text[:start] + text[end:]


def replace(path, value):
    """Replace a root-owned Nginx file without exposing partial configuration."""
    descriptor, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="") as handle:
            handle.write(value)
            handle.flush()
            os.fsync(handle.fileno())
            os.fchmod(handle.fileno(), 0o644)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def digest(text):
    """Return the SHA-256 of one UTF-8 configuration file."""
    return hashlib.sha256(text.encode()).hexdigest()


def apply(site, include, receipt, activate, expected_site_sha256):
    """Test a narrowly changed site and reload Nginx only after validation."""
    if include != MEDIA_PATH:
        raise ValueError(f"the media include must use the exact path {MEDIA_PATH}")
    paths = site, include, receipt
    if any(path.is_symlink() or (path.exists() and not path.is_file()) for path in paths):
        raise ValueError("use regular Nginx configuration and receipt paths")
    if len({path.resolve() for path in paths}) != 3 or (receipt.exists() and receipt.stat().st_nlink != 1):
        raise ValueError("use separate Nginx configuration and receipt paths")
    before = site.read_bytes().decode()
    if digest(before) != expected_site_sha256:
        raise ValueError("Nginx site changed since review; inspect the current file")
    after = render_site(before, activate)
    owned = (Path(__file__).parent / "media.locations.conf").read_bytes().decode()
    if include.exists() and include.read_bytes() != owned.encode():
        raise ValueError("media include contains another configuration")
    if activate and not include.exists():
        replace(include, owned)
    if after != before:
        replace(site, after)
    checked = subprocess.run(["nginx", "-t"], capture_output=True, text=True)
    if site.is_symlink() or site.read_bytes() != after.encode():
        raise RuntimeError("Nginx site changed during validation; no reload performed")
    if checked.returncode != 0:
        if after != before:
            replace(site, before)
        raise RuntimeError("Nginx candidate validation failed; previous site restored without reload")
    if activate and (include.is_symlink() or include.read_bytes() != owned.encode()):
        raise RuntimeError("media include changed during validation; no reload performed")
    subprocess.run(["systemctl", "reload", "nginx"], check=True)
    receipt.parent.mkdir(parents=True, exist_ok=True)
    receipt.write_text(json.dumps({"verifiedAt": datetime.now(timezone.utc).isoformat(),
        "active": activate, "site": str(site), "include": str(include),
        "siteBeforeSha256": digest(before), "siteAfterSha256": digest(after),
        "includeSha256": digest(owned), "nginxTest": True, "nginxReload": True}, indent=2) + "\n")
    print(json.dumps({"mediaRouteActive": activate, "nginxTest": True, "nginxReload": True}))


def parse_args(argv=None):
    """Read deployment arguments without making any filesystem changes."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("activate", "withdraw"))
    parser.add_argument("--site", type=Path, default=Path(f"/etc/nginx/sites-available/{HOST}.conf"))
    parser.add_argument("--include", type=Path, default=MEDIA_PATH, choices=[MEDIA_PATH])
    parser.add_argument("--receipt", type=Path, default=Path("/opt/muse/media-gateway/receipts/nginx.json"))
    parser.add_argument("--expected-site-sha256", required=True)
    return parser.parse_args(argv)


if __name__ == "__main__":
    args = parse_args()
    apply(args.site, args.include, args.receipt, args.action == "activate", args.expected_site_sha256)
