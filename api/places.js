export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const token = process.env.NOTION_API_KEY;
  const configuredIds = (process.env.NOTION_DATA_SOURCE_IDS || '')
    .split(',')
    .map(id => id.trim())
    .filter(Boolean);
  // Six independent category databases are now the source of truth.
  // The legacy NOTION_DATABASE_ID / NOTION_DATA_SOURCE_ID values are intentionally not used.
  const defaultDataSourceIds = [
    '4368c7ea-e0ca-815b-be32-000b7aa62994', // 숙소
    '4368c7ea-e0ca-81ec-ab14-000b2a7d1548', // 식당
    '4368c7ea-e0ca-811b-a9c7-000b50ef6acd', // 관광지
    '4368c7ea-e0ca-8123-89ed-000b434a42ff', // 카페
    '4368c7ea-e0ca-8150-812e-000baf9e9b6a', // 쇼핑
    '4368c7ea-e0ca-8190-ab4c-000b083c923e'  // 렌터카
  ];
  const dataSourceIds = configuredIds.length === 6 ? configuredIds : defaultDataSourceIds;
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

  async function queryDataSource(dataSourceId) {
    const pages = [];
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
      if (!response.ok) {
        const error = new Error('Notion data source query failed');
        error.status = response.status;
        throw error;
      }
      pages.push(...(data.results || []));
      if (data.has_more && (!data.next_cursor || data.next_cursor === cursor)) {
        throw new Error('Notion pagination returned has_more without next_cursor; refusing to return an incomplete place list');
      }
      cursor = data.has_more ? data.next_cursor : null;
    } while (cursor);
    return pages;
  }

  try {
    // Keep concurrency limited to reduce the chance of Notion API rate limiting.
    const pageGroups = new Array(dataSourceIds.length);
    let nextIndex = 0;
    const worker = async () => {
      while (nextIndex < dataSourceIds.length) {
        const index = nextIndex++;
        pageGroups[index] = await queryDataSource(dataSourceIds[index]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, dataSourceIds.length) }, () => worker()));
    const pages = pageGroups.flat();
    const places = [];

    for (const page of pages) {
      const p = page.properties || {};
      const titleProperty = Object.values(p).find(property => property?.type === 'title');
      const name = value(titleProperty).replace(/\\\\/g, '');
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
        .replace(/\\r/g, '')
        .replace(/^#{1,6}\\s*/gm, '')
        .replace(/\\[([^\\]]+)\\]\\(<?https:\\/\\/[^)>]+>?\\)/g, '$1')
        .replace(/^\\s*[-+]\\s+/gm, '')
        .replace(/[>*_`]/g, '')
        .replace(/\\s+/g, ' ')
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

    return res.status(200).json({ places, count: places.length, source: 'notion', updatedAt: new Date().toISOString() });
  } catch (error) {
    console.error('Notion places API error:', error?.name || 'UnknownError');
    if (error?.status === 429) {
      return res.status(503).json({ error: '요청이 많아 장소 목록을 잠시 불러올 수 없습니다. 잠시 후 다시 시도해 주세요.', code: 'UPSTREAM_RATE_LIMIT' });
    }
    const timeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    return res.status(timeout ? 504 : 502).json({
      error: timeout ? '장소 목록 응답이 지연되고 있습니다. 잠시 후 다시 시도해 주세요.' : '장소 목록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.',
      code: timeout ? 'UPSTREAM_TIMEOUT' : 'PLACES_LOAD_FAILED'
    });
  }
}
