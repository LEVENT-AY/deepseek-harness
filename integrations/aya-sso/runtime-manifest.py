#!/usr/bin/env python3
"""Inventory actual installed binaries, packages and fonts at image build time."""
import importlib.metadata
import json
import pathlib
import re
import shutil
import subprocess
import sys

source = sys.argv[1]
if not re.fullmatch(r"[0-9a-f]{40}", source):
    raise ValueError("Expected immutable source revision")

def output(*argv):
    return subprocess.check_output(argv, text=True, timeout=15).strip()

def version(package):
    return output("dpkg-query", "-W", "-f=${Version}", package)

tools = {}
for name, package in {
    "curl": "curl", "wget": "wget", "git": "git",
    "python": "python3", "python3": "python3", "pip3": "python3-pip",
    "zip": "zip", "unzip": "unzip", "tar": "tar",
    "jq": "jq", "sqlite3": "sqlite3", "pdftotext": "poppler-utils",
    "fc-list": "fontconfig",
}.items():
    path = shutil.which(name)
    if not path:
        raise RuntimeError("Missing required tool: " + name)
    tools[name] = {"path": path, "version": version(package)}
for name in ("node", "npm"):
    tools[name] = {"path": shutil.which(name), "version": output(name, "--version")}
tools["python"]["version"] = tools["python3"]["version"] = sys.version.split()[0]
if shutil.which("ffmpeg"):
    tools["ffmpeg"] = {"path": shutil.which("ffmpeg"), "version": version("ffmpeg")}

libraries = {name: version(package) for name, package in {
    "python-docx": "python3-docx", "openpyxl": "python3-openpyxl",
    "reportlab": "python3-reportlab", "Pillow": "python3-pil",
    "arabic-reshaper": "python3-arabic-reshaper", "python-bidi": "python3-bidi",
    "pypdf": "python3-pypdf", "numpy": "python3-numpy",
    "pandas": "python3-pandas", "matplotlib": "python3-matplotlib",
    "venv": "python3-venv",
}.items()}
fonts = {}
for name in ("Amiri-Regular.ttf", "NotoNaskhArabic-Regular.ttf"):
    fonts[name] = str(next(iter(sorted(pathlib.Path("/usr/share/fonts").rglob(name)))))
print(json.dumps({
    "schemaVersion": 1, "sourceRevision": source,
    "variant": "media" if "ffmpeg" in tools else "core",
    "tools": tools, "pythonLibraries": libraries, "fonts": fonts,
    "executionNetwork": "disabled-by-trusted-worker-launcher",
    "packageInstall": "Project-local venv with --system-site-packages; offline inputs only",
}, sort_keys=True, separators=(",", ":")))
