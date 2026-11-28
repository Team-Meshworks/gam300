import argparse
from collections import Counter, defaultdict
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import xml.etree.ElementTree as ET

from sharding import balance


HERE = Path(__file__).resolve().parent
ASSEMBLY = "tests/bin/Release/net10.0/Spatia.Server.Tests.dll"
INVALID_XML_CHARACTER = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")


def trx_display_name(name):
    return INVALID_XML_CHARACTER.sub(lambda match: f"\\u{ord(match[0]):04x}", name)


def timing_group(class_name, display_name, browser):
    case = f"{class_name}.{trx_display_name(display_name)}"
    return case if case in browser else class_name


def run(shard, count):
    if not 1 <= shard <= count:
        raise ValueError("Shard number must be between 1 and the shard count")
    tests = json.loads(subprocess.check_output(
        ["dotnet", ASSEMBLY, "--list-tests", "json", "--no-banner", "--no-ansi"],
        encoding="utf-8-sig",
    ))["tests"]
    recorded = json.loads((HERE / "server-class-seconds.json").read_text())
    browser = json.loads((HERE / "server-browser-seconds.json").read_text())
    groups = defaultdict(list)
    for test in tests:
        name = timing_group(test["type"]["typeName"], test["displayName"], browser)
        groups[name].append(test)
    ids = [test["uid"] for test in tests]
    if len(groups) < count or len(set(ids)) != len(ids):
        raise ValueError("Expected at least one test group per shard and unique discovered test UIDs")

    weights = {name: recorded.get(name, browser.get(name, len(cases))) for name, cases in groups.items()}
    shards = balance(weights, count, serial_seconds=browser)
    cases = [test for name in shards[shard - 1] for test in groups[name]]
    directory = Path("test-results/ci") / str(shard)
    directory.mkdir(parents=True, exist_ok=True)
    selector = directory / "selected.rsp"
    selector.write_text("--filter-uid\n" + "\n".join(json.dumps(test["uid"], ensure_ascii=False)
                                                    for test in cases) + "\n", encoding="utf-8")
    print(f"Shard {shard}: {len(cases)} of {len(tests)} cases in {len(shards[shard - 1])} groups", flush=True)
    subprocess.run([
        "dotnet", ASSEMBLY, "@" + str(selector.resolve()), "--no-banner", "--no-ansi",
        "--results-directory", str(directory.resolve()), "--report-trx", "--report-trx-filename", "server.trx",
        "--minimum-expected-tests", str(len(cases)), "--show-slowest-tests", "8",
    ], check=True)
    report = ET.parse(directory / "server.trx")
    classes = {node.attrib["id"]: node.find("{*}TestMethod").attrib["className"]
               for node in report.findall("./{*}TestDefinitions/{*}UnitTest")}
    observed = Counter()
    seconds = Counter()
    for node in report.findall("./{*}Results/{*}UnitTestResult"):
        if node.attrib["outcome"] != "Passed":
            raise ValueError(f"{node.attrib['testName']}: {node.attrib['outcome']}")
        class_name = classes[node.attrib["testId"]]
        observed[class_name, node.attrib["testName"]] += 1
        hours, minutes, fraction = node.attrib["duration"].split(":")
        name = timing_group(class_name.rsplit(".", 1)[-1], node.attrib["testName"], browser)
        seconds[name] += int(hours) * 3600 + int(minutes) * 60 + float(fraction)
    expected = Counter((test["type"]["namespace"] + "." + test["type"]["typeName"], trx_display_name(test["displayName"]))
                       for test in cases)
    if observed != expected:
        raise ValueError(f"TRX inventory mismatch: missing {expected - observed}, extra {observed - expected}")
    (directory / "class-seconds.json").write_text(
        json.dumps({name: round(value, 2) for name, value in seconds.items()}, sort_keys=True, indent=2) + "\n"
    )
    partition = [sorted(test["uid"] for name in names for test in groups[name]) for names in shards]
    digest = hashlib.sha256(json.dumps(partition, ensure_ascii=False).encode()).hexdigest()
    if output := os.environ.get("GITHUB_OUTPUT"):
        with open(output, "a", encoding="utf-8") as stream:
            print(f"inventory_{shard}={digest}", file=stream)
    print(f"Verified {len(cases)} cases; partition SHA-256 {digest}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Run and verify a partition of the C# test suite.")
    parser.add_argument("shard", type=int)
    parser.add_argument("count", type=int, nargs="?", default=2, help="total shards in this run")
    args = parser.parse_args()
    run(args.shard, args.count)
