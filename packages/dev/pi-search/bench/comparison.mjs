// Keep the answer markers out of the prompts. They are an initial screen, not a substitute for checking citations.
export { normalize, rpc } from "./acceptance.mjs";
export const tasks = [
  ["ev", "中国2026和2027年购置符合条件的新能源乘用车，车辆购置税怎么减、每辆车减税上限多少元？与2024和2025年的政策和上限对比。给财政部、税务总局、工信部或中国政府网刊载的联合公告原文链接。", /减半/, /15000|1\.5万/, /免征|全免/, /30000|3万/, /gov\.cn/],
  ["ecb", "From the ECB’s June 2025 monetary policy decision, give the effective date, the size of the cut in basis points and the three resulting rates (deposit facility, main refinancing and marginal lending). Cite the ECB decision itself.", /11June2025|June112025|2025[-年/]0?6[-月/]11/i, /25/, /2(?:\.0+)?%/, /2\.150?%/, /2\.400?%|2\.4%/, /ecb\.europa\.eu/],
  ["languages", "Which OpenJDK JEP finalized virtual threads in JDK 21, and which Python PEP introduced exception groups and except* in Python 3.11? Give the two numbers and cite each proposal itself.", /444/, /654/, /openjdk\.org\/jeps\/444/, /peps\.python\.org\/pep-0654/],
  ["bepi", "核对 ESA 和 JAXA 各自的官方资料，BepiColombo 探测任务按 UTC 是哪一天发射的，运载火箭是什么？给出两个机构各一条能核实发射的链接。", /2018年?[-./]?10[月./-]?20|20October2018|October202018/i, /Ariane-?5|阿丽亚娜五|阿丽亚娜5/i, /esa\.int/i, /jaxa\.jp/i],
  ["temp", [
    "Read https://docs.python.org/3.13/library/tempfile.html#tempfile.NamedTemporaryFile . What are the defaults of delete and delete_on_close, and which version added delete_on_close? Cite the docs.",
    "Same Python docs, now TemporaryDirectory. Which versions added ignore_cleanup_errors and delete respectively, and how do you retain the directory on context manager exit? Include the docs URL."
  ], /delete_on_close/, /True/i, /3\.12/, /ignore_cleanup_errors/, /3\.10/, /False/i, /docs\.python\.org\/3\.13\/library\/tempfile/],
  ["robots", "Read https://www.rfc-editor.org/rfc/rfc9309.txt . What is the minimum parsing limit in KiB, what is the usual maximum cache age and its exception, and how many consecutive redirects should a crawler follow at minimum? Cite the text.", /500/, /24/, /5|five|五/i, /unreachable|不可达|无法访问|无法连接|访问不到/i, /rfc9309\.txt/],
  ["express", "读 Markdown 文件 https://raw.githubusercontent.com/expressjs/express/4.21.2/History.md ：4.21.0 条目的日期是什么？哪两个方法的哪种魔法字符串用法被弃用？再给出 4.20.0 对 res.clearCookie 弃用的两个选项名，附原文件链接。", /2024[-年/]0?9[-月/]11/, /location/i, /redirect/i, /back/i, /maxAge/i, /expires/i, /History\.md/],
  ["vite", "Read https://registry.npmjs.org/vite/6.1.0 . Report the exact JSON strings for engines.node, dependencies.rollup and dependencies.esbuild, preserving the semver operators. Link to the JSON.", /\^18\.0\.0\|\|\^20\.0\.0\|\|>=22\.0\.0/, /\^4\.30\.1/, /\^0\.24\.2/, /registry\.npmjs\.org\/vite\/6\.1\.0/],
  ["bank", [
    "读 https://static.cninfo.com.cn/finalpage/2024-10-30/1221556764.PDF 。截至报告期末，招行集团高级法下的核心一级资本充足率、一级资本充足率、资本充足率分别是多少？给 PDF 页码和原文链接。",
    "同一 PDF 合并现金流量表中，2024 年 1–9 月发行债券收到的现金、偿还债券支付的现金各多少人民币百万元？写清流入流出，给 PDF 页码和链接。"
  ], /14\.73/, /16\.99/, /18\.67/, /12/, /23004/, /62741/, /24/, /1221556764\.PDF/i],
  ["cash", "Use https://www.berkshirehathaway.com/2024ar/2024ar.pdf . From the consolidated statements of cash flows, give 2024 and 2023 net cash flows from operating and investing activities in millions of dollars, including signs. Give the printed K-page (not the PDF page index) and the PDF link.", /30592/, /49196/, /10287/, /32663/, /K[-–‑]?70/i, /2024ar\.pdf/i],
];
