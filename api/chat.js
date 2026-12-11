// Máy chủ trung gian trên Vercel: giữ khóa Gemini, trang web chỉ gọi /api/chat.
// Biến môi trường: GEMINI_API_KEY (bắt buộc), TAVILY_API_KEY (để tra mạng), tùy chọn MODEL, RATE_PER_MIN.
const MAX_TURNS = 14, MAX_TEXT = 2000, MAX_SYSTEM = 6000;
const hits = new Map();

// Chỉ tra mạng khi câu hỏi có vẻ cần thông tin mới, để tiết kiệm lượt miễn phí.
const NEED_WEB = /(giá|gia|vàng|vang|sjc|tỷ giá|ty gia|usd|đô la|do la|xăng|xang|dầu|bitcoin|chứng khoán|vn-?index|thời tiết|thoi tiet|nhiệt độ|mưa|dự báo|tin tức|tin tuc|tin mới|tin moi|hôm nay|hom nay|hôm qua|ngày mai|bây giờ|hiện nay|hiện tại|hien nay|mới nhất|moi nhat|gần đây|vừa|kết quả|ket qua|tỷ số|bóng đá|lịch thi đấu|bảng xếp hạng|trận|xổ số|bầu cử|năm 20\d\d|latest|today|news|price|weather|score|gold|exchange rate|stock|bitcoin|forecast|temperature|currently|right now|who won|results?|价格|价钱|黄金|金价|汇率|天气|气温|新闻|今天|昨天|明天|现在|目前|最新|最近|比分|比赛|股票|股价|油价|彩票|选举)/i;

const URL_RE = /(https?:\/\/[^\s"'<>]+|\b(?:[a-z0-9-]+\.)+(?:com|vn|net|org|edu|gov|info|io|co|app|dev|tv|news)(?:\/[^\s"'<>]*)?)/gi;

async function webExtract(urls) {
  const k = process.env.TAVILY_API_KEY;
  if (!k) return '';
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 12000);
    const r = await fetch('https://api.tavily.com/extract', {
      method: 'POST', signal: ctl.signal,
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + k },
      body: JSON.stringify({ urls }),
    });
    clearTimeout(timer);
    if (!r.ok) return '';
    const d = await r.json();
    return (d.results || []).slice(0, 2).map(x =>
      'TRANG ' + String(x.url || '').slice(0, 150) + ':\n' + String(x.raw_content || '').replace(/\s+/g, ' ').slice(0, 5000)).join('\n\n');
  } catch (e) { return ''; }
}

// Người dùng yêu cầu tra mạng một cách rõ ràng.
const EXPLICIT = /(tra\s*(mạng|mang|cứu|cuu|google|web|internet)|tìm\s*(kiếm\s*)?(trên|tren)?\s*(mạng|mang|google|web|internet)|tim\s*(kiem\s*)?(tren\s*)?(mang|google|web|internet)|lên\s*(mạng|google)|len\s*(mang|google)|google\s*(giúp|giup|đi|di|thử|thu|xem|cho)|tìm\s*hiểu|tim\s*hieu|kiểm\s*tra\s*(trên\s*)?(mạng|internet)|search\s*(the\s*)?(web|internet|online|for)?|look\s*(it\s*)?up|google\s*it|find\s*out\s*online|上网|联网|网上|搜索|搜一下|查一下|查查|查询|帮我查|百度|谷歌)/i;
const STOP = new Set(['giúp','giup','hộ','ho','dùm','dum','cho','anh','em','tôi','toi','mình','minh','đi','di','nhé','nhe','nha','nhỉ','nhi','với','voi','ơi','oi','mắt','bão','mat','bao','please','can','could','you','the','for','online','web','internet','帮我','请','请你','一下','麻烦','给我','我','你','吧','啊','呢','的','了']);

function cleanQuery(text, prevUser) {
  const words = String(text).replace(EXPLICIT, ' ').replace(/[,.!?;:"]+/g, ' ').split(/\s+/).filter(Boolean);
  let kept = words.filter(w => !STOP.has(w.toLowerCase()));
  while (kept.length && ['về', 've', 'về việc', 'cái', 'những', 'và', 'rồi', 'thì', 'là'].includes(kept[0].toLowerCase())) kept.shift();
  let q = kept.join(' ').trim();
  if (q.length < (/[\u4e00-\u9fff]/.test(q) ? 3 : 8) && prevUser) q = (prevUser + ' ' + q).trim();
  return (q || String(text)).slice(0, 380);
}

async function webSearch(query, rich) {
  const k = process.env.TAVILY_API_KEY;
  if (!k) return '';
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), rich ? 7000 : 5000);
    const r = await fetch('https://api.tavily.com/search', {
      method: 'POST', signal: ctl.signal,
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + k },
      body: JSON.stringify({ query, search_depth: 'basic', max_results: rich ? 7 : 5, include_answer: rich ? 'basic' : false }),
    });
    clearTimeout(timer);
    if (!r.ok) return '';
    const d = await r.json();
    const list = (d.results || []).slice(0, rich ? 7 : 5).map((x, i) =>
      (i + 1) + '. ' + String(x.title || '').slice(0, 120) + ' (' + String(x.url || '').slice(0, 100) + ')\n' + String(x.content || '').slice(0, rich ? 800 : 500));
    const head = (rich && d.answer) ? ('TÓM TẮT CỦA CÔNG CỤ TÌM KIẾM: ' + String(d.answer).slice(0, 700) + '\n\n') : '';
    return list.length ? head + list.join('\n\n') : '';
  } catch (e) { return ''; }
}

function limited(ip, perMin) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < 60000);
  arr.push(now);
  hits.set(ip, arr);
  if (hits.size > 5000) { for (const [k, v] of hits) if (!v.some(t => now - t < 60000)) hits.delete(k); }
  return arr.length > perMin;
}
const fail = (res, status, message) => res.status(status).json({ error: { message } });

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return fail(res, 405, 'Chỉ nhận POST');
  const key = process.env.GEMINI_API_KEY;
  if (!key) return fail(res, 500, 'Máy chủ chưa có khóa Gemini');

  const ip = String(req.headers['x-forwarded-for'] || 'unknown').split(',')[0].trim();
  if (limited(ip, parseInt(process.env.RATE_PER_MIN || '12', 10))) return fail(res, 429, 'Anh hỏi quá nhanh, đợi một lát nhé');

  let data = req.body;
  if (typeof data === 'string') { try { data = JSON.parse(data); } catch (e) { data = null; } }
  if (!data || typeof data !== 'object') return fail(res, 400, 'Dữ liệu gửi lên không hợp lệ');

  const system = String(data.system || '').slice(0, MAX_SYSTEM);
  const turns = Array.isArray(data.contents) ? data.contents.slice(-MAX_TURNS) : [];
  const contents = turns
    .map(t => ({ role: t && t.role === 'model' ? 'model' : 'user', parts: [{ text: String((t && t.text) || '').slice(0, MAX_TEXT) }] }))
    .filter(c => c.parts[0].text.trim());
  if (!contents.length || contents[contents.length - 1].role !== 'user') return fail(res, 400, 'Thiếu câu hỏi');

  const zh = data.lang === 'zh';
  const en = data.lang === 'en';
  let extra = '', web = 'skipped';
  const lastText = contents[contents.length - 1].parts[0].text;
  const explicit = !!data.search && EXPLICIT.test(lastText);
  let prevUser = '';
  for (let i = contents.length - 2; i >= 0; i--) { if (contents[i].role === 'user') { prevUser = contents[i].parts[0].text.slice(0, 200); break; } }
  const urls = (lastText.match(URL_RE) || []).map(u => /^https?:/i.test(u) ? u : 'https://' + u).slice(0, 2);
  if (data.search && urls.length) {
    const page = await webExtract(urls);
    web = !process.env.TAVILY_API_KEY ? 'nokey' : (page ? 'ok' : 'fail');
    extra = page
      ? (zh ? '\n\n用户提到的网页内容（来自互联网；用来回答，用口语简短总结，不要念链接）：\n'
         : en ? '\n\nCONTENT OF THE WEB PAGE THE USER MENTIONED (fetched from the internet; use it to answer, summarize briefly in spoken language, do not read out links):\n'
             : '\n\nNỘI DUNG TRANG WEB NGƯỜI DÙNG NHẮC TỚI (lấy từ internet; dùng để trả lời, tóm tắt gọn bằng văn nói, không đọc link):\n') + page
      : (zh ? '\n\n这次没能打开那个网页。请直接说明打不开，不要编造内容。'
         : en ? '\n\nThis time you could not open that web page. Say plainly that you could not open it, and do not invent its content.'
            : '\n\nLần này em không mở được trang web đó. Hãy nói thẳng là em chưa mở được trang, không bịa nội dung.');
  } else if (data.search && (explicit || NEED_WEB.test(lastText))) {
    const found = await webSearch(explicit ? cleanQuery(lastText, prevUser) : lastText, explicit);
    web = !process.env.TAVILY_API_KEY ? 'nokey' : (found ? 'ok' : 'fail');
    extra = found
      ? (zh ? '\n\n来自互联网的最新搜索结果（用来回答用户的最后一个问题；说出关键数字并带上单位和来源；如果结果不足或互相矛盾，请直接说明）：\n'
         : en ? '\n\nFRESH SEARCH RESULTS FROM THE INTERNET (use them to answer the user\'s last question; give the key figure with unit and source; if results are insufficient or conflicting, say so):\n'
             : '\n\nKẾT QUẢ TÌM KIẾM MỚI TỪ INTERNET (dùng để trả lời câu hỏi cuối của người dùng; đọc con số chính kèm đơn vị và nguồn; nếu kết quả không đủ hoặc mâu thuẫn thì nói rõ):\n') + found
      : (zh ? '\n\n这次没能上网搜索。如果问题需要最新信息，请直接说明没能查到，不要猜数字。'
         : en ? '\n\nYou could not search the internet this time. If the question needs fresh information, say plainly that you could not look it up, and do not guess numbers.'
            : '\n\nLần này em không tra được mạng. Nếu câu hỏi cần thông tin mới thì nói thẳng là em chưa tra được, không đoán số.');
    if (found && explicit) {
      extra += zh
        ? '\n\n用户明确要求上网查询。请把结果综合成一个清晰的回答：主要观点、关键数字和时间，并简短说出来源（网站名称，不要念链接）。如果来源互相矛盾，请说明。这条规则优先于前面“简短回答”的要求：用大约4到7句口语化的句子，不要使用markdown或列表，然后结束。'
        : en ? '\n\nThe user explicitly asked you to search the web. Synthesize the results into one clear answer: the main points, key numbers and dates, and name the sources briefly (site names, not links). If sources conflict, say so. This overrides the earlier "keep it short" rule: use about 4 to 7 spoken sentences, no markdown or lists, then stop.'
        : '\n\nNgười dùng đã yêu cầu tra mạng. Hãy tổng hợp các kết quả thành một câu trả lời rõ ràng: nêu ý chính, các con số và mốc thời gian quan trọng, nói ngắn tên nguồn (tên trang, không đọc link). Nếu các nguồn mâu thuẫn thì nói rõ. Quy tắc này thay cho yêu cầu "trả lời ngắn" ở trên: dùng khoảng 4 đến 7 câu văn nói, không dùng markdown hay gạch đầu dòng, rồi dừng.';
    }
  } else if (data.search) {
    extra = zh ? '\n\n这次没有上网搜索。如果问题需要最新信息，请直接说明没能查到，不要猜数字。'
               : en ? '\n\nYou did not search the internet this time. If the question needs fresh information, say plainly that you could not look it up, and do not guess numbers.'
               : '\n\nLần này em không tra mạng. Nếu câu hỏi cần thông tin mới thì nói thẳng là em chưa tra được, không đoán số.';
  }

  const body = { contents, generationConfig: { maxOutputTokens: explicit ? 1500 : 1000 } };
  if (system || extra) body.systemInstruction = { parts: [{ text: system + extra }] };

  const model = process.env.MODEL || 'gemini-3.8-flash';
  let r;
  try {
    r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body),
    });
  } catch (e) { return fail(res, 502, 'Không gọi được Gemini'); }

  let out = null;
  try { out = await r.json(); } catch (e) {}
  if (!r.ok) return fail(res, r.status === 429 ? 429 : (r.status >= 500 ? 502 : 500), (out && out.error && out.error.message) || 'Gemini báo lỗi');
  const c = out && out.candidates && out.candidates[0];
  const parts = (c && c.content && c.content.parts) || [];
  const text = parts.filter(p => p.text && !p.thought).map(p => p.text).join('').trim();
  if (!text) {
    const pf = out && out.promptFeedback && out.promptFeedback.blockReason;
    return fail(res, 422, pf ? 'Câu hỏi bị chặn (' + pf + ')' : 'Gemini không trả nội dung');
  }
  return res.status(200).json({ text, web });
}
