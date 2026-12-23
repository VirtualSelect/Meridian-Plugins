"""Prepare a transport directory online and install into a fresh venv offline."""
import argparse
import hashlib
import json
import platform
import shutil
import subprocess
import sys
import venv
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def inventory(root):
    files = {}
    for item in sorted(root.rglob("*")):
        if item.is_symlink():
            raise ValueError("Symlink in offline kit")
        if item.is_file() and item != root / "kit.json":
            files[item.relative_to(root).as_posix()] = digest(item)
    return dict(system=platform.system(), arch=platform.machine(),
                python=list(sys.version_info[:2]), files=files)


def verify(root, expected):
    index = root / "kit.json"
    if digest(index) != expected or inventory(root) != json.loads(index.read_bytes()):
        raise ValueError("Check kit digest, files, OS, architecture and Python version")
    manifest = json.loads((root / "office/manifest.json").read_bytes())
    for name, checksum in manifest["files"].items():
        if name != Path(name).name or digest(root / "office" / name) != checksum:
            raise ValueError("Office bundle mismatch")


def prepare(root, font):
    source = ROOT / "dist/office"
    files = json.loads((source / "manifest.json").read_bytes())["files"]
    root.mkdir()
    office = root / "office"
    office.mkdir()
    for name in [*files, "manifest.json"]:
        if name != Path(name).name:
            raise ValueError("Bad asset name")
        shutil.copyfile(source / name, office / name)
    if font:
        if font.suffix.lower() not in (".ttf", ".otf", ".woff2") or font.stat().st_size > 32*1024**2:
            raise ValueError("Provide a licensed TTF, OTF or WOFF2 font up to 32 MiB")
        shutil.copyfile(font, root / ("font" + font.suffix.lower()))
    subprocess.run([sys.executable, "-I", "-m", "pip", "--isolated", "--disable-pip-version-check",
                    "download", "--only-binary=:all:", "-r", str(office / "requirements.txt"),
                    "-d", str(root / "wheels")], check=True)
    index = root / "kit.json"
    index.write_text(json.dumps(inventory(root), indent=2))
    checksum = digest(index)
    verify(root, checksum)
    print("SHA256", checksum)


def install(root, expected, dest):
    verify(root, expected)
    dest.mkdir()
    venv.create(dest, with_pip=True)
    python = dest / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")
    subprocess.run([str(python), "-I", "-m", "pip", "--isolated", "--disable-pip-version-check",
                    "install", "--no-index", "--no-deps", "--no-cache-dir",
                    *map(str, sorted((root / "wheels").glob("*.whl")))], check=True)
    subprocess.run([str(python), "-I", "-B", "advanced.py", "probe"], cwd=root / "office", check=True)
    print("MERIDIAN_OFFICE_PYTHON=" + str(python))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    modes = parser.add_subparsers(dest="action", required=True)
    for action in ("prepare", "verify", "install"):
        mode = modes.add_parser(action)
        mode.add_argument("kit", type=Path)
        if action == "prepare":
            mode.add_argument("--font", type=Path)
        else:
            mode.add_argument("sha256")
        if action == "install":
            mode.add_argument("dest", type=Path)
    args = parser.parse_args()
    if args.action == "prepare":
        prepare(args.kit.absolute(), args.font)
    elif args.action == "verify":
        verify(args.kit.absolute(), args.sha256)
        print("OK")
    else:
        install(args.kit.absolute(), args.sha256, args.dest.absolute())
