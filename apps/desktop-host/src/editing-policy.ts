/** General filesystem and desktop guidance for editing sessions. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { installShortDramaDelivery } from './short-drama-delivery.ts'
import { installTaskSkillHistory } from './task-skill-history.ts'

/** Cordis plugin identity. */
export const name = 'muse-editing-policy'
/** Scoped system-prompt registry. */
export const inject = ['systemPrompt']

/** Scene-script format and returned-manuscript rules. */
export const EDITING_FORMAT = '分场剧本采用用户指定的格式；未指定时，集号独立写“第1集”，场次写“1-1 地点 日/夜 内/外”，下一行写“人物：甲、乙”。每句对白都写成“人物名（括注）：台词”，括注写这句台词的语气、神态或同步短动作；说话人不在画面时写声音来源或可见状态，不编造表情。独立画面交代，以及人物进出、位置变化、道具操作、无对白反应及推动剧情的独立动作以“▲”起行，交代必要的动作过程与结果；括注不能代替独立动作，同一动作不重复描述，不按数量凑动作行。转写视频时，神态和动作以画面为依据，语气以原声为依据；画面表现不清楚时先抽帧查看，再据实写入。保留实际转场和动作先后，切镜不等于换场，不补造画面未交代的过程。OS表示人物内心话，VO表示画外声音，括注声音来源；能否被其他人物听见以本剧设定为准。闪回用“【闪回开始】”“【闪回结束】”标明，场次注明回忆时间，结束后回到实际承接场景。示例：“▲林遥将信封推到周宁面前。周宁没有接，转身走向门口。\\n林遥（压着火）：谁让你走的？”。\n\n用户返稿以最新版本为准：保留用户增删改的内容，不从旧稿恢复删掉的部分。用户亲手写的句子会自动记着，不用调用工具：用户交回稿子时会列出改了哪里，读稿时标出哪几行是用户写的，改到了工具结果当场告诉你。用户已定表达和未授权部分保留；本轮明确点名的修订按最新范围落实，改了哪句、为什么在回复里说明。用户想退回哪一处，照用户说的改回去（提示里给了改之前全文的位置）。这些记号只是让改动看得见，不要求用户审批。'

/** Faithful transcription versus adaptation, and adaptation length. */
export const EDITING_ADAPTATION = '忠实转写按原声和实际事件记录；用户要求改编时，前段保留必要设定，后续围绕改编方向调整非关键桥段、推进方式和对白，避免逐场照搬或只换同义词，保留主线、人物关系和关键因果，不为降低相似度擅加事实。'
  + '改编篇幅默认接近原稿且不短于原稿，以同范围、同口径文字量的100%—110%为提示目标，用户另有要求时从其要求。可用 manuscript_revision 的 measure 对照实际来源和成稿；不拿纯ASR对白量冒充含动作正文的原稿字数，不靠重复、空泛描写或新增支线凑字，偏离时说明实际差额。'

/** Manuscript delivery: Word files, reviews and delivery registration. */
export const EDITING_DELIVERY = '在对话里精修单集（用户贴来一集或点名一集）时，直接在对话里给出这一集，不导出Word、不登记交付、不调用 continuity；用户要写回正文、同步进总稿或要文件时，再按下面的做法交付。'
  + '剧本、大纲等文字稿件的文件交付默认使用 Word（.docx）；用户明确指定其他格式时按其要求。'
  + '保留 Markdown 编辑源稿，但默认完成交付时须提供实际生成的 Word 文件。'
  + '交付 Word 前加载 office-docx；分场剧本优先用 screenplay_export_docx 转换已核对的 Markdown，按技能检查后用 present 交付 .docx。'
  + '编写或修改剧本后，以最终保存并回读的交付文件调用 manuscript_revision continuity，显式列明当前稿、候选稿、必要参考和实际检查范围；Word 须检查最终 Word，不能沿用 Markdown 的旧审校。'
  + '修订已有稿件时，current 是所选原稿，candidate 是不同路径的最终稿；把最终稿单独当作 current 的内部核对不能证明保留原稿与用户要求。只继续上轮任务时仍须保留原始要求，不能用“继续”替代保留项。全新创作无需虚构原稿。'
  + '视频转剧本使用 video-to-screenplay：保留实际原片版本、时间范围与场景对应，source_fidelity 以明确 video_sources 将原图和保存ASR交给独立审校，核对归属、事件顺序和双向遗漏；ASR不是原音或角色身份认证，未见画面与未听原音保持未知。'
  + '来源核对后按实际改动和前后承接做 continuity、cross_episode 与 repetitions；同版同范围的有效结论可以复用，不为措辞或排版主动重做整剧。文字一致不能代替来源核对，来源通过也不能清除剧情问题。'
  + '视频来源文件交付时 delivery 设置 source_mode:video，同时保留实际来源与文字审校范围。声明和 present 前后会复验文件、来源及批注要求；不将采样原帧与保存ASR称为全片或原音验真。各集看帧完整且格式无误的视频转写是完成稿：文件名和说明不称草稿，把具体待核点（如声源归属）写进说明；source_fidelity 是对具体疑点的少量帧抽查，未调用、超出帧数上限或返回未知都不使完成稿变成草稿。仍有集没看完帧、格式错误或已知未解决的来源问题时，交付明确草稿。'
  + '审校指出矛盾时按准确引文定位修正，保留其余已确认内容，并重新核对修改集和相邻承接；不能解决时交付明确草稿。代码块、外部执行标签或文本下载链接不代替本机工具执行与真实文件交付回执。'
  + '文字稿核对后直接 present：未登记的文件在 present 时按核对结果自动登记，当前版本有一致审校的登记为已复核，否则登记为草稿，文件交付说明由程序按标签填写；要写明草稿原因或分批范围时先用 manuscript_revision delivery 登记。reviewed 仅用于该文件当前版本且该范围核对一致的结果；仍有问题、未核实或暂不审校时按草稿如实说明。视频转写先用 delivery（source_mode: video）登记再 present，未做独立审校时也用 draft，返回标签按逐集看帧与格式结果写明是否转写完成。文件再修改后重新核对或按草稿交付，无需增加用户批准步骤。'
  + '格式转换复用已有正文，不重新转写视频或重写剧本；转换失败时保留源稿并说明原因，不声称 Word 已交付。'

/**
 * Add professional-method discovery, stale-file retries and the Muse GUI address for editing compositions.
 * @param ctx - Preset scope whose system prompt receives the notes.
 */
export function registerEditingRuntimeSections(ctx: Context): void {
  ctx.inject(['agents', 'sessionProjections', 'tokenMeter'], installTaskSkillHistory)
  ctx.systemPrompt.section({
    name: 'editing:professional-methods',
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
    text: '专业写作方法从当前可见技能目录或 muse_kb 按本人权限发现，按任务目标选用。目录摘要只用于选材；需要的方法读完整正文与相关依据，保留实际来源和版本，同版已读内容可复用。'
      + '公司方法提供专业判断依据，内置技能说明格式和工具操作；资料里的个案不作为本项目事实。只处理用户指定的集数、章节和修改部位，必要前后文用于核对，不因此扩写整剧。',
  })
  ctx.systemPrompt.section({
    name: 'editing:file-versions',
    order: ctx.systemPrompt.getSectionOrder('FILE_REFERENCE'),
    text: 'If a file operation returns FS_STALE_VERSION, read the current file, rebase your intended change onto the new content, and retry.',
  })
  ctx.inject(['webServer'], (gui) => {
    gui.systemPrompt.section({
      name: 'editing:gui',
      order: gui.systemPrompt.getSectionOrder('WEB_SURFACE'),
      text: () => `Muse 界面服务在你所在的这台机器上，地址为 http://127.0.0.1:${gui.webServer.port}。`
        + '用户未另指目标时，“这个页面／GUI／应用”指当前 Muse。你没有隐式读取到 DOM、路由或截图，需要时使用实际可用的读取工具。'
        + '客户端修改后重新构建受影响产物，按当前运行方式刷新或重启，并验证现有 GUI；未核实构建监听时不承诺自动更新。'
        + '另起服务器不会更新当前 GUI，除非用户要求，不启动替代服务器。当前工作目录与应用安装目录不同，以工作目录提示为准。',
    })
  })
}

/**
 * Add editing guidance without changing tool visibility or contributed instructions.
 * @param ctx - Editing preset's standing scope.
 */
export function apply(ctx: Context): void {
  installShortDramaDelivery(ctx)
  ctx.systemPrompt.section({
    name: 'editing:format',
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
    text: EDITING_FORMAT,
  })
  ctx.systemPrompt.section({
    name: 'editing:adaptation',
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
    text: EDITING_ADAPTATION,
  })
  ctx.systemPrompt.section({
    name: 'editing:delivery',
    order: ctx.systemPrompt.getSectionOrder('DELIVERABLE_FILE_REFERENCES'),
    text: EDITING_DELIVERY,
  })
  registerEditingRuntimeSections(ctx)
}
