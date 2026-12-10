/* 服务端卡片 UID 规范化，与浏览器端 card-identity.js 保持同一规则 */
export function normalizeUid(value) {
  // 1. 检查输入类型和空值
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('卡号格式无效');
  }
  // 2. 去除分隔符并统一大写
  const uid = value
    .replace(/[:\-\s]/g, '')
    .toUpperCase();

  // 3. 检查十六进制字符
  if (!/^[0-9A-F]+$/.test(uid)) {
    throw new Error('卡号格式无效');
  }
  
  // 4. 检查 UID 长度
  if (uid.length < 6 || uid.length > 32 || uid.length % 2 !== 0) {
    throw new Error('卡号长度无效');
  }

  return uid;
}
