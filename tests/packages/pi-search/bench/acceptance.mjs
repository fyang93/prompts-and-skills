// Freeze tasks and reference markers before running. Only prompts, never rubrics, go to Pi.
export const tasks = [
  [
    "retire",
    "查中国官方文件：从哪一天起，男职工法定退休年龄每隔多久延迟几个月？最终从几岁延至几岁？给官方原文链接。",
    /2025年?[-./]?0?1[月./-]0?1/,
    /每4个月|每四个月/,
    /1个月|一个月/,
    /60/,
    /63/,
    /gov\.cn/,
  ],
  [
    "housing",
    "查中国人民银行2025年5月调整个人住房公积金贷款利率的通知：哪天生效，下调几个百分点，首套5年以下（含5年）及5年以上分别是多少？附央行或政府原文链接。",
    /5[月./-]0?8/,
    /0\.25|25个基点|25bp/i,
    /2\.10?%/,
    /2\.60?%/,
    /gov\.cn/,
  ],
  [
    "workers",
    "Compare Cloudflare Workers Standard paid plan charges: included monthly requests and CPU milliseconds, plus each overage rate per million. Cite Cloudflare's pricing documentation.",
    /10million|10m\b|10000000/i,
    /30million|30m\b|30000000/i,
    /0\.3/,
    /0\.02/,
    /developers\.cloudflare\.com/,
  ],
  [
    "msft",
    "查微软 FY2025 Q4 业绩新闻稿，按原文给出该季度总营收（十亿美元）、同比增速、Azure and other cloud services 收入同比增速（非固定汇率），附微软原文 URL。",
    /76\.4/,
    /18%/,
    /39%/,
    /microsoft\.com/,
  ],
  [
    "versions2",
    "核对 Python 标准库 tomllib 与 Go 标准库 slices 首次加入的版本号。每项给一条对应语言的官方链接，别把实验包当作标准库。",
    /3\.11/,
    /1\.21/,
    /python\.org/,
    /go\.dev|golang\.org/,
  ],
  [
    "climate",
    "Cross-check NASA and NOAA's January 2025 annual announcements: how much warmer in °C was 2024 globally than each agency's own stated baseline? Give both numbers, their respective baseline periods and one original URL from each agency.",
    /1\.28/,
    /1\.29/,
    /1951/,
    /1980/,
    /20th|1901|twentieth/i,
    /nasa\.gov/,
    /noaa\.gov/,
  ],
  [
    "vec",
    "Read https://doc.rust-lang.org/std/vec/struct.Vec.html#method.swap_remove . Which element fills the gap, is order preserved, and what is the time complexity? Cite the linked page.",
    /last|final/i,
    /not|no\b|unordered|doesn't|disturb|orderisn|without/i,
    /o\(1\)|constant/i,
    /doc\.rust-lang\.org\/std\/vec\/struct\.Vec\.html/i,
  ],
  [
    "sql",
    "对照 https://www.postgresql.org/docs/current/functions-aggregate.html 与 https://www.sqlite.org/lang_aggfunc.html 。空输入时两者 SUM(x) 和 COUNT(*) 分别返回什么？SQLite 的 total(x) 呢？给两页链接。",
    /null/i,
    /count/i,
    /0/,
    /total/i,
    /postgresql\.org\/docs/,
    /sqlite\.org\/lang_aggfunc/,
  ],
  [
    "fed",
    "Read https://www.federalreserve.gov/monetarypolicy/files/monetary20241107a1.pdf . Give the new federal funds target range, and the overnight reverse repo offering rate and per-counterparty limit in its implementation note. Cite this PDF.",
    /4\.50?|4-?1\/2/,
    /4\.75|4-?3\/4/,
    /4\.55/,
    /160/,
    /federalreserve\.gov\/monetarypolicy\/files\/monetary20241107a1\.pdf/i,
  ],
  [
    "brk",
    "Using https://www.berkshirehathaway.com/letters/2024ltr.pdf give the exact 2024 and 2023 insurance-investment income and total operating earnings in millions of dollars, not rounded billions. Cite this letter.",
    /13670/,
    /9567/,
    /47437/,
    /37350/,
    /berkshirehathaway\.com\/letters\/2024ltr\.pdf/i,
  ],
  [
    "catl",
    [
      "读 https://static.cninfo.com.cn/finalpage/2025-03-15/1222806928.PDF ，给出宁德时代2024年营业收入、归母净利润（均保留千元整数）及基本每股收益，附该 PDF 链接。",
      "同一份摘要中第四季度营业收入和归母净利润分别是多少千元？保留千元整数，再给一次原文链接。",
    ],
    /362012554/,
    /50744682/,
    /11\.58/,
    /102967805/,
    /14743608/,
    /cninfo\.com\.cn\/finalpage\/2025-03-15\/1222806928\.pdf/i,
  ],
  [
    "csv",
    [
      "Read https://docs.python.org/3/library/csv.html#csv.DictReader . What happens to extra fields and missing fields by default in a non-blank row? Give both parameter names, defaults and the documentation link.",
      "Same docs: now switch to DictWriter. Is fieldnames optional? What happens to an extra key by default, and what setting ignores it? Cite the documentation.",
    ],
    /restkey/i,
    /restval/i,
    /None/i,
    /fieldnames/i,
    /ValueError/i,
    /ignore/i,
    /docs\.python\.org\/3\/library\/csv/,
  ],
];
export const normalize = (s) => s.replace(/[\s,*，\x60]/g, "").replaceAll("％", "%");

export async function* rpc(child, prompts, row, observe) {
  let part = 0,
    buffer = "";
  const send = () => child.stdin.write(JSON.stringify({ type: "prompt", message: prompts[part] }) + "\n");
  child.stdin.on("error", () => {});
  send();
  for await (const chunk of child.stdout.setEncoding("utf8")) {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      if (!line.startsWith("{")) continue;
      const event = JSON.parse(line);
      observe?.(event);
      if (event.type === "response" && !event.success) {
        row.stop = "rpc";
        child.stdin.end();
      }
      if (event.type === "message_end") yield line;
      if (event.type === "agent_end") {
        row.answers.push(row.answer);
        if (++part < prompts.length && !row.stop) send();
        else child.stdin.end();
      }
    }
  }
}
