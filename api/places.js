export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const token = process.env.NOTION_API_KEY;
  if (!token) return res.status(503).json({ error: 'Notion integration is not configured: NOTION_API_KEY is missing' });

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
    // 'Taeya_Log 리스트' 데이터베이스의 데이터 소스 ID. 데이터베이스를 새로 만들면 이 줄을 바꿔요.
    const dataSourceId = '4438c7ea-e0ca-8002-95d4-000ba5156371';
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
        body: JSON.stringify({ page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) })
      });
      const data = await response.json();
      if (!response.ok) return res.status(response.status).json({ error: data.message || 'Notion API request failed' });
      for (const page of data.results || []) {
        const p = page.properties || {};
        const titleProperty = Object.values(p).find(property => property?.type === 'title');
        const name = value(titleProperty).replace(/\\/g, '');
        if (!name) continue;
        places.push({
          id: page.id.replace(/-/g, ''),
          name,
          region: value(p['도시']) || '도시 미입력',   // 도시 (사이트의 큰 구분)
          district: value(p['지역']),                 // 지역구·동네
          category: value(p['대분류']),
          subcategory: value(p['중분류']),
          minorCategory: value(p['소분류']),
          note: value(p['메모']),
          map: value(p['구글맵링크']) || value(p['구글맵']),
          notion: page.url || '',
          photo: value(p['사진']),
          tags: value(p['태그']),
          saved: value(p['저장일'])
        });
      }
      cursor = data.has_more ? data.next_cursor : null;
    } while (cursor);
    return res.status(200).json({ places, count: places.length, source: 'notion', updatedAt: new Date().toISOString() });
  } catch (error) {
    console.error('Notion places API error:', error);
    return res.status(500).json({ error: error?.message || 'Unable to load Notion places' });
  }
}
