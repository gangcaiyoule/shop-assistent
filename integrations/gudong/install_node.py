"""Install the patched Node runtime required by upstream, without changing PATH."""
import base64
import hashlib
import io
import json
from pathlib import Path
import platform
import subprocess
import sys
import tarfile
import urllib.request

VERSION = "24.22.3"
WINDOWS_INTEGRITY = "aqVwIzdna4CA6EcE1gE9waFVuXn4zbRtKjI9BbXvw0vXxHV3Fbs4TKIP5dK3nwmifhfZMarisx+qNWgGYouaMA=="


def install(directory):
    windows = sys.platform == "win32"
    executable = Path(directory) / "node" / ("node.exe" if windows else "node")
    if executable.exists():
        result = subprocess.run([str(executable), "--version"], capture_output=True, text=True, timeout=10)
        if result.stdout.strip() == "v" + VERSION:
            return
    machine = platform.machine().lower()
    arch = "arm64" if machine in ("arm64", "aarch64") else "x64"
    system = "win" if windows else "darwin" if sys.platform == "darwin" else "linux"
    package = f"node-{system}-{arch}"
    with urllib.request.urlopen(f"https://registry.npmjs.org/{package}/{VERSION}", timeout=45) as response:
        distribution = json.load(response)["dist"]
    integrity = WINDOWS_INTEGRITY if windows and arch == "x64" else distribution["integrity"].removeprefix("sha512-")
    with urllib.request.urlopen(distribution["tarball"], timeout=120) as response:
        archive = response.read()
    if base64.b64encode(hashlib.sha512(archive).digest()).decode() != integrity:
        raise RuntimeError("Node runtime checksum mismatch")
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as files:
        suffix = "/node.exe" if windows else "/bin/node"
        member = next(entry for entry in files if entry.isfile() and entry.name.endswith(suffix))
        executable.parent.mkdir(parents=True, exist_ok=True)
        executable.write_bytes(files.extractfile(member).read())
        executable.chmod(0o755)


if __name__ == "__main__":
    install(sys.argv[1])
