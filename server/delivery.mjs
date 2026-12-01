import {readLegacyArrivals} from './legacy-progress.mjs';
import '../public/card-identity.js';
import {exportProject} from './export.mjs';
import http from 'node:http';
import {createHmac, randomBytes, timingSafeEqual} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFile, writeFile, mkdir, rename} from 'node:fs/promises';
import {resolve, dirname, extname, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicRoot = resolve(root, 'public');
const contentPath = resolve(root, 'config/content.config.json');
const initialPath = resolve(root, 'config/projects.seed.json');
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

function seedToContent(seed) {
  const source = seed.projects[0];
  return {
    schemaVersion: 1, configVersion: 1, status: 'published', id: source.id,
    title: source.title, triggerMode: 'reader', homepage: source.homepage,
    copy: {
      arrival: '到站打卡', loading: '正在获取进度',
      networkError: '暂时无法连接，请重试',
      instructions: '到现场依次触碰四台打卡机。有效到站后本站徽章立即点亮；故事和问答可自由体验。',
      waiting: '请到现场触碰本站打卡机。打卡成功后，点击刷新进度。'
    },
    points: source.points.map(p => ({
      id: p.id, name: p.name, shortName: p.shortName, era: p.era,
      background: p.background, badge: p.badge,
      game: {name: p.game.name, instructions: '两道观察问答可选，跳过不影响徽章和权益。', steps: p.game.steps},
      media: p.media, videoAuthorization: p.videoAuthorization ?? null,
      sourceLinks: p.sourceLinks
    })),
    routeBadge: {id: 'route-complete', name: '寻羊收藏家'},
    entitlement: {
      name: '羊年纪念贴纸 · 1份',
      instructions: '请在活动现场领取处出示此页，领取安排以现场说明为准。用户标记已使用，不代表系统验证实物已发放。'
    },
    benefitCopy: {
      eyebrow: 'MEMORY BENEFIT',
      lockedDescription: '集齐四枚徽章后解锁。当前已收集 {count}/4。',
      availableDescription: '四站成章，留下一份羊年纪念。',
      statusLocked: '待解锁',
      statusAvailable: '可使用',
      statusUsed: '已使用',
      unlockLabel: '解锁条件',
      unlockValue: '四枚本站徽章',
      usageLabel: '使用次数',
      usageValue: '一次性',
      recordLabel: '记录方式',
      recordValue: '后台同步',
      lockedInstruction: '先去完成四个点位的有效到站，徽章会自动收入收藏。',
      availableInstruction: '请在准备领取时操作。使用成功后页面会保留已使用状态。',
      sliderLeft: '一次性使用',
      sliderRight: '准备好后向右滑动',
      sliderHint: '滑动确认使用',
      sliderAccessible: '无法滑动？点击确认使用',
      usedTitle: '这份权益已使用',
      usedInstruction: '请按现场说明领取你的纪念品。',
      confirmTitle: '确认使用这份纪念权益？',
      confirmBody: '确认后权益会记录为已使用，不能恢复。请在准备领取时再操作。',
      confirmButton: '确认使用',
      cancelButton: '暂不使用'
    },
    theme: source.theme, artwork: source.artwork
  };
}

async function loadContent() {
  try { return JSON.parse(await readFile(contentPath, 'utf8')); }
  catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return seedToContent(JSON.parse(await readFile(initialPath, 'utf8')));
  }
}

function editableProject(candidate, current) {
  if (!candidate || candidate.id !== current.id || candidate.triggerMode !== 'reader' ||
      !Array.isArray(candidate.points) || candidate.points.length !== 4) throw error(400, '配置结构无效');
  const result = structuredClone(current);
  const str = (value, limit = 500) => {
    if (typeof value !== 'string' || !value.trim() || value.length > limit) throw error(400, '内容字段不能为空或过长');
    return value.trim();
  };
  const media = value => {
    if (value == null || value === '') return null;
    if (typeof value !== 'string' || value.length > 500 ||
      !(value.startsWith('/assets/') && !value.includes('..') || /^https:\/\//i.test(value))) throw error(400, '素材地址需为 /assets/ 路径或 HTTPS 地址');
    return value;
  };
  result.title = str(candidate.title, 80);
  for (const key of ['title', 'subtitle', 'startLabel', 'instructionsLabel', 'lead', 'motto', 'side']) {
    if (key in result.homepage) result.homepage[key] = str(candidate.homepage?.[key], 300);
  }
  if ('heroImage' in result.homepage) result.homepage.heroImage = media(candidate.homepage?.heroImage);
  for (const key of ['arrival', 'loading', 'networkError', 'instructions', 'waiting']) {
    result.copy[key] = str(candidate.copy?.[key], 500);
  }
  for (let i = 0; i < result.points.length; i++) {
    const original = result.points[i], input = candidate.points[i];
    if (input?.id !== original.id || input.badge?.id !== original.badge.id ||
        !Array.isArray(input.game?.steps)) throw error(400, '点位身份或题目数量不能修改');
    for (const key of ['name', 'shortName', 'era']) original[key] = str(input[key], 120);
    original.background = str(input.background, 2000);
    original.badge.name = str(input.badge.name, 120);
    original.badge.image = media(input.badge?.image);
    original.game.name = str(input.game.name, 120);
    original.game.instructions = str(input.game.instructions, 500);
    if (!Array.isArray(input.game.steps) || input.game.steps.length < 2 || input.game.steps.length > 5) throw error(400, '每站题库需要2至5题');
    original.game.steps = input.game.steps.map((q, i) => {
      if(q.kind !== 'choice' || !Array.isArray(q.items) || q.items.length<2 || q.items.length>5 || !Array.isArray(q.expected) || q.expected.length!==1) throw error(400,'请选择题型、2至5个选项及一个答案');
      const items=q.items.map(x=>({id:str(x.id,40),label:str(x.label,150)}));
      if(new Set(items.map(x=>x.id)).size!==items.length || !items.some(x=>x.id===q.expected[0])) throw error(400,'选项编号或正确答案无效');
      return {id:str(q.id || original.id+'-q'+i,80),kind:'choice',title:str(q.title,300),hint:str(q.hint,400),explanation:str(q.explanation || q.hint,600),items,expected:q.expected};
    });
    if(new Set(original.game.steps.map(q=>q.id)).size!==original.game.steps.length) throw error(400,'题目编号不能重复');
    for (const key of ['cover', 'detail', 'video', 'audio']) original.media[key] = media(input.media?.[key]);
    original.media.gallery = (Array.isArray(input.media?.gallery) ? input.media.gallery : []).slice(0,8).map(media).filter(Boolean);
    original.videoAuthorization = input.videoAuthorization ? str(input.videoAuthorization, 500) : null;
    if (original.media.video && !original.videoAuthorization) throw error(400, '填写视频地址前请提供授权记录');
  }
  result.ui = structuredClone(current.ui || {});
  for(const key of Object.keys(result.ui)) result.ui[key] = str(candidate.ui?.[key] ?? result.ui[key],500);
  for(const key of ['location','validity']) result.entitlement[key] = str(candidate.entitlement?.[key] || current.entitlement[key],300);
  result.entitlement.image = media(candidate.entitlement?.image);
  result.routeBadge.name = str(candidate.routeBadge?.name, 120);
  result.entitlement.name = str(candidate.entitlement?.name, 120);
  result.entitlement.instructions = str(candidate.entitlement?.instructions, 500);
  const benefitDefaults = {
    eyebrow: 'MEMORY BENEFIT', lockedDescription: '集齐四枚徽章后解锁。当前已收集 {count}/4。',
    availableDescription: '四站成章，留下一份羊年纪念。', statusLocked: '待解锁', statusAvailable: '可使用', statusUsed: '已使用',
    unlockLabel: '解锁条件', unlockValue: '四枚本站徽章', usageLabel: '使用次数', usageValue: '一次性',
    recordLabel: '记录方式', recordValue: '后台同步', lockedInstruction: '先去完成四个点位的有效到站，徽章会自动收入收藏。',
    availableInstruction: '请在准备领取时操作。使用成功后页面会保留已使用状态。', sliderLeft: '一次性使用',
    sliderRight: '准备好后向右滑动', sliderHint: '滑动确认使用', sliderAccessible: '无法滑动？点击确认使用',
    usedTitle: '这份权益已使用', usedInstruction: '请按现场说明领取你的纪念品。', confirmTitle: '确认使用这份纪念权益？',
    confirmBody: '确认后权益会记录为已使用，不能恢复。请在准备领取时再操作。', confirmButton: '确认使用', cancelButton: '暂不使用'
  };
  result.benefitCopy = {...benefitDefaults, ...(result.benefitCopy || {})};
  for (const key of Object.keys(benefitDefaults)) result.benefitCopy[key] = str(candidate.benefitCopy?.[key] ?? result.benefitCopy[key], 300);
  return result;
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
  const mode = options.mode ?? process.env.APP_MODE ?? 'release';
  if (!['release', 'editable'].includes(mode)) throw new Error('APP_MODE 必须是 release 或 editable');
  const cookiePath = options.cookiePath ?? process.env.COOKIE_PATH ?? '/';
  if(!cookiePath.startsWith('/') || /[;\r\n\s]/.test(cookiePath)) throw new Error('COOKIE_PATH无效');
  const sessionCookie = 'sheep_rebuild_' + mode;
  const production = (options.environment ?? process.env.APP_ENV) === 'production';
  const secret = options.sessionSecret ?? process.env.SESSION_SECRET ?? (production ? '' : random(32));
  let uidSecret = options.credentialSecret ?? process.env.CREDENTIAL_SECRET ?? '';
  const adminToken = options.adminToken ?? process.env.ADMIN_TOKEN ?? (production ? '' : random(18));
  if (production && (secret.length < 32 || uidSecret.length < 32 || adminToken.length < 32)) throw new Error('正式环境需要长度至少 32 字符的会话、UID 和管理员密钥');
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
  let draft = null;
  const draftPath = resolve(dataDir, 'draft.json');
  if (mode === 'editable') {
    try { draft = JSON.parse(await readFile(draftPath, 'utf8')); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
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
  function normalizeUid(value){try{return globalThis.SHEEP_CARD_ID.normalize(value)}catch(e){throw error(400,e.message)}}
  function cardUser(uid){
    const credential=hash(uidSecret,normalizeUid(uid));
    let user=db.prepare('SELECT id FROM users WHERE credential_hash=?').get(credential);
    if(!user){db.prepare('INSERT OR IGNORE INTO users(id,credential_hash) VALUES(?,?)').run(random(16),credential);user=db.prepare('SELECT id FROM users WHERE credential_hash=?').get(credential)}
    return user.id;
  }
  function subject(req,session,write=false){
    const value=req.headers['x-card-uid'];
    if(value!==undefined)return cardUser(value);
    if(mode==='editable'&&session.role==='admin')return session.user_id;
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
    const arrivals = db.prepare('SELECT point_id FROM arrivals WHERE user_id=?').all(user),
      answers = db.prepare('SELECT point_id,step FROM answers WHERE user_id=?').all(user),
      used = db.prepare('SELECT used_at FROM benefit_uses WHERE user_id=?').get(user);
    const points = published.points.map(p => {
      const arrived = arrivals.some(x => x.point_id === p.id);
      return {id: p.id, arrived, badge: arrived, taskComplete: arrived,
        answers: answers.filter(x => x.point_id === p.id).map(x => x.step)};
    });
    const badgeCount = points.filter(p => p.badge).length, routeBadge = badgeCount === points.length;
    return {points, badgeCount, routeBadge,
      entitlement: {name: published.entitlement.name, instructions: published.entitlement.instructions,
        status: used ? 'used' : routeBadge ? 'available' : 'locked', usedAt: used?.used_at ?? null}};
  }
  async function body(req) {
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (Buffer.byteLength(raw) > 65536) throw error(413, '请求过大');
    }
    try { return {raw, value: raw ? JSON.parse(raw) : {}}; }
    catch { throw error(400, '请求格式错误'); }
  }
  const protectedWrite = (req, session) => {
    if (!equal(req.headers['x-csrf-token'], session.csrf)) throw error(403, '会话已变化，请刷新页面');
    const origin = req.headers.origin;
    if (origin && origin !== `http://${host}:${server.address().port}` && origin !== (options.publicBaseUrl ?? process.env.PUBLIC_BASE_URL) && origin !== process.env.PUBLIC_SECONDARY_ORIGIN) throw error(403, '请求来源无效');
  };
  const editorOnly = session => {
    if (mode !== 'editable' || session.role !== 'admin') throw error(403, '需要编辑权限');
  };
  const adminOnly = session => { if (session.role !== 'admin') throw error(403, '需要管理员权限'); };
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
          if (path === '/api/session') return send(res, 200, {csrf: session.csrf, mode, cardIdentified: !!req.headers['x-card-uid'], editorAuthenticated: session.role === 'admin', manualEnabled: mode === 'editable' && session.role === 'admin'});
          if (path === '/api/content') return send(res, 200, publicContent(url.searchParams.get('preview') === 'draft' && mode === 'editable' && session.role === 'admin' && draft ? draft : published));
          if (path === '/api/progress') {await syncLegacy(req,session);return send(res, 200, progress(subject(req,session)));}
          if (path === '/api/editor/config') { editorOnly(session); return send(res, 200, {published, draft: draft ?? published, version: published.configVersion}); }
          throw error(404, '接口不存在');
        }
        if (req.method !== 'POST') throw error(405, '请求方式无效');
        protectedWrite(req, session);
        const {value: input} = await body(req);
        if (path === '/api/operator/login' || path === '/api/editor/login' && mode === 'editable') {
          if (!equal(input.token, adminToken)) throw error(403, '授权码无效');
          db.prepare('UPDATE sessions SET role=? WHERE user_id=? AND csrf=?').run('admin', session.user_id, session.csrf);
          audit('admin-login', session.user_id, {});
          return send(res, 200, {editorAuthenticated: true, csrf: session.csrf});
        }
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
          if (!progress(cardId).routeBadge) throw error(403, '集齐四站徽章后解锁权益');
          db.exec('BEGIN IMMEDIATE');
          try {
            const first = db.prepare('INSERT OR IGNORE INTO benefit_uses(user_id,request_id,used_at) VALUES(?,?,?)').run(cardId, input.requestId, now()).changes > 0;
            if (first) audit('benefit-use', cardId, {requestId: input.requestId});
            db.exec('COMMIT');
            return send(res, 200, {first, progress: progress(cardId)});
          } catch (e) { db.exec('ROLLBACK'); throw e; }
        }
        if (path === '/api/test/reset' && mode === 'editable') {
          editorOnly(session);
          const cardId=subject(req,session,true);
          db.exec('BEGIN IMMEDIATE');
          try {
            db.prepare('DELETE FROM arrivals WHERE user_id=?').run(cardId);
            db.prepare('DELETE FROM answers WHERE user_id=?').run(cardId);
            db.prepare('DELETE FROM benefit_uses WHERE user_id=?').run(cardId);
            audit('manual-test-reset', cardId, {});
            db.exec('COMMIT');
            return send(res, 200, {reset: true, progress: progress(cardId)});
          } catch (e) { db.exec('ROLLBACK'); throw e; }
        }
        if (path === '/api/test/arrive' && mode === 'editable') {
          editorOnly(session);
          const cardId=subject(req,session,true);
          if (!pointIds.includes(input.pointId)) throw error(400, '点位不存在');
          const first = db.prepare('INSERT OR IGNORE INTO arrivals(user_id,point_id,created) VALUES(?,?,?)').run(cardId, input.pointId, now()).changes > 0;
          audit('manual-test-arrival', cardId, {pointId: input.pointId, first});
          return send(res, 200, {first, progress: progress(cardId)});
        }
        if (path === '/api/editor/export' && mode === 'editable') {
          editorOnly(session);
          const selected = editableProject(input.project, published);
          selected.status = 'published';
          let bytes;try { bytes = await exportProject(selected, publicContent(selected)); } catch(e) { throw error(400,e.message); }
          res.writeHead(200,{'Content-Type':'application/zip','Content-Disposition':'attachment; filename="xunyang-editable-source.zip"','Cache-Control':'no-store'});
          return res.end(bytes);
        }
        if (path === '/api/editor/draft' && mode === 'editable') {
          editorOnly(session);
          draft = editableProject(input.project, published);
          const temp = draftPath + '.tmp';
          await writeFile(temp, JSON.stringify(draft, null, 2), 'utf8'); await rename(temp, draftPath);
          audit('content-draft', session.user_id, {version: published.configVersion});
          return send(res, 200, {saved: true});
        }
        if (path === '/api/editor/publish' && mode === 'editable') {
          editorOnly(session);
          if (!draft) throw error(400, '请先保存草稿');
          if (input.expectedVersion !== published.configVersion) throw error(409, '配置版本已变化，请刷新');
          const next = editableProject(draft, published);
          next.configVersion = published.configVersion + 1;
          next.status = 'published';
          const temp = contentPath + '.tmp';
          await writeFile(temp, JSON.stringify(next, null, 2), 'utf8'); await rename(temp, contentPath);
          published = next; draft = null;
          audit('content-publish', session.user_id, {version: next.configVersion});
          return send(res, 200, {version: next.configVersion, published: next});
        }
        throw error(404, '接口不存在');
      }
      if (!['GET', 'HEAD'].includes(req.method)) throw error(405, '请求方式无效');
      const relative = decodeURIComponent(path === '/' ? '/index.html' : path);
      if (relative.startsWith('/editor') && mode !== 'editable') throw error(404, '页面不存在');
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
  return {server, db, mode, port, host, adminToken: mode === 'editable' && !production ? adminToken : undefined,
    progress, close: () => new Promise(resolveClose => server.close(() => {db.close(); resolveClose();}))};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = await createDelivery();
  app.server.listen(app.port, app.host, () => {
    console.log(`寻羊记${app.mode === 'release' ? '发布版' : '可编辑版'}：http://${app.host}:${app.port}/`);
    if (app.mode === 'editable') {
      console.log(`编辑入口：http://${app.host}:${app.port}/editor.html`);
      if (app.adminToken) console.log(`本机编辑授权码：${app.adminToken}`);
    }
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => {await app.close(); process.exit(0);});
}
