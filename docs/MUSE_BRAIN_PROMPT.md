# Muse 云端 AI 决策大脑接入指南（零本机运行）

本仓库已经把「感官采集 + 记忆库 + 实测探测」跑在 `azure-jp` VPS 上，把「编译 `.mrs` + 多端下发」跑在 GitHub Actions 上。
**Muse（云端 AI Agent）** 只需要每周（或每 3 天）定时执行一次，读取 VPS 产出的行为画像并动用真正的 AI 推理能力来持续进化规则。

---

## 一、三端分工（全云端铁三角）

1. **`azure-jp` VPS（24h 感知与记忆层）**
   - `flclash-brain-collector.service`：每 10 秒读取本机回环 `127.0.0.1:9090/connections`，把每个域名的真实字节数、单次峰值体积、连接数写入 `/var/lib/flclash-brain/memory.sqlite`（保留 30 天，不记客户端 IP）。
   - `flclash-evolve.timer`（每天 04:30 BJT）：
     - 对高流量子域（≥30 MB）自动做「阿里 DoH + 中国 IP CIDR」实测，确认国内有边缘 CDN 的精确子域直接拆去直连（不影响主站商店/登录走代理）；
     - 产出脱敏后的 `/var/lib/flclash-brain/brain-digest.json` 和 `brain-digest.md`。
2. **Muse（云端 AI 推理层）**
   - 定时读取你的**私有 GitHub Gist**（`brain-digest.md` / `brain-digest.json`，隐私彻底隔离，绝不发到公开仓库）；
   - 联网研判陌生高频/大流量域名属于什么产品、是否需要按**“商店/登录/API 走代理 + 下载/静态 CDN 拆直连”**拆分、是否是新兴 AI 平台需要锁入非港 `ai-custom`、以及复盘历史改动是否真正降低了 VPS 流量；
   - 只把脱敏后的通用规则往公开仓 `likeisall/flclash-rules` 提一条标准规则 Issue（或直接改 `rules/*.txt`）。
3. **GitHub Actions（自动校验与分发层）**
   - 10 秒自动校验隐私红线 + 合并上游规则 + 编译 `dist/mrs/*.mrs`，电脑与手机 FlClash 自动同步生效。

---

## 二、直接复制到 Muse 定时任务的 Prompt

将下面这段指令直接放进 Muse 的定时任务（建议：**每周日 22:00** 或 **每 3 天一次**）：

```text
你是我的 FlClash (Concord 内核) 云端智能分流架构师，负责维护 GitHub 仓库 likeisall/flclash-rules，让我的分流规则越用越无感、越用越聪明。

请按以下步骤执行本次进化：
1. 读取最新一期流量行为画像（我的私有 GitHub Gist 中的 `brain-digest.md` / `brain-digest.json`，或直接读取 VPS `/var/lib/flclash-brain/brain-digest.md`），同时读取仓库 `likeisall/flclash-rules` 当前的 `rules/*.txt` 与最近 5 次提交记录，了解上次改了什么以及复盘效果。
2. 对画像里出现的每个高频（>=5 次）或大流量（>=20 MB）未分类域名，联网核查它的真实用途、所属服务与架构角色，严格遵循以下「智能无感分流原则」：
   - **同服务按用途拆分（最核心）**：商店、社区、登录、账号、API、鉴权子域（如 store.* / login.* / api.*）走代理确保秒开不卡顿；大文件下载、安装包分发、音视频回源 CDN 子域只要在国内有可用边缘节点，就精确按子域名拆到 `direct-custom.txt` 直连省流量，绝不一刀切破坏主站。
   - **AI 与编程助手强保护**：任何新出现的 AI 模型、AI IDE、推理 API、Agent 平台域名，一律归入 `ai-custom.txt`（锁死非港洁净 Smart 组，防地区风控）。
   - **Google Play / Android GMS 绝不误伤**：任何 Google / Play / Android 下载与验证域名绝不放进 `direct-custom.txt`，若发现新的 Play/GMS 域名放进 `google-play-custom.txt`。
   - **开发与学术**：新的代码托管、包管理仓库、文档、论文库归入 `dev-custom.txt`。
   - **严守公开仓库隐私红线**：任何疑似个人私有域名（duckdns / workers.dev / pages.dev / ts.net / 个人 ddns / 机场域名 / 局域网）绝对跳过，不得写入仓库。
3. 精简与自省：如果发现 `rules/*.txt` 中存在冗余重复条目或明显冲突条目，一并提出清理 (`remove:`)。
4. 输出方式：
   - 若本次有高置信度的新增或清理建议，直接在仓库 `likeisall/flclash-rules` 新建一条 Issue（正文每行用 `ai:` / `dev:` / `direct:` / `play:` / `proxy:` / `whitelist:` / `remove:` 指令格式，并附 1 句简明理由），触发仓库自动校验并编译 `.mrs`；
   - 若本期没有值得调整的高置信度域名，静默记录“本期无需调整”即可，不要为了改而改。
```
