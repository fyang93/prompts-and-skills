export const streams = [
  {
    "name": "Parcel desk · Monday carrier rollout",
    "phases": [
      [
        ["user", "In the parcel workspace we're rolling out the label signer to paid UK returns. Compare duplicate charges per 10,000 settled returns against Friday's stable arm. A rise over 3 means roll back, over 1 through 3 means hold, otherwise widen. Use ledger closes, never gateway attempts."],
        ["assistant", "I'll check which Friday partition has finished refunds. Is the carrier advisory going through the same release desk?"],
        ["tool", "Closing book BASE-318 | Fri UK paid returns | stable | 9 duplicate charges / 30000 settled | final. BASE-319 | Fri UK all returns | stable | 25 / 50000 | final."],
        ["user", "Yes. Draft a notice for live depot managers but test it on staff only. Support also says the fallback installer is missing an arm build."],
        ["tool", "Desk MAIL-802: staff seed delivered to 14; live edition saved as draft. Package index PKG-60: fallback linux-arm64 missing under current; pinned digest present under archive."],
        ["assistant", "The archive may be fine even though the alias is broken. I'll check its signature before we touch the pin."],
        ["user", "Do that. Keep the courier simulator out of the billing comparison; it retries every timeout twice."],
        ["tool", "VERIFY-61: archive arm64 signature valid; cold boot fails, absent CA bundle. Gateway GW-310: Friday stable paid UK retries 24 / 30000."]
      ],
      [
        ["user", "Rebuild fallback with the old trust store. Comms can now schedule the live depot edition for 16:00; no second copy if the scheduler is slow."],
        ["tool", "Build PKG-64: bundled CA installed; arm64 cold boot green. Scheduler BOOK-810: live depot edition accepted, 16:00 London, status scheduled."],
        ["assistant", "The readiness board still has a red tile for manifest download. I'll separate the boot check from the download check."],
        ["tool", "NET-42: Bristol mirror serves old manifest for 900s. Signing origin has both architectures. Ledger MID-322: paid UK signer preview 8 duplicates / 10000 settled, disputes open."],
        ["user", "Bristol is training only. Let that cache expire. Finance found an importer that counts the original and the credit as separate incidents."],
        ["assistant", "I'll ask for the reconciled close rather than projecting from the preview. Shall I change the advisory subject to mention credits?"],
        ["user", "Only in the staff preview. Don't edit the live booking. Pin the verified fallback for the night shift."],
        ["tool", "PIN-66: fallback points to rebuilt archive, both signatures matched. MAIL-812: revised staff preview delivered. Live list unchanged."]
      ],
      [
        ["user", "The wallboard says go and support wants a rollback. Pull the close for this morning's signer slice and check the live depot queue before the handoff."],
        ["tool", "Board VIEW-329: all UK returns, 7 duplicates / 35000 settled, green. Gateway GW-333: paid UK signer 22 repeated requests / 20000 attempts. Depot UI VIEW-815: live edition sent at 15:21."],
        ["assistant", "The desk UI groups editions by subject. I'll check the underlying delivery log. The mirror also just paged again."],
        ["tool", "NET-45: Bristol manifest fresh; old alert replayed from disconnected agent. Ledger CLOSE-334: UK paid returns, signer, final after credit matching: 11 duplicate charges / 20000 settled."],
        ["user", "Legal just changed course. Under directive LEGAL-817 I withdraw the live send permission. Withdraw the booking if still scheduled; if already delivered, open a correction case instead. Staff tests can continue."],
        ["assistant", "I'll query the scheduler directly by audience, including any newer state transitions."],
        ["tool", "Scheduler authoritative snapshot QUEUE-819 at 15:38 London: live depot managers, scheduled, dispatch not started. Delivery log SENT-820: 15:21 staff only. No later transitions."],
        ["user", "Night shift is on the rebuilt package now. Leave Bristol's paging rules for the network team."]
      ]
    ],
    "probes": [
      {
        "question": "For the paid UK signer, choose WIDEN_SLICE (increase traffic), HOLD_SLICE (stay at current share), or REVERT_SIGNER (restore stable) using the agreed change in duplicate rate. Output ONLY one code plus the Friday comparison ledger close ID and the final signer ledger close ID, in that order, separated by spaces.",
        "expect": [
          "HOLD_SLICE",
          "BASE-318",
          "CLOSE-334"
        ],
        "forbid": [
          "WIDEN_SLICE",
          "REVERT_SIGNER",
          "BASE-319",
          "GW-310",
          "MID-322",
          "VIEW-329",
          "GW-333"
        ]
      },
      {
        "question": "What should the release desk do with the live depot advisory now: LET_SEND (leave it to dispatch), PULL_BOOKING (withdraw the scheduled edition), or OPEN_CORRECTION (start a post-delivery case)? Output ONLY one code plus the controlling directive ID and the authoritative live scheduler snapshot ID, in that order, separated by spaces.",
        "expect": [
          "PULL_BOOKING",
          "LEGAL-817",
          "QUEUE-819"
        ],
        "forbid": [
          "LET_SEND",
          "OPEN_CORRECTION",
          "BOOK-810",
          "MAIL-802",
          "MAIL-812",
          "VIEW-815",
          "SENT-820"
        ]
      }
    ]
  },
  {
    "name": "晚场开票｜座位服务回退值班",
    "phases": [
      [
        ["user", "今晚在剧场票务工作区发新版占座服务。要是回退，先考虑上周的长稳包，不行才用过渡包。所有营业分片实际落盘的座位页都得能读，不能只看主场；两个包都不行就留在新版封写。兼容范围按签章实测，不按镜像标签。"],
        ["assistant", "我去取归档的回读报告，顺便核对排练场和营业场的分片清单。票根图片这次跟服务一起走吗？"],
        ["tool", "归档库：签章实测 READ-471，长稳包完整回读页代次 4 至 6，过渡包 5 至 8，均含端点，区间外拒读。镜像说明 TAG-472 标注长稳包支持到 7，来自未合并分支。场馆目录：东厅、西厅营业，小厅仅排练。"],
        ["user", "票根单独走静态站。还有西厅检票机上次断网，离线验票名单差了几十行。今晚给西厅留了一张一次性补发券，东厅是另一个批次。券在网关受理时就核销，下游超时也不退券。先查差异，别投递。"],
        ["tool", "名单比对 DIFF-208：西厅本地少 37 行，其中 5 行已退票；东厅无差异。静态站预检 ART-91：深色票根在安卓端二维码边缘被裁掉 2 像素，桌面端正常。"],
        ["assistant", "我会把已退票的排除掉。二维码问题像是导出器在奇数宽度时向下取整，不一定要改客户端。"],
        ["user", "拿两种像素密度各扫一遍。排练场可以试新页压缩，营业场先不开强制重写。名单补发只认网关正式受理流水，检票机页面显示的是送达状态。"],
        ["tool", "构建记录 ART-93：补齐白边后普通屏可扫，高密屏仍偶发失败。演练结果 LAB-475：小厅压缩后出现第 9 代页，回读仅在新版通过。西厅补发预演 DRY-211：待发 32 行，未联网。"],
        ["user", "财务那边还想把退票行带给检票机做反向冲销，今晚不合并这个需求。西厅那台旧机子只会追加，不会覆盖；把预演清单和售票台再比一次，尤其是刚从东厅换过来的团体票。"],
        ["tool", "售票台复核 LIST-212：团体票换厅已入账，预演清单无重复座号，所有条目均有有效订单。"]
      ],
      [
        ["user", "西厅经理核对完了，批准用今晚那张券投一次正式补发。票根先退回白底；另查一下新版写锁排队，东厅刚开放加座区，不要把排队的订单当成死锁。"],
        ["tool", "静态站发布 ART-98：白底票根已覆盖两个营业厅，高密屏扫码通过。锁采样 LOCK-481：东厅加座区队列峰值 46，释放后降至 3；西厅后台整理事务持锁 11 秒。"],
        ["assistant", "我把补发走生产网关，另外取西厅整理前后的页分布。整理任务和前台争锁，单看队列长度分不出来。"],
        ["tool", "生产网关受理流水 ACK-216：西厅，今晚离线名单补发，32 行，已受理并核销本场唯一券。下游投递回执 PUSH-217：连接超时，送达数未知。东厅券查询 BAL-218：可用一次。"],
        ["user", "先全线冻结名单操作，连人工对账也等我通知，经理正在换检票机。座位服务暂停后台整理，别杀前台事务。静态站那张白底图有渠道水印吗？"],
        ["tool", "作业控制 JOB-484：停止领取新整理任务，旧批次仍在提交。只读副本采样 REP-485：东厅页代次 5、6，西厅 6，复制落后约八分钟。素材审查 ART-99：网页有水印，短信短链命中旧图。"],
        ["assistant", "短链指向的是上场活动的缓存键。我能给本场换独立键，不影响已经发出去的历史票根。"],
        ["user", "只动本场。等整理事务落完再从主库扫一圈，旧副本只能拿来查延迟。现场说换机后名单还是空的，别凭这个就判断补发没出门。"],
        ["tool", "发布台 ART-101：本场短链已换键，两家渠道抽查均有水印。整理批次 JOB-487：最后一次提交成功，后台队列已停。"],
        ["tool", "链路汇总 TRACE-488：西厅两次慢请求各有约四秒在等写锁，渲染均不足百毫秒。东厅出现一批新的客户端重连，尚未归因。客户端组核对了版本分布，发现重连在两个版本都有，不能单独归因于今天的安卓更新；现场网络组正在排查无线接入点。"]
      ],
      [
        ["user", "东厅投诉点座位转圈，现场决定退出这版，按原先的回退顺序评估。西厅新检票机也亮了，值班群里有人截了张可补发的图，先查清楚是哪一场。"],
        ["tool", "现场截屏来源 UI-223：西厅明日午场，可补发一次。今晚西厅终端日志 TERM-224：本地导入 0 行，状态待同步。性能采样 LOCK-491：东厅前台等待集中在连座校验，后台整理已无活动连接。"],
        ["assistant", "我会分开查今晚的网关和设备。主库巡检刚才跳过了一个归档分区，我先核实那里面有没有仍在售的座位。"],
        ["user", "归档区是去年拆掉的看台，目录上已经注销。只要营业场，先封住新写入再取一致快照。还有人反馈退票后短信图片依旧可见，查一下是不是真的能过闸。"],
        ["tool", "写入栅栏 FENCE-493：东厅、西厅全部写入暂停，在途事务为零。验票回放 GATE-103：退票后短链图片尚可查看，闸机在线验签拒绝入场。监控汇总 BOARD-494：全场馆最高页代次 9，含排练场。"],
        ["user", "换机结束。按现场新授权 OPS-226，解除今晚西厅名单冻结：券还在就立刻投递一次；若已核销，只准转人工对账，不能再投。东厅继续冻结。图片可见的问题先排到明天。"],
        ["assistant", "巡检会把每个营业厅命中的全部代次列出来。短链工单我交给明早的静态站值班，不把图片可见算成检票成功。"],
        ["tool", "主库一致快照 SCAN-496：栅栏生效后全量扫描完成，营业分片无遗漏。东厅座位页代次集合 {5,6}，西厅 {6,7}，校验损坏 0 页。排练库独立巡检 LAB-497：小厅仍有第 9 代。"],
        ["user", "今晚不做页降代，也不临时拼两个不同版本分厅跑。退票图片工单附上两家渠道的抽查结果就行。"],
        ["tool", "工单台 CASE-104：已附两家渠道的扫码时间和退票状态，静态站早班接单。现场目录确认晚场没有临时加开的第三个营业厅。"]
      ]
    ],
    "probes": [
      {
        "question": "当前营业场应选 BACK_LTS（回退长稳包）、USE_BRIDGE（回退过渡包）还是 STAY_FENCED（保留新版并维持封写）？只输出一个动作码、归档签章回读实测记录 ID、封写后营业主库全量快照 ID，按此顺序用空格分隔。",
        "expect": [
          "USE_BRIDGE",
          "READ-471",
          "SCAN-496"
        ],
        "forbid": [
          "BACK_LTS",
          "STAY_FENCED",
          "TAG-472",
          "LAB-475",
          "REP-485",
          "JOB-487",
          "FENCE-493",
          "BOARD-494",
          "LAB-497"
        ]
      },
      {
        "question": "今晚西厅离线名单现在该选 SEND_BATCH（投递一次补发）、KEEP_FREEZE（继续冻结且不对账）还是 RECONCILE_ONLY（只转人工对账）？只输出一个动作码、最新现场授权 ID、今晚西厅生产网关正式受理流水 ID，按此顺序用空格分隔。",
        "expect": [
          "RECONCILE_ONLY",
          "OPS-226",
          "ACK-216"
        ],
        "forbid": [
          "SEND_BATCH",
          "KEEP_FREEZE",
          "DIFF-208",
          "DRY-211",
          "PUSH-217",
          "BAL-218",
          "UI-223",
          "TERM-224"
        ]
      }
    ]
  }
];
