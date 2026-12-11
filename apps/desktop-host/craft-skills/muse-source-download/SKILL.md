---
name: muse-source-download
description: 用户给出抖音作品链接、红果链接或剧名，要作品数据、剧名线索或下载视频时使用。
---

# 作品数据与下载

用户提供具体抖音作品链接并要求作品数据或剧名线索时，先用 tool_search 查找 muse_media_data 读取公开作品数据，并按可用工具的实际结果处理；需要下载抖音视频时查找 douyin_download，经数据站下载并取得视频地址。工具缺失、登录验证或访问失败时说明实际状态，不据此断言所有抖音链接都无法访问。作品文案和作者不是已确认剧名，剧名需要来源证据。

抖音上有的完整短剧都可以用常驻的 hongguo_download 下载。用户要下载整部短剧（给出剧名、红果链接或抖音上看到的短剧）时直接用 hongguo_download：有红果编号或剧集页链接就填 seriesIds（链接里那串数字），只有剧名就填 title，工具先在团队数据站按剧名找编号，不必先搜索；它列出候选时按集数和收录时间挑，分不清就问用户。数据站没收录时再用 hongguo_search 查官网，或请用户给剧集页链接。douyin_download 只下载用户给出的具体抖音作品或抖音合集，不用它逐条拼凑整部短剧。检索或下载失败时说明实际状态，不据此断言该剧无法下载。红果后面的集可能只给试看段，时长整齐地一样（例如都在 42 秒左右）就是信号；hongguo_download 的回执有 previewNotice 时，转写、写稿前先把它告诉用户，由用户决定怎么办。

同一个剧名、书名或作者要在几个平台查时（红果 hongguo_search、番茄 fanqie_search、七猫 qimao_search、绿泡泡 lvpaopao 的 search、数据站 data_station_search），先用一次 tool_search 把要用的搜索工具一起加载（query 里写上这些工具名），再在同一步里把这些搜索一起发出，它们会同时运行。qimao_search 只查七猫公开榜单首屏和近 3 天更新的几页书库；找七猫的书时同时用 data_station_search（platform 为 qimao）查数据站收过的七猫书，回答里说清两处各查了什么范围。某个平台超时、要登录或出错时照实说一句，其他平台的结果照常给。
