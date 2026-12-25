# FlClash Rules (Concord Core)

面向新版 **FlClash（Concord Rust 内核）** 的可持续智能分流方案：
**JS 全局覆写（原生 `type: smart` 智能组） + 社区 `.mrs` 每日自动追新 + 个人托管 `.mrs` 每小时自动同步 + `usage.sqlite` 流量日志反哺闭环**。

> 安全约定：本仓库为公开规则仓，**严禁**存放任何机场订阅链接、节点 IP/密钥、或个人私有域名（本地私有规则请勿提交，`.gitignore` 已默认屏蔽 `rules/local-private.txt`）。

---

## 一、目录结构

| 路径 | 作用 |
| :--- | :--- |
| `override/flclash-concord.js` | **核心覆写脚本**（导入 FlClash 即可接管任意机场与自建 VPS 订阅） |
| `rules/*.txt` | 个人持续维护的纯域名规则源码（push 后由 GitHub Actions 自动编译为 `.mrs`） |
| `dist/mrs/*.mrs` | Actions 自动生成的二进制 `.mrs` 规则集（FlClash 默认每小时自动拉取） |
| `modules/*.stoverride` | Concord 原生支持的热插拔模块（校园网直连、Steam/Epic CDN 直连） |
| `tools/audit_usage.py` | 本机 `usage.sqlite` 只读审计工具：自动发现误走香港的 AI、误走代理的国内/CDN 与新候选域名 |
| `tools/verify_override.mjs` | 本地自动化测试脚本，修改 `flclash-concord.js` 后一键验证语法与边界 |
| `.github/workflows/build-mrs.yml` | GitHub Actions：自动下载最新版 `mihomo` 将 `rules/*.txt` 编译为 `dist/mrs/*.mrs` |

---

## 二、FlClash（Concord 内核）一键接入步骤

1. **确认内核版本**：在 FlClash「设置 → 关于 / 核心状态」确认当前为 Concord 内核。
2. **清空客户端 DNS/TUN 覆写（关键避坑）**：
   进入 FlClash「网络 → 覆写项」，将 **DNS** 与 **TUN** 覆写项保持留空，避免覆盖脚本内置的防 DNS 泄露策略。
3. **导入远程覆写脚本**：
   进入「配置」→ 选中你的订阅 → 打开 **扩展 / 覆写** → 切换为 **脚本模式（Script）** → 通过 URL 导入：
   ```text
   https://raw.githubusercontent.com/likeisall/flclash-rules/main/override/flclash-concord.js
   ```
   *(若直连 GitHub 较慢，可先挂代理导入，或在脚本顶部设置 `GH_PROXY_PREFIX`)*
4. **保存并重新应用配置**：Windows 与 Android 端填入同一个脚本 URL，即可实现多端自动同步。
5. **（可选）模块热插拔**：若某个临时订阅不想启用完整覆写脚本，也可以只在 FlClash「模块」页通过 URL 单独导入 `modules/campus-direct.stoverride` 或 `modules/game-cdn-direct.stoverride`。

---

## 三、策略组架构（开发者全能版）

- **`🚀 日常智能`**：顶层默认出口，默认走 `⚡ 全局智能`（`type: smart`，优先 1x 低倍率节点，按站点自动记优并在节点抽风时无感切换）。
- **`🤖 AI 专用`**：默认走 `🤖 AI 智能`（`type: smart`，**自动严格排除香港 / 澳门 / 大陆 / 俄罗斯节点**），专保 Gemini / Antigravity / OpenAI / Claude / Cursor / OpenCode 等不触发地区风控。
- **`💻 开发与谷歌`**：GitHub / Google / Rust / Crates / NuGet / VS Code CDN / 学术文献库专用组。
- **`🎮 游戏平台`**：Steam / Epic 下载 CDN 已强制直连省流量，商店与登录页默认 `DIRECT`、可一键切代理。
- **`💬 即时通讯` / `🎬 流媒体` / `🐟 漏网之鱼`**：独立细分，按需微调。
- **动态地区 `smart` 子组**：仅根据订阅实际存在的地区动态生成（`🇭🇰 香港` / `🇸🇬 新加坡` / `🇯🇵 日本` / `🇺🇸 美国` / `🇹🇼 台湾` / `🇰🇷 韩国` / `🇪🇺 欧洲及其他`），兼容 4 节点小 VPS 与多地区大机场，同时完整保留有效链式代理（`dialer-proxy`）。

---

## 四、持续智能进化 SOP（越用越准）

1. **定期跑一次流量审计**（只读分析本机 FlClash `usage.sqlite`，不影响运行）：
   ```powershell
   python tools/audit_usage.py --days 14
   ```
2. **按报告一键追加规则**（内置隐私域名拦截，防误泄露私有域名）：
   ```powershell
   python tools/audit_usage.py --add ai +.new-ai-tool.com
   python tools/audit_usage.py --add direct +.some-cn-cdn.com
   ```
3. **验证覆写脚本（若改过 JS）**：
   ```powershell
   node tools/verify_override.mjs
   ```
4. **提交并推送**：
   `git push` 后，GitHub Actions 自动重新编译 `dist/mrs/*.mrs`，电脑和手机端 FlClash 会在下一个刷新周期（默认 1 小时）自动生效。
