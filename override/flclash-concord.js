/**
 * FlClash (Concord Core) 开发者全能版智能分流覆写脚本 v2
 *
 * 仓库: https://github.com/likeisall/flclash-rules
 * 适配: FlClash (Concord Rust 内核，原生支持 type: "smart" 智能组、.mrs 规则集、Android/Windows 进程规则)
 *
 * 核心特性:
 *  1. 彻底根治手机 Google Play 商店规则模式卡下载：
 *     - Android 包名直通 (com.android.vending / com.google.android.gms / com.google.android.gsf)
 *     - Play CDN (xn--ngstr-lra8j.com / gvt1~3.com / services.googleapis.cn 等) 提权到 cn_domain 之前
 *     - DNS 强制远端 DoH 解析上述域名，防止国内 DNS 劫持返回不可用国内 IP
 *     - 可选阻断 Google 下载/视频 QUIC (UDP 443) 自动回落 TCP HTTPS，避免校园网/弱 UDP 节点卡转圈
 *  2. 智能清洗机场伪节点/公告节点，保留有效链式代理 (dialer-proxy) 并按最终出口归类
 *  3. 原生 type: "smart" 策略组：日常组优先低倍率节点；AI 专组严格排除香港/大陆/俄罗斯节点
 *  4. 兼容多地区机场与 4 节点小 VPS，动态裁剪空地区组，绝不报错
 *  5. 云端每日自动聚合上游新规则 + 个人 .mrs 每小时热更新，电脑和手机完全零本机维护
 *
 * 客户端设置提醒:
 *  - FlClash「网络 -> 覆写项」中的 DNS 与 TUN 覆写请保持留空，以免覆盖脚本防 DNS 泄露配置。
 */

// ==================== 用户可调配置 ====================

const CUSTOM_REPO = "likeisall/flclash-rules";
const CUSTOM_BRANCH = "main";
const CUSTOM_FORMAT = "mrs"; // "mrs" (推荐) 或 "text"
const GH_PROXY_PREFIX = ""; // 如拉取慢可改为 "https://ghfast.top/"

const ENABLE_ADBLOCK = true;
const PREFER_LOW_RATE_FOR_DAILY = true;

// 阻断 Google Play 下载 CDN 与 YouTube 视频的 UDP 443 (QUIC)，强制回落稳定 TCP HTTPS
// 不影响语音通话、游戏联机或 Hysteria2 代理外层传输
const FORCE_TCP_FOR_GOOGLE_DOWNLOAD = true;

const HEALTH_CHECK_URL = "https://www.gstatic.com/generate_204";
const HEALTH_CHECK_INTERVAL = 300;

// ==================== 规则源构造 ====================

function ghRaw(repo, branch, path) {
  return `${GH_PROXY_PREFIX}https://raw.githubusercontent.com/${repo}/${branch}/${path}`;
}

function customRuleUrl(name) {
  const dir = CUSTOM_FORMAT === "mrs" ? `dist/mrs/${name}.mrs` : `dist/text/${name}.txt`;
  return ghRaw(CUSTOM_REPO, CUSTOM_BRANCH, dir);
}

function metaGeosite(name) {
  return ghRaw("MetaCubeX/meta-rules-dat", "meta", `geo/geosite/${name}.mrs`);
}

function metaGeoip(name) {
  return ghRaw("MetaCubeX/meta-rules-dat", "meta", `geo/geoip/${name}.mrs`);
}

// ==================== 节点清洗与分类 ====================

const SPAM_NODE_REGEX =
  /剩余|流量|到期|重置|过期|官网|网址|建议|套餐|客服|通知|公告|群组|频道|更新|订阅|失联|防丢失|放丢失|地址|教程|邀请|返利|工单|续费|expire|traffic|reset|website|official|notice|status/i;

const HIGH_RATE_REGEX =
  /(?:^|[^\d.])([2-9](?:\.\d+)?|[1-9]\d+(?:\.\d+)?)\s*(?:x|X|倍)(?:$|[^\w])/;

const AI_BLOCKED_REGION_REGEX =
  /香港|港|澳门|中国|大陆|回国|俄罗斯|莫斯科|HK|Hong\s*Kong|MO|Macau|CN|China|RU|Russia|🇭🇰|🇲🇴|🇨🇳|🇷🇺/i;

const REGION_DEFS = [
  {
    key: "HK",
    name: "🇭🇰 香港节点",
    textRegex: /香港|港|\bHK\b|Hong\s*Kong/i,
    flagRegex: /🇭🇰/,
  },
  {
    key: "SG",
    name: "🇸🇬 新加坡节点",
    textRegex: /新加坡|狮城|坡县|\bSG\b|Singapore/i,
    flagRegex: /🇸🇬/,
  },
  {
    key: "JP",
    name: "🇯🇵 日本节点",
    textRegex: /日本|东京|大阪|埼玉|\bJP\b|Japan|Tokyo|Osaka/i,
    flagRegex: /🇯🇵/,
  },
  {
    key: "US",
    name: "🇺🇸 美国节点",
    textRegex: /美国|美西|美东|洛杉矶|硅谷|圣何塞|西雅图|纽约|达拉斯|芝加哥|\bUS\b|\bUSA\b|United\s*States/i,
    flagRegex: /🇺🇸/,
  },
  {
    key: "TW",
    name: "🇹🇼 台湾节点",
    textRegex: /台湾|台北|新北|彰化|\bTW\b|Taiwan|Taipei/i,
    flagRegex: /🇹🇼/,
  },
  {
    key: "KR",
    name: "🇰🇷 韩国节点",
    textRegex: /韩国|首尔|春川|\bKR\b|Korea|Seoul/i,
    flagRegex: /🇰🇷/,
  },
  {
    key: "EU",
    name: "🇪🇺 欧洲及其他",
    textRegex: /英国|伦敦|德国|法兰克福|法国|巴黎|荷兰|阿姆斯特丹|瑞士|瑞典|芬兰|挪威|加拿大|澳洲|澳大利亚|印度|土耳其|阿根廷|巴西|\bUK\b|\bGB\b|\bDE\b|\bFR\b|\bNL\b|\bCA\b|\bAU\b|\bEU\b|Europe/i,
    flagRegex: /🇬🇧|🇩🇪|🇫🇷|🇳🇱|🇨🇭|🇸🇪|🇫🇮|🇨🇦|🇦🇺|🇮🇳|🇹🇷|🇦🇷|🇧🇷|🇪🇺/,
  },
];

function getExitLabel(name) {
  const arrowParts = name.split(/→|->|=>/);
  if (arrowParts.length > 1) {
    const tail = arrowParts[arrowParts.length - 1].trim();
    if (tail) return tail;
  }
  return name;
}

function classifyRegion(proxyName) {
  const exitLabel = getExitLabel(proxyName);
  for (const def of REGION_DEFS) {
    if (def.textRegex.test(exitLabel)) return def.key;
  }
  if (exitLabel !== proxyName) {
    for (const def of REGION_DEFS) {
      if (def.textRegex.test(proxyName)) return def.key;
    }
  }
  for (const def of REGION_DEFS) {
    if (def.flagRegex.test(proxyName)) return def.key;
  }
  return "OTHER";
}

function isAiSafeProxy(proxyName) {
  const exitLabel = getExitLabel(proxyName);
  const region = classifyRegion(proxyName);
  if (region === "HK") return false;
  if (["SG", "JP", "US", "TW", "KR", "EU"].includes(region)) {
    return !/俄罗斯|莫斯科|中国|大陆|回国|澳门|\bRU\b|\bCN\b|\bMO\b/i.test(exitLabel);
  }
  return !AI_BLOCKED_REGION_REGEX.test(exitLabel);
}

function cleanProxies(rawProxies) {
  if (!Array.isArray(rawProxies) || rawProxies.length === 0) return [];

  const seen = new Set();
  const cleaned = [];

  for (const item of rawProxies) {
    if (!item || typeof item !== "object" || !item.name) continue;
    const name = String(item.name).trim();
    if (!name || SPAM_NODE_REGEX.test(name)) continue;
    if (seen.has(name)) continue;
    seen.add(name);

    const p = Object.assign({}, item, { name });
    const pType = String(p.type || "").toLowerCase();
    // 1) 为支持 TLS 指纹的 TCP 代理补全 chrome 指纹（若订阅未指定）
    if (
      (pType === "vless" || pType === "vmess" || pType === "trojan") &&
      !p["client-fingerprint"]
    ) {
      p["client-fingerprint"] = "chrome";
    }
    // 2) 为原生 UDP/QUIC 协议显式开启 udp: true（兼容自建 Hy2/TUIC 未写 udp 字段的情况）
    if (
      (pType === "hysteria2" || pType === "hysteria" || pType === "tuic" || pType === "wireguard") &&
      p.udp === undefined
    ) {
      p.udp = true;
    }
    cleaned.push(p);
  }

  const validNames = new Set(cleaned.map((p) => p.name));
  for (const p of cleaned) {
    if (p["dialer-proxy"] && !validNames.has(p["dialer-proxy"])) {
      delete p["dialer-proxy"];
    }
  }

  return cleaned;
}

// ==================== 策略组构造（Concord 原生 smart） ====================

function makeSmartGroup(name, proxies) {
  return {
    name,
    type: "smart",
    proxies,
    url: HEALTH_CHECK_URL,
    interval: HEALTH_CHECK_INTERVAL,
    lazy: false,
  };
}

function makeSelectGroup(name, proxies) {
  return {
    name,
    type: "select",
    proxies,
  };
}

function uniqueList(arr) {
  return Array.from(new Set(arr.filter(Boolean)));
}

function buildProxyGroups(proxies) {
  const allNames = proxies.map((p) => p.name);
  const lowRateNames = allNames.filter((n) => !HIGH_RATE_REGEX.test(n));
  const dailyPool =
    PREFER_LOW_RATE_FOR_DAILY && lowRateNames.length >= 2 ? lowRateNames : allNames;

  const regionBuckets = {};
  for (const def of REGION_DEFS) regionBuckets[def.key] = [];
  const otherBucket = [];

  for (const name of allNames) {
    const key = classifyRegion(name);
    if (regionBuckets[key]) {
      regionBuckets[key].push(name);
    } else {
      otherBucket.push(name);
    }
  }
  if (otherBucket.length > 0) {
    regionBuckets.EU.push(...otherBucket);
  }

  const regionGroups = [];
  const activeRegionGroupNames = [];
  const aiSafeRegionGroupNames = [];

  for (const def of REGION_DEFS) {
    const members = regionBuckets[def.key];
    if (members.length > 0) {
      regionGroups.push(makeSmartGroup(def.name, members));
      activeRegionGroupNames.push(def.name);
      if (def.key !== "HK") {
        aiSafeRegionGroupNames.push(def.name);
      }
    }
  }

  const aiSafeNames = allNames.filter(isAiSafeProxy);
  const aiPool = aiSafeNames.length > 0 ? aiSafeNames : allNames;

  // 按传输协议特性动态构建协议 Smart 组（仅当存在多协议或 IPv6 节点时生成，绝不建空组）
  const tcpStableNames = proxies
    .filter((p) => ["vless", "trojan", "vmess", "anytls", "naive"].includes(String(p.type || "").toLowerCase()))
    .map((p) => p.name);
  const udpFastNames = proxies
    .filter((p) => ["hysteria2", "hysteria", "tuic"].includes(String(p.type || "").toLowerCase()))
    .map((p) => p.name);
  const ipv6Names = allNames.filter((n) => /(?:^|[^\w])(?:ipv6|v6)(?:$|[^\w\d])/i.test(n));

  const protocolGroups = [];
  const protocolGroupNames = [];
  const hasTcpGroup = tcpStableNames.length > 0 && tcpStableNames.length < allNames.length;
  const hasUdpGroup = udpFastNames.length > 0 && udpFastNames.length < allNames.length;
  const hasIpv6Group = ipv6Names.length > 0;

  if (hasTcpGroup) {
    protocolGroups.push(makeSmartGroup("🛡️ TCP 稳态", tcpStableNames));
    protocolGroupNames.push("🛡️ TCP 稳态");
  }
  if (hasUdpGroup) {
    protocolGroups.push(makeSmartGroup("⚡ UDP 极速", udpFastNames));
    protocolGroupNames.push("⚡ UDP 极速");
  }
  if (hasIpv6Group) {
    protocolGroups.push(makeSmartGroup("🌐 IPv6 专线", ipv6Names));
    protocolGroupNames.push("🌐 IPv6 专线");
  }

  // AI 专用备选协议组仅保留不含香港节点的稳态集合
  const aiSafeTcpNames = tcpStableNames.filter(isAiSafeProxy);
  const aiTcpGroupName =
    aiSafeTcpNames.length > 0 && aiSafeTcpNames.length < aiPool.length ? "🤖 AI 稳态(TCP)" : null;
  if (aiTcpGroupName) {
    protocolGroups.push(makeSmartGroup(aiTcpGroupName, aiSafeTcpNames));
  }

  const coreGroups = [
    makeSelectGroup(
      "🚀 日常智能",
      uniqueList(["⚡ 全局智能", ...protocolGroupNames, ...activeRegionGroupNames, "🎯 手动选节点", "DIRECT"])
    ),
    makeSmartGroup("⚡ 全局智能", dailyPool),
    makeSelectGroup(
      "🤖 AI 专用",
      uniqueList(["🤖 AI 智能", aiTcpGroupName, ...aiSafeRegionGroupNames, "🎯 手动选节点"])
    ),
    makeSmartGroup("🤖 AI 智能", aiPool),
    makeSelectGroup(
      "💻 开发与谷歌",
      uniqueList(["⚡ 全局智能", "🤖 AI 智能", ...protocolGroupNames, ...activeRegionGroupNames, "DIRECT"])
    ),
    makeSelectGroup(
      "💬 即时通讯",
      uniqueList(["⚡ 全局智能", hasTcpGroup ? "🛡️ TCP 稳态" : null, ...activeRegionGroupNames, "🎯 手动选节点"])
    ),
    makeSelectGroup(
      "🎬 流媒体",
      uniqueList([hasUdpGroup ? "⚡ UDP 极速" : null, "⚡ 全局智能", hasIpv6Group ? "🌐 IPv6 专线" : null, ...activeRegionGroupNames, "DIRECT"])
    ),
    makeSelectGroup(
      "🎮 游戏平台",
      uniqueList(["⚡ 全局智能", ...protocolGroupNames, ...activeRegionGroupNames, "DIRECT"])
    ),
    makeSelectGroup(
      "🐟 漏网之鱼",
      uniqueList(["🚀 日常智能", "DIRECT", "⚡ 全局智能", ...protocolGroupNames, ...activeRegionGroupNames])
    ),
    makeSelectGroup("🎯 手动选节点", allNames),
  ];

  return [...coreGroups, ...protocolGroups, ...regionGroups];
}

// ==================== Rule Providers（云端聚合 .mrs + 上游 .mrs） ====================

function buildRuleProviders() {
  const customFmt = CUSTOM_FORMAT === "mrs" ? "mrs" : "text";
  const customExt = customFmt === "mrs" ? "mrs" : "txt";

  const customProvider = (name) => ({
    type: "http",
    behavior: "domain",
    format: customFmt,
    url: customRuleUrl(name),
    path: `./ruleset/custom_${name}.${customExt}`,
    interval: 3600,
  });

  const mrsDomain = (file) => ({
    type: "http",
    behavior: "domain",
    format: "mrs",
    url: metaGeosite(file),
    path: `./ruleset/geosite_${file.replace(/[^a-zA-Z0-9_-]/g, "_")}.mrs`,
    interval: 86400,
  });

  const mrsIp = (file) => ({
    type: "http",
    behavior: "ipcidr",
    format: "mrs",
    url: metaGeoip(file),
    path: `./ruleset/geoip_${file.replace(/[^a-zA-Z0-9_-]/g, "_")}.mrs`,
    interval: 86400,
  });

  const providers = {
    // 个人 + 云端每日聚合规则集（每小时自动同步）
    custom_direct: customProvider("direct-custom"),
    custom_google_play: customProvider("google-play-custom"),
    custom_ai: customProvider("ai-custom"),
    custom_dev: customProvider("dev-custom"),
    custom_proxy: customProvider("proxy-custom"),
    custom_reject_whitelist: customProvider("reject-whitelist"),

    // 上游社区 .mrs 规则集（每日自动追新）
    private_domain: mrsDomain("private"),
    private_ip: mrsIp("private"),
    cn_domain: mrsDomain("cn"),
    cn_ip: mrsIp("cn"),
    geolocation_not_cn: mrsDomain("geolocation-!cn"),

    ai_global: mrsDomain("category-ai-!cn"),
    openai: mrsDomain("openai"),
    anthropic: mrsDomain("anthropic"),
    google_gemini: mrsDomain("google-gemini"),

    google_play: mrsDomain("google-play"),
    github: mrsDomain("github"),
    google_domain: mrsDomain("google"),
    google_ip: mrsIp("google"),
    scholar: mrsDomain("category-scholar-!cn"),

    telegram_domain: mrsDomain("telegram"),
    telegram_ip: mrsIp("telegram"),
    youtube: mrsDomain("youtube"),
    netflix: mrsDomain("netflix"),
    bilibili: mrsDomain("bilibili"),

    microsoft_cn: mrsDomain("microsoft@cn"),
    apple_cn: mrsDomain("apple@cn"),
    steam_cn: mrsDomain("steam@cn"),
    steam: mrsDomain("steam"),
    epicgames: mrsDomain("epicgames"),
  };

  if (ENABLE_ADBLOCK) {
    providers.ads = mrsDomain("category-ads-all");
  }

  return providers;
}

// ==================== 分流规则编排（高优先级在前） ====================

function buildRules() {
  const rules = [
    // 1. 局域网与私有地址（最高优先级，绝不走代理）
    "RULE-SET,private_domain,DIRECT",
    "RULE-SET,private_ip,DIRECT,no-resolve",
    "DOMAIN-SUFFIX,local,DIRECT",
    "IP-CIDR,127.0.0.0/8,DIRECT,no-resolve",
    "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve",
    "IP-CIDR,172.16.0.0/12,DIRECT,no-resolve",
    "IP-CIDR,192.168.0.0/16,DIRECT,no-resolve",
    "IP-CIDR,100.64.0.0/10,DIRECT,no-resolve",
    "IP-CIDR6,fc00::/7,DIRECT,no-resolve",
    "IP-CIDR6,fe80::/10,DIRECT,no-resolve",

    // 2. 进程 / Android 包名级直通规则（彻底告别规则模式下被迫开全局）
    // 2a. Windows 大流量下载器强制直连省流量
    "PROCESS-NAME,NeatDM.exe,DIRECT",
    "PROCESS-NAME,qbittorrent.exe,DIRECT",
    "PROCESS-NAME,BaiduNetdisk.exe,DIRECT",
    "PROCESS-NAME,Thunder.exe,DIRECT",
    // 2b. Android 国内核心高频 App 包名级直连（防误走代理、零 DNS 抖动、省电）
    "PROCESS-NAME,com.tencent.mm,DIRECT",
    "PROCESS-NAME,com.tencent.mobileqq,DIRECT",
    "PROCESS-NAME,com.eg.android.AlipayGphone,DIRECT",
    "PROCESS-NAME,tv.danmaku.bili,DIRECT",
    "PROCESS-NAME,com.ss.android.ugc.aweme,DIRECT",
    "PROCESS-NAME,com.xingin.xhs,DIRECT",
    "PROCESS-NAME,com.taobao.taobao,DIRECT",
    "PROCESS-NAME,com.jingdong.app.mall,DIRECT",
    "PROCESS-NAME,com.sankuai.meituan,DIRECT",
    "PROCESS-NAME,com.netease.cloudmusic,DIRECT",
    "PROCESS-NAME,com.autonavi.minimap,DIRECT",
    // 2c. Android Google Play 商店与 GMS 框架直通代理（无论 CDN 域名怎么变都不会被 cn 截胡）
    "PROCESS-NAME,com.android.vending,💻 开发与谷歌",
    "PROCESS-NAME,com.google.android.gms,💻 开发与谷歌",
    "PROCESS-NAME,com.google.android.gsf,💻 开发与谷歌",
    // 2d. Android 高频海外 AI / 开发 / 通讯 / 社区 / 流媒体 App 包名兜底
    "PROCESS-NAME,com.google.android.apps.bard,🤖 AI 专用",
    "PROCESS-NAME,com.openai.chatgpt,🤖 AI 专用",
    "PROCESS-NAME,com.anthropic.claude,🤖 AI 专用",
    "PROCESS-NAME,ai.perplexity.app.android,🤖 AI 专用",
    "PROCESS-NAME,com.github.android,💻 开发与谷歌",
    "PROCESS-NAME,org.telegram.messenger,💬 即时通讯",
    "PROCESS-NAME,org.telegram.messenger.web,💬 即时通讯",
    "PROCESS-NAME,com.google.android.youtube,🎬 流媒体",
    "PROCESS-NAME,com.discord,🚀 日常智能",
    "PROCESS-NAME,com.twitter.android,🚀 日常智能",
    "PROCESS-NAME,com.reddit.frontpage,🚀 日常智能",
  ];

  // 3. Google Play 下载 CDN 与 YouTube 视频阻断内层 QUIC，强制回落稳定 TCP HTTPS
  if (FORCE_TCP_FOR_GOOGLE_DOWNLOAD) {
    rules.push(
      "AND,((NETWORK,UDP),(DST-PORT,443),(DOMAIN-SUFFIX,xn--ngstr-lra8j.com)),REJECT",
      "AND,((NETWORK,UDP),(DST-PORT,443),(DOMAIN-SUFFIX,gvt1.com)),REJECT",
      "AND,((NETWORK,UDP),(DST-PORT,443),(DOMAIN-SUFFIX,gvt2.com)),REJECT",
      "AND,((NETWORK,UDP),(DST-PORT,443),(DOMAIN-SUFFIX,googlevideo.com)),REJECT"
    );
  }

  rules.push(
    // 4. Google Play / GMS 域名最高优先直通（压在 direct-custom、ads、cn_domain 之前防误伤）
    "RULE-SET,custom_google_play,💻 开发与谷歌",
    "RULE-SET,google_play,💻 开发与谷歌",

    // 5. 个人与云端聚合自定义规则
    "RULE-SET,custom_direct,DIRECT",
    "RULE-SET,custom_ai,🤖 AI 专用",
    "RULE-SET,custom_dev,💻 开发与谷歌",
    "RULE-SET,custom_proxy,🚀 日常智能",

    // 6. 去广告防误杀白名单 -> 去广告拦截
    "RULE-SET,custom_reject_whitelist,DIRECT"
  );

  if (ENABLE_ADBLOCK) {
    rules.push("RULE-SET,ads,REJECT");
  }

  rules.push(
    // 7. AI 上游规则集（强锁非港洁净 AI 组）
    "RULE-SET,google_gemini,🤖 AI 专用",
    "RULE-SET,openai,🤖 AI 专用",
    "RULE-SET,anthropic,🤖 AI 专用",
    "RULE-SET,ai_global,🤖 AI 专用",

    // 8. 开发、谷歌与学术文献
    "RULE-SET,github,💻 开发与谷歌",
    "RULE-SET,scholar,💻 开发与谷歌",
    "RULE-SET,youtube,🎬 流媒体",
    "RULE-SET,netflix,🎬 流媒体",
    "RULE-SET,google_domain,💻 开发与谷歌",

    // 9. 即时通讯
    "RULE-SET,telegram_domain,💬 即时通讯",
    "RULE-SET,telegram_ip,💬 即时通讯,no-resolve",

    // 10. 游戏平台（CN 下载已由 direct-custom + games-cn 直连，商店页默认直连可一键切代理）
    "RULE-SET,steam_cn,DIRECT",
    "RULE-SET,steam,🎮 游戏平台",
    "RULE-SET,epicgames,🎮 游戏平台",

    // 11. 国内高频服务直连
    "RULE-SET,bilibili,DIRECT",
    "RULE-SET,microsoft_cn,DIRECT",
    "RULE-SET,apple_cn,DIRECT",
    "RULE-SET,cn_domain,DIRECT",

    // 12. 已知海外域名走日常智能
    "RULE-SET,geolocation_not_cn,🚀 日常智能",

    // 13. IP 段兜底判断（no-resolve 避免提前触发本地 DNS 解析泄露）
    "RULE-SET,google_ip,💻 开发与谷歌,no-resolve",
    "RULE-SET,cn_ip,DIRECT,no-resolve",

    // 14. 最终兜底
    "MATCH,🐟 漏网之鱼"
  );

  return rules;
}

// ==================== 防 DNS 泄露与域名嗅探 ====================

function buildDnsConfig() {
  const domesticDns = [
    "https://dns.alidns.com/dns-query",
    "https://doh.pub/dns-query",
  ];
  const remoteDns = [
    "https://dns.google/dns-query",
    "https://cloudflare-dns.com/dns-query",
  ];

  return {
    enable: true,
    ipv6: true,
    "prefer-h3": false,
    "use-system-hosts": true,
    "respect-rules": true,
    "enhanced-mode": "fake-ip",
    "fake-ip-range": "198.18.0.1/16",
    "fake-ip-filter-mode": "blacklist",
    "fake-ip-filter": [
      "*.lan",
      "*.local",
      "*.localhost",
      "localhost.ptlogin2.qq.com",
      "+.tust.edu.cn",
      "+.edu.cn",
      "+.ts.net",
      "+.tailscale.com",
      "+.msftconnecttest.com",
      "+.msftncsi.com",
      "+.cmbchina.com",
      "+.icbc.com.cn",
      "+.ccb.com",
      "+.abchina.com",
      "+.boc.cn",
      "+.alipay.com",
      "+.alipayobjects.com",
      "+.tenpay.com",
      "time.*.com",
      "time.*.gov",
      "time.*.edu.cn",
      "time.*.apple.com",
      "ntp.*.com",
      "+.pool.ntp.org",
      "+.stun.*.*",
      "+.stun.*.*.*",
      "+.steamcontent.com",
      "+.steamserver.net",
      "+.steamchina.com",
      "+.battlenet.com.cn",
      "+.wotgame.cn",
      "+.wggames.cn",
      "+.wowsgame.cn",
      "+.wargaming.net",
    ],
    "default-nameserver": ["223.5.5.5", "119.29.29.29"],
    "proxy-server-nameserver": domesticDns,
    "direct-nameserver": domesticDns,
    nameserver: remoteDns,
    "nameserver-policy": {
      // 显式锁定 Google Play / GMS / .googleapis.cn 走远端 DNS，防止国内 DNS 返回不可用国内 IP
      "+.xn--ngstr-lra8j.com": remoteDns,
      "+.gvt1.com": remoteDns,
      "+.gvt2.com": remoteDns,
      "+.gvt3.com": remoteDns,
      "+.dl.google.com": remoteDns,
      "+.services.googleapis.cn": remoteDns,
      "+.googleapis.cn": remoteDns,
      "+.gstatic.cn": remoteDns,
      "+.play.googleapis.com": remoteDns,
      "+.android.clients.google.com": remoteDns,
      "+.mtalk.google.com": remoteDns,
      "rule-set:custom_google_play,google_play,custom_ai": remoteDns,
      // 国内与校园网走国内 DoH
      "rule-set:private_domain,cn_domain,custom_direct,microsoft_cn,apple_cn,steam_cn,bilibili":
        domesticDns,
      "+.tust.edu.cn": domesticDns,
      "+.edu.cn": domesticDns,
    },
  };
}

function buildSnifferConfig() {
  return {
    enable: true,
    "override-destination": true,
    "force-dns-mapping": true,
    "parse-pure-ip": true,
    "skip-domain": ["+.push.apple.com", "Mijia Cloud", "+.ts.net"],
    sniff: {
      HTTP: {
        ports: [80, "8080-8880"],
        "override-destination": true,
      },
      TLS: {
        ports: [443, 8443],
      },
      QUIC: {
        ports: [443, 8443],
      },
    },
  };
}

// ==================== 入口函数 ====================

function main(config) {
  if (!config || typeof config !== "object") return config;

  const cleanedProxies = cleanProxies(config.proxies);
  if (cleanedProxies.length === 0) {
    return config;
  }

  config.proxies = cleanedProxies;
  config.ipv6 = true;
  config["proxy-groups"] = buildProxyGroups(cleanedProxies);
  config["rule-providers"] = buildRuleProviders();
  config.rules = buildRules();
  config.dns = buildDnsConfig();
  config.sniffer = buildSnifferConfig();
  config["unified-delay"] = true;
  config["tcp-concurrent"] = true;
  config["find-process-mode"] = "strict";

  return config;
}
