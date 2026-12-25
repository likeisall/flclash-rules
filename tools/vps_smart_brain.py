#!/usr/bin/env python3
"""
FlClash VPS 智能分流感知与决策大脑（全云端，零本机运行）

架构定位:
  1. `collect` 子命令（常驻极轻守护，每 10 秒轮询 127.0.0.1:9090/connections）：
     - 精确记录每个经过 sing-box 的目标域名的真实上传/下载字节数、连接数、最大单次流量；
     - 持久化写入 SQLite 30 天记忆库 (/var/lib/flclash-brain/memory.sqlite)，绝不记录客户端 IP。
  2. `analyze` 子命令（每日定时或按需执行）：
     - 从 30 天记忆库提取大流量子域（疑似下载 CDN）与高频交互新域（疑似 AI / 开发服务）；
     - 执行「阿里 DoH + 中国 IP CIDR」实测探测，精准判定大流量子域在国内是否存在可用边缘 CDN：
       * 命中中国边缘 CDN -> 仅把该精确下载子域拆入 direct-custom（保留主站/商店走代理！）
       * 无中国节点或属受保护域（Google Play / AI / GitHub）-> 绝不误拆直连
     - 输出结构化画像 `brain-digest.json` 与 `brain-digest.md`，供云端 **Muse AI 大脑**
       深度推理（识别新 AI/开发/流媒体服务、复盘历史改动效果、精简僵尸规则）！
     - 支持 `--post-issue` 自动把高置信下载 CDN 拆分或 Muse 摘要提交到 GitHub Issue。
"""

from __future__ import annotations

import argparse
import ipaddress
import json
import os
import re
import signal
import sqlite3
import sys
import time
import urllib.parse
import urllib.request
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

REPO = os.environ.get("FLCLASH_RULES_REPO", "likeisall/flclash-rules")
CLASH_API_URL = os.environ.get("SINGBOX_CLASH_API", "http://127.0.0.1:9090")
CLASH_API_SECRET = os.environ.get("SINGBOX_CLASH_SECRET", "")
STATE_DIR = Path(os.environ.get("FLCLASH_BRAIN_DIR", "/var/lib/flclash-brain"))
DB_PATH = STATE_DIR / "memory.sqlite"
DIGEST_JSON = STATE_DIR / "brain-digest.json"
DIGEST_MD = STATE_DIR / "brain-digest.md"

# 上游中国大陆 IPv4 CIDR（用于验证国内 DoH 解析出的 IP 是否为中国大陆边缘节点）
CN_IP_CIDR_URL = (
    "https://raw.githubusercontent.com/Loyalsoldier/geoip/release/text/cn.txt"
)
ALIDNS_DOH_JSON = "https://dns.alidns.com/resolve"

EXISTING_RULE_URLS = {
    "direct": f"https://raw.githubusercontent.com/{REPO}/main/dist/text/direct-custom.txt",
    "google_play": f"https://raw.githubusercontent.com/{REPO}/main/dist/text/google-play-custom.txt",
    "ai": f"https://raw.githubusercontent.com/{REPO}/main/dist/text/ai-custom.txt",
    "dev": f"https://raw.githubusercontent.com/{REPO}/main/dist/text/dev-custom.txt",
    "proxy": f"https://raw.githubusercontent.com/{REPO}/main/dist/text/proxy-custom.txt",
}

DOMAIN_RE = re.compile(
    r"^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$"
)

PRIVACY_RE = re.compile(
    r"(\.duckdns\.org$|\.workers\.dev$|\.pages\.dev$|\.trycloudflare\.com$|\.ts\.net$|"
    r"\.ddns\.|\.no-ip\.|\.dynv6\.|pokemon|^sub[-.]|localhost|\.local$|\.lan$|\.internal$)",
    re.I,
)

# 绝不允许自动拆进 direct-custom 的受保护后缀（防误伤 Play / AI / GitHub / 商店控制面）
PROTECTED_NEVER_DIRECT_SUFFIXES = (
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
    "recaptcha.net",
    "hcaptcha.com",
    # 商店/登录控制面永不直连（只允许拆它们的下载 CDN 子域）
    "store.steampowered.com",
    "steamcommunity.com",
    "login.steampowered.com",
    "checkout.steampowered.com",
    "store.epicgames.com",
    "accounts.epicgames.com",
)

# 典型控制面子域前缀（哪怕很大流量也不应盲目拆直连）
CONTROL_PLANE_PREFIXES = (
    "store.",
    "login.",
    "auth.",
    "account.",
    "accounts.",
    "sso.",
    "oauth.",
    "checkout.",
    "pay.",
    "api.",
    "chat.",
    "community.",
)


def is_ip(host: str) -> bool:
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        return False


def init_db(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(db_path, timeout=15.0)
    con.execute("PRAGMA journal_mode=WAL;")
    con.executescript(
        """
        CREATE TABLE IF NOT EXISTS daily_host_stats (
            day TEXT NOT NULL,
            host TEXT NOT NULL,
            conn_count INTEGER NOT NULL DEFAULT 0,
            up_bytes INTEGER NOT NULL DEFAULT 0,
            down_bytes INTEGER NOT NULL DEFAULT 0,
            max_conn_bytes INTEGER NOT NULL DEFAULT 0,
            last_seen TEXT NOT NULL,
            PRIMARY KEY (day, host)
        );
        CREATE TABLE IF NOT EXISTS dns_probe_cache (
            host TEXT PRIMARY KEY,
            cn_ips TEXT NOT NULL DEFAULT '',
            non_cn_ips TEXT NOT NULL DEFAULT '',
            has_cn_edge INTEGER NOT NULL DEFAULT 0,
            probed_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS rule_decisions (
            host TEXT PRIMARY KEY,
            action TEXT NOT NULL,
            reason TEXT NOT NULL,
            decided_at TEXT NOT NULL,
            locked INTEGER NOT NULL DEFAULT 0
        );
        """
    )
    con.commit()
    return con


def fetch_json(url: str, headers: dict[str, str] | None = None, timeout: int = 8) -> dict:
    req = urllib.request.Request(url, headers=headers or {"User-Agent": "FlClash-SmartBrain/2.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", "replace"))


def fetch_rule_set(url: str) -> set[str]:
    out: set[str] = set()
    req = urllib.request.Request(url, headers={"User-Agent": "FlClash-SmartBrain/2.0"})
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            for raw in resp.read().decode("utf-8", "replace").splitlines():
                s = raw.strip().lower()
                if not s or s.startswith("#"):
                    continue
                if s.startswith("+."):
                    s = s[2:]
                if DOMAIN_RE.match(s):
                    out.add(s)
    except Exception as exc:
        print(f"[WARN] fetch_rule_set({url}) failed: {exc}", file=sys.stderr)
    return out


def matches_suffix(host: str, suffixes: set[str] | tuple[str, ...]) -> bool:
    d = host.lower()
    if d in suffixes:
        return True
    parts = d.split(".")
    for i in range(1, len(parts) - 1):
        if ".".join(parts[i:]) in suffixes:
            return True
    return False


def load_cn_networks() -> list[ipaddress.IPv4Network]:
    nets: list[ipaddress.IPv4Network] = []
    req = urllib.request.Request(CN_IP_CIDR_URL, headers={"User-Agent": "FlClash-SmartBrain/2.0"})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            for raw in resp.read().decode("utf-8", "replace").splitlines():
                s = raw.strip()
                if not s or ":" in s or s.startswith("#"):
                    continue
                try:
                    nets.append(ipaddress.IPv4Network(s, strict=False))
                except ValueError:
                    pass
    except Exception as exc:
        print(f"[WARN] Failed to load CN IP CIDR list: {exc}", file=sys.stderr)
    return nets


def is_cn_ipv4(ip_str: str, cn_nets: list[ipaddress.IPv4Network]) -> bool:
    try:
        addr = ipaddress.IPv4Address(ip_str)
    except ValueError:
        return False
    if addr.is_private or addr.is_loopback or addr.is_reserved:
        return False
    return any(addr in net for net in cn_nets)


def probe_alidns_cn_edge(host: str, cn_nets: list[ipaddress.IPv4Network]) -> tuple[list[str], list[str], bool]:
    """用阿里 DoH 解析 A 记录，判断目标子域是否存在真实中国大陆边缘 IP。"""
    url = f"{ALIDNS_DOH_JSON}?name={urllib.parse.quote(host)}&type=A"
    cn_ips: list[str] = []
    non_cn_ips: list[str] = []
    try:
        data = fetch_json(url, timeout=8)
        for ans in data.get("Answer") or []:
            if ans.get("type") == 1:  # A record
                ip_str = str(ans.get("data", "")).strip()
                if is_cn_ipv4(ip_str, cn_nets):
                    cn_ips.append(ip_str)
                else:
                    try:
                        ipaddress.IPv4Address(ip_str)
                        non_cn_ips.append(ip_str)
                    except ValueError:
                        pass
    except Exception as exc:
        print(f"[WARN] AliDNS probe failed for {host}: {exc}", file=sys.stderr)
    has_cn = len(cn_ips) > 0 and len(non_cn_ips) == 0
    return cn_ips, non_cn_ips, has_cn


# ==================== 1. 极轻常驻采样器 (collect) ====================

def run_collector(interval_sec: int, retain_days: int) -> int:
    con = init_db(DB_PATH)
    stop = False

    def handle_sig(_signum, _frame):
        nonlocal stop
        stop = True

    signal.signal(signal.SIGTERM, handle_sig)
    signal.signal(signal.SIGINT, handle_sig)

    # 记录每条活跃连接上次见到的累计字节数，只把增量写入 SQLite
    seen_conns: dict[str, tuple[str, int, int]] = {}
    headers = {"User-Agent": "FlClash-SmartBrain/2.0"}
    if CLASH_API_SECRET:
        headers["Authorization"] = f"Bearer {CLASH_API_SECRET}"

    last_prune_day = ""
    print(f"[COLLECT] Started polling {CLASH_API_URL}/connections every {interval_sec}s -> {DB_PATH}")

    while not stop:
        try:
            payload = fetch_json(f"{CLASH_API_URL}/connections", headers=headers, timeout=5)
            conns = payload.get("connections") or []
            now = datetime.now(timezone.utc)
            day = now.strftime("%Y-%m-%d")
            now_iso = now.isoformat()

            active_ids: set[str] = set()
            deltas: dict[str, list[int]] = defaultdict(lambda: [0, 0, 0, 0])
            # [new_conn_cnt, delta_up, delta_down, max_single_conn_bytes]

            for c in conns:
                cid = str(c.get("id") or "")
                if not cid:
                    continue
                active_ids.add(cid)
                meta = c.get("metadata") or {}
                host = str(meta.get("host") or "").strip().lower().rstrip(".")
                if not host or is_ip(host) or not DOMAIN_RE.match(host):
                    continue
                up = int(c.get("upload") or 0)
                down = int(c.get("download") or 0)
                total_conn = up + down

                prev = seen_conns.get(cid)
                if prev is None:
                    seen_conns[cid] = (host, up, down)
                    d = deltas[host]
                    d[0] += 1
                    d[1] += up
                    d[2] += down
                    if total_conn > d[3]:
                        d[3] = total_conn
                else:
                    _, prev_up, prev_down = prev
                    du = max(0, up - prev_up)
                    dd = max(0, down - prev_down)
                    seen_conns[cid] = (host, up, down)
                    if du or dd:
                        d = deltas[host]
                        d[1] += du
                        d[2] += dd
                        if total_conn > d[3]:
                            d[3] = total_conn

            # 清理已关闭的连接 ID
            for stale_id in list(seen_conns.keys()):
                if stale_id not in active_ids:
                    del seen_conns[stale_id]

            if deltas:
                with con:
                    for host, (cnt, du, dd, max_b) in deltas.items():
                        con.execute(
                            """
                            INSERT INTO daily_host_stats
                                (day, host, conn_count, up_bytes, down_bytes, max_conn_bytes, last_seen)
                            VALUES (?, ?, ?, ?, ?, ?, ?)
                            ON CONFLICT(day, host) DO UPDATE SET
                                conn_count = conn_count + excluded.conn_count,
                                up_bytes = up_bytes + excluded.up_bytes,
                                down_bytes = down_bytes + excluded.down_bytes,
                                max_conn_bytes = MAX(max_conn_bytes, excluded.max_conn_bytes),
                                last_seen = excluded.last_seen
                            """,
                            (day, host, cnt, du, dd, max_b, now_iso),
                        )

            # 每日自动清理超过保留期的旧统计，控制数据库体积
            if day != last_prune_day:
                cutoff = (now - timedelta(days=retain_days)).strftime("%Y-%m-%d")
                with con:
                    con.execute("DELETE FROM daily_host_stats WHERE day < ?", (cutoff,))
                last_prune_day = day

        except Exception as exc:
            print(f"[COLLECT][WARN] poll error: {exc}", file=sys.stderr)

        for _ in range(interval_sec):
            if stop:
                break
            time.sleep(1)

    con.close()
    print("[COLLECT] Stopped cleanly.")
    return 0


# ==================== 2. 智能分析、双 DNS 探测与 Muse 画像导出 (analyze) ====================

def update_private_gist(gist_id: str, token: str, md_text: str, json_text: str) -> str:
    """将脱敏后的行为画像同步到私有 GitHub Gist（仅仓库主与 Muse 可见，绝不暴露到公开仓库）。"""
    payload = json.dumps(
        {
            "files": {
                "brain-digest.md": {"content": md_text},
                "brain-digest.json": {"content": json_text},
            }
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        f"https://api.github.com/gists/{gist_id}",
        data=payload,
        method="PATCH",
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "User-Agent": "FlClash-SmartBrain/2.1",
        },
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        data = json.loads(resp.read().decode("utf-8"))
        return data.get("html_url", "")


def run_analyze(
    days: int,
    heavy_mb: float,
    min_hits: int,
    post_issue: bool,
    sync_gist: bool,
) -> int:
    con = init_db(DB_PATH)
    now = datetime.now(timezone.utc)
    cutoff_day = (now - timedelta(days=days)).strftime("%Y-%m-%d")
    heavy_bytes = int(heavy_mb * 1024 * 1024)

    rows = con.execute(
        """
        SELECT host,
               COUNT(DISTINCT day) AS active_days,
               SUM(conn_count) AS total_conns,
               SUM(up_bytes + down_bytes) AS total_bytes,
               MAX(max_conn_bytes) AS peak_conn_bytes,
               MAX(last_seen) AS last_seen
        FROM daily_host_stats
        WHERE day >= ?
        GROUP BY host
        ORDER BY total_bytes DESC
        """,
        (cutoff_day,),
    ).fetchall()

    print(f"[ANALYZE] Loaded {len(rows)} hosts from last {days} days in {DB_PATH}")

    existing_rules = {k: fetch_rule_set(u) for k, u in EXISTING_RULE_URLS.items()}
    never_direct = (
        set(PROTECTED_NEVER_DIRECT_SUFFIXES)
        | existing_rules["google_play"]
        | existing_rules["ai"]
    )
    all_known = set().union(*existing_rules.values())

    # 读取用户锁定的历史决策（防止自动规则反复与人工纠偏打架）
    locked_hosts = {
        r[0] for r in con.execute("SELECT host FROM rule_decisions WHERE locked = 1").fetchall()
    }

    cn_nets: list[ipaddress.IPv4Network] = []
    auto_direct_subdomains: list[dict] = []
    muse_review_candidates: list[dict] = []

    for host, active_days, total_conns, total_bytes, peak_conn_bytes, last_seen in rows:
        if PRIVACY_RE.search(host):
            continue
        if host in locked_hosts:
            continue

        total_mb = round(total_bytes / (1024 * 1024), 2)
        peak_mb = round(peak_conn_bytes / (1024 * 1024), 2)
        already_direct = matches_suffix(host, existing_rules["direct"])
        already_known = matches_suffix(host, all_known)
        is_protected = matches_suffix(host, never_direct)
        is_control_plane = any(host.startswith(p) for p in CONTROL_PLANE_PREFIXES)

        # 路径 A: 大流量下载子域自动探测中国边缘 CDN（核心：拆下载 CDN 直连，保主站商店代理！）
        if (
            total_bytes >= heavy_bytes
            and not already_direct
            and not is_protected
            and not is_control_plane
        ):
            if not cn_nets:
                cn_nets = load_cn_networks()
            cn_ips, non_cn_ips, has_cn_edge = probe_alidns_cn_edge(host, cn_nets)
            with con:
                con.execute(
                    """
                    INSERT INTO dns_probe_cache (host, cn_ips, non_cn_ips, has_cn_edge, probed_at)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(host) DO UPDATE SET
                        cn_ips = excluded.cn_ips,
                        non_cn_ips = excluded.non_cn_ips,
                        has_cn_edge = excluded.has_cn_edge,
                        probed_at = excluded.probed_at
                    """,
                    (host, ",".join(cn_ips), ",".join(non_cn_ips), int(has_cn_edge), now.isoformat()),
                )

            item = {
                "host": host,
                "total_mb": total_mb,
                "peak_conn_mb": peak_mb,
                "total_conns": total_conns,
                "active_days": active_days,
                "alidns_cn_ips": cn_ips[:4],
                "alidns_non_cn_ips": non_cn_ips[:4],
                "has_cn_edge": has_cn_edge,
            }
            if has_cn_edge:
                auto_direct_subdomains.append(item)
            else:
                # 大流量但无中国节点 -> 交给 Muse 判断是否为海外下载/流媒体/AI
                muse_review_candidates.append({**item, "category_hint": "heavy_overseas"})
            continue

        # 路径 B: 未入库的高频交互域名 -> 导出给云端 Muse AI 大脑做深度推理分类
        if not already_known and (total_conns >= min_hits or total_bytes >= 5 * 1024 * 1024):
            muse_review_candidates.append(
                {
                    "host": host,
                    "total_mb": total_mb,
                    "peak_conn_mb": peak_mb,
                    "total_conns": total_conns,
                    "active_days": active_days,
                    "last_seen": last_seen,
                    "category_hint": "frequent_unknown",
                }
            )

    # 复盘：对比过去已自动拆分直连的域名，最近 7 天是否仍大量漏到 VPS（验证效果）
    prev_decisions = con.execute(
        "SELECT host, action, decided_at FROM rule_decisions WHERE action = 'auto_direct'"
    ).fetchall()
    host_bytes_map = {r[0]: round(r[3] / (1024 * 1024), 2) for r in rows}
    retro_notes: list[str] = []
    for d_host, _act, d_at in prev_decisions:
        recent_mb = host_bytes_map.get(d_host, 0.0)
        status = "✅ 已成功分流直连 (0 MB)" if recent_mb < 1.0 else f"⚠️ 仍有 {recent_mb} MB 经过 VPS，需排查"
        retro_notes.append(f"- `{d_host}` (自 {d_at[:10]}): {status}")

    digest = {
        "generated_at": now.isoformat(),
        "window_days": days,
        "total_hosts_observed": len(rows),
        "auto_split_direct_cdns": auto_direct_subdomains[:20],
        "muse_ai_candidates": muse_review_candidates[:40],
        "retrospective": retro_notes[:20],
    }
    json_text = json.dumps(digest, indent=2, ensure_ascii=False) + "\n"
    DIGEST_JSON.write_text(json_text, encoding="utf-8")

    # 生成人类 & Muse 一眼可读的 Markdown 简报
    md_lines = [
        f"# FlClash VPS 智能行为画像 ({now.strftime('%Y-%m-%d %H:%M UTC')})",
        f"- 观察窗口：最近 {days} 天 | 共观测到 {len(rows)} 个脱敏域名（不含客户端 IP 与私有域）",
        "",
        "## 1. 已通过「阿里 DoH + 中国 IP 库」实测确认的高流量国内边缘下载 CDN（精确拆子域直连）",
    ]
    if not auto_direct_subdomains:
        md_lines.append("- （本期无新增高流量国内边缘 CDN）")
    else:
        for it in auto_direct_subdomains[:15]:
            md_lines.append(
                f"- `direct: {it['host']}`  — {it['total_mb']} MB (单次峰值 {it['peak_conn_mb']} MB, "
                f"{it['total_conns']} 次, 阿里DoH国内IP: `{','.join(it['alidns_cn_ips'])}`)"
            )

    md_lines.append("")
    md_lines.append("## 2. 待 Muse AI 大脑深度推理的高频/大流量未知域名")
    if not muse_review_candidates:
        md_lines.append("- （本期无未分类高频新域名）")
    else:
        for it in muse_review_candidates[:25]:
            md_lines.append(
                f"- `{it['host']}` | {it['total_mb']} MB | 峰值 {it['peak_conn_mb']} MB | "
                f"{it['total_conns']} 次 / {it['active_days']} 天 | 标签: `{it['category_hint']}`"
            )

    md_lines.append("")
    md_lines.append("## 3. 历史自动拆直连效果复盘")
    if not retro_notes:
        md_lines.append("- （暂无历史自动拆分记录）")
    else:
        md_lines.extend(retro_notes[:20])

    md_text = "\n".join(md_lines) + "\n"
    DIGEST_MD.write_text(md_text, encoding="utf-8")
    print(f"[ANALYZE] Wrote {DIGEST_JSON} and {DIGEST_MD}")
    print(f"[ANALYZE] auto_split_direct_cdns={len(auto_direct_subdomains)}, muse_candidates={len(muse_review_candidates)}")

    token = os.environ.get("FLCLASH_ISSUE_TOKEN", "").strip()
    if post_issue and auto_direct_subdomains and token:
        # 仅把通用 CDN 规则提交到公开仓库 Issue 机器人，不含完整浏览画像
        title = f"[SmartBrain Auto-Split] {now.strftime('%Y-%m-%d')} 自动拆出 {len(auto_direct_subdomains)} 个国内边缘下载 CDN"
        body = [
            "由 `azure-jp` 字节级记忆库 + 阿里 DoH / 中国 IP 库实测确认以下大流量下载子域在国内有边缘节点，"
            "已精确拆分为子域名直连（不影响主站商店/登录页走代理）：\n"
        ]
        for it in auto_direct_subdomains[:15]:
            body.append(f"direct: {it['host']}")
        url = create_github_issue(title, "\n".join(body), token)
        print(f"[OK] Submitted auto-split Issue -> {url}")
        with con:
            for it in auto_direct_subdomains[:15]:
                con.execute(
                    """
                    INSERT INTO rule_decisions (host, action, reason, decided_at, locked)
                    VALUES (?, 'auto_direct', ?, ?, 0)
                    ON CONFLICT(host) DO UPDATE SET decided_at = excluded.decided_at
                    """,
                    (it["host"], f"{it['total_mb']}MB + AliDNS CN edge", now.isoformat()),
                )

    gist_id = os.environ.get("FLCLASH_PRIVATE_GIST_ID", "").strip()
    gist_token = os.environ.get("FLCLASH_GIST_TOKEN", "").strip() or token
    if sync_gist and gist_id and gist_token:
        gurl = update_private_gist(gist_id, gist_token, md_text, json_text)
        print(f"[OK] Synced private Muse digest Gist -> {gurl}")

    con.close()
    return 0


def create_github_issue(title: str, body: str, token: str) -> str:
    payload = json.dumps({"title": title, "body": body}).encode("utf-8")
    req = urllib.request.Request(
        f"https://api.github.com/repos/{REPO}/issues",
        data=payload,
        method="POST",
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "User-Agent": "FlClash-SmartBrain/2.0",
        },
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        data = json.loads(resp.read().decode("utf-8"))
        return data.get("html_url", "")


def main() -> int:
    parser = argparse.ArgumentParser(description="FlClash VPS Smart Brain (collector + Dual-DNS analyzer)")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_col = sub.add_parser("collect", help="持续轮询 sing-box 127.0.0.1:9090 记录字节级流量画像")
    p_col.add_argument("--interval", type=int, default=10, help="采样间隔秒（默认 10s）")
    p_col.add_argument("--retain-days", type=int, default=30, help="SQLite 记忆保留天数（默认 30 天）")

    p_ana = sub.add_parser("analyze", help="分析 30 天记忆库、做双 DNS 探测并导出 Muse 画像")
    p_ana.add_argument("--days", type=int, default=7, help="分析最近 N 天（默认 7 天）")
    p_ana.add_argument("--heavy-mb", type=float, default=30.0, help="触发国内边缘 CDN 探测的流量阈值 MB")
    p_ana.add_argument("--min-hits", type=int, default=5, help="进入 Muse 候选画像的最低连接次数")
    p_ana.add_argument("--post-issue", action="store_true", help="高置信下载 CDN 自动提 Issue 触发编译")
    p_ana.add_argument("--sync-gist", action="store_true", help="将行为画像同步到私有 Gist 供 Muse 读取")

    args = parser.parse_args()
    if args.cmd == "collect":
        return run_collector(args.interval, args.retain_days)
    return run_analyze(args.days, args.heavy_mb, args.min_hits, args.post_issue, args.sync_gist)


if __name__ == "__main__":
    raise SystemExit(main())
