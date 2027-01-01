#!/usr/bin/env python3
"""Build, check and publish a version of the Android app as a GitHub release.

python3 android/publish.py "What is new"            build, check and publish
python3 android/publish.py --check "What is new"    the same without publishing

Installed apps look at the latest release of the repository: its assets must be
VinylSync.apk and version.json. Raise versionCode and versionName first.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

ANDROID = Path(__file__).resolve().parent
PACKAGE = "io.github.miausalvaje.vinylsync"
# Installed apps only accept updates signed with this key (public fingerprint).
SIGNER = "9220db6161413e148d2db46fde930c48f8b23ee7e0d273ef8908b6be9284ea12"


def run(*command: str) -> str:
    """Run a command and return its output, or stop with its error."""
    result = subprocess.run(command, cwd=ANDROID, capture_output=True, text=True)
    if result.returncode:
        sys.exit(f"ERROR: {' '.join(command[:3])}\n{(result.stderr or result.stdout)[-2000:]}")
    return result.stdout


def main() -> None:
    """Build and publish."""
    args = sys.argv[1:]
    only_check = args[:1] == ["--check"]
    if len(args) != 1 + only_check or not args[-1].strip():
        sys.exit(__doc__)
    notes = args[-1].strip()[:1000]
    if "JAVA_HOME" in os.environ:
        os.environ["PATH"] = f"{os.environ['JAVA_HOME']}/bin{os.pathsep}{os.environ['PATH']}"

    run("git", "fetch", "-q", "origin", "main")
    head = run("git", "rev-parse", "HEAD").strip()
    if not only_check:
        if run("git", "status", "--porcelain"):
            sys.exit("ERROR: there are uncommitted changes")
        if head != run("git", "rev-parse", "origin/main").strip():
            sys.exit("ERROR: only the current main branch is published")

    # Clean: a previous build may carry a prefilled server address.
    run("./gradlew", "--console=plain", "clean", "testDebugUnitTest", "lintRelease")
    run("./gradlew", "--console=plain", "assembleRelease")
    apk = ANDROID / "build/outputs/apk/release/VinylSync-release.apk"
    if not apk.is_file():
        sys.exit("ERROR: the APK is not signed: set VINYLSYNC_SIGNING (see README.md)")

    tools = max((Path(os.environ["ANDROID_HOME"]) / "build-tools").iterdir())
    badge = run(str(tools / "aapt2"), "dump", "badging", str(apk))
    found = re.search(r"package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'", badge)
    if not found or found[1] != PACKAGE or "application-debuggable" in badge:
        sys.exit("ERROR: unexpected package or debug build")
    code, name = int(found[2]), found[3]
    certificates = run(str(tools / "apksigner"), "verify", "--print-certs", str(apk))
    if set(re.findall(r"certificate SHA-256 digest: (\w+)", certificates)) != {SIGNER}:
        sys.exit("ERROR: signed with another key; installed apps would refuse it")

    releases = json.loads(run("gh", "release", "list", "--json", "tagName,isLatest"))
    tag = f"android-v{name}"
    if any(item["tagName"] == tag for item in releases):
        sys.exit(f"ERROR: {tag} is already published")
    latest = next((item["tagName"] for item in releases if item["isLatest"]), None)
    if latest:
        command = ("gh", "release", "download", latest, "-p", "version.json", "-O", "-")
        if json.loads(run(*command))["versionCode"] >= code:
            sys.exit(f"ERROR: versionCode {code} is not later than the one in {latest}")

    output = ANDROID / "build/publish"
    shutil.rmtree(output, ignore_errors=True)
    output.mkdir(parents=True)
    shutil.copyfile(apk, output / "VinylSync.apk")
    about = {
        "package": PACKAGE,
        "versionCode": code,
        "versionName": name,
        "size": apk.stat().st_size,
        "sha256": hashlib.sha256(apk.read_bytes()).hexdigest(),
        "notes": notes,
    }
    text = json.dumps(about, ensure_ascii=False, indent=2) + "\n"
    (output / "version.json").write_text(text, encoding="utf-8")
    print(text, end="")
    if only_check:
        print(f"Checked, not published: {output}")
        return
    files = [str(output / "VinylSync.apk"), str(output / "version.json")]
    title = f"VinylSync for Android {name}"
    options = ("--target", head, "--title", title, "--notes", notes, "--latest")
    print(run("gh", "release", "create", tag, *files, *options))


if __name__ == "__main__":
    main()
