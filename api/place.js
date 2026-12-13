export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const token = process.env.NOTION_API_KEY;
  const pageId = String(req.query.id || '').replace(/-/g, '');
  if (!token) return res.status(503).json({ error: 'Notion integration is not configured' });
  if (!/^[a-f0-9]{32}$/i.test(pageId)) return res.status(400).json({ error: 'Invalid page id' });

  // Keep the page lookup on the same Notion API version as the places list API.
  const headers = {
    Authorization: `Bearer ${token}`,
    'Notion-Version': '2025-09-03'
  };

  const rich = items => (items || []).map(item => item.plain_text || item.text?.content || '').join('');
  const propertyValue = property => {
    if (!property) return '';
    switch (property.type) {
      case 'title': return rich(property.title);
      case 'rich_text': return rich(property.rich_text);
      case 'select': return property.select?.name || '';
      case 'multi_select': return (property.multi_select || []).map(option => option.name).filter(Boolean).join(' / ');
      case 'status': return property.status?.name || '';
      case 'url': return property.url || '';
      case 'date': return property.date?.start || '';
      case 'number': return property.number ?? '';
      case 'phone_number': return property.phone_number || '';
      case 'email': return property.email || '';
      default: return '';
    }
  };

  try {
    const response = await fetch(`https://api.notion.com/v1/pages/${pageId}`, { headers });
    const page = await response.json();
    if (!response.ok) return res.status(response.status).json({ error: page.message || 'Notion page request failed' });

    const properties = page.properties || {};
    const legacyCategory = propertyValue(properties['카테고리']);
    const legacyMainCategory = legacyCategory.match(/^([^[]+)_\[.*\]$/)?.[1] || legacyCategory;
    const category = propertyValue(properties['대분류']) || legacyMainCategory;
    const detailPropertyName = ({
      '숙소': '웹앱 공개용 상세정보 - 숙소',
      '식당': '웹앱 공개용 상세정보 - 식당',
      '관광지': '웹앱 공개용 상세정보 - 관광지',
      '카페': '웹앱 공개용 상세정보 - 카페',
      '쇼핑': '웹앱 공개용 상세정보 - 쇼핑',
      '렌터카': '웹앱 공개용 상세정보 - 렌터카'
    })[category];
    const publicDetail = detailPropertyName
      ? propertyValue(properties[detailPropertyName])
      : '';

    const titleProperty = Object.values(properties).find(property => property?.type === 'title');
    return res.status(200).json({
      id: pageId,
      title: propertyValue(titleProperty) || '장소 상세',
      url: page.url || '',
      category,
      publicDetail
    });
  } catch (error) {
    console.error('Notion place detail API error:', error);
    return res.status(500).json({ error: error?.message || 'Unable to load place detail' });
  }
}
