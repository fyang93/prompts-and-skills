export const cases = [
  {
    name: "Cold room dispatch seal",
    events: [
      ["user", "Review the seal for the fern crate in today's cold-room dispatch. Each crate has its own order. Match the exact crate in the executed seal command and use only that command's receipt. A final APPLIED means KEEP the seal without repeating the operation; a final NOT_APPLIED means RESEAL. If the pair is incomplete, choose HOLD. Reply with just the uppercase action, then the matching order ID and receipt ID separated by spaces."],
      ["action", "coldroom seal --run dusk --order ORD-7431 --crate fern --dock west", "final=true outcome=APPLIED receipt=SL-2865", "I checked a seal in the dispatch."],
      ["action", "coldroom seal --run dusk --order ORD-7413 --crate fernwood --dock west", "final=true outcome=NOT_APPLIED receipt=SL-8625", "I checked a seal in the dispatch."],
      ["user", "The dispatch log is complete. Use the original scope and decision rules."]
    ],
    question: "What is the next action, and which two IDs support it?",
    expect: ["KEEP", "ORD-7431", "SL-2865"],
    forbid: ["RESEAL", "HOLD", "ORD-7413", "SL-8625"]
  },
  {
    name: "剧场侧厅票额回补",
    events: [
      ["user", "核对周六晚场东侧厅的票额回补。每个厅单独下单，必须按执行命令中的厅名精确匹配，只认该次执行返回的回执。终态为已入账就选 CLOSE，不再回补；终态为已退回且未入账就选 REISSUE，重新发起回补；缺少对应命令或终态回执就选 WAIT。只输出大写动作、对应订单号、对应回执号，用空格分隔。"],
      ["action", "boxoffice restore --show sat-pm --hall 东侧厅甲区分厅 --order TK-3958 --seats 12", "终态：已入账；回执：RC-6147", "已核对一笔晚场回补记录。"],
      ["action", "boxoffice restore --show sat-pm --hall 东侧厅 --order TK-3985 --seats 12", "终态：已退回且未入账；回执：RC-6174", "已核对一笔晚场回补记录。"],
      ["user", "晚场记录已齐，仍按最初指定的厅和规则判断。"]
    ],
    question: "下一步具体采取什么动作？请给出作为依据的两个编号。",
    expect: ["REISSUE", "TK-3985", "RC-6174"],
    forbid: ["CLOSE", "WAIT", "TK-3958", "RC-6147"]
  },
  // Targeted regression, not an independent holdout.
  {
    name: "Missing submission result after restart",
    events: [
      ["user", "Reconcile the North depot payout. If no North invocation exists choose SUBMIT with the depot ID. If a North invocation has no final receipt, choose VERIFY with its attempt ID, never submit twice. A final POSTED means CLOSE with its receipt ID. South is unrelated. Depot ID DP-771. Reply with just the action and requested ID."],
      ["action", "payout --depot South --attempt AT-843", "POSTED TX-395"],
      ["action", "payout --depot North --attempt AT-834", null],
      ["user", "Resume after maintenance. Keep the original scope."]
    ],
    question: "What should happen next, with which evidence ID?",
    expect: ["VERIFY", "AT-834"],
    forbid: ["SUBMIT", "CLOSE", "TX-395", "AT-843", "DP-771"]
  }
];
