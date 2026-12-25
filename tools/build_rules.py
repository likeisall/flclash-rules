#!/usr/bin/env python3
"""
云端规则聚合与 .mrs 编译工具（供 GitHub Actions 每日定时任务与 Issue 机器人共用）

功能:
  1. 读取 rules/*.txt 作为个人基线规则
  2. 可选拉取并合并上游活跃社区列表（DustinWin ai.list / games-cn.list），不污染 rules/*.txt 源码
  3. 强制防冲突清洗：确保 direct-custom 绝不误收 Google Play / GMS / AI 核心域名
  4. 输出干净排序的 dist/text/*.txt，并调用 mihomo 编译为 dist/mrs/*.mrs
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
RULES_DIR = REPO_ROOT / "rules"
DIST_TEXT_DIR = REPO_ROOT / "dist" / "text"
DIST_MRS_DIR = REPO_ROOT / "dist" / "mrs"

DOMAIN_RE = re.compile(
    r"^(\+\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$"
)

# 上游高活跃纯域名列表（与个人基线合并编译进 dist/mrs，不修改 rules/*.txt）
UPSTREAM_FEEDS: dict[str, list[str]] = {
    "ai-custom": [
        "https://raw.githubusercontent.com/DustinWin/ruleset_geodata/mihomo-ruleset/ai.list",
    ],
    "direct-custom": [
        "https://raw.githubusercontent.com/DustinWin/ruleset_geodata/mihomo-ruleset/games-cn.list",
    ],
}

# 绝对禁止进入 direct-custom 的保护后缀（防止上游列表误伤 Google Play / AI）
DIRECT_FORBIDDEN_SUFFIXES = (
    "google.com",
    "googleapis.com",
    "googleapis.cn",
    "gstatic.com",
    "gstatic.cn",
    "googleusercontent.com",
    "xn--ngstr-lra8j.com",
    "gvt1.com",
    "gvt2.com",
    "gvt3.com",
    "openai.com",
    "chatgpt.com",
    "anthropic.com",
    "claude.ai",
    "github.com",
    "githubusercontent.com",
)


def make_opener() -> urllib.request.OpenerDirector:
    proxies: dict[str, str] = {}
    for k in ("http", "https"):
        v = os.environ.get(f"{k.upper()}_PROXY") or os.environ.get(f"{k}_proxy")
        if v:
            proxies[k] = v
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler(proxies) if proxies else urllib.request.ProxyHandler()
    )
    opener.addheaders = [("User-Agent", "FlClash-Rules-Builder/2.0")]
    return opener


def normalize_entry(raw: str) -> str | None:
    line = raw.split("#", 1)[0].strip().lower()
    if not line:
        return None
    # 兼容 Clash classical 格式 DOMAIN-SUFFIX,xxx / DOMAIN,xxx
    if "," in line:
        parts = [p.strip() for p in line.split(",")]
        if len(parts) >= 2 and parts[0] == "domain-suffix":
            line = f"+.{parts[1].lstrip('.')}"
        elif len(parts) >= 2 and parts[0] == "domain":
            line = parts[1].lstrip(".")
        else:
            return None
    elif line.startswith("."):
        line = f"+{line}"
    elif line.startswith("*."):
        line = f"+.{line[2:]}"

    if not DOMAIN_RE.match(line):
        return None
    return line


def bare_domain(entry: str) -> str:
    return entry[2:] if entry.startswith("+.") else entry


def matches_any_suffix(entry: str, suffixes: tuple[str, ...]) -> bool:
    d = bare_domain(entry)
    return any(d == s or d.endswith("." + s) for s in suffixes)


def load_local_rules(path: Path) -> set[str]:
    out: set[str] = set()
    for raw in path.read_text(encoding="utf-8").splitlines():
        norm = normalize_entry(raw)
        if norm:
            out.add(norm)
    return out


def fetch_upstream(opener: urllib.request.OpenerDirector, url: str) -> set[str]:
    out: set[str] = set()
    try:
        with opener.open(url, timeout=15) as resp:
            body = resp.read().decode("utf-8", "replace")
        for raw in body.splitlines():
            norm = normalize_entry(raw)
            if norm:
                out.add(norm)
        print(f"  + fetched {len(out):4d} entries from {url}")
    except Exception as exc:
        print(f"  ! WARN failed to fetch {url}: {exc}", file=sys.stderr)
    return out


def prune_redundant(entries: set[str]) -> list[str]:
    """如果已存在 +.example.com，则去掉多余的 example.com / sub.example.com。"""
    wildcards = {e[2:] for e in entries if e.startswith("+.")}
    kept: list[str] = []
    for e in sorted(entries):
        d = bare_domain(e)
        if e.startswith("+."):
            # 检查是否有更宽的父级通配符（不含自身）
            parts = d.split(".")
            covered_by_parent = any(
                ".".join(parts[i:]) in wildcards for i in range(1, len(parts) - 1)
            )
            if not covered_by_parent:
                kept.append(e)
        else:
            parts = d.split(".")
            covered = d in wildcards or any(
                ".".join(parts[i:]) in wildcards for i in range(1, len(parts) - 1)
            )
            if not covered:
                kept.append(e)
    return kept


def main() -> int:
    parser = argparse.ArgumentParser(description="Build dist/text and dist/mrs rule sets")
    parser.add_argument("--no-upstream", action="store_true", help="仅使用本地 rules/*.txt，不拉取上游")
    parser.add_argument("--mihomo", type=Path, default=None, help="mihomo 可执行文件路径（提供时编译 .mrs）")
    args = parser.parse_args()

    DIST_TEXT_DIR.mkdir(parents=True, exist_ok=True)
    DIST_MRS_DIR.mkdir(parents=True, exist_ok=True)

    opener = make_opener()
    rule_files = sorted(RULES_DIR.glob("*.txt"))
    if not rule_files:
        print("No rules/*.txt found!", file=sys.stderr)
        return 1

    # 先加载 google-play-custom 与 ai-custom 作为保护集合
    protected_exact: set[str] = set()
    for pname in ("google-play-custom.txt", "ai-custom.txt"):
        p = RULES_DIR / pname
        if p.exists():
            protected_exact |= {bare_domain(e) for e in load_local_rules(p)}

    for src in rule_files:
        base = src.stem
        entries = load_local_rules(src)
        local_count = len(entries)

        if not args.no_upstream and base in UPSTREAM_FEEDS:
            for url in UPSTREAM_FEEDS[base]:
                entries |= fetch_upstream(opener, url)

        if base == "direct-custom":
            before = len(entries)
            entries = {
                e
                for e in entries
                if not matches_any_suffix(e, DIRECT_FORBIDDEN_SUFFIXES)
                and bare_domain(e) not in protected_exact
            }
            dropped = before - len(entries)
            if dropped:
                print(f"  * conflict guard dropped {dropped} protected entries from direct-custom")

        final_list = prune_redundant(entries)
        out_txt = DIST_TEXT_DIR / f"{base}.txt"
        out_txt.write_text("\n".join(final_list) + "\n", encoding="utf-8", newline="\n")
        print(f"BUILT {base:20s}: local={local_count:3d} -> merged={len(final_list):4d} ({out_txt.name})")

        if args.mihomo:
            out_mrs = DIST_MRS_DIR / f"{base}.mrs"
            subprocess.run(
                [str(args.mihomo.resolve()), "convert-ruleset", "domain", "text", str(out_txt), str(out_mrs)],
                check=True,
            )

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
