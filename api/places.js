export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const token = process.env.NOTION_API_KEY;
  const configuredDataSourceId = process.env.NOTION_DATA_SOURCE_ID;
  const databaseId = process.env.NOTION_DATABASE_ID || '429bd022-a005-4ab5-a411-1ee8c4c085c7';
  if (!token) return res.status(503).json({ error: '장소 목록 서비스를 일시적으로 사용할 수 없습니다.', code: 'SERVICE_UNAVAILABLE' });

  const text = (items) => (items || []).map(x => x.plain_text || x.text?.content || '').join('');
  const value = (p) => {
    if (!p) return '';
    if (p.type === 'title') return text(p.title);
    if (p.type === 'rich_text') return text(p.rich_text);
    if (p.type === 'select') return p.select?.name || '';
    if (p.type === 'url') return p.url || '';
    if (p.type === 'date') return p.date?.start || '';
    if (p.type === 'multi_select') return (p.multi_select || []).map(x => x.name);
    return '';
  };

  try {
    let dataSourceId = configuredDataSourceId;
    if (!dataSourceId) {
      const databaseResponse = await fetch(`https://api.notion.com/v1/databases/${databaseId}`, {
        headers: { Authorization: `Bearer ${token}`, 'Notion-Version': '2025-09-03' },
        signal: AbortSignal.timeout(12000)
      });
      const database = await databaseResponse.json().catch(() => ({}));
      if (!databaseResponse.ok) { console.error('Notion database lookup upstream status:', databaseResponse.status); return res.status(databaseResponse.status === 429 ? 503 : 502).json({ error: '장소 목록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.', code: 'UPSTREAM_ERROR' }); }
      dataSourceId = database.data_sources?.[0]?.id;
      if (!dataSourceId) return res.status(502).json({ error: '장소 목록 데이터 연결을 확인할 수 없습니다.', code: 'DATA_SOURCE_UNAVAILABLE' });
    }
    const places = [];
    let cursor;
    do {
      const response = await fetch(`https://api.notion.com/v1/data_sources/${dataSourceId}/query`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Notion-Version': '2025-09-03',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }),
        signal: AbortSignal.timeout(15000)
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { console.error('Notion places query upstream status:', response.status); return res.status(response.status === 429 ? 503 : 502).json({ error: '장소 목록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.', code: response.status === 429 ? 'UPSTREAM_RATE_LIMIT' : 'UPSTREAM_ERROR' }); }
      for (const page of data.results || []) {
        const p = page.properties || {};
        const titleProperty = Object.values(p).find(property => property?.type === 'title');
        const name = value(titleProperty).replace(/\\/g, '');
        if (!name) continue;
        const rawMainCategory = value(p['대분류']);
        const supportedCategories = ['숙소', '식당', '관광지', '카페', '쇼핑', '렌터카'];
        const mainCategory = Array.isArray(rawMainCategory)
          ? (rawMainCategory.find(item => supportedCategories.includes(item)) || rawMainCategory[0] || '')
          : rawMainCategory;
        const legacyCategories = value(p['카테고리']);
        const legacyCategory = Array.isArray(legacyCategories)
          ? legacyCategories.find(item => typeof item === 'string' && item.startsWith(`${mainCategory}_[`)) || ''
          : legacyCategories;
        const legacyPrefix = `${mainCategory}_[`;
        const legacySubcategoryValue = typeof legacyCategory === 'string' && legacyCategory.startsWith(legacyPrefix)
          ? legacyCategory.slice(legacyPrefix.length)
          : '';
        const legacySubcategory = legacySubcategoryValue.endsWith(']')
          ? legacySubcategoryValue.slice(0, -1)
          : legacySubcategoryValue;
        const middleCategory = value(p['중분류']) || legacySubcategory;
        const publicDetailProperty = ({
        '숙소': '웹앱 공개용 상세정보 - 숙소',
        '식당': '웹앱 공개용 상세정보 - 식당',
        '관광지': '웹앱 공개용 상세정보 - 관광지',
        '카페': '웹앱 공개용 상세정보 - 카페',
        '쇼핑': '웹앱 공개용 상세정보 - 쇼핑',
        '렌터카': '웹앱 공개용 상세정보 - 렌터카'
      })[mainCategory] || '';
      const publicDetail = value(p[publicDetailProperty]);
      const publicSummarySource = publicDetail
        .replace(/\r/g, '')
        .replace(/^#{1,6}\s*/gm, '')
        .replace(/\[([^\]]+)\]\(<?https:\/\/[^)>]+>?\)/g, '$1')
        .replace(/^\s*[-+]\s+/gm, '')
        .replace(/[>*_`]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      const publicSummary = publicSummarySource.length > 132
        ? publicSummarySource.slice(0, 129).trimEnd() + '…'
        : publicSummarySource;
      places.push({
        id: page.id.replace(/-/g, ''),
        name,
        region: value(p['지역']),
        category: mainCategory,
        subcategory: middleCategory,
        minorCategory: value(p['소분류']),
        publicSummary,
        map: value(p['구글맵']),
        tags: value(p['태그']),
        saved: value(p['저장일'])
      });
      }
      if (data.has_more && (!data.next_cursor || data.next_cursor === cursor)) {
        return res.status(502).json({ error: 'Notion pagination returned has_more without next_cursor; refusing to return an incomplete place list' });
      }
      cursor = data.has_more ? data.next_cursor : null;
    } while (cursor);
    return res.status(200).json({ places, count: places.length, source: 'notion', updatedAt: new Date().toISOString() });
  } catch (error) {
    console.error('Notion places API error:', error?.name || 'UnknownError');
    const timeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    return res.status(timeout ? 504 : 502).json({ error: timeout ? '장소 목록 응답이 지연되고 있습니다. 잠시 후 다시 시도해 주세요.' : '장소 목록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.', code: timeout ? 'UPSTREAM_TIMEOUT' : 'PLACES_LOAD_FAILED' });
  }
}
