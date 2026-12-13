// Giọng đọc nữ miền Nam qua Gemini TTS. Dùng chung khóa GEMINI_API_KEY trên Vercel.
// Tùy chọn: TTS_MODEL, TTS_VOICE (ép dùng một giọng cụ thể), RATE_TTS_PER_MIN.
const MAX_TEXT = 500;
const hits = new Map();
const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const SOUTH = /(south|miền nam|mien nam|nam bộ|nam bo|sài gòn|sai gon|saigon|ho chi minh|hcm)/i;
const STYLE = 'Giọng nữ miền Nam Việt Nam (Sài Gòn), nhẹ nhàng, tự nhiên, thân thiện, tốc độ vừa phải';
let picked = null; // { id, how }

function limited(ip, perMin) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter(t => now - t < 60000);
  arr.push(now); hits.set(ip, arr);
  if (hits.size > 5000) { for (const [k, v] of hits) if (!v.some(t => now - t < 60000)) hits.delete(k); }
  return arr.length > perMin;
}
const fail = (res, status, message) => res.status(status).json({ error: { message } });

async function listVoices(key) {
  const out = [];
  for (const code of ['vi-VN', 'vi']) {
    try {
      const u = BASE + '/voices?language_code=' + code + '&gender=female&page_size=200';
      const r = await fetch(u, { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(6000) });
      if (!r.ok) continue;
      const j = await r.json();
      for (const v of (j.voices || [])) if (!out.some(o => o.id === v.id)) out.push(v);
      if (out.length) break;
    } catch (e) {}
  }
  return out;
}

async function pickVoice(key) {
  if (picked) return picked;
  if (process.env.TTS_VOICE) return (picked = { id: process.env.TTS_VOICE, how: 'env' });
  const list = await listVoices(key);
  const hit = list.find(v => SOUTH.test([v.accent, v.region_code, v.description, v.display_name].join(' ')));
  if (hit) return (picked = { id: hit.id, how: 'south-library' });
  // Không có giọng miền Nam trong thư viện: dùng giọng nữ có sẵn và nhờ phong cách.
  return { id: 'Aoede', how: 'fallback-style' }; // không nhớ lại, lần sau thử tìm tiếp
}

function wav(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

async function synth(key, model, text, voice, useStyle, legacy) {
  const part = legacy ? { text: (useStyle ? STYLE + ': ' : '') + text } : { text, speech_metadata: useStyle ? { style: STYLE } : undefined };
  const speechConfig = legacy
    ? { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } }
    : { voiceConfig: { voice } };
  const r = await fetch(BASE + '/models/' + encodeURIComponent(model) + ':generateContent', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents: [{ role: 'user', parts: [part] }], generationConfig: { responseModalities: ['AUDIO'], speechConfig } }),
    signal: AbortSignal.timeout(20000),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok) return { status: r.status, msg: j && j.error && j.error.message };
  const p = ((j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || []).find(x => x.inlineData || x.inline_data);
  const d = p && (p.inlineData || p.inline_data);
  if (!d || !d.data) return { status: 422, msg: 'Không có âm thanh' };
  const buf = Buffer.from(d.data, 'base64');
  const mime = String(d.mimeType || d.mime_type || '');
  if (/wav/i.test(mime) || buf.slice(0, 4).toString() === 'RIFF') return { audio: buf };
  const m = mime.match(/rate=(\d+)/i);
  return { audio: wav(buf, m ? parseInt(m[1], 10) : 24000) };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const key = process.env.GEMINI_API_KEY;
  if (!key) return fail(res, 500, 'Máy chủ chưa có khóa Gemini');

  if (req.method === 'GET') { // xem danh sách giọng nữ tiếng Việt: /api/tts?voices=1
    const list = await listVoices(key);
    return res.status(200).json({ picked, voices: list.map(v => ({ id: v.id, name: v.display_name, accent: v.accent, region: v.region_code, desc: v.description })) });
  }
  if (req.method !== 'POST') return fail(res, 405, 'Chỉ nhận POST');

  const ip = String(req.headers['x-forwarded-for'] || 'unknown').split(',')[0].trim();
  if (limited(ip, parseInt(process.env.RATE_TTS_PER_MIN || '30', 10))) return fail(res, 429, 'Quá nhiều yêu cầu giọng đọc');

  let data = req.body;
  if (typeof data === 'string') { try { data = JSON.parse(data); } catch (e) { data = null; } }
  const text = String((data && data.text) || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
  if (!text) return fail(res, 400, 'Thiếu nội dung');

  const v = await pickVoice(key);
  const useStyle = v.how !== 'south-library' && v.how !== 'env';
  const model = process.env.TTS_MODEL || 'gemini-3.8-flash-tts';
  let out = await synth(key, model, text, v.id, useStyle, false);
  if (!out.audio && (out.status === 400 || out.status === 404)) {
    // Dự phòng: kiểu gọi cũ của các mô hình TTS đời trước.
    const legacyVoice = v.how === 'south-library' ? 'Aoede' : v.id;
    out = await synth(key, 'gemini-2.5-flash-preview-tts', text, legacyVoice, true, true);
  }
  if (!out.audio) return fail(res, out.status === 429 ? 429 : 502, out.msg || 'Không tạo được giọng đọc');
  res.setHeader('Content-Type', 'audio/wav');
  res.setHeader('X-Tts-Voice', v.how);
  return res.status(200).send(out.audio);
}
