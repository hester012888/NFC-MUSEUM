# museum子路径部署说明

目标入口：https://nfc-activities.chipspark.net/nfc-project/museum/
版本：2026-11-11免绑定、子路径适配版。本文件供用户自行部署；没有代为修改服务器。

## 1 使用本次专用包

上传并解压“寻羊记-museum子路径发布版-20261111.zip”。它包含完整Node游客后台和public资源；不是只上传public到静态空间。需要Node.js 24，当前运行代码无需npm安装第三方依赖。

首次解压到独立代码目录，例如 /opt/xunyang-museum/current。已有其他项目时不要覆盖其目录。运行数据另放 /var/lib/xunyang-museum，不随代码替换。

## 2 配置环境文件

将包中的production.env.example复制到服务器非公开位置，例如 /etc/xunyang-museum.env。填写3个互不相同、至少32字符的固定随机密钥，确认Node进程可读取该文件。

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
ADMIN_TOKEN=REPLACE_ME
DEVICE_REGISTRY_JSON=[]
```

PUBLIC_BASE_URL只填来源域名，不加museum路径。COOKIE_PATH单独指定子路径。生产CREDENTIAL_SECRET与DATA_DIR固定保存，否则无法持续查找同一卡记录。设备数组暂为空可先验网页；真实设备接入前需填实际设备映射和签名密钥。设备配置样例不会自动读取。

5670若已被别的程序使用，选择空闲端口并同时修改反向代理目标；不要停止其他项目抢占端口。

## 3 启动Node

以下命令在应用根目录执行，环境文件和Node路径换成真实位置：

```bash
cd /opt/xunyang-museum/current
node --env-file=/etc/xunyang-museum.env server/delivery.mjs
```

面板部署时选择Node项目，启动文件server/delivery.mjs，工作目录为应用根目录，并配置同一组环境变量；请确认面板实际加载了变量。长期运行配置进程守护，不能依靠关掉就结束的临时终端。

本机检查：

```bash
curl http://127.0.0.1:5670/api/health
```

应返回ok:true、mode:release。此时仅证明Node启动，不代表设备已经联通。

## 4 给已有HTTPS站点添加反向代理

在nfc-activities.chipspark.net已启用的HTTPS server块内添加以下两个location，保留原证书及其他项目路由：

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

proxy_pass结尾的斜杠用于将外部museum前缀去掉，再交给Node内部的根路径接口。无斜杠入口重定向会保留UID查询参数。不要把整个域名的根目录/api代理到这个项目，也不要把项目根目录配置成公开静态目录。

按服务器现有管理方式检查配置并重载；普通Linux/Nginx可用 `nginx -t`，检查通过后再由运维重载Nginx。

如果你用的不是Nginx，请在现有网关实现相同规则：匹配museum子路径、去前缀转发、保留查询参数和Cookie。

## 5 上传后按这些地址验收

- 页面：https://nfc-activities.chipspark.net/nfc-project/museum/
- 无结尾斜杠地址：应自动跳转且保留查询参数。
- 健康检查：https://nfc-activities.chipspark.net/nfc-project/museum/api/health
- UID模块：https://nfc-activities.chipspark.net/nfc-project/museum/card-identity.js
- 编辑入口：https://nfc-activities.chipspark.net/nfc-project/museum/editor.html 应为404。

用两组测试UID分别打开，确认互不串进度。无UID入口显示空进度是预期行为，不是自动识别失败；必须由镜像链接提供卡号。卡号进度建立需要签名设备事件；单独打开测试链接不会伪造到站。

TagWriter里推荐基础地址写为 https://nfc-activities.chipspark.net/nfc-project/museum/ ，再由其镜像功能生成实际UID参数。确认手机最终打开的URL及卡号与打卡机上报一致。

## 6 硬件和媒体接入

厂家转发目标：

```text
POST https://nfc-activities.chipspark.net/nfc-project/museum/api/device-events
```

原厂家HTTP JSON不能仅改路径就直接调用；仍需字段转换和设备HMAC签名。先接一台机器，再验证其余三台。

OSS媒体桶需允许正式来源 https://nfc-activities.chipspark.net 的访问；媒体请求的来源策略由媒体桶管理员按实际浏览器请求核对。目前已知实际读取被防盗链策略拒绝，部署页面不会自动修复该策略。

## 7 本包验证范围

已在本机用反向代理模拟museum路径并通过真实Edge验证：资源和API不跑出子路径、重定向保留UID、Cookie路径隔离、免绑定到站弹窗及编辑器预览。服务测试5项通过。

尚未上传真实服务器，未确认真实域名运行状态；真实芯片、厂家转发与媒体播放需在部署后验收。更完整环境与设备配置可参考包内正式发布指导及免绑定修正说明；涉及网站路径时以本文件为准。
