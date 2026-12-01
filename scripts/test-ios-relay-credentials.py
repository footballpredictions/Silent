"""Exercise the generated iOS WorkerGroup with an injected long sleep."""
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


source = Path(sys.argv[1])
fixture = Path(__file__).parent / "fixtures/turn/group_expiry_test.go"
with tempfile.TemporaryDirectory(prefix="silent-turn-group-") as directory:
    target = Path(directory)
    shutil.copyfile(source, target / "group.go")
    shutil.copyfile(fixture, target / fixture.name)
    subprocess.run(
        ["go", "test", "-count=1", "-v", *sys.argv[2:], "group.go", fixture.name],
        cwd=target, check=True, timeout=60,
    )
