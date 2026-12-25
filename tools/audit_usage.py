#!/usr/bin/env python3
"""
FlClash (Concord Core) 持续智能分流闭环审计工具

只读分析本机 FlClash Concord 的 `usage.sqlite` 流量数据库，自动发现：
  1. AI / Google / 编程助手流量误走香港/受限节点（防封号/403）
  2. 国内域名或游戏/视频 CDN 误走代理（帮你省 VPS/机场流量）
  3. 高流量但尚未纳入个人规则集 (rules/*.txt) 的未分类代理域名
  4. 自动拦截疑似个人私有域名，避免误提交到公开 GitHub 仓库

用法示例:
  python tools/audit_usage.py                    # 默认分析最近 14 天
  python tools/audit_usage.py --days 30 --min-mb 2
  python tools/audit_usage.py --add ai +.example.ai
  python tools/audit_usage.py --add direct +.example-cdn.com
"""

from __future__ import annotations

import argparse
import ipaddress
import os
import re
import sqlite3
import sys
from datetime import datetime, timedelta
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
RULES_DIR = REPO_ROOT / "rules"

DEFAULT_DB = Path(
    os.environ.get("APPDATA", ""),
    "com.follow",
    "clash",
    "usage.sqlite",
)

RULE_FILE_MAP = {
    "direct": RULES_DIR / "direct-custom.txt",
    "ai": RULES_DIR / "ai-custom.txt",
    "dev": RULES_DIR / "dev-custom.txt",
    "proxy": RULES_DIR / "proxy-custom.txt",
    "whitelist": RULES_DIR / "reject-whitelist.txt",
}

HK_NODE_RE = re.compile(r"(香港|Hong\s*Kong|\bHK\b|🇭🇰)", re.IGNORECASE)

AI_APPS = {
    "antigravity.exe",
    "language_server.exe",
    "antigravity-tools.exe",
    "codex.exe",
    "cursor.exe",
    "claude.exe",
    "magpie.exe",
    "magpie-bun.exe",
}

AI_DOMAIN_HINTS = (
    "googleapis.com",
    "openai.com",
    "chatgpt.com",
    "anthropic.com",
    "claude.ai",
    "gemini.google.com",
    "aistudio.google.com",
    "cursor.sh",
    "cursor.com",
    "opencode.ai",
    "usemagpie.ai",
    "openrouter.ai",
    "perplexity.ai",
    "metaaivm.com",
    "muse.ai",
    "x.ai",
    "grok.com",
    "groq.com",
)

# 疑似个人私有/机场敏感域名（提醒勿提交公开仓）
PRIVACY_PATTERNS = [
    re.compile(r"\.duckdns\.org$", re.I),
    re.compile(r"\.workers\.dev$", re.I),
    re.compile(r"\.pages\.dev$", re.I),
    re.compile(r"\.trycloudflare\.com$", re.I),
    re.compile(r"\.ts\.net$", re.I),
    re.compile(r"pokemon", re.I),
    re.compile(r"^sub[-.]", re.I),
]

CN_CDN_HINTS = (
    ".cn",
    "bilivideo.com",
    "hdslb.com",
    "bilibili.com",
    "akamaized.net",
    "steamstatic.com",
    "steamcontent.com",
    "fastly-edge.com",
    "vod-qcloud.com",
    "alicdn.com",
    "aliyuncs.com",
    "npmmirror.com",
    "qq.com",
    "qcloud.com",
)

# 已经由 MetaCubeX 大规则集覆盖的常见大站后缀，减少候选噪声
UPSTREAM_COVERED_SUFFIXES = (
    "google.com",
    "googleapis.com",
    "googleusercontent.com",
    "gstatic.com",
    "gvt1.com",
    "youtube.com",
    "ytimg.com",
    "googlevideo.com",
    "github.com",
    "githubusercontent.com",
    "githubassets.com",
    "microsoft.com",
    "windows.com",
    "apple.com",
    "icloud.com",
    "cloudflare.com",
    "telegram.org",
    "t.me",
    "netflix.com",
    "openai.com",
    "anthropic.com",
    "claude.ai",
    "steampowered.com",
    "steamcommunity.com",
    "epicgames.com",
    "amazon.com",
    "amazonaws.com",
)


def is_ip(host: str) -> bool:
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        return False


def is_private_sensitive(domain: str) -> bool:
    return any(p.search(domain) for p in PRIVACY_PATTERNS)


def load_custom_rules() -> dict[str, set[str]]:
    loaded: dict[str, set[str]] = {}
    for key, path in RULE_FILE_MAP.items():
        entries: set[str] = set()
        if path.exists():
            for raw in path.read_text(encoding="utf-8").splitlines():
                line = raw.split("#", 1)[0].strip().lower()
                if line:
                    entries.add(line)
        loaded[key] = entries
    return loaded


def matches_rule_set(domain: str, rules: set[str]) -> bool:
    d = domain.lower().strip(".")
    for r in rules:
        if r.startswith("+."):
            suf = r[2:]
            if d == suf or d.endswith("." + suf):
                return True
        elif d == r:
            return True
    return False


def domain_covered_by_any(domain: str, custom_rules: dict[str, set[str]]) -> list[str]:
    hits = []
    for k, rset in custom_rules.items():
        if matches_rule_set(domain, rset):
            hits.append(k)
    return hits


def covered_by_upstream(domain: str) -> bool:
    d = domain.lower()
    return any(d == s or d.endswith("." + s) for s in UPSTREAM_COVERED_SUFFIXES)


def format_mb(num_bytes: int) -> str:
    return f"{num_bytes / (1024 * 1024):7.2f} MB"


def open_readonly_db(db_path: Path) -> sqlite3.Connection:
    if not db_path.exists():
        raise FileNotFoundError(f"未找到 FlClash 流量库: {db_path}")
    # 使用只读 URI 模式，绝不干扰正在运行的 FlClash 写入
    uri = f"file:{db_path.as_posix()}?mode=ro"
    return sqlite3.connect(uri, uri=True, timeout=5.0)


def add_rule(category: str, entry: str) -> int:
    target = RULE_FILE_MAP[category]
    cleaned = entry.strip().lower()
    if not cleaned or " " in cleaned:
        print(f"[错误] 无效规则格式: {entry!r}（请使用 example.com 或 +.example.com）", file=sys.stderr)
        return 1

    bare = cleaned[2:] if cleaned.startswith("+.") else cleaned
    if is_private_sensitive(bare):
        print(
            f"[隐私拦截] 检测到疑似私有/个人域名 {cleaned!r}，已拒绝写入公开规则文件 {target.name}！\n"
            f"如确需放行，请手工评估隐私风险后再编辑，或改为在 FlClash 本地规则/私有模块中配置。",
            file=sys.stderr,
        )
        return 2

    existing = load_custom_rules()[category]
    if cleaned in existing:
        print(f"[跳过] {cleaned} 已存在于 {target.relative_to(REPO_ROOT)}")
        return 0

    with target.open("a", encoding="utf-8", newline="\n") as f:
        f.write(f"{cleaned}\n")
    print(f"[已追加] {cleaned} -> {target.relative_to(REPO_ROOT)}")
    print("提示：确认改动后 git commit && git push，GitHub Actions 将自动编译更新 .mrs。")
    return 0


def run_audit(db_path: Path, days: int, min_mb: float, limit: int) -> int:
    custom_rules = load_custom_rules()
    cutoff_day = int((datetime.now() - timedelta(days=days)).strftime("%Y%m%d"))
    min_bytes = int(min_mb * 1024 * 1024)

    con = open_readonly_db(db_path)
    cur = con.cursor()

    min_d, max_d, total_rows = cur.execute(
        "SELECT MIN(day), MAX(day), COUNT(*) FROM usage_records WHERE day >= ?",
        (cutoff_day,),
    ).fetchone()

    print("=" * 72)
    print(f"FlClash Concord 流量审计报告（最近 {days} 天 | {min_d} ~ {max_d} | {total_rows} 条记录）")
    print(f"数据库: {db_path}")
    print("=" * 72)

    # 1. AI / 开发流量误走香港节点检测
    print("\n[1] 🚨 AI / 编程助手流量误走香港节点检测（建议锁入 rules/ai-custom.txt）")
    rows = cur.execute(
        """
        SELECT domain, GROUP_CONCAT(DISTINCT app) AS apps,
               GROUP_CONCAT(DISTINCT node) AS nodes, SUM(up + down) AS bytes
        FROM usage_records
        WHERE day >= ? AND direct = 0 AND domain != ''
        GROUP BY domain
        ORDER BY bytes DESC
        """,
        (cutoff_day,),
    ).fetchall()

    hk_ai_hits = []
    for domain, apps, nodes, total in rows:
        if is_ip(domain):
            continue
        if not HK_NODE_RE.search(nodes or ""):
            continue
        app_set = {a.lower() for a in (apps or "").split(",") if a}
        is_ai_domain = any(domain == h or domain.endswith("." + h) for h in AI_DOMAIN_HINTS)
        if is_ai_domain or (app_set & AI_APPS):
            covered = domain_covered_by_any(domain, custom_rules)
            hk_ai_hits.append((domain, total, apps or "", covered))

    if not hk_ai_hits:
        print("  ✅ 未发现 AI/编程助手流量走香港节点。")
    else:
        for domain, total, apps, covered in hk_ai_hits[:limit]:
            tag = f"[已入库:{','.join(covered)}]" if covered else "[待补充 -> ai]"
            priv = " ⚠️私有勿公开" if is_private_sensitive(domain) else ""
            print(f"  {format_mb(total)} | {domain:44s} | {tag}{priv} | apps={apps[:32]}")

    # 2. 疑似国内/游戏 CDN 误走代理（浪费流量）
    print(f"\n[2] 💸 疑似国内/游戏 CDN 误走代理（>= {min_mb} MB，建议核实后加入 direct-custom.txt）")
    # 同时查出既走过直连又走过代理的“双轨异常域名”
    split_domains = {
        r[0]
        for r in cur.execute(
            """
            SELECT domain FROM usage_records
            WHERE day >= ? AND domain != ''
            GROUP BY domain
            HAVING SUM(CASE WHEN direct=1 THEN 1 ELSE 0 END) > 0
               AND SUM(CASE WHEN direct=0 THEN 1 ELSE 0 END) > 0
            """,
            (cutoff_day,),
        ).fetchall()
    }

    cdn_hits = []
    for domain, apps, nodes, total in rows:
        if total < min_bytes or is_ip(domain):
            continue
        d = domain.lower()
        is_hint = any(d == h or d.endswith(h) for h in CN_CDN_HINTS)
        is_split = domain in split_domains
        covered = domain_covered_by_any(domain, custom_rules)
        if not is_hint:
            # 已知海外大站或已归入 ai/dev/proxy 的域名，短暂关代理产生的“双轨”不视为误走代理
            if covered_by_upstream(d) or any(c in ("ai", "dev", "proxy") for c in covered):
                continue
        if is_hint or is_split:
            reason = "CDN/国内后缀" if is_hint else "双轨(曾直连又代理)"
            cdn_hits.append((domain, total, reason, covered, apps or ""))

    if not cdn_hits:
        print("  ✅ 未发现明显的国内/游戏 CDN 误走代理流量。")
    else:
        for domain, total, reason, covered, apps in cdn_hits[:limit]:
            tag = f"[已入库:{','.join(covered)}]" if covered else "[建议评估 -> direct]"
            priv = " ⚠️私有勿公开" if is_private_sensitive(domain) else ""
            print(f"  {format_mb(total)} | {domain:44s} | {reason:14s} | {tag}{priv}")

    # 3. 尚未被个人规则或常见大站覆盖的高流量代理域名（新规则候选池）
    print(f"\n[3] 🧩 未分类高频代理候选域名（>= {min_mb} MB，可按需归类到 ai/dev/proxy/direct）")
    candidates = []
    for domain, apps, nodes, total in rows:
        if total < min_bytes or is_ip(domain):
            continue
        if domain_covered_by_any(domain, custom_rules):
            continue
        if covered_by_upstream(domain):
            continue
        candidates.append((domain, total, apps or "", is_private_sensitive(domain)))

    if not candidates:
        print("  ✅ 所有高频代理域名均已被规则覆盖！")
    else:
        for domain, total, apps, priv in candidates[:limit]:
            warn = " 🔒[疑似私有，勿提交公开仓]" if priv else ""
            print(f"  {format_mb(total)} | {domain:44s} | apps={apps[:34]}{warn}")

    # 4. 高流量纯 IP 连接提示（检查是否需要关注 sniffer / 进程分流）
    ip_rows = [
        (d, total, apps or "")
        for d, apps, _nodes, total in rows
        if is_ip(d) and total >= max(min_bytes, 20 * 1024 * 1024)
    ]
    if ip_rows:
        print("\n[4] 🌐 高流量纯 IP 代理连接（>= 20 MB，仅供排查是否需进程分流）")
        for ip_addr, total, apps in ip_rows[:10]:
            print(f"  {format_mb(total)} | {ip_addr:44s} | apps={apps[:40]}")

    con.close()
    print("\n" + "-" * 72)
    print("快捷追加示例: python tools/audit_usage.py --add ai +.example.ai")
    print("可选分类: direct | ai | dev | proxy | whitelist")
    print("-" * 72)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="FlClash Concord usage.sqlite 智能分流审计工具")
    parser.add_argument("--db", type=Path, default=DEFAULT_DB, help="usage.sqlite 路径")
    parser.add_argument("--days", type=int, default=14, help="审计最近 N 天（默认 14）")
    parser.add_argument("--min-mb", type=float, default=1.0, help="候选流量阈值 MB（默认 1.0）")
    parser.add_argument("--limit", type=int, default=20, help="每个板块最多展示条数（默认 20）")
    parser.add_argument(
        "--add",
        nargs=2,
        metavar=("CATEGORY", "RULE"),
        help="向规则集追加一条规则，如: --add ai +.example.ai",
    )
    args = parser.parse_args()

    if args.add:
        cat, rule = args.add
        if cat not in RULE_FILE_MAP:
            print(f"[错误] 未知分类 {cat!r}，可选: {', '.join(RULE_FILE_MAP)}", file=sys.stderr)
            return 1
        return add_rule(cat, rule)

    return run_audit(args.db, args.days, args.min_mb, args.limit)


if __name__ == "__main__":
    raise SystemExit(main())
