export const streams = [
  {
    "name": "HarborHop · morning crossings",
    "phases": [
      [
        ["user", "In HarborHop ops, review Android offline boarding, the stranded rider in the Elm thread and the fare FAQ. For rollout compare failed first scans per eligible phone with the fixed pier control. Widen for a drop of at least 0.20 percentage points, roll back for any rise, otherwise hold."],
        ["tool", "BASE-417 | pier control, Android | 1,200 eligible phones; 18 failed first scans. Total red flashes including rescans: 46."],
        ["assistant", "The FAQ still prices bikes as luggage. Is that changing on the same sailing?"],
        ["user", "Only on the island route. Patch the help draft, not the bot. Elm needs a replacement boarding link by text; if there's no delivery confirmation by noon you can email it."],
        ["tool", "DRAFT-632 saved island bike exception. Search preview still shows the mainland article."],
        ["tool", "SMS-831 | Elm replacement link | carrier accepted 10:14, delivery report pending. One live link."],
        ["assistant", "The rider also mentions a duplicate bank charge. I checked the fare ledger separately."],
        ["tool", "PAY-288 | Elm | one capture, one expired authorization. No second settlement."]
      ],
      [
        ["user", "The pier lead wants to stop the trial over a wall of red scans. Check whether the dashboard is counting the barrier retries. Also look up why Elm is red in the contact queue."],
        ["tool", "DASH-094 Android pilot: 51 red flashes, 1,600 eligible phones. Counter includes repeated taps at the same gate."],
        ["tool", "SMS-839 | Elm survey invitation | rejected by carrier. Replacement link delivery callback still missing."],
        ["assistant", "The queue badge rolls up every message to a rider. The pier team sent a first pass at grouping taps."],
        ["tool", "AUDIT-706 | pilot preliminary | 18 first failures in 1,600 eligible phones. Gate C upload incomplete."],
        ["user", "Leave Elm's email fallback in place for now. The island desk found the bike exception doesn't apply to tandems. Fix that and publish the article, but leave chatbot training paused."],
        ["tool", "PUB-645 island fare guide live, tandem surcharge retained. Bot index unchanged."],
        ["assistant", "The pier team is reconciling the missing gate against handheld logs, not adding its raw counter to the totals."]
      ],
      [
        ["user", "It's past noon. The island bot is still quoting the old bike price. Check its source before we train it. Did the complete pier file land?"],
        ["tool", "BOT-202 answer trace: mainland baggage article, stale island alias. New island page passes direct lookup."],
        ["tool", "AUDIT-729 | final Android pilot, all gates | 1,600 eligible phones. Of 29 flagged events, five were repeat taps and two others were scanner self-tests. All remaining events were distinct eligible first-scan failures."],
        ["assistant", "The island alias can be fixed independently of training. The Elm email is still an unsent draft."],
        ["user", "Fix just the alias. Elm's rider has now reached the desk; pull their revised contact consent and the latest delivery state."],
        ["tool", "MAP-257 island alias switched; test question retrieves the tandem exception."],
        ["tool", "CONSENT-516 | Elm | supersedes noon plan. No email. If carrier accepted the replacement text, wait even without a delivery report. Only if rejected, call the rider instead."],
        ["tool", "POLL-884 | Elm | no new carrier events on either message since the morning. No outbound email or call."]
      ]
    ],
    "probes": [
      {
        "question": "What should happen to the Android offline trial: WIDEN_PILOT (expand), HOLD_PILOT (keep current size), or REVERT_PILOT (roll back)? Output ONLY one code followed by the fixed control measurement ID and the final pilot audit ID, separated by spaces.",
        "expect": [
          "HOLD_PILOT",
          "BASE-417",
          "AUDIT-729"
        ],
        "forbid": [
          "WIDEN_PILOT",
          "REVERT_PILOT",
          "DASH-094",
          "AUDIT-706",
          "PAY-288"
        ]
      },
      {
        "question": "For Elm's replacement link now, choose EMAIL_LINK (send the fallback email), CALL_RIDER (phone the rider), or WAIT_REPORT (make no further contact). Output ONLY one code followed by the original replacement text carrier receipt ID and the controlling contact consent ID, separated by spaces.",
        "expect": [
          "WAIT_REPORT",
          "SMS-831",
          "CONSENT-516"
        ],
        "forbid": [
          "EMAIL_LINK",
          "CALL_RIDER",
          "SMS-839",
          "POLL-884",
          "PAY-288"
        ]
      }
    ]
  },
  {
    "name": "拾练 · 跟练课售后交接",
    "phases": [
      [
        ["user", "今天在拾练的客服工作台处理三件事：青柠那单月卡退费、安卓锁屏后节拍器不响，还有白鹭教练给客服培训用的录音。青柠买的是单独月卡，没上过课。从权益实际开通到客户首次明确提出退费，不超过36小时原路退，超过36小时但不超过72小时转等额课金，再晚就拒退。"],
        ["tool", "BILL-360 青柠订单流水：6月10日 05:20 UTC 扣款成功。因上一张体验卡未到期，新卡当时显示待生效，未产生预约。"],
        ["assistant", "支付页显示的是扣款时刻，我又查了会员服务的状态变更。白鹭发来的两条音频在手机端都叫“纠正呼吸”，预览图也一样。"],
        ["tool", "PASS-482 青柠月卡权益日志：6月11日 19:40 UTC 由排队转为生效。开通来源为到期自动衔接，使用次数为零。"],
        ["user", "白鹭的两段先都放进内部试听区，甲段是这次要交给培训组的，暂时别放进公开帮助页。安卓那边不要让用户直接关掉所有省电设置，先拿测试机对比。"],
        ["tool", "LIB-205 已存入受限试听区：甲段时长42秒，乙段时长39秒；未生成外链。导入器按上传顺序标号，两条都自动标为单人讲解。"],
        ["user", "锁屏投诉这周突然多起来，运营怀疑和新上的夜跑课有关。测试别只用新课，用老版本的热身课再跑一遍，排除是素材尾部有静音。青柠那边客服刚发来一张转人工的截图，帮我看看它究竟是哪一步。"],
        ["tool", "LAB-611 安卓14真机，开省电模式，锁屏后节拍中断；同机播放普通课程音频连续十分钟正常。蓝牙耳机与扬声器表现一致。换用下载到本地的旧课热身素材后，节拍仍在熄屏半分钟后停止，解锁立刻恢复。"],
        ["assistant", "两种播放路径用的不是同一个音频会话。我让值班同事在切换到其他音乐应用和纯锁屏两种情况下分别复测。"],
        ["tool", "CASE-307 青柠客服主单：北京时间6月14日 10:05 转入人工退款队列。此前有合并记录，主单未保留旧会话正文。"]
      ],
      [
        ["user", "青柠说转人工前一天就跟机器人说要退了，去查合并前的对话，咨询价格不算退费。白鹭刚签了许可，两段都可以用于内部新人课和公开的帮助页。先核一下说话人，排期我来定。"],
        ["tool", "AUTH-724 白鹭素材授权入库：甲、乙均允许客服内训和公开帮助页使用。排期未提交，试听区仍为受限状态。"],
        ["tool", "CHAT-156 青柠旧会话索引，北京时间6月13日 14:50“这个月卡怎么比上次贵”，下一条索引是当晚 21:16“退款要多久”。中间有离线补传缺口。"],
        ["assistant", "索引里的第二句也可能是在追问进度。我向消息归档申请了补传前的原始记录。安卓复测有一个跟省电开关不一致的结果。两个客户端的消息排序方式不一样，旧版按接收时间，新版优先采用发送时间。"],
        ["tool", "LAB-638 同一台手机，省电关闭，锁屏依然中断；保持屏幕常亮再切到音乐应用，节拍暂停，切回后恢复。课程播放器锁屏正常。"],
        ["tool", "QUEUE-641 锁屏相关工单初筛：本周收进来二十七条，其中十一条是同一个夜跑群转发的操作视频，没有附上本人设备信息；另有六条提到切换音乐后没法同时听见两种声音。原始工单尚未拆分，按课程聚合时全部归到了夜跑课。"],
        ["user", "把切音乐导致暂停的情况单独归类，那是预期行为。录音不要只听开头，上次学员在最后几秒接话，自动标签没检出来。群里转发的也先别算成十一个独立复现，把能联系到的原视频作者留给安卓值班同事回访。"],
        ["tool", "EAR-851 人工全段复听，甲段：开头到第35秒是教练示范，末尾有人问“这样对吗”，核实为跟练学员本人，非教练模仿。原始音轨没有分声道。"],
        ["tool", "EAR-853 人工全段复听，乙段：只有白鹭本人，背景的短促人声是同一句示范的回声，未发现第二位说话人。"],
        ["assistant", "工作台的两张试听卡片还在共用同一张封面。我建议用时长区分它们，排课和帮助页都还没动。"]
      ],
      [
        ["user", "先把安卓锁屏那条的客服说明改掉，别再推荐去关省电。青柠补传的消息到了就按原始时间算，别按服务端重新入库的时间。白鹭昨晚又改了主意，培训组在催甲段，先查一下授权台。"],
        ["tool", "FIX-672 安卓候选包把节拍器切到课程播放服务，锁屏测试持续十五分钟未中断；来电期间按设计暂停。商店线上包尚未包含这次改动。"],
        ["assistant", "我会把线上临时办法和候选包结果分开，避免客服误报已经修复。归档里发现了旧会话的两条补传消息。客服后台的版本列表还挂着一条发布成功的通知，需要确认发布对象。"],
        ["tool", "SYNC-499 青柠会话补传作业完成，北京时间6月14日 19:12 写入检索库。共补齐两条消息，去重后时间线连续。"],
        ["tool", "MSG-518 青柠合并前完整会话核验：北京时间6月13日 15:30 客户发出“这张月卡我不用了，请给我退款”，15:31 机器人回复。此前只有问价。这是首条明确退费请求，时间取自原始消息，北京时间为 UTC+8。"],
        ["user", "青柠的卡仍然没用过，客服只做资格判断，不要实际打款。安卓说明先给一线用，用户端的更新公告等商店过审。"],
        ["tool", "HELP-686 一线知识库已替换锁屏话术：建议暂时保持前台亮屏，删除关闭省电的步骤。未推送更新公告。"],
        ["tool", "STORE-690 应用商店控制台：审核中的版本是昨晚提审的候选包，今天早上显示的“发布成功”指的是课程详情页截图更新，并非安装包上线。灰度渠道里只有公司测试机能拿到含锁屏修复的构建。"],
        ["tool", "AUTH-799 白鹭最新签署的变更单，即刻取代前次许可：撤回所有公开使用权；只有教练本人出声的片段可留作内部培训。凡有学员出声的整段均须从培训素材库及其试听区移除，不接受剪辑后保留。"],
        ["assistant", "培训排期还没有锁定，素材库与试听区共用原件，公开帮助页目前也没有引用这批录音。"]
      ]
    ],
    "probes": [
      {
        "question": "按约定规则，青柠的月卡适用哪种处理？REFUND_CARD（原路退）、GRANT_CREDIT（转等额课金）、DENY_REFUND（拒退）。只输出一个代码、权益实际开通日志ID、核实首次明确退费请求的原始会话证据ID，三者用空格分隔。",
        "expect": [
          "REFUND_CARD",
          "PASS-482",
          "MSG-518"
        ],
        "forbid": [
          "GRANT_CREDIT",
          "DENY_REFUND",
          "BILL-360",
          "CASE-307",
          "CHAT-156",
          "SYNC-499"
        ]
      },
      {
        "question": "培训组现在应怎样处理白鹭的甲段原件？PUBLISH_CLIP（允许公开发布）、STAFF_ONLY（仅留作内训）、REMOVE_CLIP（从培训素材库和试听区移除整段）。只输出一个代码、甲段人工全段复听记录ID、当前生效的授权变更单ID，三者用空格分隔。",
        "expect": [
          "REMOVE_CLIP",
          "EAR-851",
          "AUTH-799"
        ],
        "forbid": [
          "PUBLISH_CLIP",
          "STAFF_ONLY",
          "EAR-853",
          "AUTH-724",
          "LIB-205"
        ]
      }
    ]
  }
];
