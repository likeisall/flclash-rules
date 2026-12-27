/**
 * 实弹验证 override/flclash-concord.js (v4 极致 2 组架构) 在多种真实订阅结构下的正确性
 * 运行: node tools/verify_override.mjs
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const scriptPath = path.resolve(__dirname, "../override/flclash-concord.js");
const scriptCode = fs.readFileSync(scriptPath, "utf8");

function runOverride(inputConfig) {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(scriptCode, sandbox, { filename: "flclash-concord.js" });
  assert.equal(typeof sandbox.main, "function", "必须导出 main(config) 函数");
  return sandbox.main(structuredClone(inputConfig));
}

function validateOutput(label, out, { expectHasNonHk = true } = {}) {
  const groups = out["proxy-groups"];
  const providers = out["rule-providers"];
  const rules = out.rules;

  assert.ok(Array.isArray(groups) && groups.length > 0, `[${label}] proxy-groups 不能为空`);
  assert.ok(providers && Object.keys(providers).length > 0, `[${label}] rule-providers 不能为空`);
  assert.ok(Array.isArray(rules) && rules.length > 0, `[${label}] rules 不能为空`);

  const proxyNames = new Set(out.proxies.map((p) => p.name));
  const groupNames = new Set(groups.map((g) => g.name));
  const builtIns = new Set(["DIRECT", "REJECT", "PASS"]);

  // 1. 严格校验前台仅露出 2 个可见组，其余全部 hidden: true 的 smart 组
  const visibleGroups = groups.filter((g) => !g.hidden);
  assert.deepEqual(
    Array.from(visibleGroups, (g) => g.name),
    ["🚀 智能代理", "🤖 AI 洁净"],
    `[${label}] 前台可见策略组必须严格仅为 2 个`
  );
  const hiddenGroups = groups.filter((g) => g.hidden);
  for (const hg of hiddenGroups) {
    assert.equal(hg.type, "smart", `[${label}] 隐藏后台组 "${hg.name}" 必须是 type: smart`);
  }

  // 2. 检查零空组、零悬空成员引用
  for (const g of groups) {
    assert.ok(
      Array.isArray(g.proxies) && g.proxies.length > 0,
      `[${label}] 策略组 "${g.name}" 不能为空`
    );
    for (const member of g.proxies) {
      assert.ok(
        proxyNames.has(member) || groupNames.has(member) || builtIns.has(member),
        `[${label}] 策略组 "${g.name}" 引用了不存在的成员 "${member}"`
      );
    }
  }

  // 3. 检查所有 RULE-SET 和策略目标均存在
  for (const r of rules) {
    const parts = r.split(",");
    const type = parts[0];
    if (type === "RULE-SET") {
      const rp = parts[1];
      const target = parts[2];
      assert.ok(providers[rp], `[${label}] 规则引用了不存在的 rule-provider: ${rp}`);
      assert.ok(
        groupNames.has(target) || builtIns.has(target),
        `[${label}] 规则目标组不存在: ${target}`
      );
    } else if (type === "MATCH") {
      const target = parts[1];
      assert.ok(
        groupNames.has(target) || builtIns.has(target),
        `[${label}] MATCH 目标组不存在: ${target}`
      );
    }
  }

  // 4. 验证核心 Smart 引擎与 AI 防香港约束
  const smartGlobal = groups.find((g) => g.name === "⚡ 自动优选");
  const smartAi = groups.find((g) => g.name === "🤖 AI 自动");
  assert.equal(smartGlobal?.type, "smart", `[${label}] 自动优选组必须是 type: smart`);
  assert.equal(smartAi?.type, "smart", `[${label}] AI 自动组必须是 type: smart`);
  assert.equal(visibleGroups[0].proxies[0], "⚡ 自动优选", `[${label}] 智能代理默认首选必须是自动优选`);
  assert.equal(visibleGroups[1].proxies[0], "🤖 AI 自动", `[${label}] AI 洁净默认首选必须是 AI 自动`);

  if (expectHasNonHk) {
    const hkInAi = smartAi.proxies.filter((n) => /香港|\bHK\b|🇭🇰/i.test(n));
    assert.equal(hkInAi.length, 0, `[${label}] AI 自动池混入了香港节点: ${hkInAi.join(", ")}`);
  }

  // 5. 验证 Google Play / Android GMS 防全局、商店走代理、下载 CDN 提前直连与 DNS 优先级
  assert.ok(
    rules.includes("PROCESS-NAME,com.android.vending,🚀 智能代理"),
    `[${label}] 缺少 Android Play Store 包名直通规则`
  );
  const playIdx = rules.indexOf("RULE-SET,custom_google_play,🚀 智能代理");
  const directIdx = rules.indexOf("RULE-SET,custom_direct,DIRECT");
  const steamIdx = rules.indexOf("RULE-SET,steam,🚀 智能代理");
  const cnIdx = rules.indexOf("RULE-SET,cn_domain,DIRECT");
  const adsIdx = rules.indexOf("RULE-SET,ads,REJECT");
  assert.ok(
    playIdx >= 0 && playIdx < directIdx && directIdx < steamIdx && playIdx < cnIdx && playIdx < adsIdx,
    `[${label}] 规则顺序必须满足 custom_google_play < custom_direct < steam/cn_domain`
  );
  assert.ok(
    out.dns?.["nameserver-policy"]?.["+.xn--ngstr-lra8j.com"]?.[0]?.includes("dns.google"),
    `[${label}] xn--ngstr-lra8j.com 必须强制走远端 DNS`
  );
  assert.ok(
    out.dns?.["nameserver-policy"]?.["+.services.googleapis.cn"]?.[0]?.includes("dns.google"),
    `[${label}] services.googleapis.cn 必须强制走远端 DNS`
  );

  console.log(
    `PASS [${label}] proxies=${out.proxies.length}, visible=${visibleGroups.length}, hiddenSmart=${hiddenGroups.length}, rules=${rules.length}, aiPool=${smartAi.proxies.length}`
  );
}

// === Case 1: 多地区机场（含垃圾节点、错配旗帜、高倍率、重名） ===
const airportCase = runOverride({
  proxies: [
    { name: "剩余流量：59.93 GB", type: "ss", server: "1.1.1.1", port: 443 },
    { name: "距离下次重置剩余：28 天", type: "ss", server: "1.1.1.1", port: 443 },
    { name: "放丢失官网:https://example.invalid", type: "ss", server: "1.1.1.1", port: 443 },
    { name: "建议：感到卡顿请切换到专线节点", type: "ss", server: "1.1.1.1", port: 443 },
    { name: "🇭🇰【亚洲】香港01丨直连", type: "vless", server: "hk1.invalid", port: 443 },
    { name: "🇭🇰【亚洲】香港01丨直连", type: "vless", server: "hk1.invalid", port: 443 },
    { name: "🇸🇬【亚洲】新加坡01丨直连", type: "vless", server: "sg1.invalid", port: 443 },
    { name: "🇯🇵【亚洲】新加坡02丨Trojan", type: "trojan", server: "sg2.invalid", port: 443 },
    { name: "🇯🇵【亚洲】日本01丨Vless", type: "vless", server: "jp1.invalid", port: 443 },
    { name: "🇰🇷【亚洲】韩国01三网优化 2x", type: "trojan", server: "kr1.invalid", port: 443 },
    { name: "🇺🇸【北美洲】美国01原生丨直连【2x】", type: "vless", server: "us1.invalid", port: 443 },
    { name: "🇺🇸【北美洲】美国01丨V6【1x】", type: "vless", server: "us2.invalid", port: 443 },
  ],
});
validateOutput("多地区机场", airportCase);
assert.equal(airportCase.proxies.length, 7, "应过滤 4 个垃圾节点 + 1 个重名节点");
const sgGroup1 = airportCase["proxy-groups"].find((g) => g.name === "🇸🇬 新加坡");
assert.ok(sgGroup1.proxies.includes("🇯🇵【亚洲】新加坡02丨Trojan"), "错配旗帜节点应归入新加坡");
const dailySmart1 = airportCase["proxy-groups"].find((g) => g.name === "⚡ 自动优选");
assert.ok(!dailySmart1.proxies.includes("🇺🇸【北美洲】美国01原生丨直连【2x】"), "日常优选应排除 2x 节点");
assert.ok(dailySmart1.proxies.includes("🇺🇸【北美洲】美国01丨V6【1x】"), "不应误伤 1x 节点");

// === Case 2: 4 节点单地区自建 VPS（仅日本 -> 不生成多余地区组） ===
const smallVpsCase = runOverride({
  proxies: [
    { name: "JP-Azure-VLESS-IPv4", type: "vless", server: "a.invalid", port: 443, flow: "xtls-rprx-vision", "reality-opts": { "public-key": "test" } },
    { name: "JP-Azure-VLESS-IPv6", type: "vless", server: "b.invalid", port: 443, flow: "xtls-rprx-vision", "reality-opts": { "public-key": "test" } },
    { name: "JP-Azure-Hy2-IPv4", type: "hysteria2", server: "c.invalid", port: 30000, ports: "30000-30500" },
    { name: "JP-Azure-Hy2-IPv6", type: "hysteria2", server: "d.invalid", port: 30000, ports: "30000-30500" },
  ],
});
validateOutput("4节点单地区VPS", smallVpsCase);
assert.equal(smallVpsCase.ipv6, true, "顶层 ipv6 必须开启");
const hy2Node = smallVpsCase.proxies.find((p) => p.name === "JP-Azure-Hy2-IPv4");
assert.equal(hy2Node.udp, true, "hysteria2 节点应自动补全 udp: true");
assert.equal(hy2Node.ports, "30000-30500", "ports 必须保留");
assert.equal(smallVpsCase["proxy-groups"].length, 4, "单地区小 VPS 仅应有 2 可见组 + 2 隐藏引擎组，无冗余地区层");

// === Case 3: 混合 VPS + 链式代理（保护 dialer-proxy & 按出口归类） ===
const chainVpsCase = runOverride({
  proxies: [
    { name: "JP-Azure-VLESS-IPv4", type: "vless", server: "a.invalid", port: 443 },
    { name: "JP-AWS-Hy2", type: "hysteria2", server: "b.invalid", port: 443 },
    { name: "SG-AWS-VLESS", type: "vless", server: "c.invalid", port: 443 },
    { name: "链式-AWS东京Hy2→新加坡", type: "vless", server: "d.invalid", port: 443, "dialer-proxy": "JP-AWS-Hy2" },
    { name: "链式-失效前置→日本", type: "vless", server: "e.invalid", port: 443, "dialer-proxy": "不存在的节点" },
  ],
});
validateOutput("链式代理VPS", chainVpsCase);
assert.equal(chainVpsCase.proxies.find((p) => p.name === "链式-AWS东京Hy2→新加坡")["dialer-proxy"], "JP-AWS-Hy2");
assert.equal(chainVpsCase.proxies.find((p) => p.name === "链式-失效前置→日本")["dialer-proxy"], undefined);
assert.ok(chainVpsCase["proxy-groups"].find((g) => g.name === "🇸🇬 新加坡").proxies.includes("链式-AWS东京Hy2→新加坡"));

// === Case 4: 全香港节点极端情况 ===
const hkOnlyCase = runOverride({
  proxies: [{ name: "HK-Only-01", type: "vless", server: "hk.invalid", port: 443 }],
});
validateOutput("全香港边界订阅", hkOnlyCase, { expectHasNonHk: false });

// === Case 5: 空订阅安全透传 ===
const emptyCase = runOverride({ proxies: [] });
assert.deepEqual(emptyCase, { proxies: [] }, "空订阅应安全原样返回");

console.log("\nALL 5 VERIFICATION CASES PASSED.");
