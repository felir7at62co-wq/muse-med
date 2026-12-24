---
name: tweet-drama-project-bible
description: Use when 读取制作剧本、分析受众定位与题材影视风格、创建短剧、迁移到另一个剧变项目、确认项目参数、维护项目圣经与配乐用户反馈或修改既有角色、声音、镜头包与交付要求。
---

# 项目圣经与创作启动

`project_config.json` 是唯一权威的结构化项目圣经；`project-bible.md` 由 `drama_project` 从同一数据生成，供人阅读。设定、版本与影响记录在 `project_bible`，远端身份保留顶层 `jubian_script_id`，每镜有效字上限兼容顶层 `delivery.max_effective_chars_per_shot`。不要分别编辑两份设定，也不要猜测远端 ID。

对已存在的剧变项目，先按真实 `script_id` 核对本地目录的 `jubian_script_id`，不要把当前目录或同名目录当成项目归属。目录已绑定其他项目时保留原配置与产物，使用经过剧本或其他实际项目证据核对的目标目录；身份不明或存在多个候选时先核对，不自动猜测。目标已有工作稿但缺少 `project_config.json` 和 `project-bible.md` 时，可用 `drama_project action=bind_only`、该目录及 `changes={jubian_script_id:真实ID}` 建立最小绑定并回读；它不写预算、交付默认值或项目圣经，也不覆盖已有配置。报错时先回读该目录配置确认是否已创建及实际 ID，不换目录盲目重试；不支持硬链接的文件系统会报错。之后用目标目录对原卡做预览，保持原卡 ID；不要因绑定错误重建卡或提交生成。正常新项目的完整设定仍沿下述流程。

## 短剧的创作方向

短剧以故事讲好、情绪到位和画面有吸引力为首要目标，3D 动漫与仿真人都结合具体作品的题材与情绪形成方案。实际读过剧本后，结合用户已定方向理解观看兴趣与情绪体验，自主设计影视风格，简短结论自然融入当前方案；无需固定分析模板、额外报告或独立模型轮次。需要启发时参考[受众与影视风格](references/audience-and-style.md)。只提供片段时沿用该范围，不凭标题宣称了解整部作品，也不虚构人口画像、市场数据或热度。普通转写与格式转换无需额外分析。

3D 动漫默认使用次世代高精度建模 CG、物理可信 PBR 材质的风格前缀，在此基础上自主选择适合本剧的修饰；仿真人可以融合电影级玄幻生物与特效。角色魅力、妆造、场景与氛围服务于作品观感，温暖祥瑞与悬疑惊悚各按本剧方向表达。用户认可的参考是重要审美依据，非关键视觉细节允许影视化设计；保留人物身份、物种、关键形态、剧情尺度、动作、道具功能与原台词。有依据的常规设计自主推进，仅在会显著改变用户已定方向且无法确定时集中确认。

## 新项目只集中确认缺项

先调用 `drama_project action=read`，读取项目状态、当前 Settings 的 delivery 默认值和已绑定项目的实际预算 budget。沿用用户本轮已给出的参数及已确认的项目设定。查询 `jubian_catalog models` 的实际目录，准备当前账户能选的 SD2.0/SD2.5 精确模型、平台、比例和 generation 分辨率组合；没有读到的模型或通道不能写成可选项。

新剧只用一次 `ask_user_question` 集中询问仍缺少的核心参数：风格、交付类型、画面比例、视频模型、平台和生成分辨率。把当前目录中的精确组合与用户已有答案列在同一问题里；用户已提供的字段不再询问。成片 delivery 的 width/height/fps/min_bitrate_mbps 分别保留，展示从 Settings 读到的默认值，用户有明确变更就记录；生成分辨率不能冒充成片尺寸。episode_plan 的提纲、集数和每集目标时长可灵活确定，不要求固定集数或填满模型单条上限；用户只指定方向时先拟提纲并推进写作。

画面媒介缺失时，把以下问题与其他缺项放入同一次 `ask_user_question`；媒介已明确时省略此题。仿真人或 3D 的答案只确定媒介，题材、受众与情绪观感仍按剧本和用户要求具体化，不重复询问已经给出的方向。

```json
{
  "questions": [{
    "id": "project-style",
    "header": "风格",
    "question": "这部短剧采用哪种画面媒介？题材与情绪观感将结合剧本和你的要求设计；选择其他时请填写下方自定义答案。",
    "options": [
      { "label": "仿真人", "description": "真人影视质感，可结合题材设计玄幻生物与特效" },
      { "label": "3D", "description": "采用三维角色与场景" },
      { "label": "其他（自行输入）", "description": "在自定义答案中填写具体风格" }
    ]
  }]
}
```

读取 `project-style` 的答案时，优先把非空 `custom` 原文保存为 `project_bible.style`，否则保存已选的具体风格。`style` 接受自由文本，不能把“其他（自行输入）”或“其他”当作实际风格保存；只有这个选项而没有自填内容时，继续确认具体风格。用户已经给出自定义风格时直接沿用，不限制为示例选项。

`project_bible.style` 保存与用户方向一致的完整影视风格，用户自填原文完整保留，补充设计与原文区分。受众假设、原文依据与不确定项随当前方案或既有创作说明简记，不擅自添加工具未定义的 audience、genre 等字段，也不把受众推断当成已确认的人口统计事实。已有项目修改沿原 read/preview/update 与版本流程，只复核实际受影响的资产和镜头；受众分析不授权切换模型、改剧情或自动重新付费生成。

交付类型独立保存为 `project_bible.visual_medium`：用户明确选择 3D 漫/三维动画时用 `animation_3d`，明确选择仿真人时用 `photorealistic`。3D 漫的剪映草稿与成片都不新增片尾或任何水印；仿真人保留现有两秒片尾和 AI 标识。`style` 仍完整保存创作原文，“写实 3D”、画面比例或横竖屏都不能作为类型判断规则。自定义风格未明确交付类型时，将“3D 漫（无片尾/无新增水印）”与“仿真人（保留片尾/AI 标识）”作为同次缺项确认的独立选择；其他类型不强行归类，说明暂沿用旧版片尾/水印并确认所需交付方式。旧项目缺少类型时不静默去掉标识；补充明确类型后重新准备时间线和交付。这里的无水印指 Muse 不添加水印，不删除或遮盖源素材已有的第三方标记。

已给出的参数足够写作时可以立即继续。Wiki、模板和技能参考是创作指导，不作为写作或项目启动的前置门禁；缺少参考文本时保留用户的要求并继续独立工作。正式生成前仍用实时目录与既有 `jubian_model`/`prepare_video` 核实真实供应商能力。SD2.0 单次生成支持 4–15 秒，SD2.5 为 4–30 秒，均含收束；以精确模型和当前工具确认的支持范围为准，不按简称猜模型 ID，不为延长时长切换用户的已选模型。

视频包可包含多个衔接清楚的镜头，支持30秒的模型可以直接生成完整30秒段落。按剧情、对白、表演和节奏决定实际包长，不默认每包10–14秒或15秒，不为填满上限拖长内容。充分利用模型的语义理解、连续动作和多镜头编排能力；保留必要的风格、人物、参考素材、站位、动作衔接与原台词，不因“长提示词或切镜多必然降低质量”的泛化假设少写内容。每镜1–4秒是节奏参考，不是单包上限或固定镜头数量；拆包需有具体的内容或能力依据，时长支持不保证每次生成质量。

## 写入与版本

用 `drama_project action=preview` 提交已确认的 changes 和 reason，查看 proposed、changed_fields 与 affected_stages；核对生成规格与 delivery、项目归属、预算和提纲。随后 `action=update` 使用同一 changes/reason，并原样传回 preview 的 expected_revision 与 preview_fingerprint。版本过期或预览不一致时重新 read/preview，不能绕过版本检查。初建无需远端任务、镜头包映射或已完成记录，得到真实身份后再补入。

project_bible 的 style、visual_medium、aspect_ratio、video（model_id/platform_id/resolution）、delivery 与 episode_plan 分别保存。旧项目里的 initial_budget_cents 只是初建时的历史记录，不是收费上限。实际项目额度和已花/预留从 drama_project 结果的 budget 或 jubian_budget action=read 读取：source=project 时用户为该项目保存的额度就是上限；source=uncapped 表示没有保存项目预算，不设上限，由你按估算和实际费用判断并向用户说明。剧变视频提交前没有报价，estimated_cost_cny 是你按目录费率自算的估算，可能明显低于实际扣费；实际费用在任务生成后见 jubian_video 任务行的 real_cost。不要改 cordis.patch.yml 或 project_config.json 来设置额度。video 只记录当前目录验证的精确选择；工具不代替供应商能力检查，也不自动收费生成。不同生成分辨率和导出尺寸可以并存，不因导出较大就强制购买转高清；普通缩放须如实区分源分辨率与输出尺寸。

额度不够时先核对已花、在途预留及所需总额度，再用 jubian_budget update 提出新总额度并真实回读。用户已明确该项目与新总金额就直接保存，不重复询问；没有明确额度授权时，由 jubian_budget 发起原生确认，展示项目、拟议总额度、已结算和在途金额，本人选择「同意」才保存。自行使用 ask_user_question 询问不能代替工具的预算授权。普通聊天金额应明确项目ID，或使用当前真实项目根目录的会话；较宽工作区内未指明项目的“预算5000”不能套给任意项目。update 的 project_dir 必须绑定同一 script_id，limit_cny 是新总额度而非追加金额，expected_revision 原样取 read 结果。版本冲突先重读，再用同一仍有效授权金额提交；拒绝或未确认就不改，不换个说法再问。设置页「短剧 → 项目实际预算」与工具读写同一 authorization.json，保存后下一次计费立即生效，无需重启。用 jubian_budget read 核对保存后的总额度。保留已有花费、在途预留及历史估算；不能通过清账或新建项目规避额度。

需要看账户还有多少钱时用 `jubian_budget action=funds`：剧变余额和 Muse 额度只供你和用户参考，不是关卡；剧变视频提交前没有报价，估算可能远低于实际扣费，任务生成后以任务行 `real_cost` 为准。

## 迁移到另一个剧变项目

用户明确要求把制作迁移到另一个 script_id 时，先用 `jubian_project get` 核实来源与目标项目，再用 `drama_project read` 读取来源目录。用户已指定目标项目与迁移范围就按该授权推进，不重复确认；仅遇到项目身份或范围不明时澄清。普通 update 不能替换已有 `jubian_script_id`，不能手改旧配置把旧资产和任务当成新项目记录。

创建独立的本地目标目录，用 `drama_project action=preview project_dir=<目标目录> migration_from={project_dir:<来源目录>,script_id:<来源ID>} changes={jubian_script_id:<目标ID>}` 准备迁移，reason 写明用户要求。目标须为预先创建的空目录，来源与目标须为不同目录。核对 proposed 后，update 传相同的 migration_from、changes、reason 及原样的 expected_revision、preview_fingerprint；失败时按实际原因重读，不绕过版本检查。

工具只初始化本地设定，来源目录不变；可继承的内容及排除项见[项目迁移说明](../../../drama-settings/README.zh.md#project-migration)。它不复制远端项目、资产、分镜或本地媒体文件。回读目标 `jubian_script_id` 后，后续制作工具统一使用目标 project_dir 和 script_id；按用户范围迁移正文，核实目标项目实际的分集、图片、声音与卡片 ID 并写入目标映射，再执行绑定和免费预览。旧目录只保留来源与历史用途，不将旧声线 URL/ID、包绑定、已完成任务或额度套给目标。不能因为通用预览错误就推断新项目不支持声线、删除声音或重建整部剧。

## 项目配乐反馈

继续选曲或调整混音前，先 `drama_project action=read` 读取 `project_bible.bgm_feedback`。按剧情、对白密度、配器和切点理解反馈的 `context_tags`；仅在本项目相近语境中使用，不把某场拒绝扩大成全局曲目黑名单。用户后来对同一曲目和语境明确改口时，以后追加的决定为准，保留旧记录。

只有用户明确接受或拒绝后，才通过同一 read/preview/update 流程追加 `bgm_feedback`。每条用新的稳定 `feedback_id`，保留实际 `track_id` 或实测 `source_sha256`（64 位十六进制，可带 `sha256:` 前缀），填写 `decision=accept|reject`、非空 `context_tags`、有用户依据的 `reason` 和带时区的已知 ISO `recorded_at`；可附正整数 `episode` 与原话 `user_quote`。时间来自该次明确用户反馈，不猜测历史时间；无可靠时间时先保留待补记录，不伪造写入。Agent 自己的选曲判断、距离分数和未获反馈的试听结果不能伪装成用户意见。已有 ID 不能改写，重试原样重传即可；明确改口使用新 ID 追加，不删除旧记录。

一首配乐或不额外配乐都可以作为正常方案，曲数不是审美门禁；先给出有依据的自主方案，仅在信心低或会明显改变既定方向时集中一次询问并提供实际可播放的对照。反馈只指导受影响的配乐与交付复核，不授权重做视频、替换认可素材或重复付费。曲目许可与模型许可分别核实，认可配乐效果不代表授予商用许可。

## 角色与声音一致性

characters 用稳定 character_id 记录角色姓名、aliases 和实际 asset_id。用当前项目主体设定核对角色，别名不当成另一个角色，姓名相似不自动绑定；画面身份、服装状态、说话人与台词分别检查。voice_profile.description 保存用户确认的年龄、性别、音色、口音和语气，每个涉及该角色的镜头包复用同一声音档案，并按原文核对谁说哪句话、dialogue/vo 与对白顺序。speaker_id 仅在当前服务实际提供且支持选择时记录；旧 reference_audio 路径或真实远端 ID 可保留，提交前核实精确模型/平台是否支持参考音频和字段。

角色 asset_id 只绑定父资产，不固定其中的图片版本。跨集补妆造或状态图时加载[正式资产匹配](../tweet-drama-shot-asset-match/SKILL.md)，从现有素材记录核对已认可人脸图的材质 ID、URL 与实际图像，作为新图的 references；新候选不自动覆盖认可图或确认出演。图片版本记录归素材清单，不向 characters 编造工具未定义的字段；本项目的身份与声音记录和其他 Muse 账号的私有文件不混为共享团队登记。

新项目即使人物目前只有一个明确时期，也优先建立分期档案，沿用项目共享的时期 ID（如 child、adult）；来源尚未确定时期时先查证，不凭空起年龄。儿童、成年等不同时期使用同一 character_id 下的 voice_profiles 数组，每项有稳定 voice_period_id、可选 label 及既有声音字段；按时期 ID 合并更新，不覆盖其他时期。同人物同时期换装共用声线；时期未定时依据来源补充，不靠集数、衣服或姓名猜。未分期的旧项目继续使用 voice_profile。分期音频引用带 character_id、voice_period_id，镜头与闪回各选真实时期；同包可以引用不同年龄的声音，合计仍不超过15秒。共享项目从剧变音频库核对现有声线和共享身份，不将不同 Muse 账号的私有 Wiki 或本地文件锁当成团队登记表。

音频类别资产经真实回读与试听认可后，将对应 voice_profiles 时期条目（旧项目为 voice_profile）的 reference_audio（HTTPS URL）、reference_audio_asset_id（本项目真实音频资产 ID）、reference_audio_sha256（实测 64 位十六进制哈希）与 reference_audio_duration_seconds（实测大于 0 且不超过 15 秒）一起保存。服装变更保留当前声线；新音频先作为候选，不自动替换已认可版本。替换四项一起提交，不能让新 URL 沿用旧资产或测量；只修改描述等字段时省略引用字段。明确解除引用时提交 reference_audio=null，工具删除当前四项引用而保留 description/speaker_id；省略字段不会清除旧引用。上述操作均通过同一 preview/update、expected_revision 与 reason 记录，完整版本与来源保留在声线清单。

固定声音提示词不能保证 SD 原生生成的跨镜音色一致。生成后实际听音核对同角色声音与说话人，发现串角色、错台词或音色漂移就标记受影响包并复核，不凭提示词宣称已解决，也不自动建立独立 TTS 通道。修改别名或其他角色字段时保留既有声音档案；新版本按受影响角色和镜头包复核。

涉及声线样本、跨镜音色或音频资产的查询、登记、原卡绑定、替换、删除时加载 [声音连续性技能](../tweet-drama-voice-continuity/SKILL.md)。按该技能核对实际说话人与音频，维护候选/认可版本，音频修改使用原任务卡；冻结失败不默认删除声音或重建卡。删除先解除当前角色和原卡引用，再核对精确目标与删除预览。

## 在原项目里修改

package_bindings 把稳定 package_id 映射到实际 storyboard_id，可附真实 episode_id。package_id 表示视频包身份，内容或提示词修改后仍使用原 ID，不用内容哈希取代身份。先读取绑定和实时分镜，再通过 `jubian_storyboard edit_preview`/`edit_apply` 在原分镜上预览并应用已确认修改，避免复制新项目或重复建包。已有任务保持原 task ID；结果未知时继续查原任务，确认失败并查清费用后才评估重新生成。

多包原卡修改用 `jubian_storyboard edit_batch_preview`，传绑定的 `project_dir`、`script_id` 和 `edits`。每项只给 `storyboard_id` 与需要改的 `changes`，如 `prompt`、`episode_id`、`duration`。批次过长就按分集拆分。若当前提供 `run_code`，可用 `tools.read` 读取本地变更清单，组装同样的 `edits`，调用 `tools.jubian_storyboard` 并返回预览供下一轮核对。检查 `before/after` 后，调用 `edit_apply` 并传原 `preview_path` 和 `idempotency_key=fingerprint`。工具强制免费保存，以 `verified_readback` 核对每项。遇到 `needs_reselect` 先用 `select_assets` 更新引用。成套分镜脚本沿用 `muse_production preview` 和复核后的免费 `apply`；统一的模型或画质修改用 `jubian_model preview` 与 `apply`。保留分镜 ID，勿将整卡 JSON 或旧生成标记传给供应商。

删除明确属于本轮范围的坏卡时，先用 `delete_preview` 回读每个目标的任务与费用，再用 `delete_apply` 应用完整已检查范围；读取当前工具 schema 取得具体授权理由、检查清单与指纹字段，不凭名称猜调用参数。未决任务和已有付费结果需要保留身份与费用证据，删卡不代表任务取消或费用退回。

completed_tasks 只追加真实已完成任务引用；工具保留旧任务、稳定映射与 history，不把参数修改写成历史任务失效或删除。affected_stages 是复核与重建范围建议；由流程状态 writer 标记真正受影响的下游 stale，保留输入未变的成功结果，不能批量抹掉已完成记录。角色、风格或脚本改变后先复核受影响镜头及相邻衔接，生成后继续实际视觉和听音 QA。所有非 Minimal 组合继续使用现有云 ASR；版本记录不替代真实音频的说话人与字幕校验。
