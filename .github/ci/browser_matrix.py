import fnmatch
import json
import os
from pathlib import Path
import re
import subprocess

from sharding import balance


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
PROOF_PATHS = (
    "apps/web/architecture.mjs", "apps/web/architecture.check.mjs",
    "apps/web/tsconfig*.json", "apps/web/package*.json", "apps/web/*config*",
    ".github/workflows/ci.yml", ".github/ci/*",
)


def changed_paths(base):
    if not re.fullmatch(r"[0-9a-f]{40}", base) or not base.strip("0"):
        return None
    result = subprocess.run(
        ["git", "diff", "--name-only", "--no-renames", "-z", base, "HEAD", "--"],
        cwd=ROOT, capture_output=True,
    )
    if result.returncode:
        return None
    return [os.fsdecode(path) for path in result.stdout.split(b"\0") if path]


def documentation(path):
    return path == "README.md" or (path.startswith("docs/") and path.endswith(".md"))


def unit_test(path):
    return path.startswith(("apps/web/editor/", "apps/web/shared/", "apps/web/visitor/")) and path.endswith(".test.ts")


def related_unit_files(changes, owners):
    if changes is None:
        return None
    files = set()
    for path in changes:
        if documentation(path) or path in owners:
            continue
        if not re.fullmatch(r"apps/web/(editor|shared|visitor)/[\w./-]+\.tsx?", path):
            return None
        files.add(path)
        if not unit_test(path):
            files.add(Path(path).with_suffix(".test.ts").as_posix())
    if any(not (ROOT / path).is_file() for path in files):
        return None
    return sorted(path.removeprefix("apps/web/") for path in files)


def browser_owners(catalog, scripts):
    owners = {}
    for name, check in catalog.items():
        drivers = re.findall(r"\btests/[\w./-]+\.mjs\b", scripts["test:" + name])
        for entry in (*drivers, *check.get("fixtures", [])):
            owners.setdefault("apps/web/" + entry, set()).add(name)
        if check.get("path"):
            route = check["path"].split("#")[0]
            owners.setdefault("apps/web/editor" + route, set()).add(name)
    return {path: checks for path, checks in owners.items() if (ROOT / path).is_file()}


def browser_checks(catalog, owners, changes):
    if changes is None:
        return set(catalog)
    selected = set()
    for path in changes:
        if documentation(path) or unit_test(path):
            continue
        if path.startswith("apps/server/tests/") and path.endswith(".cs"):
            continue
        if path not in owners:
            return set(catalog)
        selected.update(owners[path])
    return selected


def plan(event, changes):
    catalog = json.loads((HERE / "browser-checks.json").read_text())
    scripts = json.loads((ROOT / "apps/web/package.json").read_text())["scripts"]
    pr_changes = changes if event == "pull_request" else None
    owners = browser_owners(catalog, scripts)
    selected = browser_checks(catalog, owners, pr_changes)
    shards = balance({name: catalog[name]["seconds"] for name in selected}, 6)
    matrix = [
        {"name": str(i), "checks": "\n".join(
            (name + " " + catalog[name].get("path", "")).rstrip() for name in shard
        )}
        for i, shard in enumerate(shards, 1)
    ]
    proof = event == "workflow_dispatch" or changes is None or any(
        fnmatch.fnmatchcase(path, pattern) for path in changes for pattern in PROOF_PATHS
    )
    server = pr_changes is None or any(
        not documentation(path) and not unit_test(path) and path not in owners for path in pr_changes
    )
    return {"browser": matrix, "proof": proof, "server": server,
            "unit_files": related_unit_files(pr_changes, owners)}


if __name__ == "__main__":
    result = plan(os.environ["EVENT_NAME"], changed_paths(os.environ.get("BASE_SHA", "")))
    print(json.dumps(result, indent=2))
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        for name, value in result.items():
            print(f"{name}={json.dumps(value, separators=(',', ':'))}", file=output)
