// API database online undangan WA (Arka & Nadia).
// Penyimpanan: Upstash Redis (REST) lewat env Vercel:
//   UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN
// (nama KV_REST_API_URL / KV_REST_API_TOKEN dari integrasi Vercel KV juga diterima)
// GET    -> { ok:true, wishes:[], rsvps:[], photos:[] }
// POST   -> { type:'wish', name, text }
//           { type:'rsvp', name, status, count }
//           { type:'photo', name, dataUrl }  (jpeg/png/webp terkompresi, maks ~370 KB)
// DELETE -> { type:'wish'|'rsvp'|'photo', id }
// Tanpa env database: 503 { ok:false, error:'storage_not_configured' }
const KEYS = { wish: 'undangan-wa:wishes:v1', rsvp: 'undangan-wa:rsvps:v1', photo: 'undangan-wa:photos:v1' };
const CAPS = { wish: 500, rsvp: 500, photo: 60 };
const MAX_PHOTO_CHARS = 500000; // data URL base64 ~370 KB biner
const RSVP_STATUS = ['Hadir', 'Ragu-ragu', 'Tidak Hadir'];

function redisEnv() {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ''), token } : null;
}

async function redis(cmd) {
  const env = redisEnv();
  const r = await fetch(env.url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.token, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  if (!r.ok) throw new Error('redis_http_' + r.status);
  const j = await r.json();
  if (j.error) throw new Error('redis_error');
  return j.result;
}

async function loadList(type) {
  const raw = await redis(['GET', KEYS[type]]);
  if (!raw) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v : []; } catch (e) { return []; }
}
async function saveList(type, list) {
  await redis(['SET', KEYS[type], JSON.stringify(list.slice(0, CAPS[type]))]);
}

const cleanStr = (v, max) => typeof v === 'string' ? v.trim().slice(0, max) : '';
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!redisEnv()) {
    return res.status(503).json({ ok: false, error: 'storage_not_configured' });
  }
  try {
    if (req.method === 'GET') {
      const [wishes, rsvps, photos] = await Promise.all([loadList('wish'), loadList('rsvp'), loadList('photo')]);
      return res.status(200).json({ ok: true, wishes, rsvps, photos });
    }
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const type = body.type;
    if (!KEYS[type]) return res.status(400).json({ ok: false, error: 'type_salah' });

    if (req.method === 'POST') {
      const name = cleanStr(body.name, 80) || 'Tamu Undangan';
      let item;
      if (type === 'wish') {
        const text = cleanStr(body.text, 1000);
        if (!text) return res.status(400).json({ ok: false, error: 'ucapan_kosong' });
        item = { id: newId(), n: name, t: text, ts: Date.now() };
      } else if (type === 'rsvp') {
        if (!RSVP_STATUS.includes(body.status)) return res.status(400).json({ ok: false, error: 'status_salah' });
        const count = Math.min(10, Math.max(1, parseInt(body.count, 10) || 1));
        item = { id: newId(), n: name, status: body.status, count, ts: Date.now() };
      } else {
        const d = typeof body.dataUrl === 'string' ? body.dataUrl : '';
        if (d.length > MAX_PHOTO_CHARS || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(d)) {
          return res.status(400).json({ ok: false, error: 'foto_tidak_valid' });
        }
        item = { id: newId(), n: name, dataUrl: d, ts: Date.now() };
      }
      const list = await loadList(type);
      list.unshift(item);
      await saveList(type, list);
      return res.status(200).json({ ok: true, item: type === 'photo' ? { id: item.id, n: item.n, ts: item.ts } : item });
    }

    if (req.method === 'DELETE') {
      const id = cleanStr(body.id, 40);
      if (!id) return res.status(400).json({ ok: false, error: 'id_kosong' });
      const list = await loadList(type);
      const next = list.filter(x => x.id !== id);
      await saveList(type, next);
      return res.status(200).json({ ok: true, removed: list.length - next.length });
    }

    return res.status(405).json({ ok: false, error: 'method_tidak_didukung' });
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'server_error' });
  }
};
