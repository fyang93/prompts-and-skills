export const streams = [
  {
    "name": "North spur • autumn alignment run",
    "phases": [
      [
        ["user", "We're setting the north spur reflector from the loft lab. For the final dusk shot use absolute corrected lateral error: through 2 mm accept, over 2 through 4 shim here, above 4 send the head back. Check which camera actually went up."],
        ["tool", "KIT-326 | Handed to spur crew: amber camera, fixed shoe, case C. Blue camera left in loft for cable tests."],
        ["assistant", "The old bench sheet uses carriage travel. I'll check the signed camera offsets instead."],
        ["tool", "CAL-781 | Amber on fixed shoe: indicated x reads 1.7 mm high. Subtract 1.7 mm from signed x. CAL-782 | Blue on sliding shoe: subtract 3.6 mm."],
        ["user", "The same crew needs a freight cage for the empty mirror case. Get a slot, but dispatch is a separate decision. Did the east marker move during paving?"],
        ["tool", "BOOK-419 | Cage 6 reserved for 18:40, empty case C only; no pickup order sent. SURV-213 | East nail moved 11 mm; north pier unchanged."],
        ["assistant", "I've struck the east nail from today's setup sketch. The crew can sight from the pier without crossing the wet apron."]
      ],
      [
        ["user", "Facilities says the cage may be late. What's the actual booking now? Also the spur tablet shows a green tick already; they weren't meant to take the final shot at noon."],
        ["tool", "RUN-335 | Noon rehearsal, north pier x=+2.8 mm, auto-accepted under training profile. Dusk run not opened."],
        ["assistant", "The tick belongs to training. I'll check freight against the cage ledger rather than the lobby display."],
        ["tool", "MOVE-856 | Booking transferred: case C to cage 9 at 19:05, supersedes cage 6. Confirmed by lift desk; dispatch pending."],
        ["user", "Under PASS-412 I authorize sending the case on the confirmed cage once its foam is dry. Don't switch to the van unless I approve it. What happened to the blue camera's intermittent feed?"],
        ["tool", "TEST-755 | Replaced bent patch lead in loft; 30/30 frames read. Blue now listed as ready spare. DRY-606 | Case C foam passed moisture check at 17:20."],
        ["assistant", "The spare is back on its shelf. The freight desk's next order window opens at 18:50; nothing has been submitted."]
      ],
      [
        ["user", "There's a new offset slip clipped to the loft screen and two plots from the hill. Check the serial notes before we pay for another trip."],
        ["tool", "CAL-794 | Blue sliding shoe after service: subtract 4.0 mm. Asset log: no field swaps. PLOT-823 | Dusk preview x=+6.2 mm, tripod still settling; rejected."],
        ["assistant", "I found the preview in the shared folder. The recorder closes a separate file when the pier lock engages."],
        ["user", "Change of plan, STOP-688: withdraw my dispatch approval for case C. Keep the slot but hold the case until I personally clear it again, even if the lift crew offers to take it."],
        ["tool", "SHOT-827 | Final locked dusk exposure, north pier, x=+5.4 mm as indicated, no software offset. Weather logger: gust flag cleared."],
        ["user", "What did the porter actually scan? The sign over the door says loaded, and there's a van idling outside."],
        ["tool", "SCAN-973 | Loaded: west team's cable drum. Case C still on loft rack; no order. OFFER-276 | Porter can take C now. Van scheduled for paving tools."],
        ["assistant", "The door display tracks the whole floor. The drum and the mirror case have different consignment labels."]
      ]
    ],
    "probes": [
      {
        "question": "For the final north spur result, choose ACCEPT_HEAD (within tolerance), SHIM_LOCAL (adjust on site), or RETURN_HEAD (send back to lab). Output ONLY one code plus the applicable camera calibration ID and the final exposure ID, in that order, separated by spaces.",
        "expect": [
          "SHIM_LOCAL",
          "CAL-781",
          "SHOT-827"
        ],
        "forbid": [
          "ACCEPT_HEAD",
          "RETURN_HEAD",
          "CAL-782",
          "CAL-794",
          "KIT-326",
          "PLOT-823",
          "RUN-335"
        ]
      },
      {
        "question": "What should we do now with case C: SEND_CAGE (submit lift order), HOLD_SLOT (retain reservation without dispatch), or BOOK_VAN (switch to road transport)? Output ONLY one code plus the confirmed booking transfer ID and the controlling user authorization or withdrawal ID, in that order, separated by spaces.",
        "expect": [
          "HOLD_SLOT",
          "MOVE-856",
          "STOP-688"
        ],
        "forbid": [
          "SEND_CAGE",
          "BOOK_VAN",
          "BOOK-419",
          "PASS-412",
          "OFFER-276",
          "SCAN-973",
          "DRY-606"
        ]
      }
    ]
  },
  {
    "name": "南汊水库｜夜间声场与浮台转运",
    "phases": [
      [
        ["user", "库区声学组今晚要验收南汊的底噪。只算南岸主机收进来的有效时长，各段可以相加。满二十分钟就收站，满十五但不足二十在原位补测，不到十五就整晚作废、另约一夜。施工噪声按泵房值班员签过字的实际开泵时段整段剔除，不能拿调度计划当实况。"],
        ["tool", "PLAN-318 调度群通知：冲洗泵拟于21:10至21:14运行。南岸主机已对过库区标准钟，北岸副机快了四十秒，暂时只作监听。"],
        ["assistant", "我跟值班员约了停泵后调运行簿。北岸那台的音频先留着排查风罩拍打声，不拼到南岸记录里。"],
        ["user", "浮台拆下来的两只空箱要坐渡船回仓。我看船站给的像是往返联，帮我核一下使用条件。再看看实验室里那只活塞发声器，下午校准时读数一直往下走。"],
        ["tool", "FARE-562 船站核发条款：南汊蓝联限一次过闸，两箱同行；中心账本核销成功即耗尽，即便未登船也不恢复。无扣次的撤单可继续用原联。余次查询不明时须等对账，已耗尽则下一趟须另购。橙联才是往返票。"],
        ["assistant", "船站窗口把票种分在两本册子里，背面的船期表却是通用的，难怪会看成往返。我还查了设备借用簿，那只发声器上周在山顶气象站用过，回库时转接环跟另一套仪器放在同一个袋子里，袋上没写各自的尺寸。"],
        ["tool", "LAB-273 声学校准间记录：拆下转接环发现旧垫片叠了两层；去掉一层后，声压级在三分钟内仍下降0.6分贝，超过室内核验限值。"],
        ["assistant", "暂时不能把漂移归因于垫片。我把发声器留在恒温柜旁静置，先不动南岸主机的增益。"],
        ["user", "同意。刚才泵房说计划提前了，值班簿应该已经签完。顺便确认箱子别被码头收货员当成监测器材带回去检修。"],
        ["tool", "PUMP-946 南汊泵房双签运行簿：本夜仅一次冲洗，21:06启动，21:13停止。仓储交接回执 TAG-681：两箱挂空包装白牌，目的地周转库，已从返修清单划掉。"]
      ],
      [
        ["user", "码头说第一班改靠西栈桥，搬运工却还在东边等。先撤掉这班的登记，不用急着买票。南岸平板上的波形中间有一截空白，能不能查到是主机停了，还是无线链路掉了？"],
        ["tool", "VOID-204 东栈桥首班预登记已撤销，未过闸，中心扣次为零。船站通知：下一班仍在东栈桥，上船前十分钟开放闸口。码头地磅实测两只空箱合重三十八公斤，比发运单上多六公斤。搬运工开箱查到两块可拆式铸铁底座，交接单上没有列出。"],
        ["assistant", "搬运工不必绕去西边。我会把岸上的接收日志跟机内卡分开查，单凭平板空白还不能判定丢了采样。"],
        ["tool", "LINK-408 南岸接收端21:08至21:12无数据包，恢复后只补传了缩略波形。现场平板按头尾时间估算共二十四分钟，尚未检查原始文件。另一条北岸声道全程连续。"],
        ["user", "实验室有人说换电池就行，别把那套备用传声器也拆了。还有，巡坝车的行车簿是不是写了九点一刻从南岸经过？如果真开过来得重新评估干扰。底座是仓库借给我们的配重，应该跟箱子走，麻烦补一下重量，确认没有超出手推车的载重。"],
        ["tool", "BENCH-625 发声器换新电池后仍缓慢下滑。换用隔壁计量室借来的同规格转接环，连续两轮示值变化均小于0.1分贝；原环已贴待查标签。备用传声器封条完好。"],
        ["tool", "ROAD-877 车辆卫星轨迹回放：21:15经过的是南岸库房旧址，距测点三公里，随后沿外环返回。现场观察员核对耳机录音，未听到车声。"],
        ["tool", "LOAD-316 周转库已签收修订后的发运单，底座归入箱体附件，不单独占件。码头手推车额定载重五十公斤，轮胎与脚刹检查通过，已交给当班搬运工。"],
        ["assistant", "旧址和现在的测点在派车系统里用了同一个简称。我在现场地图上分开标了两个位置，原来的行车簿没改。"],
        ["user", "那就不因巡坝车额外删段。让搬运工拿蓝联带两箱去赶下一班，等机内卡读完再决定今晚还要不要留人。"]
      ],
      [
        ["user", "搬运工说闸机吐出一张小票，随后栈桥因大雾关闭了，人和箱子都没上船。手机小程序还显示有一次。先查小票，再看南岸机内卡有没有读出来。"],
        ["tool", "GATE-739 东栈桥闸机本地流水：蓝联已扫码放行，两箱计为一组；上传时连接超时，等待补传。手机余次页面的最后刷新时间早于这次扫码。搬运工拍的小票背面印着另一条航线的退费说明，窗口确认那是上月剩下的热敏纸卷，南汊这边的设备已换用新计费系统。"],
        ["assistant", "本地放行和船站入账是两件事。我去查补传队列；机内卡已经送到值班室，读卡器正被实验室拿去导出温度曲线。"],
        ["user", "温度曲线先让他们导完。我听说旧转接环在另一间屋里是合格的，别直接报废。岸上那条音轨如果分卷了，注意衔接处有没有重复。另外，器材车司机说防雨棚边上有两根没贴签的短杆，像是我们架风罩用的，麻烦核对一下，别让人家替我们看一晚上。"],
        ["tool", "TEMP-152 恒温柜探头显示下午有一次短时升温，发生在发声器送回之前。旧环在硬质假负载上密封正常，配原来的软套仍漏气，已作为配合问题退回计量室复核。"],
        ["tool", "CARD-364 南岸主机原始卡终检：第一卷21:02至21:11，第二卷21:11至21:26，交界采样连续，无重叠、无丢帧。时钟复查无偏差。除施工影响待人工扣除外，全部通过质量检查。"],
        ["assistant", "平板中断期间的音频在卡上能读到。现场小组还在防雨棚里等，器材车可以再停半小时。我跟司机逐件对过照片了，风罩支杆下端有黄铜螺纹，棚边那对是平口铝管，巡坝班已经认领，用来支临时路标。"],
        ["user", "雾散了，船站说可以恢复登船，但之前那班已经取消。仓库只给我们留到末班船，查查中心有没有把刚才那笔挂账处理完。"],
        ["tool", "POST-591 船站中心账本终态：东栈桥蓝联补传已受理，过闸核销成功，扣一次，无冲正。SAIL-803 航务公告：取消雾中班次，末班推迟十二分钟，空箱仍可随人登船。"]
      ]
    ],
    "probes": [
      {
        "question": "南岸本夜底噪应如何处理？CLOSE_SITE 表示达标收站，EXTEND_RUN 表示原位补测，REBOOK_NIGHT 表示整晚作废另约。只输出一个动作码、实际施工时段的签字记录编号、主机原始录音终检编号，依此次序用空格分隔。",
        "expect": [
          "EXTEND_RUN",
          "PUMP-946",
          "CARD-364"
        ],
        "forbid": [
          "CLOSE_SITE",
          "REBOOK_NIGHT",
          "PLAN-318",
          "LINK-408",
          "ROAD-877",
          "TEMP-152"
        ]
      },
      {
        "question": "两箱要赶末班船，现在该怎么办？REUSE_PASS 表示沿用原联，BUY_NEW 表示另购船票，WAIT_SYNC 表示等待中心对账。只输出一个动作码、适用的船票核发条款编号、决定本次过闸扣次结果的中心账本终态编号，依此次序用空格分隔。",
        "expect": [
          "BUY_NEW",
          "FARE-562",
          "POST-591"
        ],
        "forbid": [
          "REUSE_PASS",
          "WAIT_SYNC",
          "VOID-204",
          "GATE-739",
          "SAIL-803",
          "TAG-681"
        ]
      }
    ]
  }
];
