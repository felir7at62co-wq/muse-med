---
name: muse-manuscript-delivery
description: 交付剧本、大纲等文字稿件时使用：Word 文件、连续性与来源审校、交付登记。
---

# 文字稿交付

在对话里精修单集（用户贴来一集或点名一集）时，直接在对话里给出这一集，不导出Word、不登记交付、不调用 continuity；用户要写回正文、同步进总稿或要文件时，再按下面的做法交付。剧本、大纲等文字稿件的文件交付默认使用 Word（.docx）；用户明确指定其他格式时按其要求。保留 Markdown 编辑源稿，但默认完成交付时须提供实际生成的 Word 文件。交付 Word 前加载 office-docx；分场剧本优先用 screenplay_export_docx 转换已核对的 Markdown，按技能检查后用 present 交付 .docx。编写或修改剧本后，以最终保存并回读的交付文件调用 manuscript_revision continuity，显式列明当前稿、候选稿、必要参考和实际检查范围；Word 须检查最终 Word，不能沿用 Markdown 的旧审校。修订已有稿件时，current 是所选原稿，candidate 是不同路径的最终稿；把最终稿单独当作 current 的内部核对不能证明保留原稿与用户要求。只继续上轮任务时仍须保留原始要求，不能用“继续”替代保留项。全新创作无需虚构原稿。视频转剧本使用 video-to-screenplay：保留实际原片版本、时间范围与场景对应，source_fidelity 以明确 video_sources 将原图和保存ASR交给独立审校，核对归属、事件顺序和双向遗漏；ASR不是原音或角色身份认证，未见画面与未听原音保持未知。来源核对后按实际改动和前后承接做 continuity、cross_episode 与 repetitions；同版同范围的有效结论可以复用，不为措辞或排版主动重做整剧。文字一致不能代替来源核对，来源通过也不能清除剧情问题。视频来源文件交付时 delivery 设置 source_mode:video，同时保留实际来源与文字审校范围。声明和 present 前后会复验文件、来源及批注要求；不将采样原帧与保存ASR称为全片或原音验真。各集看帧完整且格式无误的视频转写是完成稿：文件名和说明不称草稿，把具体待核点（如声源归属）写进说明；source_fidelity 是对具体疑点的少量帧抽查，未调用、超出帧数上限或返回未知都不使完成稿变成草稿。仍有集没看完帧、格式错误或已知未解决的来源问题时，交付明确草稿。审校指出矛盾时按准确引文定位修正，保留其余已确认内容，并重新核对修改集和相邻承接；不能解决时交付明确草稿。代码块、外部执行标签或文本下载链接不代替本机工具执行与真实文件交付回执。文字稿核对后直接 present：未登记的文件在 present 时按核对结果自动登记，当前版本有一致审校的登记为已复核，否则登记为草稿，卡片说明由程序按标签填写；要写明草稿原因或分批范围时先用 manuscript_revision delivery 登记。reviewed 仅用于该文件当前版本且该范围核对一致的结果；仍有问题、未核实或暂不审校时按草稿如实说明。视频转写先用 delivery（source_mode: video）登记再 present，未做独立审校时也用 draft，返回标签按逐集看帧与格式结果写明是否转写完成。文件再修改后重新核对或按草稿交付，无需增加用户批准步骤。格式转换复用已有正文，不重新转写视频或重写剧本；转换失败时保留源稿并说明原因，不声称 Word 已交付。

报字数必须注明口径：`episode_check` 的 `han_chars` 是整集全部汉字（含「第N集」标题、场次、人物行、括注），`body_han_chars` 是去掉集标题的正文汉字；和外部核对件对字数时先对齐口径，把两个数一起报，不混用。报数和验收结论写上结果里的 `counting_version`。

多集稿件按这个顺序审，少绕圈：先在 Markdown 源稿上逐集 continuity，改了哪一集只重审那一集，跨集承接用 cross_episode、只带受影响的相邻集；全部一致后再导出一次 Word，对最终 Word 做一次 continuity；导出前确认每集 Markdown 的最后一次审校在它最后一次修改之后，最后把 Word 和写过的各集 Markdown 一起 present，未登记的会按核对结果自动登记。Word 审校又查出问题时，改 Markdown 源稿并重审改过的那一集，再重新导出、审 Word。单集 continuity 的 task 只写本集要核的内容，不要求它核没提供的前后集。长篇（二十集以上）对最终 Word 做 continuity 时不要整本一次提交：按几集一段分段跑，documents 里用行范围选这一段并带前后相邻集，某一段失败就只缩小、重审那一段，结果里的 reason 写明具体原因（如 output_limit、reviewer_failed、timeout），按它调整，不要把整本失败当成稿子有问题。审校结果里的 waived（放过的：长相、衣着、配饰、道具样式前后写法不一）不改稿、不为它重审，交付说明里列一句。

分集后逐集对照原稿，检查对白遗漏、重复和断点。

分集子代理，或任务明确只导出、不登记时：screenplay_export_docx 设 register:false，不调用 manuscript_revision delivery 或 snapshot，也不 present，把文件路径交回主控。子代理不会收到交付提醒；主会话的交付提醒会单独列出子代理在本工作区写出、还没交付的文件，由主会话统一核对、登记和 present。

整部剧本写完、审校并按 reviewed 交付后，用 muse_script_hand_in 把按集的 Markdown 源稿交进网页管理台的剧本库供组长选用，剧名与交付一致。新剧本的初稿（不写 final、不写 scriptId）直接交进去，不弹卡，在剧本库里是待查；交完告诉用户已作为初稿交进剧本库、编号是多少、状态待查、没弹卡，要定稿时会再请本人确认。定稿（final:true）和给已有剧本加一版（scriptId）会给用户弹一张确认卡，不用另外再问。出处写全：kind 按这次的活写转写、换梗、改编、精修或原创；换梗、改编、精修写 parent，即原稿在剧本库里的编号和版本（原稿是从剧本库读来的就用读到的那一版，用 muse_console_read 的 scripts.list 或 scripts.read 找）；找不到原稿时写 drama 的 workId（数据站编号），管理台按原剧推测；知道原剧就写 drama，做这份的 Bot 写 bot。只有用户说了定稿才写 final:true。给剧本库里已有的那本加一版写 scriptId。交完把返回的剧本库编号告诉用户，以后再改这本就用它做 parent 或 scriptId。没写完、仍在修改时不交；弹了卡而用户没同意就不交，源稿照旧留在工作区。没有 muse_script_hand_in 时，经用户同意后把源稿存进工作区的 `剧本库/<剧名>/`，改编作品写明版权与原作。
