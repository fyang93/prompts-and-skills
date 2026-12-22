// Run from package root. Fixed public questions, anonymous channels only.
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { anonymousSources, lookup, search } from "../../../../packages/pi-search/src/search.mjs";

// One primary-source result must contain all markers. Inspect matches manually.
const holdout = [
  ["tax", "个人所得税综合所得 每一纳税年度 减除费用 多少元", ["gov.cn"], /六万|60,?000|6万/, /减除费用/],
  ["rail", "铁路12306 儿童优惠票 年龄 未满几周岁", ["12306.cn", "gov.cn"], /6周岁/, /14周岁/],
  [
    "palace",
    "北京颐和园 门票 旺季 淡季 票价",
    ["summerpalace-china.com", "beijing.gov.cn", "bjgyol.com.cn"],
    /30元/,
    /20元/,
  ],
  ["park", "深圳地铁 普通车厢 起步价 多少公里", ["szmc.net", "sz.gov.cn"], /4公里/, /2元/],
  ["china", "国家统计局 2023年末 全国人口 比上年末减少多少万人", ["stats.gov.cn", "gov.cn"], /208万/, /减少/],
  ["tm", "香港天文台 黑色暴雨警告 每小時雨量 毫米", ["hko.gov.hk", "gov.hk"], /70毫米|七十毫米/, /黑色/],
  [
    "mdn",
    "MDN Array.prototype.at negative indices count from end",
    ["developer.mozilla.org"],
    /negative/i,
    /end|backward/i,
  ],
  ["sqlite", "SQLite UPSERT introduced which version release date", ["sqlite.org"], /3\.24\.0/, /2018/],
  [
    "nodebuf",
    "Node.js buffer File class no longer experimental what version",
    ["nodejs.org"],
    /20\.0\.0/,
    /nolongerexperimental/i,
  ],
  [
    "k8s",
    "Kubernetes how many minor versions are supported patch releases maintenance",
    ["kubernetes.io"],
    /three|3minor/i,
    /minor/i,
  ],
  [
    "stripe",
    "Stripe US standard pricing domestic cards successful transaction percentage fixed fee",
    ["stripe.com"],
    /2\.9%/,
    /30¢|0\.30|30[cC]/,
  ],
  ["space", "NASA Apollo 11 moon landing date July 1969 Eagle", ["nasa.gov"], /July20|20July/i, /1969/, /Eagle/i],
];
const initial = [
  ["holiday", "国务院 2026年中秋节放假安排 哪几天", ["gov.cn"], /9月25/, /27日/],
  ["subsidy", "国家育儿补贴制度实施方案 每孩每年多少钱 到几岁", ["gov.cn"], /3,?600/, /[三3]周岁/],
  ["shanghai", "上海市 2025年7月起 月最低工资标准", ["shanghai.gov.cn", "gov.cn"], /2,?740/],
  [
    "census",
    "国家统计局 2024年国民经济和社会发展统计公报 出生人口 死亡人口",
    ["stats.gov.cn", "gov.cn"],
    /9\.?54/,
    /10\.?93|1,093/,
  ],
  [
    "metro",
    "北京地铁 轨道交通 票价 6公里以内 多少钱 北京市政府",
    ["beijing.gov.cn", "bjsubway.com", "bjmtro.com"],
    /6公里/,
    /3元/,
  ],
  ["stamp", "财政部 证券交易印花税 减半征收 从哪天起 2023年", ["gov.cn"], /2023年8月28/, /减半/],
  ["museum", "故宫博物院 旺季 淡季 大门票 成人 票价", ["dpm.org.cn", "beijing.gov.cn"], /60元/, /40元/],
  [
    "mooncake",
    "香港政府 2025年中秋節翌日 公眾假期 日期",
    ["gov.hk", "labour.gov.hk"],
    /中秋節翌日|中秋节翌日/,
    /10月7日|十月七日|7October/i,
  ],
  [
    "r2",
    "Cloudflare R2 standard pricing Class A Class B operations per million",
    ["cloudflare.com"],
    /4\.50?/,
    /0\.36/,
  ],
  [
    "b2",
    "Backblaze B2 free egress monthly average storage price extra per GB",
    ["backblaze.com"],
    /3[x×]|3times/i,
    /0\.01/,
  ],
  [
    "webb",
    "James Webb telescope launch date Ariane NASA",
    ["nasa.gov", "esa.int"],
    /Dec(?:ember)?\.?25|25Dec|12-25/i,
    /2021/,
    /Ariane-?5/i,
  ],
  [
    "uv",
    "astral uv licensing MIT or Apache license official",
    ["github.com/astral-sh/uv", "docs.astral.sh/uv", "pypi.org/project/uv"],
    /MIT/i,
    /Apache/i,
  ],
  [
    "node",
    "Node.js fsPromises.cp when was it no longer experimental",
    ["nodejs.org"],
    /22\.3\.0/,
    /nolongerexperimental/i,
  ],
  [
    "python",
    "Python zip strict different lengths ValueError added version docs",
    ["docs.python.org", "peps.python.org"],
    /3\.10/,
    /ValueError/,
  ],
  [
    "ts",
    "TypeScript satisfies operator release notes inference types",
    ["typescriptlang.org", "devblogs.microsoft.com/typescript"],
    /4\.9/,
    /satisfies/i,
  ],
  ["go", "Go strings CutPrefix added in which Go version", ["go.dev", "golang.org"], /1\.20/, /CutPrefix/i],
];
const cases = process.env.FINAL ? initial.concat(holdout) : process.env.HOLDOUT ? holdout : initial;
const key = (s) => s.replace(/[\s*`]/g, "");
function score(items, [, , domains, ...checks]) {
  const flags = items.map(({ url, body }) => {
    const u = new URL(url);
    const primary = domains.some((entry) => {
      const [host, ...path] = entry.split("/");
      return (
        (u.hostname === host || u.hostname.endsWith("." + host)) &&
        (!path.length || (u.pathname + "/").startsWith("/" + path.join("/") + "/"))
      );
    });
    return primary ? (checks.every((re) => re.test(key(body))) ? 2 : 1) : 0;
  });
  return { primary: flags.some(Boolean), rank: flags.indexOf(2) + 1 };
}
async function run(task, id, round) {
  const [name, query] = task,
    start = performance.now();
  const row = { round, name, id };
  try {
    const rows = await lookup(id, query, 3, {}, null, AbortSignal.timeout(10000));
    row.ms = Math.round(performance.now() - start);
    const rendered = await search(
      { query },
      { search: [id], width: 1, maxChars: 6000 },
      null,
      null,
      async () => rows,
    );
    const items = rendered
      .split("[" + id + "] ")
      .slice(1)
      .map((block) => {
        const [title, url, ...lines] = block.split("\n");
        return { url, body: [title, ...lines].join("\n").trim() };
      });
    const raw = items.map(({ url }) => {
      const r = rows.find((hit) => hit.url === url || new URL(hit.url).href === url);
      if (!r) throw Error("unmapped");
      return { url, body: [r.title, r.snippet || r.excerpts || r.description].join("\n") };
    });
    Object.assign(row, score(items, task), {
      rawRank: score(raw, task).rank,
      chars: rendered.length,
      count: items.length,
    });
    if (!items.length) row.error = "empty";
    if (process.env.DETAILS) row.items = items;
  } catch (e) {
    if (e.message === "unmapped") throw e;
    row.ms ??= Math.round(performance.now() - start);
    row.error = /^HTTP \d{3}$|^MCP failure$/.test(e.message)
      ? e.message
      : e.name === "TimeoutError"
        ? "timeout"
        : "failed";
  }
  return row;
}
if (process.argv[2]) {
  const rows = readFileSync(process.argv[2], "utf8").trim().split("\n").map(JSON.parse);
  for (const [id, group] of Map.groupBy(rows, (r) => r.id)) {
    const times = group.map((r) => r.ms).sort((a, b) => a - b);
    const count = (fn) => group.filter(fn).length;
    console.log({
      id,
      n: group.length,
      ok: count((r) => r.count),
      primary: count((r) => r.primary),
      raw: count((r) => r.rawRank),
      visible: count((r) => r.rank),
      reviewed: count((r) => r.review?.rank ?? r.rank),
      first: count((r) => r.rank === 1),
      p50: times[Math.ceil(times.length * 0.5) - 1],
      p90: times[Math.ceil(times.length * 0.9) - 1],
    });
  }
} else {
  for (let round = 1; round <= (process.env.FINAL ? 1 : 2); round++) {
    for (const task of round === 1 ? cases : [...cases].reverse()) {
      const results = await Promise.all(anonymousSources.map((id) => run(task, id, round)));
      for (const r of results) console.log(JSON.stringify(r));
      await delay(1300);
    }
  }
}
