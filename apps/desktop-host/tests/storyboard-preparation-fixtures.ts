/** De-identified native card preparation requests that do not ask for screenplay delivery. */
export const storyboardPreparationRequests = {
  'storyboard-preview': '继续《测试项目》项目42，第4集只准备 P1 原分镜卡123 的一次免费备选预览。'
    + '先 get 和 sources 核对该卡最新版、现有456、同卡在途任务和当前模型的真实目录单价、项目余额。'
    + '若没有已经正确的可复用声音，在卡面配音台词的唯一一处“几百万，林柏那种”把演员要念的字写成“几百万，林百那种”，'
    + '意思和标准拼音不变，保持其他文本、资产、声线、秒数、模型和镜头原样。'
    + '定稿剧本及字幕继续使用“林柏”，不得改剧本或字幕。只用 edit_preview 和读回核验，'
    + '不 apply、不 prepare_video 写卡、不提交、不转高清。若当前卡没有唯一匹配则保留原样并报差异。'
    + '对比前一轮注音备注无效的证据，把本次最新远端差异、正确复验方法、成本估计和可复用情况'
    + '存到「返工验收/EP4-P1/06_同音字生成草案」内新文件。其他集继续保留，不发起订单。',
  'storyboard-prepare': '继续第4集 P1 同音字返工单准备。项目42，原卡123，只在最新 get 仍与已留档逐字一致、'
    + '同卡没有在途超出范围的情况下，应用你刚验证的一字免费预览 `video_tasks/example.storyboard-edit.prepared.json`。'
    + '原卡读回必须只变镜头3台词的“林柏那种”为“林百那种”，保留原素材、声线和参数，定稿与字幕不改。'
    + '用此原卡免费 prepare_video 并检查真实预估不超过¥13、第4集累计加本次不超过¥100。'
    + '尚不执行 submit_video/generate、转高清或其它付费。保存读回和真正冻结的预览键、重复单核对、'
    + '报价到当前06_同音字生成草案，新文件，不写交付件。条件失败留可回滚记录。',
} as const
