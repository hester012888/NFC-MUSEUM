/**
 * 服务端
 * 管理NFC卡片身份、用户会话、站点打卡、答题、权益兑换
 */
import { normalizeUid as normalizeCardUid } from './uid.mjs';
import http from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, dirname, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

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
const error = (status, message) => Object.assign(new Error(message), { status });

/**
 * 读取config/content.config.json
 * @returns 
 */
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

/**
 * 创建寻羊记后端服务
 * @returns 
 * 准备服务器、数据库、接口和业务功能
 */
export async function createDelivery() {
  //初始化数据
  const mode = 'release';
  const cookiePath = process.env.COOKIE_PATH ?? '/';
  //Cookie Path 格式检查
  if (!cookiePath.startsWith('/') || /[;\r\n\s]/.test(cookiePath)) {
    throw new Error('COOKIE_PATH无效');
  }
  //设置Session名称和运行环境
  const sessionCookie = 'xunyang_' + mode;
  //判断是否为正式生产环境
  const production = (process.env.APP_ENV) === 'production';
  //设置Session会话密钥
  const secret = process.env.SESSION_SECRET ?? (production ? '' : random(32));//如果是正式生产环境，暂时使用空
  //设置UID密钥
  let uidSecret = process.env.CREDENTIAL_SECRET ?? '';
  //正式环境下密钥检查
  if (production && (secret.length < 32 || uidSecret.length < 32)) {
    throw new Error('正式环境需要长度至少 32 字符的会话和 UID 密钥');
  }
  if (production && !/^https:\/\//.test(process.env.PUBLIC_BASE_URL ?? '')) {
    throw new Error('正式环境需要 HTTPS PUBLIC_BASE_URL');
  }
  //端口
  const port = Number(process.env.PORT ?? 5670);
  //监听地址
  const host = process.env.HOST ?? '127.0.0.1';
  //设置创建数据存放目录
  const dataDir = process.env.DATA_DIR
    ?? resolve(root, 'data', 'production');
  await mkdir(dataDir, { recursive: true });

  //如果不是正式生产环境和UID密钥没设置 重新设置UID密钥
  if (!production && !uidSecret) {
    const keyPath = resolve(dataDir, 'local-credential-key');//UID密钥文件
    try {
      uidSecret = await readFile(keyPath, 'utf8')
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      const candidate = random(32);
      try {
        await writeFile(keyPath, candidate, { flag: 'wx', mode: 0o600 });
        uidSecret = candidate
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        uidSecret = await readFile(keyPath, 'utf8')
      }
    }
  }

  //SQLite数据库连接
  const db = new DatabaseSync(resolve(dataDir, 'experience.sqlite'));
  db.exec(`CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,credential_hash TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS sessions(id_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL,csrf TEXT NOT NULL,role TEXT NOT NULL,expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS arrivals(user_id TEXT NOT NULL,point_id TEXT NOT NULL,created TEXT NOT NULL,PRIMARY KEY(user_id,point_id));
    CREATE TABLE IF NOT EXISTS benefit_uses(user_id TEXT PRIMARY KEY,request_id TEXT NOT NULL,used_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS device_events(id TEXT PRIMARY KEY,device_id TEXT NOT NULL,created TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT NOT NULL,actor TEXT NOT NULL,detail TEXT NOT NULL,created TEXT NOT NULL);`);

  //读取config/content.config.json数据
  const published = await loadContent();
  //读取公开的配置信息 隐藏正确答案，同时处理视频授权字段。
  const publicPublished = publicContent(published);
  //点位集合
  const pointIds = new Set(published.points.map(p => p.id));
  //加载打卡设备
  const devices = JSON.parse(process.env.DEVICE_REGISTRY_JSON ?? '[]');
  //设置JSON响应方法
  const send = (res, status, value) => {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify(value));
  };

  //设置记录系统操作日志
  const audit = (kind, actor, detail) =>
    db.prepare(
      'INSERT INTO audit(kind,actor,detail,created) VALUES(?,?,?,?)')
      .run(kind, actor, JSON.stringify(detail), now()
      );
  /**
   * 创建游客Session保存到数据库里
   * @param {*} res HTTP 响应对象
   * @param {*} userId 用户ID
   * @param {*} role 用户角色 默认visitor
   * @returns 
   * 
   */
  function issueSession(res, userId = random(16), role = 'visitor') {
    const token = random()
    const csrf = random(16);
    db.prepare(
      'INSERT INTO sessions(id_hash,user_id,csrf,role,expires) VALUES(?,?,?,?,?)')
      .run(
        hash(secret, token),
        userId,
        csrf,
        role,
        Date.now() + 30 * 86400000
      );
    res.setHeader('Set-Cookie', `${sessionCookie}=${token}; HttpOnly; SameSite=Lax; Path=${cookiePath}; Max-Age=2592000${production ? '; Secure' : ''}`);
    return { token, user_id: userId, csrf, role };
  }

  /**
   * 从浏览器获取Session会话 查询是否存在于数据库 如果没有就重新创建一个新的Session会话
   * @param {*} req 请求对象
   * @param {*} res 响应对象
   * @returns 
   */
  function getSession(req, res) {
    const token = req.headers
      .cookie
      ?.split(';')
      .map(x => x.trim())
      .find(x => x.startsWith(sessionCookie + '='))
      ?.slice(sessionCookie.length + 1);
    const row = token && db.prepare(
      'SELECT * FROM sessions WHERE id_hash=? AND expires>?'
    ).get(
      hash(secret, token),
      Date.now()
    );
    return row ?? issueSession(res);
  }

  /**
   * 标准化NFC UID
   * @param {*} value 
   * @returns 
   */
  function normalizeUid(value) {
    try {
      return normalizeCardUid(value)
    } catch (e) {
      throw error(400, e.message)
    }
  }

  /**
   * 根据NFC UID创建或获取游客身份
   * @param {*} uid 
   * @returns 
   */
  function cardUser(uid) {
    const credential = hash(uidSecret, normalizeUid(uid));
    let user = db.prepare(
      'SELECT id FROM users WHERE credential_hash=?'
    ).get(credential);
    if (!user) {//如果没有创建一个新的user
      db.prepare(
        'INSERT OR IGNORE INTO users(id,credential_hash) VALUES(?,?)'
      ).run(random(16), credential);
      user = db.prepare('SELECT id FROM users WHERE credential_hash=?').get(credential)
    }
    return user.id;
  }

  /**
   * 通过NFC卡片确认对应游客
   * @param {*} req 请求对象
   * @param {*} write 写入操作
   * @returns 
   */
  function subject(req, write = false) {
    const value = req.headers['x-card-uid'];
    if (value !== undefined) return cardUser(value);
    if (write) throw error(400, '未识别到卡片，请用手机触碰卡片后打开页面');
    return null;
  }

  /**
   * 打卡进度
   * @param {*} user 
   * @returns 
   */
  function progress(user) {
    const arrivedIds = new Set(//已经打卡的站点
      db.prepare('SELECT point_id FROM arrivals WHERE user_id=?')
        .all(user)
        .map(x => x.point_id)
    );
    const used = db.prepare('SELECT used_at FROM benefit_uses WHERE user_id=?').get(user);//游客是否使用过权益
    const points = published.points.map(p => ({
      id: p.id,
      arrived: arrivedIds.has(p.id)
    }));
    // 遍历所有活动站点，生成游客的打卡状态
    const badgeCount = points.filter(p => p.arrived).length;
    const complete = badgeCount === published.points.length;
    return {
      points, badgeCount,
      entitlement: {
        status: used ? 'used' : complete ? 'available' : 'locked',
        usedAt: used?.used_at ?? null
      }
    };
  }

  /**
   * 读取客户端发送的请求数据
   * @param {*} req 
   * @returns 
   */
  async function body(req) {
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
      if (Buffer.concat(chunks).length > 65536) throw error(413, '请求过大');
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    try {
      return { raw, value: raw ? JSON.parse(raw) : {} };
    } catch {
      throw error(400, '请求格式错误');
    }
  }

  //保护写入请求
  const protectedWrite = (req, session) => {
    if (!equal(req.headers['x-csrf-token'], session.csrf)) {
      throw error(403, '会话已变化，请刷新页面');
    }
    const origin = req.headers.origin;
    if (origin &&
      origin !== `http://${host}:${server.address().port}` &&
      origin !== (process.env.PUBLIC_BASE_URL) &&
      origin !== process.env.PUBLIC_SECONDARY_ORIGIN)
      throw error(403, '请求来源无效');
  };
  /**
   * 创建HTTP服务器
   */
  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; media-src 'self' https:; connect-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'");
    try {
      const url = new URL(req.url, `http://${host}:${port}`)
      const path = url.pathname;
      //服务器健康检查接口
      if (path === '/api/health' && req.method === 'GET') {
        return send(res, 200, {
          ok: true,
          mode,
          contentVersion: published.configVersion
        });
      }
      //NFC设备事件接口
      if (path === '/api/device-events' && req.method === 'POST') {
        const { raw, value: event } = await body(req);
        const device = devices.find(x => x.deviceId === event.deviceId);
        const timestamp = Number(req.headers['x-device-time']);
        if (!device || typeof device.secret !== 'string' || device.secret.length < 16 ||
          !Number.isFinite(timestamp) || Math.abs(Date.now() - timestamp) > 120000 ||
          !equal(req.headers['x-device-signature'], hash(device.secret, `${timestamp}.${raw}`))) throw error(403, '设备校验失败');
        if (device.activityId !== published.id || device.pointId !== event.pointId || event.activityId !== published.id ||
          !pointIds.has(event.pointId) || typeof event.uid !== 'string' ||
          typeof event.eventId !== 'string' || event.eventId.length < 8 || event.eventId.length > 120 ||
          !Number.isFinite(Date.parse(event.occurredAt)) || Math.abs(Date.now() - Date.parse(event.occurredAt)) > 120000) throw error(400, '设备事件字段无效');
        const uid = normalizeUid(event.uid);
        db.exec('BEGIN IMMEDIATE');
        try {
          const cardId = cardUser(uid);
          const firstEvent = db.prepare('INSERT OR IGNORE INTO device_events(id,device_id,created) VALUES(?,?,?)')
            .run(`${device.deviceId}:${event.eventId}`, device.deviceId, now())
            .changes > 0;
          const firstArrival = firstEvent &&
            db.prepare('INSERT OR IGNORE INTO arrivals(user_id,point_id,created) VALUES(?,?,?)')
              .run(cardId, event.pointId, now())
              .changes > 0;
          audit('device-arrival',
            device.deviceId,
            {
              eventId: event.eventId,
              pointId: event.pointId,
              firstEvent, firstArrival
            }
          );
          db.exec('COMMIT');
          return send(res, 200, { duplicate: !firstEvent, firstArrival });
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
      }
      //API请求
      if (path.startsWith('/api/')) {
        const session = getSession(req, res);
        //GET请求
        if (req.method === 'GET') {
          //获取当前浏览器Session
          if (path === '/api/session') {
            return send(res, 200, {
              csrf: session.csrf,
              mode,
              cardIdentified: !!req.headers['x-card-uid']
            });
          }
          //获取活动配置
          if (path === '/api/content') {
            return send(res, 200, publicPublished);
          }
          //获取
          if (path === '/api/progress') {
            return send(res, 200, progress(subject(req)));
          }
          throw error(404, '接口不存在');
        }
        //异常请求拦截
        if (req.method !== 'POST') {
          throw error(405, '请求方式无效');
        }
        protectedWrite(req, session);
        const { value: input } = await body(req);//读取并解析请求正文
        //答题接口
        if (path === '/api/answer') {
          //获取游客身份 识别卡片信息
          const cardId = subject(req, true);
          const point = published.points.find(p => p.id === input.pointId), question = point?.game.steps[input.step];
          if (!Number.isInteger(input.step) || !question || (input.questionId && input.questionId !== question.id) || !Array.isArray(input.answer)) {
            throw error(400, '题目无效');
          }
          if (!db.prepare('SELECT 1 FROM arrivals WHERE user_id=? AND point_id=?').get(cardId, point.id)) {
            throw error(403, '请先完成本站打卡');
          }
          const correct = JSON.stringify(input.answer) === JSON.stringify(question.expected);
          return send(res, 200, { correct, progress: progress(cardId) });
        }
        //权益兑换接口
        if (path === '/api/use') {
          const cardId = subject(req, true);
          //权益兑换接口开放条件设置
          if (typeof input.requestId !== 'string' || input.requestId.length < 8 || input.requestId.length > 120) {
            throw error(400, '请求标识无效');
          }
          if (progress(cardId).badgeCount < published.points.length) {
            throw error(403, '集齐四站徽章后解锁权益');
          }
          db.exec('BEGIN IMMEDIATE');
          try {
            //写入权益使用记录
            const first = db.prepare('INSERT OR IGNORE INTO benefit_uses(user_id,request_id,used_at) VALUES(?,?,?)')
              .run(cardId, input.requestId, now())
              .changes > 0;
            if (first) {
              audit('benefit-use', cardId, { requestId: input.requestId });
            }
            db.exec('COMMIT');
            return send(res, 200, { first, progress: progress(cardId) });
          } catch (e) {
            db.exec('ROLLBACK'); {
              throw e;
            }
          }
        }
        throw error(404, '接口不存在');
      }
      //静态文件处理
      if (!['GET', 'HEAD'].includes(req.method)) {
        throw error(405, '请求方式无效');
      }
      const relative = decodeURIComponent(path === '/' ? '/index.html' : path);
      const file = resolve(publicRoot, '.' + relative);
      if (!file.startsWith(publicRoot + sep) || /\\|\.\./.test(relative)) {
        throw error(404, '页面不存在');
      }
      const bytes = await readFile(file);
      const mime = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'text/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.png': 'image/png',
        '.svg': 'image/svg+xml',
        '.jpg': 'image/jpeg',
        '.webp': 'image/webp',
        '.mp4': 'video/mp4',
        '.mp3': 'audio/mpeg',
        '.m4a': 'audio/mp4',
        '.wav': 'audio/wav'
      };
      res.writeHead(200, {
        'Content-Type': mime[extname(file)] ?? 'application/octet-stream',
        'Cache-Control': /-[a-f0-9]{12}\.webp$/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache'
      });
      res.end(req.method === 'HEAD' ? undefined : bytes);
    } catch (e) {
      //异常处理
      const status = e.status ?? (e.code === 'ENOENT' ? 404 : 500);
      if (status === 500) console.error('delivery_request_failed', e);
      send(res, status, { message: status === 500 ? '服务暂时不可用，请稍后重试' : e.message });
    }
  });
  return {
    server,//HTTP服务
    db,//数据库
    mode,//运行模式
    port,//端口
    host,//监听地址
    progress,//打卡进度
    close: () => new Promise(resolveClose => server.close(() => { db.close(); resolveClose(); }))
  };
}

// 判断当前文件是否被直接运行
function isMainModule() {
  return process.argv[1] &&
    resolve(process.argv[1]) === fileURLToPath(import.meta.url);
}

//创建并启动运行文件
async function startServer() {
  const app = await createDelivery();
  app.server.listen(app.port, app.host, () => {
    console.log(`寻羊记发布版：http://${app.host}:${app.port}/`);
  });
  // 监听程序退出信号
  const shutdown = async (signal) => {
    console.log(`收到 ${signal} 信号，正在关闭服务...`);

    await app.close();

    console.log('寻羊记服务已关闭');
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

}

// 只有直接运行本文件时才启动
if (isMainModule()) {
  startServer().catch((err) => {
    console.error('寻羊记服务启动失败：', err);
    process.exit(1);
  });
}