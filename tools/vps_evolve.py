#!/usr/bin/env python3
"""
VPS 侧零本机代理日志自动反哺脚本（部署在 sing-box VPS 上，由 systemd timer / cron 每日定时运行）

工作原理:
  1. 只读扫描最近 24 小时 `journalctl -u sing-box` 中记录的出站目标域名（绝不采集客户端 IP 或 URL）
  2. 统计各域名访问频次，过滤噪声（默认 >= 3 次）与一切隐私/私有域名
  3. 结合 Loyalsoldier/clash-rules 国内直连大库 + 国内特征后缀，识别“明明是国内/国内 CDN 却跑上了 VPS 浪费流量”的高置信域名
  4. 严格排除 Google / Play / AI / GitHub 等受保护后缀，绝不会误把海外关键域名打成直连
  5. 若发现新域名：
     - `--dry-run`（默认安全演练）：仅打印结果并写入本地日志
     - `--post-issue`：通过 GitHub REST API 向 `likeisall/flclash-rules` 提交标准 `direct: +.xxx` Issue，
       由仓库的 `issue-ops.yml` 机器人自动完成校验、写入、编译 `.mrs` 并关闭 Issue！
       （VPS 只需一个仅限该仓库 Issues 写权限的 Fine-Grained Token，无需安装 git，权限面最小）
"""

from __future__ import annotations

import argparse
import ipaddress
import json
import os
import re
import subprocess
import sys
import urllib.request
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

REPO = os.environ.get("FLCLASH_RULES_REPO", "likeisall/flclash-rules")
GITHUB_TOKEN_ENV = "FLCLASH_ISSUE_TOKEN"

LOYALSOLDIER_DIRECT_URL = (
    "https://raw.githubusercontent.com/Loyalsoldier/clash-rules/release/direct.txt"
)
EXISTING_DIRECT_URL = (
    f"https://raw.githubusercontent.com/{REPO}/main/dist/text/direct-custom.txt"
)
EXISTING_PROTECTED_URLS = [
    f"https://raw.githubusercontent.com/{REPO}/main/dist/text/google-play-custom.txt",
    f"https://raw.githubusercontent.com/{REPO}/main/dist/text/ai-custom.txt",
    f"https://raw.githubusercontent.com/{REPO}/main/dist/text/dev-custom.txt",
    f"https://raw.githubusercontent.com/{REPO}/main/dist/text/proxy-custom.txt",
]

# 只匹配 sing-box info 级出站日志避免重复计数: "outbound connection to example.com:443"
SINGBOX_DEST_RE = re.compile(
    r"\boutbound\s+(?:packet\s+)?connection\s+to\s+([a-zA-Z0-9._-]+):(\d+)\b"
)

DOMAIN_RE = re.compile(
    r"^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$"
)

# 隐私保护：以下模式绝不自动提交到公开仓库
PRIVACY_RE = re.compile(
    r"(\.duckdns\.org$|\.workers\.dev$|\.pages\.dev$|\.trycloudflare\.com$|\.ts\.net$|"
    r"\.ddns\.|\.no-ip\.|\.dynv6\.|pokemon|^sub[-.]|localhost|\.local$|\.lan$|\.internal$)",
    re.I,
)

# 绝对禁止自动转为直连的海外核心服务后缀
PROTECTED_SUFFIXES = (
    "google.com",
    "googleapis.com",
    "googleapis.cn",
    "gstatic.com",
    "gstatic.cn",
    "googleusercontent.com",
    "googlevideo.com",
    "xn--ngstr-lra8j.com",
    "gvt1.com",
    "gvt2.com",
    "gvt3.com",
    "youtube.com",
    "youtu.be",
    "ytimg.com",
    "openai.com",
    "chatgpt.com",
    "anthropic.com",
    "claude.ai",
    "github.com",
    "githubusercontent.com",
    "githubassets.com",
    "telegram.org",
    "t.me",
    "discord.com",
    "discordapp.com",
    "x.com",
    "twitter.com",
    "reddit.com",
    "cloudflare.com",
    "amazonaws.com",
    "azure.com",
    "netflix.com",
    "spotify.com",
    "steamstatic.com",
    "steampowered.com",
    "steamcommunity.com",
    "epicgames.com",
    "recaptcha.net",
    "hcaptcha.com",
)

# 常见的二级公共后缀（提取可归约主域时保留 3 段）
SECOND_LEVEL_TLDS = {
    "com.cn", "net.cn", "org.cn", "gov.cn", "edu.cn", "ac.cn",
    "co.jp", "co.uk", "com.hk", "com.tw",
}

# 高置信国内 CDN / 服务关键词（用于即便不在 direct.txt 中也能识别的国内大流量站）
CN_CDN_SUFFIXES = (
    "bilivideo.com",
    "hdslb.com",
    "biliapi.net",
    "vod-qcloud.com",
    "myqcloud.com",
    "alicdn.com",
    "aliyuncs.com",
    "byteimg.com",
    "ibytedapm.com",
    "pstatp.com",
    "douyinpic.com",
    "qpic.cn",
    "gtimg.cn",
    "jd.com",
    "360buyimg.com",
    "mi.com",
    "xiaomi.com",
    "huaweicloud.com",
    "126.net",
    "163.com",
    "qq.com",
    "wechat.com",
    "weixin.qq.com",
)


def is_ip(host: str) -> bool:
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        return False


def registrable_domain(domain: str) -> str:
    parts = domain.lower().strip(".").split(".")
    if len(parts) <= 2:
        return ".".join(parts)
    tail2 = ".".join(parts[-2:])
    if tail2 in SECOND_LEVEL_TLDS and len(parts) >= 3:
        return ".".join(parts[-3:])
    return tail2


def matches_suffix(domain: str, suffixes: set[str] | tuple[str, ...]) -> bool:
    d = domain.lower()
    parts = d.split(".")
    if d in suffixes:
        return True
    for i in range(1, len(parts) - 1):
        if ".".join(parts[i:]) in suffixes:
            return True
    return False


def fetch_lines(url: str) -> set[str]:
    req = urllib.request.Request(url, headers={"User-Agent": "FlClash-VPS-Evolve/1.0"})
    out: set[str] = set()
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            text = resp.read().decode("utf-8", "replace")
        for raw in text.splitlines():
            line = raw.strip().strip("'\"- ").lower()
            if not line or line.startswith("#") or line.startswith("payload:"):
                continue
            if line.startswith("+."):
                line = line[2:]
            if DOMAIN_RE.match(line):
                out.add(line)
    except Exception as exc:
        print(f"[WARN] Failed to fetch {url}: {exc}", file=sys.stderr)
    return out


def read_singbox_domains(since: str) -> Counter[str]:
    cmd = ["journalctl", "-u", "sing-box", "--since", since, "--no-pager", "-o", "cat"]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        raise RuntimeError(f"journalctl failed ({proc.returncode}): {proc.stderr.strip()}")

    counts: Counter[str] = Counter()
    for line in proc.stdout.splitlines():
        m = SINGBOX_DEST_RE.search(line)
        if not m:
            continue
        host = m.group(1).lower().rstrip(".")
        if not host or is_ip(host) or not DOMAIN_RE.match(host):
            continue
        counts[host] += 1
    return counts


def post_github_issue(domains: list[str], counts_by_root: dict[str, int], token: str) -> str:
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    title = f"[VPS Auto-Evolve] {today} 新增 {len(domains)} 条国内/CDN 直连规则"
    body_lines = [
        "由 `azure-jp` sing-box 代理日志自动发现以下高置信国内/CDN 域名误跑上 VPS 浪费流量（已过隐私与 Google/AI 保护过滤）：\n",
    ]
    for d in domains:
        body_lines.append(f"direct: +.{d}")
    body_lines.append("\n---")
    body_lines.append("命中次数统计（最近 24h）：")
    for d in domains:
        body_lines.append(f"- `{d}`: {counts_by_root.get(d, 0)} 次")

    payload = json.dumps({"title": title, "body": "\n".join(body_lines)}).encode("utf-8")
    req = urllib.request.Request(
        f"https://api.github.com/repos/{REPO}/issues",
        data=payload,
        method="POST",
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "User-Agent": "FlClash-VPS-Evolve/1.0",
        },
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        data = json.loads(resp.read().decode("utf-8"))
        return data.get("html_url", "")


def main() -> int:
    parser = argparse.ArgumentParser(description="VPS sing-box log -> FlClash direct rules auto-evolver")
    parser.add_argument("--since", default="24 hours ago", help="journalctl --since 参数")
    parser.add_argument("--min-hits", type=int, default=3, help="同一主域 24h 内最低命中次数")
    parser.add_argument("--max-add", type=int, default=15, help="单次最多自动提报域名数")
    parser.add_argument("--post-issue", action="store_true", help="将高置信新规则提交为 GitHub Issue 触发自动编译")
    args = parser.parse_args()

    raw_counts = read_singbox_domains(args.since)
    print(f"[INFO] Scanned sing-box journal ({args.since}): {len(raw_counts)} unique hosts, {sum(raw_counts.values())} hits")
    if not raw_counts:
        print("[INFO] No destination domains logged in window (confirm sing-box log.level == 'info').")
        return 0

    existing_direct = fetch_lines(EXISTING_DIRECT_URL)
    protected_rules = set(PROTECTED_SUFFIXES)
    for u in EXISTING_PROTECTED_URLS:
        protected_rules |= fetch_lines(u)
    loyalsoldier_direct = fetch_lines(LOYALSOLDIER_DIRECT_URL)
    print(
        f"[INFO] Loaded reference sets: existing_direct={len(existing_direct)}, "
        f"protected={len(protected_rules)}, upstream_cn={len(loyalsoldier_direct)}"
    )

    root_hits: Counter[str] = Counter()
    for host, cnt in raw_counts.items():
        if PRIVACY_RE.search(host):
            continue
        if matches_suffix(host, protected_rules):
            continue
        if matches_suffix(host, existing_direct):
            continue

        # 高置信国内/CDN 判定：必须命中以下任一条件
        is_cn_tld = host.endswith(".cn")
        is_cn_cdn = matches_suffix(host, set(CN_CDN_SUFFIXES))
        is_in_loyalsoldier = matches_suffix(host, loyalsoldier_direct)
        if not (is_cn_tld or is_cn_cdn or is_in_loyalsoldier):
            continue

        root = registrable_domain(host)
        if PRIVACY_RE.search(root) or matches_suffix(root, protected_rules) or matches_suffix(root, existing_direct):
            continue
        root_hits[root] += cnt

    candidates = [d for d, c in root_hits.most_common(args.max_add) if c >= args.min_hits]
    if not candidates:
        print("[INFO] No new high-confidence CN/CDN domains wasting VPS traffic. Nothing to update.")
        return 0

    print(f"[INFO] Found {len(candidates)} high-confidence CN/CDN domains hitting VPS:")
    for d in candidates:
        print(f"  direct: +.{d}  (hits={root_hits[d]})")

    if not args.post_issue:
        print("[DRY-RUN] Pass --post-issue with FLCLASH_ISSUE_TOKEN to auto-submit to GitHub Issue Bot.")
        return 0

    token = os.environ.get(GITHUB_TOKEN_ENV, "").strip()
    if not token:
        print(f"[ERROR] Missing environment variable {GITHUB_TOKEN_ENV}", file=sys.stderr)
        return 2

    url = post_github_issue(candidates, dict(root_hits), token)
    print(f"[OK] Created GitHub Issue -> {url}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
