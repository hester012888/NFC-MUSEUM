/* 服务端卡片 UID 规范化，与浏览器端 card-identity.js 保持同一规则 */
export function normalizeUid(value) {
  if (typeof value !== 'string' || !value.trim() || !/^[0-9a-fA-F:\-\s]+$/.test(value)) {
    throw new Error('卡号格式无效');
  }
  const uid = value.replace(/[:\-\s]/g, '').toUpperCase();
  if (uid.length < 6 || uid.length > 32 || uid.length % 2 !== 0) {
    throw new Error('卡号长度无效');
  }
  return uid;
}
