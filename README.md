# FlClash Rules (Concord Core · 全云端零本机自动进化版)

面向新版 **FlClash（Concord Rust 内核）** 的可持续智能分流方案——**电脑与手机全端统一，完全不需要在本机运行任何常驻或定时脚本**：
- **Concord 原生 `type: smart` 全局覆写**：按站点自动选优、自动清洗伪节点、保护链式代理、AI 严禁香港节点；
- **手机 Google Play / GMS 规则模式直通**：不再需要为下载 App 切全局模式；
- **GitHub Actions 每日云端多源聚合**：每天自动合并 `DustinWin/ruleset_geodata` 最新 AI 与国内游戏 CDN 规则，自动防冲突编译 `.mrs`；
- **手机 GitHub Issue 10 秒加规则机器人**：遇到任何新域名/冷门站，手机发一条 Issue，Actions 10 秒内自动校验、写入、重编 `.mrs` 并关闭；
- **VPS 代理日志自动反哺（`tools/vps_evolve.py`）**：直接部署在自建 `sing-box` VPS 上，每天只读扫描代理目标域名，自动抓出电脑/手机误跑上 VPS 浪费流量的国内/CDN 域名并回流到直连规则。

> 安全约定：本仓库为公开规则仓，**严禁**存放任何机场订阅链接、节点 IP/密钥、或个人私有域名（Issue 机器人与 VPS 反哺脚本均内置隐私域名强拦截）。

---

## 一、核心设计：底层极致细，前台极致简

FlClash 界面中**只露出 2 个真正节点池不同的策略组**，其余 `type: smart` 自动优选引擎与地区组均标记 `hidden: true` 在后台运行（点开可见组仍可随时手动切地区或单节点）：

- **`🚀 智能代理`**：默认走隐藏的 `⚡ 自动优选`（合并 VLESS / Hy2 / Trojan / IPv4 / IPv6 在同一 Smart 池内，由 Concord 按每个网站实时学习最优协议与节点），统一承接 Play 商店/GMS、GitHub、Google、Steam/Epic 商店、YouTube、Telegram 及海外兜底。
- **`🤖 AI 洁净`**：默认走隐藏的 `🤖 AI 自动`（严格排除香港 / 澳门 / 大陆 / 俄罗斯节点），专保 Gemini / Antigravity / OpenAI / Claude / Cursor 等零地区风控。

---

## 二、FlClash（Concord 内核）一键接入步骤

1. **清空客户端 DNS / TUN 覆写（关键）**：
   进入 FlClash「网络 → 覆写项」，保持 **DNS** 与 **TUN** 覆写项为空，避免覆盖脚本防 DNS 泄露与 Google Play 远端解析策略。
2. **电脑与手机导入同一个远程脚本 URL**：
   进入「配置」→ 选中订阅 → **扩展 / 覆写** → **脚本模式（Script）** → **通过 URL 导入**：
   ```text
   https://raw.githubusercontent.com/likeisall/flclash-rules/main/override/flclash-concord.js
   ```
3. **保存并重新应用配置 / 重启核心**即可生效。

---

## 二、为什么手机 Play 商店规则模式下不再需要开全局？

1. **Android 包名级直通**：`com.android.vending`（Play 商店）、`com.google.android.gms`（GMS）、`com.google.android.gsf` 直接走 `💻 开发与谷歌`，压在 `cn_domain` 与去广告规则之前；
2. **Play CDN 提权**：`+.xn--ngstr-lra8j.com`、`+.gvt1~3.com`、`+.dl.google.com`、`+.services.googleapis.cn`、`+.googleapis.cn`、`+.mtalk.google.com` 独立成 `google-play-custom.mrs`，并叠加 `MetaCubeX/google-play.mrs`；
3. **DNS 防国内劫持**：在 `dns.nameserver-policy` 中显式锁定上述域名走远端 DoH（`dns.google` / `cloudflare-dns.com`），不再被国内 DNS 解析到不可用的国内 IP；
4. **QUIC 自动回落 TCP**：阻断 Google Play 下载 CDN 与 YouTube 视频内层 UDP 443 (QUIC)，强制走稳定 TCP HTTPS，解决校园网或弱 UDP 节点下一直转圈的问题。

---

## 三、零本机持续进化怎么用？

### 1. 日常全自动（零操作）
- **GitHub Actions 每日 04:00 (BJT)** 自动执行 `tools/build_rules.py`，把社区最新 AI / 国内游戏 CDN 规则与你的基线合并去重（自动剔除可能误伤 Play/AI 的冲突项），编译更新 `dist/mrs/*.mrs`；
- **VPS 每日自动反哺**：部署在 `sing-box` VPS 上的 `tools/vps_evolve.py` 每天扫描过去 24h 目标域名，自动发现电脑+手机误跑上 VPS 的国内/CDN 域名并提交给 Issue 机器人自动合入直连。

### 2. 手机 10 秒临时微调（GitHub Issue 机器人）
如果你在手机或电脑上遇到某个新站需要指定分流，**不用开电脑、不用敲命令**，直接在本仓库新建一个 Issue（仅仓库所有者 `likeisall` 生效），在标题或正文按行写：
```text
ai: +.new-ai-tool.com
play: +.new-google-cdn.com
dev: +.new-dev-site.dev
direct: +.some-cn-cdn.com
proxy: +.some-overseas-site.com
whitelist: +.false-positive-site.com
remove: +.old-domain.com
```
GitHub Actions 会在 ~10 秒内自动校验、防隐私拦截、更新 `rules/*.txt`、重编 `dist/mrs/*.mrs` 并回复关闭 Issue；电脑和手机 FlClash 会在下一个刷新周期（默认 1 小时，也可在客户端点一下更新规则集立刻生效）自动同步。
