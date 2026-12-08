#!/usr/bin/env python3
"""Build site/data/inventory.json from a run-ai checkout.

The inventory has two halves:

* links extracted from the control-plane chart and code: every service URL,
  database, NATS and Keycloak setting in the services' ConfigMaps, every
  Traefik route, and every in-cluster service URL defaulted in a service's
  Go code;
* inventory/curated.json: the components, and the links that live in Go code
  rather than in chart templates, each with the evidence that proves it.

It also lists the cluster's custom resources: the CRDs that the
runai-crd-upgrader hook Job applies before every install and upgrade, each
marked with whether the cluster chart's crds subchart carries it too.

Every evidence entry is checked against the checkout: the file must exist and
contain the quoted text. A link to a component that isn't curated, a missing
file or a missing quote fails the build.

    python tools/build_inventory.py --runai ../run-ai-main          # write
    python tools/build_inventory.py --runai ../run-ai-main --check  # verify only
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CURATED = ROOT / "inventory" / "curated.json"
OUTPUT = ROOT / "site" / "data" / "inventory.json"
REPO_URL = "https://github.com/dsx-ai-factory/run-ai"

CHART = Path("control-plane/control-plane-chart")
# The runai-crd-upgrader hook Job applies the CRDs baked into its image from here.
CRD_UPGRADER = Path("runai-cluster/cluster/runai-crd-upgrader/crds")
# The chart's own copies, rendered only with development.includeCRDsInReleaseManifest.
CHART_CRDS = [
    Path("runai-cluster/cluster/runai-chart/crds"),
    Path("runai-cluster/cluster/runai-chart/charts/crds/crds"),
]

# Chart folder or values name -> component id, where they differ.
FOLDER_IDS = {
    "workloads-service": "workloads",
    "metrics-stores-migrator": "metric-stores-migrator",
    "keycloakx": "keycloak",
}
NAME_IDS = {
    "datavolumes": "datavolumes-service",
    "keycloakx": "keycloak",
    "postgres-init": "postgresql",
    "identity-manager-reconciler": "idp-reconciler",
}
# Template folders that hold no service configuration of their own.
SKIP_FOLDERS = {"common", "helm-hooks", "nats", "postgresql", "pubsub", "thanos", "unleash-edge"}

URL_RE = re.compile(r'^\s*([A-Z][A-Z0-9_]*):.*?printf\s+"https?://%s-%s:%s"\s+\S*fullnameOverride\s+\S*?Values\.(\w+)\.name')
SMTP_RE = re.compile(r"^\s*(SMTP_HOST):.*?Values\.(\w+)\.name")
SIMPLE_KEYS = {
    "DB_HOST": ("postgresql", "db"),
    "PUBSUB_URL": ("nats", "nats"),
    "CACHE_URL": ("nats", "nats"),
    "KEYCLOAK_HOST": ("keycloak", "http"),
    "KEYCLOAK_URL": ("keycloak", "http"),
}
CROSSING_SIDES = {"control-plane", "cluster"}


class BuildError(Exception):
    pass


def read(path: Path) -> list[str]:
    return path.read_text(encoding="utf-8", errors="replace").splitlines()


def values_names(runai: Path) -> dict[str, str]:
    """Map each top-level values key to the component id its `name:` gives."""
    names: dict[str, str] = {}
    current = None
    for line in read(runai / CHART / "values.yaml"):
        top = re.match(r"^([A-Za-z]\w*):\s*$", line)
        if top:
            current = top.group(1)
            continue
        name = re.match(r'^  name:\s*"?([\w-]+)"?', line)
        if name and current:
            names[current] = NAME_IDS.get(name.group(1), name.group(1))
            current = None
    return names


def evidence(runai: Path, rel: Path, lineno: int) -> dict:
    text = read(runai / rel)[lineno - 1].strip()
    return {"file": rel.as_posix(), "line": lineno, "contains": text}


def add_link(links: dict, src: str, dst: str, kind: str, label: str, ev: dict) -> None:
    if src == dst:
        return
    key = (src, dst, kind)
    link = links.setdefault(key, {"from": src, "to": dst, "type": kind, "labels": [], "evidence": []})
    if label not in link["labels"]:
        link["labels"].append(label)
    link["evidence"].append(ev)


def extract_config_links(runai: Path, names: dict[str, str]) -> dict:
    """Service-to-service links from the URLs in each ConfigMap."""
    links: dict = {}
    templates = runai / CHART / "templates"
    sources: list[tuple[str, Path]] = []
    for folder in sorted(p for p in templates.iterdir() if p.is_dir()):
        if folder.name in SKIP_FOLDERS:
            continue
        for f in sorted(folder.glob("*.yaml")):
            if folder.name == "traefik":
                if f.name == "gateway-hub-configmap.yaml":
                    sources.append(("gateway-hub", f))
                continue
            sources.append((FOLDER_IDS.get(folder.name, folder.name), f))
    for hook in sorted(p for p in (templates / "helm-hooks").iterdir() if p.is_dir()):
        for f in sorted(hook.glob("*.yaml")):
            sources.append((FOLDER_IDS.get(hook.name, hook.name), f))

    for src, f in sources:
        rel = f.relative_to(runai)
        for i, line in enumerate(read(f), start=1):
            if line.lstrip().startswith("#"):
                continue
            m = URL_RE.match(line) or SMTP_RE.match(line)
            if m:
                key, values_key = m.groups()
                dst = names.get(values_key)
                if not dst:
                    raise BuildError(f"{rel}:{i}: no values entry named {values_key}")
                add_link(links, src, dst, "smtp" if key == "SMTP_HOST" else "http", key, evidence(runai, rel, i))
                continue
            k = re.match(r"^\s*([A-Z][A-Z0-9_]*):", line)
            if k and k.group(1) in SIMPLE_KEYS:
                dst, kind = SIMPLE_KEYS[k.group(1)]
                add_link(links, src, dst, kind, k.group(1), evidence(runai, rel, i))
    return links


CODE_URL_RE = re.compile(r'"https?://runai-backend-([a-z0-9-]+?)(?::\d+)?[/"]')
CODE_SKIP_DIRS = {".git", "node_modules", "vendor", "generated", "third_party", "mocks", "testdata", "tests", "test"}


def extract_code_defaults(runai: Path, ids: set[str], links: dict) -> None:
    """Service-to-service links from URLs defaulted in each service's Go code.

    Many services carry the in-cluster URL of the services they call as a
    config default, so the chart never has to set it.
    """
    base = runai / "control-plane"
    for service in sorted(p for p in base.iterdir() if p.is_dir()):
        src = service.name
        if src not in ids:
            continue  # libraries, tools and the CLI
        for f in sorted(service.rglob("*.go")):
            parts = set(f.relative_to(service).parts[:-1])
            if f.name.endswith("_test.go") or parts & CODE_SKIP_DIRS:
                continue
            rel = f.relative_to(runai)
            for i, line in enumerate(read(f), start=1):
                if line.lstrip().startswith("//"):
                    continue
                for host in CODE_URL_RE.findall(line):
                    dst = NAME_IDS.get(host, host)
                    if dst not in ids:
                        raise BuildError(f"{rel}:{i}: runai-backend-{host} is not in inventory/curated.json")
                    add_link(links, src, dst, "http", "default URL in code", evidence(runai, rel, i))


def extract_traefik_routes(runai: Path, names: dict[str, str], links: dict) -> None:
    """Traefik -> service links from the routers in Traefik's ConfigMap."""
    rel = CHART / "templates" / "traefik" / "configmap.yaml"
    lines = read(runai / rel)
    targets: dict[str, str | None] = {}
    current = None
    for line in lines:
        svc = re.match(r"^\s{8}([a-z0-9-]+):\s*$", line)
        if svc:
            current = svc.group(1)
            continue
        if current and "url:" in line:
            m = re.search(r"Values\.(\w+)\.name", line)
            if m:
                targets[current] = names.get(m.group(1))
            elif "thanos.fullnameOverride" in line and "-receive" in line:
                targets[current] = "thanos-receive"
            elif "keycloak" in line:
                targets[current] = "keycloak"
            elif "clusterApiBackendService" in line:
                targets[current] = "cluster-api"
            else:
                targets[current] = None  # e.g. the retired researcher-service
            current = None
    for i, line in enumerate(lines, start=1):
        m = re.match(r"^\s+service:\s*([a-z0-9-]+)\s*$", line)
        if not m or not targets.get(m.group(1)):
            continue
        path = None
        for back in range(i - 2, max(i - 12, 0), -1):
            p = re.search(r"PathPrefix\(`([^`]+)`\)", lines[back])
            if p:
                path = p.group(1)
                break
        label = f"routes {path}" if path else "routes requests"
        add_link(links, "traefik", targets[m.group(1)], "route", label, evidence(runai, rel, i))


def extract_crds(runai: Path) -> list[dict]:
    crds = []
    for f in sorted((runai / CRD_UPGRADER).glob("*.yaml")):
        text = f.read_text(encoding="utf-8", errors="replace")
        if "kind: CustomResourceDefinition" not in text:
            continue
        group = re.search(r"^\s+group:\s*(\S+)", text, re.M)
        kind = re.search(r"^\s+names:\s*\n(?:\s+\S.*\n)*?\s+kind:\s*(\S+)", text, re.M)
        scope = re.search(r"^\s+scope:\s*(\S+)", text, re.M)
        crds.append({
            "kind": kind.group(1) if kind else f.stem,
            "group": group.group(1) if group else "",
            "scope": scope.group(1) if scope else "",
            "file": f.relative_to(runai).as_posix(),
            "inChart": any((runai / folder / f.name).is_file() for folder in CHART_CRDS),
        })
    if not crds:
        raise BuildError(f"no CRDs found in {CRD_UPGRADER}")
    return sorted(crds, key=lambda c: (c["group"], c["kind"]))


def check_evidence(runai: Path, items: list[dict], where: str) -> list[dict]:
    checked = []
    for ev in items:
        if "url" in ev:
            checked.append({"url": ev["url"]})
            continue
        path = runai / ev["file"]
        if not path.is_file():
            raise BuildError(f"{where}: {ev['file']} not found in the checkout")
        out = {"file": ev["file"]}
        quote = ev.get("contains")
        if quote:
            for i, line in enumerate(read(path), start=1):
                if quote in line:
                    out.update(line=i, contains=quote)
                    break
            else:
                raise BuildError(f"{where}: {ev['file']} does not contain {quote!r}")
        checked.append(out)
    return checked


def build(runai: Path) -> dict:
    curated = json.loads(CURATED.read_text(encoding="utf-8"))
    groups = {g["id"]: g for g in curated["groups"]}
    components = curated["components"]
    ids = {}
    for c in components:
        if c["id"] in ids:
            raise BuildError(f"component {c['id']} is listed twice")
        if c["group"] not in groups:
            raise BuildError(f"component {c['id']}: unknown group {c['group']}")
        c["side"] = groups[c["group"]]["side"]
        ids[c["id"]] = c
        src = c.get("source", "")
        if src and not src.startswith("http") and not (runai / src).exists():
            raise BuildError(f"component {c['id']}: source {src} not found in the checkout")

    names = values_names(runai)
    extracted = extract_config_links(runai, names)
    extract_traefik_routes(runai, names, extracted)
    extract_code_defaults(runai, set(ids), extracted)

    links = []
    for link in curated["links"]:
        where = f"link {link['from']} -> {link['to']}"
        for end in (link["from"], link["to"]):
            if end not in ids:
                raise BuildError(f"{where}: unknown component {end}")
        links.append({
            "from": link["from"], "to": link["to"], "type": link["type"], "label": link["label"],
            "origin": "curated", "evidence": check_evidence(runai, link["evidence"], where),
        })
    for key in sorted(extracted):
        link = extracted[key]
        for end in (link["from"], link["to"]):
            if end not in ids:
                raise BuildError(f"extracted link {link['from']} -> {link['to']}: {end} is not in inventory/curated.json")
        links.append({
            "from": link["from"], "to": link["to"], "type": link["type"], "label": ", ".join(link["labels"]),
            "origin": "extracted", "evidence": link["evidence"],
        })
    for link in links:
        sides = {ids[link["from"]]["side"], ids[link["to"]]["side"]}
        link["crossing"] = sides == CROSSING_SIDES

    crds = extract_crds(runai)
    return {
        "meta": {
            "source": REPO_URL,
            "generated": dt.date.today().isoformat(),
            "counts": {
                "components": len(components),
                "links": len(links),
                "extracted": sum(l["origin"] == "extracted" for l in links),
                "crds": len(crds),
            },
        },
        "groups": curated["groups"],
        "components": components,
        "links": links,
        "crds": crds,
    }


def comparable(data: dict) -> dict:
    data = json.loads(json.dumps(data))
    data["meta"].pop("generated", None)
    return data


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--runai", required=True, type=Path, help="path to a run-ai checkout")
    parser.add_argument("--check", action="store_true", help="verify only; fail if the output would change")
    parser.add_argument("--out", type=Path, default=OUTPUT)
    args = parser.parse_args()

    if not (args.runai / CHART).is_dir():
        print(f"error: {args.runai} doesn't look like a run-ai checkout", file=sys.stderr)
        return 2
    try:
        data = build(args.runai)
    except BuildError as err:
        print(f"error: {err}", file=sys.stderr)
        return 1

    counts = data["meta"]["counts"]
    summary = f"{counts['components']} components, {counts['links']} links ({counts['extracted']} extracted), {counts['crds']} CRDs"
    if args.check:
        if not args.out.exists() or comparable(json.loads(args.out.read_text(encoding="utf-8"))) != comparable(data):
            print(f"error: {args.out} is out of date; run without --check to rebuild it ({summary})", file=sys.stderr)
            return 1
        print(f"ok: every piece of evidence checks out ({summary})")
        return 0
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(data, indent=1, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    out = args.out.resolve()
    shown = out.relative_to(ROOT) if out.is_relative_to(ROOT) else out
    print(f"wrote {shown.as_posix()}: {summary}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
