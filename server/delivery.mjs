import {readLegacyArrivals} from './legacy-progress.mjs';
import {normalizeUid as normalizeCardUid} from './uid.mjs';
import http from 'node:http';
import {createHmac, randomBytes, timingSafeEqual} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {resolve, dirname, extname, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicRoot = resolve(root, 'public');
const contentPath = resolve(root, 'config/content.config.json');
const now = () => new Date().toISOString();
const random = (size = 24) => randomBytes(size).toString('hex');
const hash = (secret, value) => createHmac('sha256', secret).update(String(value)).digest('hex');
const equal = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};
const error = (status, message) => Object.assign(new Error(message), {status});
const pointIds = ['P001', 'P002', 'P003', 'P004'];

async function loadContent() {
  return JSON.parse(await readFile(contentPath, 'utf8'));
}

function publicContent(project) {
  const copy = structuredClone(project);
  for (const point of copy.points) {
    for (const step of point.game.steps) delete step.expected;
    point.videoAuthorized = Boolean(point.videoAuthorization && point.media?.video);
    if (!point.videoAuthorized) point.media.video = null;
    delete point.videoAuthorization;
  }
  return copy;
}

export async function createDelivery(options = {}) {
  const mode = 'release';
  const cookiePath = options.cookiePath ?? process.env.COOKIE_PATH ?? '/';
  if(!cookiePath.startsWith('/') || /[;\r\n\s]/.test(cookiePath)) throw new Error('COOKIE_PATH无效');
  const sessionCookie = 'sheep_rebuild_' + mode;
  const production = (options.environment ?? process.env.APP_ENV) === 'production';
  const secret = options.sessionSecret ?? process.env.SESSION_SECRET ?? (production ? '' : random(32));
  let uidSecret = options.credentialSecret ?? process.env.CREDENTIAL_SECRET ?? '';
  if (production && (secret.length < 32 || uidSecret.length < 32)) throw new Error('正式环境需要长度至少 32 字符的会话和 UID 密钥');
  if (production && !/^https:\/\//.test(options.publicBaseUrl ?? process.env.PUBLIC_BASE_URL ?? '')) throw new Error('正式环境需要 HTTPS PUBLIC_BASE_URL');
  const port = Number(options.port ?? process.env.PORT ?? (mode === 'release' ? 5670 : 5671));
  const host = options.host ?? process.env.HOST ?? '127.0.0.1';
  const dataDir = options.dataDir ?? process.env.DATA_DIR ?? resolve(root, 'data', mode === 'release' ? 'production' : 'editor');
  await mkdir(dataDir, {recursive: true});
  if(!production&&!uidSecret){
    const keyPath=resolve(dataDir,'local-credential-key');
    try{uidSecret=await readFile(keyPath,'utf8')}catch(e){if(e.code!=='ENOENT')throw e;const candidate=random(32);try{await writeFile(keyPath,candidate,{flag:'wx',mode:0o600});uidSecret=candidate}catch(e){if(e.code!=='EEXIST')throw e;uidSecret=await readFile(keyPath,'utf8')}}
  }
  const db = new DatabaseSync(options.database ?? resolve(dataDir, 'experience.sqlite'));
  db.exec(`CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,credential_hash TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS sessions(id_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL,csrf TEXT NOT NULL,role TEXT NOT NULL,expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS binding_codes(code_hash TEXT PRIMARY KEY,credential_hash TEXT NOT NULL,expires INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS arrivals(user_id TEXT NOT NULL,point_id TEXT NOT NULL,created TEXT NOT NULL,PRIMARY KEY(user_id,point_id));
    CREATE TABLE IF NOT EXISTS answers(user_id TEXT NOT NULL,point_id TEXT NOT NULL,step INTEGER NOT NULL,PRIMARY KEY(user_id,point_id,step));
    CREATE TABLE IF NOT EXISTS benefit_uses(user_id TEXT PRIMARY KEY,request_id TEXT NOT NULL,used_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS device_events(id TEXT PRIMARY KEY,device_id TEXT NOT NULL,created TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT NOT NULL,actor TEXT NOT NULL,detail TEXT NOT NULL,created TEXT NOT NULL);`);
  let published = options.project ?? await loadContent();
  const devices = options.devices ?? JSON.parse(process.env.DEVICE_REGISTRY_JSON ?? '[]');
  const send = (res, status, value) => {
    res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
    res.end(JSON.stringify(value));
  };
  const audit = (kind, actor, detail) => db.prepare('INSERT INTO audit(kind,actor,detail,created) VALUES(?,?,?,?)').run(kind, actor, JSON.stringify(detail), now());
  function issueSession(res, userId = random(16), role = 'visitor') {
    db.prepare('INSERT OR IGNORE INTO users(id,credential_hash) VALUES(?,NULL)').run(userId);
    const token = random(), csrf = random(16);
    db.prepare('INSERT INTO sessions(id_hash,user_id,csrf,role,expires) VALUES(?,?,?,?,?)').run(hash(secret, token), userId, csrf, role, Date.now() + 30 * 86400000);
    res.setHeader('Set-Cookie', `${sessionCookie}=${token}; HttpOnly; SameSite=Lax; Path=${cookiePath}; Max-Age=2592000${production ? '; Secure' : ''}`);
    return {token, user_id: userId, csrf, role};
  }
  function getSession(req, res) {
    const token = req.headers.cookie?.split(';').map(x => x.trim()).find(x => x.startsWith(sessionCookie+'='))?.slice(sessionCookie.length+1);
    const row = token && db.prepare('SELECT * FROM sessions WHERE id_hash=? AND expires>?').get(hash(secret, token), Date.now());
    return row ?? issueSession(res);
  }
  function normalizeUid(value){try{return normalizeCardUid(value)}catch(e){throw error(400,e.message)}}
  function cardUser(uid){
    const credential=hash(uidSecret,normalizeUid(uid));
    let user=db.prepare('SELECT id FROM users WHERE credential_hash=?').get(credential);
    if(!user){db.prepare('INSERT OR IGNORE INTO users(id,credential_hash) VALUES(?,?)').run(random(16),credential);user=db.prepare('SELECT id FROM users WHERE credential_hash=?').get(credential)}
    return user.id;
  }
  function subject(req,session,write=false){
    const value=req.headers['x-card-uid'];
    if(value!==undefined)return cardUser(value);
    if(write)throw error(400,'未识别到卡片，请用手机触碰卡片后打开页面');
    return null;
  }
  async function syncLegacy(req,session){
    const endpoint=options.legacyProgressUrl ?? process.env.LEGACY_PROGRESS_URL;
    if(!endpoint||req.headers['x-card-uid']===undefined)return;
    const uid=normalizeUid(req.headers['x-card-uid']);
    let ids;
    try{ids=await readLegacyArrivals(uid,{endpoint,map:options.legacyPointMap})}
    catch(e){console.error('legacy_progress_failed',e.message);throw error(502,'旧打卡后台暂不可用，请稍后刷新');}
    const cardId=subject(req,session,true);
    db.exec('BEGIN IMMEDIATE');
    try{
      for(const id of ids){
        if(!pointIds.includes(id))continue;
        const added=db.prepare('INSERT OR IGNORE INTO arrivals(user_id,point_id,created) VALUES(?,?,?)').run(cardId,id,now()).changes;
        if(added)audit('legacy-arrival','legacy-progress',{pointId:id});
      }
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e;}
  }
  function progress(user) {
    const arrivedIds = new Set(db.prepare('SELECT point_id FROM arrivals WHERE user_id=?').all(user).map(x => x.point_id));
    const used = db.prepare('SELECT used_at FROM benefit_uses WHERE user_id=?').get(user);
    const points = published.points.map(p => ({id: p.id, arrived: arrivedIds.has(p.id)}));
    const badgeCount = points.filter(p => p.arrived).length;
    const complete = badgeCount === published.points.length;
    return {points, badgeCount,
      entitlement: {status: used ? 'used' : complete ? 'available' : 'locked', usedAt: used?.used_at ?? null}};
  }
  async function body(req) {
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
      if (Buffer.concat(chunks).length > 65536) throw error(413, '请求过大');
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    try { return {raw, value: raw ? JSON.parse(raw) : {}}; }
    catch { throw error(400, '请求格式错误'); }
  }
  const protectedWrite = (req, session) => {
    if (!equal(req.headers['x-csrf-token'], session.csrf)) throw error(403, '会话已变化，请刷新页面');
    const origin = req.headers.origin;
    if (origin && origin !== `http://${host}:${server.address().port}` && origin !== (options.publicBaseUrl ?? process.env.PUBLIC_BASE_URL) && origin !== process.env.PUBLIC_SECONDARY_ORIGIN) throw error(403, '请求来源无效');
  };
  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; media-src 'self' https:; connect-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'");
    try {
      const url = new URL(req.url, `http://${host}:${port}`), path = url.pathname;
      if (path === '/api/health' && req.method === 'GET') return send(res, 200, {ok: true, mode, contentVersion: published.configVersion});
      if (path === '/api/device-events' && req.method === 'POST') {
        const {raw, value: event} = await body(req);
        const device = devices.find(x => x.deviceId === event.deviceId);
        const timestamp = Number(req.headers['x-device-time']);
        if (!device || typeof device.secret !== 'string' || device.secret.length < 16 ||
            !Number.isFinite(timestamp) || Math.abs(Date.now() - timestamp) > 120000 ||
            !equal(req.headers['x-device-signature'], hash(device.secret, `${timestamp}.${raw}`))) throw error(403, '设备校验失败');
        if (device.activityId !== published.id || device.pointId !== event.pointId || event.activityId !== published.id ||
            !pointIds.includes(event.pointId) || typeof event.uid !== 'string' ||
            typeof event.eventId !== 'string' || event.eventId.length < 8 || event.eventId.length > 120 ||
            !Number.isFinite(Date.parse(event.occurredAt)) || Math.abs(Date.now() - Date.parse(event.occurredAt)) > 120000) throw error(400, '设备事件字段无效');
        const uid=normalizeUid(event.uid);
        db.exec('BEGIN IMMEDIATE');
        try {
          const cardId=cardUser(uid);
          const firstEvent = db.prepare('INSERT OR IGNORE INTO device_events(id,device_id,created) VALUES(?,?,?)').run(`${device.deviceId}:${event.eventId}`, device.deviceId, now()).changes > 0;
          const firstArrival = firstEvent && db.prepare('INSERT OR IGNORE INTO arrivals(user_id,point_id,created) VALUES(?,?,?)').run(cardId, event.pointId, now()).changes > 0;
          audit('device-arrival', device.deviceId, {eventId: event.eventId, pointId: event.pointId, firstEvent, firstArrival});
          db.exec('COMMIT');
          return send(res, 200, {duplicate: !firstEvent, firstArrival});
        } catch (e) { db.exec('ROLLBACK'); throw e; }
      }
      if (path.startsWith('/api/')) {
        const session = getSession(req, res);
        if (req.method === 'GET') {
          if (path === '/api/session') return send(res, 200, {csrf: session.csrf, mode, cardIdentified: !!req.headers['x-card-uid']});
          if (path === '/api/content') return send(res, 200, publicContent(published));
          if (path === '/api/progress') {await syncLegacy(req,session);return send(res, 200, progress(subject(req,session)));}
          throw error(404, '接口不存在');
        }
        if (req.method !== 'POST') throw error(405, '请求方式无效');
        protectedWrite(req, session);
        const {value: input} = await body(req);
        if (path === '/api/answer') {
          await syncLegacy(req,session);
          const cardId=subject(req,session,true);
          const point = published.points.find(p => p.id === input.pointId), question = point?.game.steps[input.step];
          if (!Number.isInteger(input.step) || !question || (input.questionId && input.questionId !== question.id) || !Array.isArray(input.answer)) throw error(400, '题目无效');
          if (!db.prepare('SELECT 1 FROM arrivals WHERE user_id=? AND point_id=?').get(cardId, point.id)) throw error(403, '请先完成本站打卡');
          const correct = JSON.stringify(input.answer) === JSON.stringify(question.expected);
          if (correct) db.prepare('INSERT OR IGNORE INTO answers(user_id,point_id,step) VALUES(?,?,?)').run(cardId, point.id, input.step);
          return send(res, 200, {correct, progress: progress(cardId)});
        }
        if (path === '/api/use') {
          await syncLegacy(req,session);
          const cardId=subject(req,session,true);
          if (typeof input.requestId !== 'string' || input.requestId.length < 8 || input.requestId.length > 120) throw error(400, '请求标识无效');
          if (progress(cardId).badgeCount < published.points.length) throw error(403, '集齐四站徽章后解锁权益');
          db.exec('BEGIN IMMEDIATE');
          try {
            const first = db.prepare('INSERT OR IGNORE INTO benefit_uses(user_id,request_id,used_at) VALUES(?,?,?)').run(cardId, input.requestId, now()).changes > 0;
            if (first) audit('benefit-use', cardId, {requestId: input.requestId});
            db.exec('COMMIT');
            return send(res, 200, {first, progress: progress(cardId)});
          } catch (e) { db.exec('ROLLBACK'); throw e; }
        }
        throw error(404, '接口不存在');
      }
      if (!['GET', 'HEAD'].includes(req.method)) throw error(405, '请求方式无效');
      const relative = decodeURIComponent(path === '/' ? '/index.html' : path);
      const file = resolve(publicRoot, '.' + relative);
      if (!file.startsWith(publicRoot + sep) || /\\|\.\./.test(relative)) throw error(404, '页面不存在');
      const bytes = await readFile(file);
      const mime = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.mp4':'video/mp4', '.mp3':'audio/mpeg', '.m4a':'audio/mp4', '.wav':'audio/wav'};
      res.writeHead(200, {'Content-Type': mime[extname(file)] ?? 'application/octet-stream', 'Cache-Control': /-[a-f0-9]{12}\.webp$/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache'});
      res.end(req.method === 'HEAD' ? undefined : bytes);
    } catch (e) {
      const status = e.status ?? (e.code === 'ENOENT' ? 404 : 500);
      if (status === 500) console.error('delivery_request_failed', e);
      send(res, status, {message: status === 500 ? '服务暂时不可用，请稍后重试' : e.message});
    }
  });
  return {server, db, mode, port, host,
    progress, close: () => new Promise(resolveClose => server.close(() => {db.close(); resolveClose();}))};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = await createDelivery();
  app.server.listen(app.port, app.host, () => {
    console.log(`寻羊记发布版：http://${app.host}:${app.port}/`);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => {await app.close(); process.exit(0);});
}
