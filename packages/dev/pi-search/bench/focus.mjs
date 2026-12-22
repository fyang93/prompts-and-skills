import { tasks as previous } from "./duel.mjs";
export { normalize, rpc } from "./acceptance.mjs";
const regression = ["ecb", "languages", "ev", "bepi", "nobelmed", "timestamps"];
export const tasks = [
  ...regression.map(id => previous.find(t => t[0] === id)),
  ["contrast", "From the W3C WCAG 2.2 normative text, what minimum contrast ratios apply to normal text and large text at AA, and which two point-size thresholds (regular and bold) define large-scale text? Cite the W3C standard itself.", /4\.5:1/, /3:1/, /18/, /14/, /bold|粗体/i, /w3\.org\/TR\/(?:WCAG22|wcag-2\.2|wcag22-|REC-WCAG22)/i],
  ["july", "核对美联储 2024 年 7 月 31 日货币政策声明：联邦基金利率目标区间上下限各是多少，是维持还是调整？委员会长期通胀目标是多少？附美联储当天声明原文。", /5(?:\.25|-?1\/4)/, /5(?:\.5|-?1\/2)/, /维持|保持|不变/, /2(?:\.0)?%/, /federalreserve\.gov\/newsevents\/pressreleases\/monetary20240731a\.htm/i],
  ["uri", "Read https://www.rfc-editor.org/rfc/rfc9110.txt and answer from §4.1, §15.4.9 and §15.5.6: what minimum URI length in octets is recommended, can a 308 response be heuristically cached, and which field MUST the origin server generate in a 405 response? Link to the text file.", /8000/, /yes|cacheable|可以|能缓存|允许/i, /Allow/i, /rfc9110\.txt/i],
];
