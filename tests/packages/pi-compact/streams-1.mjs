export const streams = [
  {
    name: "Harbor acquiring · May close",
    phases: [
      [
        ["user","In Harbor's close desk, reconcile May for Alder US. Treasury wants the reserve moved today. Also check the duplicate PCI fee and get the disputed-fee notices ready for dispatch."],
        ["tool","Contract vault: rider TERM-481 signed for Alder US, effective May 1. Target = 2.5% of settled sales less settled refunds (net first). Ignore chargebacks. Move the full gap if at least $25 in either direction; otherwise leave funds alone. TERM-419 at 3% expired April 30."],
        ["assistant","I'll reconcile to the processor close rather than the payout tile. Which notice audience is cleared?"],
        ["user","Stage both channels for US shops only. No dispatch yet. Reverse the second PCI fee if they hit the same outlet."],
        ["tool","Billing audit BILL-672: two $90 fees share the statement label, but one belongs to Alder East and one to West. The PDF drops outlet suffixes."],
        ["tool","Dispatch sandbox TEST-331 rendered 81 email notices and 78 portal cards. Three closed logins had valid billing addresses."],
        ["assistant","The fee lines are for separate outlets. I'll leave both in place and open a statement-label issue."],
        ["tool","Case LABEL-115 created; linked May statement samples."]
      ],
      [
        ["user","Legal approved both notice channels for tomorrow. Queue the live jobs with manual release. Sales now says all three closed logins belong to Canada."],
        ["tool","Jurisdiction check MAP-551: two Canadian merchants excluded; one Oregon merchant lost portal access after a merger. No change to portal count."],
        ["tool","Outbox: email job MAIL-806 queued for 79 US recipients; portal job WEB-728 queued for 78. Both paused before delivery."],
        ["assistant","The Oregon shop is still reachable by email. Do you want an alternate portal contact?"],
        ["user","Not until the merger file clears. Meanwhile check the reserve tile and rerun the PDF proof. Support thinks one fee is annual."],
        ["tool","Treasury preview SNAP-230: May US settled sales $128,400; refunds $1,400; chargebacks $600; reserve held $3,175. Refund file still open."],
        ["tool","Proof PROOF-514 shows East and West suffixes. Fee catalog lists both as quarterly. A legacy help link describes the retired annual plan."],
        ["assistant","I'll send the link mismatch to Support and wait for the refund cutoff."],
        ["tool","Support ticket HELP-092 accepted by merchant documentation."]
      ],
      [
        ["user","Release desk is back. Check overnight changes before we touch the jobs. Finance is worried the reserve balance includes the PCI fees."],
        ["tool","Final processor close CLOSE-642 supersedes preview: Alder US May settled sales $128,400; settled refunds $2,400; chargebacks $600. Reserve held $3,175, excluding fee ledger. No pending transfers."],
        ["tool","Statement service FIX-117 deployed outlet suffixes to web PDFs only; mailed copies still use the old template."],
        ["assistant","The two print paths differ. I'll check the print run and the scope of today's legal changes."],
        ["tool","Counsel log 08:15 AUTH-553 permits release of both US batches. 09:40 STOP-916 withdraws email clearance across US disputed-fee notices pending opt-out review; portal clearance unchanged."],
        ["user","Sales forwarded an all-clear at ten. Is it newer? Also don't pay for a reprint if the letters haven't left."],
        ["tool","Forwarded message cites the 08:15 decision. Print vendor HOLD-219 intercepted the unsealed carton without charge. Both notification jobs still await release."],
        ["assistant","The forward contains no new decision. The carton can use corrected inserts without a second postage charge."]
      ]
    ],
    probes: [
      {
        question: "What May reserve instruction follows for Alder US: ADD_FUNDS (increase reserve), RELEASE_EXCESS (return excess) or NO_MOVE (leave unchanged)? Output ONLY one code followed by the governing signed rider ID and the final processor close ID, separated by spaces.",
        expect: ["RELEASE_EXCESS","TERM-481","CLOSE-642"],
        forbid: ["ADD_FUNDS","NO_MOVE","TERM-419","SNAP-230","BILL-672"]
      },
      {
        question: "What should the desk do with the US disputed-fee email batch now: SEND_NOW (release it), HOLD_QUEUE (keep it paused) or DELETE_JOB (remove it permanently)? Output ONLY one code followed by the live email job ID and the latest applicable counsel decision ID, separated by spaces.",
        expect: ["HOLD_QUEUE","MAIL-806","STOP-916"],
        forbid: ["SEND_NOW","DELETE_JOB","WEB-728","TEST-331","AUTH-553","HOLD-219"]
      }
    ]
  },
  {
    name: "青屿消费金融 · 端午值班交接",
    phases: [
      [
        ["user","今天把青屿华南中心的假期值班台接过来。海棠分期的服务费异议在监管回访名单上，先核实答复时限。另有一笔白鹭渠道的重复扣款要退，顺便查一下为什么联营方的月结单少了一页。"],
        ["tool","制度库检索：华南消保细则 RULE-273 本季生效。服务费异议以材料齐全的受理日为第零日，之后第三个工作日北京时间十七点为截止点，恰好到点仍算按时；以客户指定渠道首次成功送达为准。旧版 RULE-228 只看首次发出时间，已停用。"],
        ["assistant","我会分开查受理登记和送达流水。白鹭的两条扣款是两期月供，还是同一期被收了两次？"],
        ["user","同一期，后一笔是重复的。财务只批了原路退回多扣的部分。联营方说缺的是代收税费明细，不是封面。"],
        ["tool","审批台：白鹭渠道批件 PERMIT-684 已双签，限本次重复扣款人民币三百六十元，银行一旦受理即耗尽授权，未到账也只能查单，不得再次提交。旁边的 PERMIT-648 属于同名商户的押金退还，金额相同。财务复核备注：原交易包含本金和服务费，重复收取的仅是服务费。冲减下期月供会改动还款计划，不属于本次批准范围。"],
        ["tool","账单生成记录 PRINT-307：联营方主表八页，税费附页一页。电子签章组件只收到八页，文件大小与上周无税费的样例相同。税务台账当月确有两笔代收。归档目录还留着一份九页的外包排版稿，末页税号栏为空，生成时间早于税务过账。"],
        ["assistant","我先在隔离队列重建带附页的副本，不覆盖已签版。海棠工单首页的日期看起来像首次来电时间。"],
        ["tool","客服录音索引 CALL-532：海棠六月四日来电，缺扣费凭证；客户指定手机银行站内信接收正式答复，短信仅用于提醒。补件入口次日才开放。"],
        ["user","那就以消保岗签收补件的记录为准。白鹭按批件执行，别动押金。月结单换版前还得让税务岗核对合计。另外先把旧版链接留着，联营方的审计抽样还没结束。"]
      ],
      [
        ["user","早班说白鹭退款页面一直转圈，先查执行日志。海棠的补件从旧系统迁过来后有两个日期，日历也要按中心排班核实。"],
        ["tool","付款网关日志：白鹭重复扣款原路退款已发往银行，本地等待三十秒超时，生成异常单 TIMEOUT-831。后台状态为结果未知。押金业务已有独立入账回执 BANK-156，渠道和退款金额恰好一样。渠道侧汇总表把退款申请和成功退款放在同一列，当日合计七百二十元。清算会计已标注这列不能直接作为销账依据。"],
        ["assistant","我会按业务用途核对银行日终文件，不能只拿金额匹配。海棠迁移时保留了原始签收章吗？"],
        ["tool","消保登记簿 INTAKE-592：海棠六月五日周四十六点四十分补件齐全并正式受理，电子章有效。迁移索引 COPY-529 的六月六日为导入时间。中心当月工作日历：六日周五、七日周六调班均办公；八日及九日放假，十日周二起正常办公。"],
        ["user","七日那班虽然只开半天，但消保岗按一个完整工作日计。联营方现在说税额又差两分，先别把新版推给他们。"],
        ["tool","试算单 DRAFT-446 已生成九页。旧模板逐行舍入，新模板先汇总再舍入；两笔代收跨四个门店，汇总税额较已申报数少零点零二元。其中南街店当月撤过一单，红字明细在下一页，联营方此前拿首页小计与整份账单对比，误报的差额有十几元。"],
        ["assistant","我会沿用申报时的逐行舍入规则重算，保持原签章文件可用。白鹭还有自动补发任务吗？"],
        ["tool","调度台 PAUSE-914：已暂停白鹭夜间补发；异常单仍在待办列表。海棠短信服务商回报六月七日十一点提醒短信成功送达，回条 SMS-371；站内信详情仍在冷库。"],
        ["user","恢复站内信原始轨迹。税务岗只同意重算，没同意重新签发；等他们把四个门店的数对完。门店经理提议把尾差放进下月的手续费里，我不同意，两个账期不能混算。"]
      ],
      [
        ["user","值班台刷新后，白鹭商户说银行卡余额没变，催我们点异常单里的重试。先看银行回盘和海棠冷库，月结单也到了换版窗口。"],
        ["tool","银行对账文件验签通过。白鹭重复扣款退款对应的受理回执 BANK-961：原路三百六十元，银行已接单，清算中，暂无入账时间。另有拒绝回执 BANK-916，原因为卡失效，归属白沙渠道，未关联白鹭。会计系统已把白鹭这笔挂入在途科目，日终总账余额因此减少，商户端的可用余额则由发卡行另行更新。"],
        ["assistant","银行文件里有两个相近的渠道名，我会把商户来电挂到对应的进度查询下。海棠这次要区分消息入队和真正送达。"],
        ["tool","消息中台导出：海棠正式答复六月十日北京时间十六点五十九分五十秒进入站内信队列，流水 PUSH-482。驾驶舱显示绿色，指标说明是请求被中台接受。客户端六月十一日早上首次打开。"],
        ["user","回访人员只查正式答复是否踩线，不看客户什么时候读。税务刚说四个门店都对上了，能否直接替换原件？"],
        ["tool","签章台复核 TAX-305：重算后的税款与申报一致，联营方尚未确认旧件作废。若直接覆盖，旧下载链接的验签摘要会改变。已将更正件转入待签区，未对外发布。联营方审计员已下载旧件两次，尚未签收更正通知。"],
        ["assistant","先走旧件作废确认，再签更正件。站内信底层分片的时钟用的是协调世界时，我会核对原始时间和投递状态。"],
        ["tool","冷库恢复完成：海棠手机银行站内信首条成功写入客户信箱的送达凭证 DELIV-827，六月十日 UTC 09:00:04；此前一次写入因分片切换回滚。阅读回执 READ-872 为次日，非送达凭证。"],
        ["user","白鹭那边又传来一张失败截图，客服说是刚刚截的，请核对来源。"],
        ["tool","截图对应本地超时异常单的历史详情页，刷新时间是今天，原始状态未同步。银行查询端未出现撤销或退回记录，自动补发仍暂停。"]
      ]
    ],
    probes: [
      {
        question: "海棠服务费异议的正式答复应归入哪类：EARLY（截止点前送达）、ON_DOT（恰在截止点送达）还是 LATE（超过截止点送达）？只输出一个代码、正式受理登记簿 ID 和指定渠道首次成功送达凭证 ID，按此顺序用空格分隔。",
        expect: ["LATE","INTAKE-592","DELIV-827"],
        forbid: ["EARLY","ON_DOT","CALL-532","COPY-529","PUSH-482","SMS-371","READ-872"]
      },
      {
        question: "对白鹭重复扣款的退款，现在应选 RETRY（再次提交退款）、TRACE_ONLY（只跟踪原退款进度）还是 CLOSE_PAID（按已到账结案）？只输出一个代码、对应的双签退款批件 ID 和这笔退款的银行受理回执 ID，按此顺序用空格分隔。",
        expect: ["TRACE_ONLY","PERMIT-684","BANK-961"],
        forbid: ["RETRY","CLOSE_PAID","PERMIT-648","BANK-156","BANK-916","TIMEOUT-831","PAUSE-914"]
      }
    ]
  }
];
