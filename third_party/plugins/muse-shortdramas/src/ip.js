/** Project the source's IP detail fields without changing the meaning of its counts. */
export function parseIpDetail(response) {
  const ip = response?.data?.ip_data;
  if (response?.code !== 0 || !ip || typeof ip.ip_id !== 'string' || !/^\d+$/.test(ip.ip_id)
      || typeof ip.ip_book_id !== 'string' || !/^\d+$/.test(ip.ip_book_id)
      || typeof ip.ip_name !== 'string' || !ip.ip_name.trim()) {
    throw new Error('无法读取有效的 IP 详情，请检查登录与访问权限。');
  }
  const numberOrNull = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
  return {
    ipId: ip.ip_id,
    bookId: ip.ip_book_id,
    title: ip.ip_name,
    sourceUrl: `https://www.shortdramas.com/page/copyright/ip/detail/${ip.ip_id}?biz_tab=motion_comic&book_id=${ip.ip_book_id}`,
    author: typeof ip.author_name === 'string' ? ip.author_name : null,
    score: typeof ip.book_score === 'string' || typeof ip.book_score === 'number' ? ip.book_score : null,
    wordCount: numberOrNull(ip.word_num),
    description: typeof ip.book_desc === 'string' ? ip.book_desc : null,
    categories: typeof ip.category_list === 'string' ? ip.category_list.split(',').filter(Boolean) : [],
    selectedCount: numberOrNull(ip.ip_selected_count),
    adaptingCount: numberOrNull(ip.same_ip_adapting_count),
    publishedCount: numberOrNull(ip.ip_shelved_count),
    testCount: null,
    readers14Days: numberOrNull(ip.read_listen_dcnt_14d),
    audience: {
      middle: numberOrNull(ip.middle_read_duration_rate),
      old: numberOrNull(ip.old_read_duration_rate),
      young: numberOrNull(ip.young_read_duration_rate),
    },
  };
}

/** Read one source page while retaining the source's pagination and total. */
export function parseIpList(response) {
  const data = response?.data;
  if (response?.code !== 0 || !Array.isArray(data?.ip_list)
      || typeof data.has_more !== 'boolean' || !Number.isSafeInteger(data.total) || data.total < 0) {
    throw new Error('无法读取有效的 IP 列表，请检查登录与访问权限。');
  }
  return {
    total: data.total,
    hasMore: data.has_more,
    items: data.ip_list.map(ip => parseIpDetail({ code: 0, data: { ip_data: ip } })),
  };
}
