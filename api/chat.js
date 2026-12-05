// Máy chủ trung gian trên Vercel: giữ khóa Gemini, trang web chỉ gọi /api/chat.
// Cần 1 biến môi trường: GEMINI_API_KEY. Tùy chọn: MODEL, RATE_PER_MIN.
const MAX_TURNS = 14, MAX_TEXT = 2000, MAX_SYSTEM = 4000;
const hits = new Map();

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

  const body = { contents, generationConfig: { maxOutputTokens: 1000 } };
  if (system) body.systemInstruction = { parts: [{ text: system }] };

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
  return res.status(200).json({ text });
}
