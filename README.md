# 寻羊记 · 羊年藏品探索

四点位 NFC 打卡网页。Node.js 24、零第三方依赖，内置 `node:sqlite`。`npm start` 启动，默认 `http://127.0.0.1:5670/`。

## 目录

```
config/content.config.json   正式内容与题库（后端读）
public/stations.config.js    离线浏览用的内容快照（前端读，须与上者版本一致）
public/index.html            页面入口
public/app.js                交互逻辑
public/styles.css            样式
public/index.html            页面入口
public/assets/optimized/     图片（webp，配置里直接引用）
public/assets/icons/         导航图标 SVG（location / collection / gift）
public/card-identity.js      浏览器端 UID 解析，供 app.js 读取镜像链接参数
server/delivery.mjs          服务入口：会话、设备签名、进度、答题、核销
server/uid.mjs               服务端 UID 规范化（与浏览器端规则一致）
server/legacy-progress.mjs   旧打卡后台进度同步（如已停用旧后台，可连带删除）
```

## 环境变量

复制 `production.env.example` 到服务器非公开位置，用 `node --env-file=...` 加载。

```dotenv
APP_ENV=production
APP_MODE=release
HOST=127.0.0.1
PORT=5670
PUBLIC_BASE_URL=https://nfc-activities.chipspark.net
COOKIE_PATH=/nfc-project/museum/
DATA_DIR=/var/lib/xunyang-museum
SESSION_SECRET=REPLACE_ME
CREDENTIAL_SECRET=REPLACE_ME
DEVICE_REGISTRY_JSON=[]
```

- `PUBLIC_BASE_URL` 只填来源域名，不加子路径；`COOKIE_PATH` 单独指定子路径。
- 三个密钥规则：会话/UID 密钥各至少 32 字符，互不相同，固定保存。`CREDENTIAL_SECRET` 更换后旧卡 UID 哈希无法查找，**不可随意更换**。
- `DATA_DIR` 必须持久化，不随代码替换。数据库、本地卡号密钥都放这里。
- 生成密钥：`node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`
- 未设 `APP_ENV=production` 时，`SESSION_SECRET` / `CREDENTIAL_SECRET` 会自动生成或存放于 `DATA_DIR/local-credential-key`。
- 远程旧后台进度同步：可选 `LEGACY_PROGRESS_URL`（必须是本机 HTTP 地址），未配置则不启用。

设备登记（写入环境变量的一行，四台各用独立随机密钥）：

```dotenv
DEVICE_REGISTRY_JSON=[{"deviceId":"REPLACE_01","pointId":"P001","activityId":"sheep","secret":"REPLACE_SECRET_01"},{"deviceId":"REPLACE_02","pointId":"P002","activityId":"sheep","secret":"REPLACE_SECRET_02"},{"deviceId":"REPLACE_03","pointId":"P003","activityId":"sheep","secret":"REPLACE_SECRET_03"},{"deviceId":"REPLACE_04","pointId":"P004","activityId":"sheep","secret":"REPLACE_SECRET_04"}]
```

## 启动与守护

```bash
node --env-file=/etc/xunyang-museum.env server/delivery.mjs
curl http://127.0.0.1:5670/api/health   # 应返回 ok:true、mode:release
```

systemd 示例：

```ini
[Unit]
Description=Xunyang H5 service
After=network.target
[Service]
Type=simple
User=xunyang
WorkingDirectory=/opt/xunyang-museum/current
ExecStart=/usr/bin/node --env-file=/etc/xunyang-museum.env /opt/xunyang-museum/current/server/delivery.mjs
Restart=on-failure
RestartSec=3
UMask=0077
[Install]
WantedBy=multi-user.target
```

Node 路径用 `command -v node` 核对，不要照抄。

## 反向代理（子路径部署）

目标入口：`https://nfc-activities.chipspark.net/nfc-project/museum/`。在已启用 HTTPS 的 server 块内加：

```nginx
location = /nfc-project/museum {
    return 308 /nfc-project/museum/$is_args$args;
}
location ^~ /nfc-project/museum/ {
    proxy_pass http://127.0.0.1:5670/;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

`proxy_pass` 结尾斜杠用于去掉 museum 前缀；无斜杠入口重定向会保留 UID 参数。不要把整个域名的 `/api` 代理到本项目，也不要把工程根目录配成静态目录。改完 `nginx -t` 再由运维重载。

## 设备上报协议

芯片道具触碰打卡机 → 网关签名上报 → 后台确认到站 → 网页查询进度 → 弹对应徽章。

- 地址：`POST https://实际域名/nfc-project/museum/api/device-events`
- 头：`X-Device-Time`（毫秒时间戳）、`X-Device-Signature`
- 签名：`secret` 对 `时间戳 + "." + 原始JSON请求体` 做 HMAC-SHA256，输出十六进制。签名后不可重新排版请求体。
- 请求体：`{deviceId, pointId, activityId:"sheep", uid, eventId, occurredAt}`
- 约束：UID 为 6–32 位偶数位十六进制（去冒号/短横/空格、转大写、保留前导零、不反转字节）；`eventId` 8–120 字符；时间戳与 `occurredAt` 都须与后台相差不超过约 2 分钟。重复事件与重复核销幂等。
- 厂家原始 HTTP 协议需由网关转换为上述签名接口，不能直接改路径调用。

## 按卡访问模型

手机从 TagWriter 镜像链接打开，前端读取大小写不敏感的 `uid` 参数，通过 `X-Card-UID` 传递。合法签名设备事件首次遇到新 UID 自动建档，无需绑定。无 UID 入口只显示空进度；不同卡进度隔离，同卡跨浏览器一致。

**注意：取得同一卡片入口链接的人即可访问该卡进度并操作核销。UID 镜像不等同于持卡人认证，也不作为防复制证明。** 这是已确认的免绑定模型，分享链接前请知悉。

## 验收

- `/api/health` → `ok:true`、`mode:release`；`/editor.html` → 404。
- 用两组测试 UID 打开，确认互不串进度；先刷卡后打开也能读到到站记录。
- 四台机器逐一验证 P001–P004，重复事件不重复计数、不重复弹徽章。
- 集齐四站后核销一次，刷新/重启仍为已核销，二次核销返回 `first:false`。
- 媒体：四站视频与语音从**正式域名的手机页面**实际播放通过。外链媒体需由桶管理员配置防盗链来源策略（允许正式来源域名），HEAD 200 不代表可播放。第四站视频当前为 MOV，需确认目标手机浏览器兼容性，不兼容应由素材方提供 MP4。
- 图集文件名含空格和括号，上传工具须保留原名。

## 更新与回滚

后台启动时读取 `content.config.json`，替换 JSON 后须重启进程。更新前备份当前内容配置与数据库（停服窗口内复制 SQLite）。回滚时切回代码与配套配置、保留当前数据库；**不要改变 `CREDENTIAL_SECRET`，也不要用旧核销记录覆盖正式库**。
