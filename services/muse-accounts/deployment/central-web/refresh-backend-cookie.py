"""Refresh the front door's server-side browser cookies from the active Muse Web processes.

Central mode refreshes the one cookie of muse-cloud.service. Person mode (a ``people`` map in the same settings)
refreshes one cookie per person from that person's muse-person@<account id>.service.
"""

import http.client
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

UNIT = "muse-cloud.service"
COOKIE_DIRECTORY = Path("/run/muse-central-web-auth")
PERSON_COOKIE_DIRECTORY = Path("/run/muse-person-web-auth")
ACCOUNT_ID = re.compile(r"[a-f0-9]{16}")
BOOTSTRAP_PATTERN = r"https?://[^\s<>\"']+[?&]token=[A-Za-z0-9_-]+"


def command(*argv):
    """Read systemd metadata without exposing its output on failure."""
    result = subprocess.run(argv, capture_output=True, check=True, text=True, timeout=5)
    return result.stdout


def active_invocation(unit):
    """Return the current systemd invocation identifier of ``unit``."""
    value = command("systemctl", "show", "-p", "InvocationID", "--value", unit).strip()
    if not re.fullmatch(r"[0-9a-f]{32}", value) or value == "0" * 32:
        raise ValueError("Missing active invocation")
    return value


def bootstrap_path(origin, invocation, unit):
    """Extract the current process's token exchange path for the configured backend."""
    rows = command(
        "journalctl", "-u", unit, f"_SYSTEMD_INVOCATION_ID={invocation}",
        "--grep=token=", "-o", "json", "--no-pager", "-n", "5",
        "--output-fields=MESSAGE",
    )
    for row in reversed(rows.splitlines()):
        message = json.loads(row).get("MESSAGE")
        if not isinstance(message, str):
            continue
        for match in reversed(re.findall(BOOTSTRAP_PATTERN, message)):
            candidate = urlsplit(match)
            if (candidate.scheme, candidate.netloc, candidate.path, candidate.fragment) != (
                origin.scheme, origin.netloc, "/", "",
            ):
                continue
            query = parse_qs(candidate.query)
            if list(query) == ["token"] and len(query["token"]) == 1:
                return "/?" + candidate.query
    raise ValueError("No matching browser launch address")


def exchange_cookie(origin, path):
    """Exchange the launch token with the native backend and discard the token."""
    connection = http.client.HTTPConnection(origin.hostname, origin.port, timeout=4)
    try:
        connection.request("GET", path)
        response = connection.getresponse()
        cookies = [
            value.split(";", 1)[0] for name, value in response.getheaders()
            if name.lower() == "set-cookie"
        ]
        if (
            response.status != 303 or response.getheader("Location") != "./"
            or len(cookies) != 1
            or not re.fullmatch(r"dsh-auth-[A-Za-z0-9_-]+=[A-Za-z0-9_.-]+", cookies[0])
        ):
            raise ValueError("Native browser cookie exchange rejected")
        return cookies[0]
    finally:
        connection.close()


def write_cookie(path, cookie):
    """Atomically publish one root-owned cookie readable only by the proxy group."""
    directory = path.parent
    metadata = directory.lstat()
    if not stat.S_ISDIR(metadata.st_mode) or metadata.st_uid != 0 or metadata.st_mode & 0o022:
        raise ValueError("Unsafe cookie directory")
    descriptor, filename = tempfile.mkstemp(dir=directory, prefix=".backend-cookie-")
    try:
        with os.fdopen(descriptor, "w", encoding="ascii") as output:
            os.fchown(output.fileno(), 0, metadata.st_gid)
            os.fchmod(output.fileno(), 0o640)
            output.write(cookie + "\n")
        os.replace(filename, path)
    finally:
        Path(filename).unlink(missing_ok=True)


def backend_origin(value, loopback_only=False):
    """Parse a private plain-HTTP backend origin."""
    origin = urlsplit(value)
    if (
        origin.scheme != "http" or not origin.hostname or not origin.port
        or origin.username is not None or origin.password is not None
        or origin.path not in ("", "/") or origin.query or origin.fragment
        or (loopback_only and origin.hostname != "127.0.0.1")
    ):
        raise ValueError("Invalid backend settings")
    return origin


def targets(config):
    """Return (unit, origin, cookie path) for every host the settings name; the unit and path follow fixed rules."""
    people = config.get("people")
    if people is None:
        target = Path(config["backendCookieFile"])
        if target.parent != COOKIE_DIRECTORY:
            raise ValueError("Invalid backend settings")
        return [(UNIT, backend_origin(config["backendOrigin"]), target)]
    if not isinstance(people, dict) or not people:
        raise ValueError("Invalid backend settings")
    rows = []
    for account_id, person in sorted(people.items()):
        if not ACCOUNT_ID.fullmatch(account_id) or not isinstance(person, dict):
            raise ValueError("Invalid backend settings")
        target = Path(person["backendCookieFile"])
        if target != PERSON_COOKIE_DIRECTORY / account_id:
            raise ValueError("Invalid backend settings")
        rows.append((f"muse-person@{account_id}.service", backend_origin(person["backendOrigin"], True), target))
    return rows


def refresh(unit, origin, target):
    """Exchange the current launch token of ``unit`` and publish its cookie."""
    invocation = active_invocation(unit)
    cookie = exchange_cookie(origin, bootstrap_path(origin, invocation, unit))
    if invocation != active_invocation(unit):
        raise ValueError("Native web restarted during authorization")
    write_cookie(target, cookie)


FAILURES = (KeyError, OSError, ValueError, http.client.HTTPException, subprocess.SubprocessError)


def main():
    """Read deployment settings and publish every native cookie; one host failing does not stop the others."""
    config_path = Path(os.environ["MUSE_CENTRAL_CONFIG"])
    metadata = config_path.stat()
    if metadata.st_uid != 0 or metadata.st_mode & 0o022:
        raise ValueError("Unsafe deployment settings")
    config = json.loads(config_path.read_text(encoding="utf-8"))
    failed = []
    for unit, origin, target in targets(config):
        try:
            refresh(unit, origin, target)
        except FAILURES:
            failed.append(unit)
    if failed:
        raise ValueError("Refresh failed for " + " ".join(failed))


if __name__ == "__main__":
    try:
        main()
    except FAILURES as error:
        # The unit names are not secret; tokens and cookies never reach an exception message.
        sys.exit("Central Web backend authorization refresh failed" + (
            ": " + str(error) if str(error).startswith("Refresh failed for ") else ""))
