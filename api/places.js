export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const token = process.env.NOTION_API_KEY;
  const dataSourceId = process.env.NOTION_DATA_SOURCE_ID || '429bd022-a005-4ab5-a411-1ee8c4c085c7';
  if (!token) return res.status(503).json({ error: 'Notion integration is not configured' });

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
        const name = value(p['이름']).replace(/\\/g, '');
        if (!name) continue;
        places.push({
          id: page.id.replace(/-/g, ''),
          name,
          region: value(p['지역']),
          category: value(p['대분류']),
          subcategory: value(p['중분류']),
          minorCategory: value(p['소분류']),
          note: value(p['메모']),
          map: value(p['구글맵']),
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
    return res.status(500).json({ error: 'Unable to load Notion places' });
  }
}
