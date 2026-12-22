// Diagnostic only: a substring match does not prove the source answers the question.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { lookup, search } from "../../../../packages/pi-search/src/search.mjs";
const { search: before } = await import(resolve(process.argv[2], "src/search.mjs"));
const cases = [
  ["site:gov.cn 2025年春节放假调休上班日期", ["1月26日", "2月8日"]],
  ["site:shanghai.gov.cn 上海市2025年月最低工资标准是多少", ["2740"]],
  ["site:stats.gov.cn 2023年全国粮食总产量多少万吨", ["69541"]],
  ["site:gov.cn 高温天气室外露天作业停止多少度", ["40"]],
  ["site:gov.cn 2025年育儿补贴标准每年多少钱", ["3600", "3周岁"]],
  [
    "site:developers.cloudflare.com R2 Class A Class B operations per million pricing",
    ["4.50", "0.36", "Standard"],
  ],
  ["site:docs.github.com GitHub Actions free included minutes storage per month", ["2,000", "500"]],
  ["site:gov.cn 2024年铁路旅客车票改签几次", ["一次"]],
  ["site:gov.cn 中华人民共和国个人信息保护法 施行时间", ["2021年11月1日"]],
  ["site:gov.cn 2025年国庆节中秋节调休上班时间", ["9月28日", "10月11日"]],
];
const snapshots = process.argv[3] ? JSON.parse(readFileSync(process.argv[3], "utf8")) : null;
const config = { search: ["keenable"], width: 1, maxChars: 6000 };
for (const [query, keys] of cases) {
  const rows = snapshots
    ? snapshots.find((item) => item.q === query).rows
    : await lookup("keenable", query, 3, config, null, AbortSignal.timeout(12000));
  const contains = (text) => keys.every((key) => text.toLowerCase().includes(key.toLowerCase()));
  const result = { query, keys, available: contains(rows.map((r) => [r.title, r.snippet].join(" ")).join("\n")) };
  for (const [arm, fn] of [
    ["previous", before],
    ["ours", search],
  ]) {
    const output = await fn({ query }, config, null, null, async () => rows);
    const hits = output
      .split("[keenable]")
      .slice(1)
      .map((hit) =>
        hit
          .split("\n")
          .filter((line) => !/^https?:/.test(line))
          .join("\n"),
      );
    result[arm] = { chars: output.length, hit: contains(hits.join("\n")), first: contains(hits[0] ?? "") };
  }
  console.log(JSON.stringify(result));
}
