/**
 * FlClash (Concord Core) 开发者全能版智能分流覆写脚本
 *
 * 仓库: https://github.com/likeisall/flclash-rules
 * 适配: FlClash >= Concord 内核（原生支持 type: "smart" 智能策略组 & .mrs 规则集）
 *
 * 特点:
 *  1. 自动清洗机场公告/剩余流量/官网等无效伪节点，去重并保留有效链式代理 (dialer-proxy)
 *  2. 精准识别地区（优先解析链式出口与中英文地名，修正旗帜与地名错配节点）及高倍率标记
 *  3. 原生 type: "smart" 智能策略组：按站点自动选优、抽风无感切换
 *  4. AI 专组强制排除香港/大陆/俄罗斯节点，避免 Gemini / Antigravity / Claude / OpenAI 风控
 *  5. 兼容多机场大订阅与 4 节点自建 VPS 小订阅，动态裁剪空地区组，绝不报错
 *  6. 社区 .mrs 每日自动追新 + 个人托管 .mrs 每小时自动同步，多端零手工维护
 *
 * 重要提示（FlClash 客户端设置）:
 *  - 在「网络 -> 覆写项」中请保持 DNS 与 TUN 覆写为空，避免覆盖本脚本内置的防 DNS 泄露方案。
 */

// ==================== 用户可调配置 ====================

// 个人规则集仓库地址（支持切换为 jsDelivr 或自建加速镜像）
const CUSTOM_REPO = "likeisall/flclash-rules";
const CUSTOM_BRANCH = "main";
// 个人规则格式: "mrs" (推荐，由 GitHub Actions 自动编译) 或 "text" (纯文本回退)
const CUSTOM_FORMAT = "mrs";

// 设为 "" 使用直连 GitHub Raw，若拉取规则慢可改为 "https://ghfast.top/" 等前缀
const GH_PROXY_PREFIX = "";

// 是否启用去广告规则（已内置防误杀白名单）
const ENABLE_ADBLOCK = true;

// 日常「⚡ 全局智能」组是否优先排除 >=2x 高倍率节点（当低倍率节点 >= 2 个时生效）
const PREFER_LOW_RATE_FOR_DAILY = true;

// 节点测速基准 URL 与检测间隔（秒）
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

// 识别 >= 2x 高倍率节点（例如 "2x", "【2x】", "3.5x", "2倍"；不误伤 "1x", "0.5x"）
const HIGH_RATE_REGEX =
  /(?:^|[^\d.])([2-9](?:\.\d+)?|[1-9]\d+(?:\.\d+)?)\s*(?:x|X|倍)(?:$|[^\w])/;

// AI 风控地区排除正则（香港、澳门、中国大陆、俄罗斯）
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

/**
 * 提取用于归类的节点有效名：
 * 若是链式代理（如 "链式-AWS东京Hy2→新加坡"），按最终出口段（箭头后）归类。
 */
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
  // 1) 优先按显式文字地区匹配（避免类似 "🇯🇵【亚洲】新加坡02" 旗帜错配）
  for (const def of REGION_DEFS) {
    if (def.textRegex.test(exitLabel)) return def.key;
  }
  // 2) 若链式尾部没写地区，再查完整节点名文字
  if (exitLabel !== proxyName) {
    for (const def of REGION_DEFS) {
      if (def.textRegex.test(proxyName)) return def.key;
    }
  }
  // 3) 最后回退到国旗 emoji
  for (const def of REGION_DEFS) {
    if (def.flagRegex.test(proxyName)) return def.key;
  }
  return "OTHER";
}

function isAiSafeProxy(proxyName) {
  const exitLabel = getExitLabel(proxyName);
  // 先看出口文字是否明确属于非受限地区（防止 "🇯🇵【亚洲】新加坡02" 或链式节点误判）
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
    // 为支持 TLS 指纹的协议补全 chrome 指纹（若订阅未指定）
    const pType = String(p.type || "").toLowerCase();
    if (
      (pType === "vless" || pType === "vmess" || pType === "trojan") &&
      !p["client-fingerprint"]
    ) {
      p["client-fingerprint"] = "chrome";
    }
    cleaned.push(p);
  }

  // 保护有效链式代理：仅当 dialer-proxy 指向已不存在的节点时才移除该字段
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

  // 按地区分组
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

  // 生成非空地区 Smart 组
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

  // AI 洁净节点池（严格排除香港/大陆/俄罗斯；若极端情况下全是香港节点则回退全量防报错）
  const aiSafeNames = allNames.filter(isAiSafeProxy);
  const aiPool = aiSafeNames.length > 0 ? aiSafeNames : allNames;

  // 1. 顶层场景选择组 + 核心 Smart 组
  const coreGroups = [
    makeSelectGroup(
      "🚀 日常智能",
      uniqueList(["⚡ 全局智能", ...activeRegionGroupNames, "🎯 手动选节点", "DIRECT"])
    ),
    makeSmartGroup("⚡ 全局智能", dailyPool),
    makeSelectGroup(
      "🤖 AI 专用",
      uniqueList(["🤖 AI 智能", ...aiSafeRegionGroupNames, "🎯 手动选节点"])
    ),
    makeSmartGroup("🤖 AI 智能", aiPool),
    makeSelectGroup(
      "💻 开发与谷歌",
      uniqueList(["⚡ 全局智能", "🤖 AI 智能", ...activeRegionGroupNames, "DIRECT"])
    ),
    makeSelectGroup(
      "💬 即时通讯",
      uniqueList(["⚡ 全局智能", ...activeRegionGroupNames, "🎯 手动选节点"])
    ),
    makeSelectGroup(
      "🎬 流媒体",
      uniqueList(["⚡ 全局智能", ...activeRegionGroupNames, "DIRECT"])
    ),
    makeSelectGroup(
      "🎮 游戏平台",
      uniqueList(["DIRECT", "⚡ 全局智能", ...activeRegionGroupNames])
    ),
    makeSelectGroup(
      "🐟 漏网之鱼",
      uniqueList(["🚀 日常智能", "DIRECT", "⚡ 全局智能", ...activeRegionGroupNames])
    ),
    makeSelectGroup("🎯 手动选节点", allNames),
  ];

  return [...coreGroups, ...regionGroups];
}

// ==================== Rule Providers（社区 .mrs + 个人托管 .mrs） ====================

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
    // 个人持续维护规则集（每小时自动同步）
    custom_direct: customProvider("direct-custom"),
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

    // 2. 进程级直连保护（多线程下载器 / BT / 网盘，防大流量误耗代理）
    "PROCESS-NAME,NeatDM.exe,DIRECT",
    "PROCESS-NAME,qbittorrent.exe,DIRECT",
    "PROCESS-NAME,BaiduNetdisk.exe,DIRECT",
    "PROCESS-NAME,Thunder.exe,DIRECT",

    // 3. 个人最高优先级自定义规则（校园网 / Steam&Epic CDN / Antigravity AI / Dev / 小众代理）
    "RULE-SET,custom_direct,DIRECT",
    "RULE-SET,custom_ai,🤖 AI 专用",
    "RULE-SET,custom_dev,💻 开发与谷歌",
    "RULE-SET,custom_proxy,🚀 日常智能",

    // 4. 去广告防误杀白名单 -> 去广告拦截
    "RULE-SET,custom_reject_whitelist,DIRECT",
  ];

  if (ENABLE_ADBLOCK) {
    rules.push("RULE-SET,ads,REJECT");
  }

  rules.push(
    // 5. AI 上游规则集（强锁非港洁净 AI 组）
    "RULE-SET,google_gemini,🤖 AI 专用",
    "RULE-SET,openai,🤖 AI 专用",
    "RULE-SET,anthropic,🤖 AI 专用",
    "RULE-SET,ai_global,🤖 AI 专用",

    // 6. 开发、谷歌与学术文献
    "RULE-SET,github,💻 开发与谷歌",
    "RULE-SET,scholar,💻 开发与谷歌",
    "RULE-SET,youtube,🎬 流媒体",
    "RULE-SET,netflix,🎬 流媒体",
    "RULE-SET,google_domain,💻 开发与谷歌",

    // 7. 即时通讯
    "RULE-SET,telegram_domain,💬 即时通讯",
    "RULE-SET,telegram_ip,💬 即时通讯,no-resolve",

    // 8. 游戏平台（CN 下载已直连，其余走「🎮 游戏平台」默认直连可一键切代理）
    "RULE-SET,steam_cn,DIRECT",
    "RULE-SET,steam,🎮 游戏平台",
    "RULE-SET,epicgames,🎮 游戏平台",

    // 9. 国内高频服务直连
    "RULE-SET,bilibili,DIRECT",
    "RULE-SET,microsoft_cn,DIRECT",
    "RULE-SET,apple_cn,DIRECT",
    "RULE-SET,cn_domain,DIRECT",

    // 10. 已知海外域名走日常智能
    "RULE-SET,geolocation_not_cn,🚀 日常智能",

    // 11. IP 段兜底判断（no-resolve 避免提前触发本地 DNS 解析泄露）
    "RULE-SET,google_ip,💻 开发与谷歌,no-resolve",
    "RULE-SET,cn_ip,DIRECT,no-resolve",

    // 12. 最终兜底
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
    // 若订阅异常无可用节点，原样返回避免清空用户配置
    return config;
  }

  config.proxies = cleanedProxies;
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
