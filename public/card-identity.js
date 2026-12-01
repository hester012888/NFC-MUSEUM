/* 浏览器端卡片 UID 解析：镜像链接参数与规范化，供 app.js 使用 */
(function (root) {
  function normalize(value) {
    if (typeof value !== 'string' || !value.trim() || !/^[0-9a-fA-F:\-\s]+$/.test(value)) {
      throw new Error('卡号格式无效，请使用芯片镜像生成的链接');
    }
    const uid = value.replace(/[:\-\s]/g, '').toUpperCase();
    if (uid.length < 6 || uid.length > 32 || uid.length % 2 !== 0) {
      throw new Error('卡号长度无效，请核对完整UID');
    }
    return uid;
  }

  function fromSearch(search) {
    const values = [];
    for (const [key, value] of new URLSearchParams(search)) {
      if (key.toLowerCase() === 'uid') values.push(normalize(value));
    }
    if (!values.length) return null;
    if (new Set(values).size !== 1) throw new Error('链接包含不一致的卡号，请重新触碰卡片');
    return values[0];
  }

  root.SHEEP_CARD_ID = Object.freeze({ normalize, fromSearch });
})(globalThis);
