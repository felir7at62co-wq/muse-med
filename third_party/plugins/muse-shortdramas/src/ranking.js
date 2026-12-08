/** Validate and project a shortdramas.com work ranking response. */
export function parseRanking(response) {
  if (!response || response.code !== 0 || !Array.isArray(response.data?.list)) {
    throw new Error('短剧创作者中心没有返回榜单，请检查账号登录和访问权限。');
  }
  const rows = response.data.list;
  if (rows.length > 100) throw new Error('榜单数量超过请求范围。');
  const ids = new Set();
  return rows.map((row, index) => {
    const id = row?.book_id === 0 || row?.book_id === '0' ? null
      : typeof row?.book_id === 'string' && /^\d+$/.test(row.book_id) ? row.book_id
        : Number.isSafeInteger(row?.book_id) && row.book_id > 0 ? String(row.book_id) : undefined;
    if (!row || id === undefined
      || typeof row.title !== 'string' || !row.title.trim()
      || String(row.rank) !== String(index + 1) || id !== null && ids.has(id)
      || typeof row.rank_value !== 'number' || !Number.isFinite(row.rank_value)) {
      throw new Error('榜单包含无法核实的作品或名次，本次结果不完整。');
    }
    if (id !== null) ids.add(id);
    const trends = Array.isArray(row.hot_value_trend) ? row.hot_value_trend : [];
    const people = value => Array.isArray(value) ? value.filter(item => typeof item?.user_name === 'string')
      .map(item => ({ name: item.user_name, role: typeof item.role_name === 'string' ? item.role_name : null })) : [];
    return {
      id,
      rank: index + 1,
      title: row.title,
      genreType: Number.isSafeInteger(row.genre_type) ? row.genre_type : null,
      metricType: typeof row.rank_type === 'string' ? row.rank_type : null,
      metricValue: row.rank_value,
      changeType: Number.isSafeInteger(row.change_type) ? row.change_type : null,
      changeAmount: typeof row.change_num === 'string' ? row.change_num : null,
      directors: people(row.directors),
      writers: people(row.script_writers),
      actors: people(row.actors),
      heatTrend: trends.map(item => ({ date: item.Date, value: item.HotValue }))
        .filter(item => typeof item.date === 'string' && /^\d{8}$/.test(item.date)
          && typeof item.value === 'number' && Number.isFinite(item.value)),
      companies: Array.isArray(row.production_companies)
        ? row.production_companies.map(item => item?.user_name).filter(name => typeof name === 'string') : [],
      description: typeof row.video_desc === 'string' ? row.video_desc : null,
    };
  });
}
