/**
 * FlClash (Concord Core) 极致无感智能分流覆写脚本 v4
 *
 * 仓库: https://github.com/likeisall/flclash-rules
 * 适配: FlClash (Concord Rust 内核，原生 type: "smart" + hidden 策略组 + .mrs + Android/Windows 进程规则)
 *
 * 设计哲学 ——「底层规则极致精细，前台分组极致克制」:
 *  - 界面只保留 2 个真正节点池不同的可见组：
 *      1. 🚀 智能代理  -> 统管 Play/GMS、GitHub、Google、Steam/Epic 商店、YouTube、TG 与海外兜底
 *      2. 🤖 AI 洁净   -> 严格排除香港/澳门/大陆/俄罗斯节点，专保 AI 与编程助手零风控
 *  - 所有 type: "smart" 自动优选引擎与地区组均标记 hidden: true 后台静默运行，
 *    将 VLESS / Hy2 / Trojan / IPv4 / IPv6 统一放进完整 Smart 池，由 Concord 按站点实时学习最优协议与节点；
 *    需要临时锁地区或挑单节点时，点开对应组即可一键切换。
 *  - 底层无感分流不变：校园网/国产 App/下载器/Steam&Epic 下载 CDN 直连；商店与 Play/GMS 代理直通；
 *    云端每日聚合 + 个人 .mrs 每小时热更新。
 *
 * 客户端提醒:
 *  - FlClash「网络 -> 覆写项」中的 DNS 与 TUN 覆写请保持留空，避免覆盖防 DNS 泄露与 Play 远端解析策略。
 */

// ==================== 用户可调配置 ====================

const CUSTOM_REPO = "likeisall/flclash-rules";
const CUSTOM_BRANCH = "main";
const CUSTOM_FORMAT = "mrs"; // "mrs" (推荐) 或 "text"
const GH_PROXY_PREFIX = ""; // 若拉取慢可改为 "https://ghfast.top/"

const ENABLE_ADBLOCK = true;
const PREFER_LOW_RATE_FOR_DAILY = true;

// 阻断 Google Play 下载 CDN 与 YouTube 视频内层 UDP 443 (QUIC)，强制回落稳定 TCP HTTPS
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
  { key: "HK", name: "🇭🇰 香港", textRegex: /香港|港|\bHK\b|Hong\s*Kong/i, flagRegex: /🇭🇰/ },
  { key: "SG", name: "🇸🇬 新加坡", textRegex: /新加坡|狮城|坡县|\bSG\b|Singapore/i, flagRegex: /🇸🇬/ },
  { key: "JP", name: "🇯🇵 日本", textRegex: /日本|东京|大阪|埼玉|\bJP\b|Japan|Tokyo|Osaka/i, flagRegex: /🇯🇵/ },
  {
    key: "US",
    name: "🇺🇸 美国",
    textRegex: /美国|美西|美东|洛杉矶|硅谷|圣何塞|西雅图|纽约|达拉斯|芝加哥|\bUS\b|\bUSA\b|United\s*States/i,
    flagRegex: /🇺🇸/,
  },
  { key: "TW", name: "🇹🇼 台湾", textRegex: /台湾|台北|新北|彰化|\bTW\b|Taiwan|Taipei/i, flagRegex: /🇹🇼/ },
  { key: "KR", name: "🇰🇷 韩国", textRegex: /韩国|首尔|春川|\bKR\b|Korea|Seoul/i, flagRegex: /🇰🇷/ },
  {
    key: "EU",
    name: "🇪🇺 欧美其他",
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
    // 补全 TLS 指纹（未指定时）
    if (
      (pType === "vless" || pType === "vmess" || pType === "trojan") &&
      !p["client-fingerprint"]
    ) {
      p["client-fingerprint"] = "chrome";
    }
    // 显式开启原生 UDP/QUIC 协议的 udp: true（兼容自建 Hy2/TUIC 未写该字段）
    if (
      (pType === "hysteria2" || pType === "hysteria" || pType === "tuic" || pType === "wireguard") &&
      p.udp === undefined
    ) {
      p.udp = true;
    }
    cleaned.push(p);
  }

  // 保护有效链式代理：仅移除指向不存在前置节点的 dialer-proxy
  const validNames = new Set(cleaned.map((p) => p.name));
  for (const p of cleaned) {
    if (p["dialer-proxy"] && !validNames.has(p["dialer-proxy"])) {
      delete p["dialer-proxy"];
    }
  }

  return cleaned;
}

// ==================== 策略组构造（前台极致 2 组 + 后台隐藏 Smart 引擎） ====================

function makeHiddenSmartGroup(name, proxies) {
  return {
    name,
    type: "smart",
    proxies,
    url: HEALTH_CHECK_URL,
    interval: HEALTH_CHECK_INTERVAL,
    lazy: false,
    hidden: true,
  };
}

function makeVisibleSelectGroup(name, proxies) {
  return {
    name,
    type: "select",
    proxies,
    hidden: false,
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

  // 按地区归桶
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

  const nonEmptyRegions = REGION_DEFS.filter((def) => regionBuckets[def.key].length > 0);
  // 只有存在 >=2 个地区时才生成隐藏地区组（单地区小 VPS 如 Azure(1) 直接平铺节点更干净）
  const regionGroups = [];
  const activeRegionNames = [];
  const aiSafeRegionNames = [];

  if (nonEmptyRegions.length >= 2) {
    for (const def of nonEmptyRegions) {
      regionGroups.push(makeHiddenSmartGroup(def.name, regionBuckets[def.key]));
      activeRegionNames.push(def.name);
      if (def.key !== "HK") {
        aiSafeRegionNames.push(def.name);
      }
    }
  }

  const aiSafeNames = allNames.filter(isAiSafeProxy);
  const aiPool = aiSafeNames.length > 0 ? aiSafeNames : allNames;

  // 界面仅展示这 2 个可见组，其余全部 hidden: true 在后台默默服务
  const visibleGroups = [
    makeVisibleSelectGroup(
      "🚀 智能代理",
      uniqueList(["⚡ 自动优选", ...activeRegionNames, ...allNames, "DIRECT"])
    ),
    makeVisibleSelectGroup(
      "🤖 AI 洁净",
      uniqueList(["🤖 AI 自动", ...aiSafeRegionNames, ...aiPool])
    ),
  ];

  const hiddenEngineGroups = [
    makeHiddenSmartGroup("⚡ 自动优选", dailyPool),
    makeHiddenSmartGroup("🤖 AI 自动", aiPool),
    ...regionGroups,
  ];

  return [...visibleGroups, ...hiddenEngineGroups];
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

// ==================== 分流规则编排（底层全细粒度，统一汇入 4 条核心车道） ====================

function buildRules() {
  const rules = [
    // 1. 局域网与私有地址（最高优先级直连）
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

    // 2. 进程 / Android 包名级直通（告别规则模式下被迫开全局）
    // 2a. Windows 大流量下载器强制直连省流量
    "PROCESS-NAME,NeatDM.exe,DIRECT",
    "PROCESS-NAME,qbittorrent.exe,DIRECT",
    "PROCESS-NAME,BaiduNetdisk.exe,DIRECT",
    "PROCESS-NAME,Thunder.exe,DIRECT",
    // 2b. Android 国内核心高频 App 包名级直连（防误伤、省电）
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
    // 2c. Android Google Play / GMS 与高频海外 App 包名直通
    "PROCESS-NAME,com.android.vending,🚀 智能代理",
    "PROCESS-NAME,com.google.android.gms,🚀 智能代理",
    "PROCESS-NAME,com.google.android.gsf,🚀 智能代理",
    "PROCESS-NAME,com.google.android.apps.bard,🤖 AI 洁净",
    "PROCESS-NAME,com.openai.chatgpt,🤖 AI 洁净",
    "PROCESS-NAME,com.anthropic.claude,🤖 AI 洁净",
    "PROCESS-NAME,ai.perplexity.app.android,🤖 AI 洁净",
    "PROCESS-NAME,com.github.android,🚀 智能代理",
    "PROCESS-NAME,org.telegram.messenger,🚀 智能代理",
    "PROCESS-NAME,org.telegram.messenger.web,🚀 智能代理",
    "PROCESS-NAME,com.google.android.youtube,🚀 智能代理",
    "PROCESS-NAME,com.discord,🚀 智能代理",
    "PROCESS-NAME,com.twitter.android,🚀 智能代理",
    "PROCESS-NAME,com.reddit.frontpage,🚀 智能代理",
  ];

  // 3. Google Play 下载 CDN 与 YouTube 视频阻断内层 QUIC，回落稳定 TCP HTTPS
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
    "RULE-SET,custom_google_play,🚀 智能代理",
    "RULE-SET,google_play,🚀 智能代理",

    // 5. 个人与云端聚合自定义规则（下载 CDN 在商店之前提前直连，AI 强制洁净组）
    "RULE-SET,custom_direct,DIRECT",
    "RULE-SET,custom_ai,🤖 AI 洁净",
    "RULE-SET,custom_dev,🚀 智能代理",
    "RULE-SET,custom_proxy,🚀 智能代理",

    // 6. 去广告防误杀白名单 -> 去广告拦截
    "RULE-SET,custom_reject_whitelist,DIRECT"
  );

  if (ENABLE_ADBLOCK) {
    rules.push("RULE-SET,ads,REJECT");
  }

  rules.push(
    // 7. AI 上游规则集（强锁非港洁净池）
    "RULE-SET,google_gemini,🤖 AI 洁净",
    "RULE-SET,openai,🤖 AI 洁净",
    "RULE-SET,anthropic,🤖 AI 洁净",
    "RULE-SET,ai_global,🤖 AI 洁净",

    // 8. 开发、谷歌、学术、流媒体、通讯（全部由 Concord Smart 自动按站选优）
    "RULE-SET,github,🚀 智能代理",
    "RULE-SET,scholar,🚀 智能代理",
    "RULE-SET,youtube,🚀 智能代理",
    "RULE-SET,netflix,🚀 智能代理",
    "RULE-SET,google_domain,🚀 智能代理",
    "RULE-SET,telegram_domain,🚀 智能代理",
    "RULE-SET,telegram_ip,🚀 智能代理,no-resolve",

    // 9. 游戏平台（下载 CDN 已在第 5 层直连，商店与社区默认代理秒开）
    "RULE-SET,steam_cn,DIRECT",
    "RULE-SET,steam,🚀 智能代理",
    "RULE-SET,epicgames,🚀 智能代理",

    // 10. 国内高频服务直连
    "RULE-SET,bilibili,DIRECT",
    "RULE-SET,microsoft_cn,DIRECT",
    "RULE-SET,apple_cn,DIRECT",
    "RULE-SET,cn_domain,DIRECT",

    // 11. 已知海外域名与 IP 段兜底
    "RULE-SET,geolocation_not_cn,🚀 智能代理",
    "RULE-SET,google_ip,🚀 智能代理,no-resolve",
    "RULE-SET,cn_ip,DIRECT,no-resolve",

    // 12. 最终兜底
    "MATCH,🚀 智能代理"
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
