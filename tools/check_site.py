#!/usr/bin/env python3
"""Check the pages in site/ before they are published.

  * every local link, stylesheet and script points at a file that exists;
  * every #fragment points at an id on the page it names;
  * every page except the overview links to every other page;
  * the counts written into components.html match data/inventory.json.

Uses only the standard library. Exits 1 and lists the problems if any check fails.

    python tools/check_site.py [--site site]
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parent.parent
REF_ATTRS = {"a": "href", "link": "href", "script": "src", "img": "src", "source": "src"}


class Page(HTMLParser):
    """Collects the ids, the local references and the data-count texts of one page."""

    def __init__(self) -> None:
        super().__init__()
        self.ids: set[str] = set()
        self.refs: list[tuple[int, str]] = []
        self.counts: dict[str, str] = {}
        self._count_key: str | None = None
        self._count_depth = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        a = dict(attrs)
        if a.get("id"):
            self.ids.add(a["id"])
        ref = a.get(REF_ATTRS.get(tag, ""))
        if tag == "link" and a.get("rel") in ("preconnect", "dns-prefetch"):
            ref = None
        if ref:
            self.refs.append((self.getpos()[0], ref))
        if self._count_key:
            self._count_depth += 1
        elif a.get("data-count"):
            self._count_key, self._count_depth = a["data-count"], 1
            self.counts[self._count_key] = ""

    def handle_endtag(self, tag: str) -> None:
        if self._count_key:
            self._count_depth -= 1
            if self._count_depth == 0:
                self._count_key = None

    def handle_data(self, data: str) -> None:
        if self._count_key:
            self.counts[self._count_key] += data


def parse(path: Path) -> Page:
    page = Page()
    page.feed(path.read_text(encoding="utf-8"))
    return page


def resolve(site: Path, page: Path, ref: str) -> tuple[Path | None, str]:
    """The file a local reference points at (None if it is external) and its fragment."""
    parts = urlsplit(ref)
    if parts.scheme or parts.netloc or ref.startswith(("mailto:", "data:")):
        return None, ""
    target = page if not parts.path else (page.parent / unquote(parts.path))
    if not parts.path or parts.path.endswith("/"):
        target = target / "index.html" if parts.path else page
    return target.resolve(), unquote(parts.fragment)


def check(site: Path) -> list[str]:
    problems: list[str] = []
    pages = {p.resolve(): parse(p) for p in sorted(site.glob("*.html"))}
    if not pages:
        return [f"no pages found in {site}"]

    for path, page in pages.items():
        name = path.relative_to(site.resolve()).as_posix()
        linked: set[Path] = set()
        for line, ref in page.refs:
            target, fragment = resolve(site, path, ref)
            if target is None:
                continue
            if not target.is_file():
                problems.append(f"{name}:{line}: {ref} -> no such file")
                continue
            linked.add(target)
            if fragment and target.suffix == ".html":
                ids = pages[target].ids if target in pages else parse(target).ids
                if fragment not in ids:
                    problems.append(f"{name}:{line}: {ref} -> no id '{fragment}'")
        if path.name != "index.html":
            for other in pages:
                if other != path and other not in linked:
                    problems.append(f"{name}: does not link to {other.name}")

    components = site.resolve() / "components.html"
    data_file = site / "data" / "inventory.json"
    if components in pages:
        try:
            counts = json.loads(data_file.read_text(encoding="utf-8"))["meta"]["counts"]
        except (OSError, ValueError, KeyError) as err:
            problems.append(f"{data_file.as_posix()}: unreadable ({err})")
        else:
            for key, text in pages[components].counts.items():
                found = re.match(r"\s*(\d+)", text)
                if key not in counts:
                    problems.append(f"components.html: data-count '{key}' is not in the inventory counts")
                elif not found or int(found.group(1)) != counts[key]:
                    problems.append(f"components.html: says '{text.strip()}' but the data has {counts[key]} {key}")
    return problems


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--site", type=Path, default=ROOT / "site", help="folder of pages to check")
    args = ap.parse_args()
    problems = check(args.site)
    for problem in problems:
        print(problem, file=sys.stderr)
    if problems:
        print(f"{len(problems)} problem(s) in {args.site}", file=sys.stderr)
        return 1
    print(f"ok: {len(list(args.site.glob('*.html')))} pages, every local link resolves")
    return 0


if __name__ == "__main__":
    sys.exit(main())
