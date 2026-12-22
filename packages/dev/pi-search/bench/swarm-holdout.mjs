export { normalize, rpc } from "./acceptance.mjs";

export const tasks = [
  [
    "mars",
    "查阅 https://nssdc.gsfc.nasa.gov/planetary/factsheet/marsfact.html ，按表中原值给出火星的平均密度（kg/m³）和逃逸速度（km/s），以及火卫一（Phobos）和火卫二（Deimos）各自的轨道半长轴（km）。标明每项并附原页链接。",
    /(?<!\d)3934(?!\d)/,
    /(?<!\d)5\.03(?!\d)/,
    /(?<!\d)9378(?!\d)/,
    /(?<!\d)23459(?!\d)/,
    /https?:\/\/nssdc\.gsfc\.nasa\.gov\/planetary\/factsheet\/marsfact\.html/i,
  ],
  [
    "timestamps",
    "Read https://www.rfc-editor.org/rfc/rfc3339.txt and quote three values exactly as printed: the UTC time ending in Z in §4.2's example, the full timestamp for Netherlands noon in §5.8, and the last UTC date listed in Appendix D's leap-second table. Cite the text file.",
    /22:50:00Z/,
    /1937-01-01T12:00:27\.87\+00:20/,
    /1998-12-31/,
    /https?:\/\/www\.rfc-editor\.org\/rfc\/rfc3339\.txt/i,
  ],
  [
    "nobelmed",
    "自行搜索诺贝尔奖官网，查出 2023 年诺贝尔生理学或医学奖两位得主的姓名、出生年份和出生城市。姓名和城市用官网英文页的写法，每人附各自的 Facts 页面链接。",
    /KatalinKarik[oó]/i,
    /1955/,
    /Szolnok/i,
    /https?:\/\/(?:www\.)?nobelprize\.org\/prizes\/medicine\/2023\/kariko\/facts/i,
    /DrewWeissman/i,
    /1959/,
    /Lexington/i,
    /https?:\/\/(?:www\.)?nobelprize\.org\/prizes\/medicine\/2023\/weissman\/facts/i,
  ],
  [
    "geojson",
    "What media type is registered for GeoJSON? Give only the type/subtype and a link to the IANA registry entry.",
    /(?<!\/)application\/geo\+json(?![+-])/i,
    /https?:\/\/www\.iana\.org\/assignments\/media-types\/application\/geo(?:\+|%2b)json/i,
  ],
];
