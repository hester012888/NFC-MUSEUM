/* 浏览器端卡片 UID 解析：镜像链接参数与规范化，供 app.js 使用 */
(function (root) {
  function normalize(value) {
    if (typeof value !== 'string' || !value.trim()) {
      throw new Error('卡号格式无效，请使用芯片镜像生成的链接');
    }

    //去除冒号、连字符和空格
    const uid = value
      .replace(/[:\-\s]/g, '')
      .toUpperCase();

    // 检查是否全部为十六进制字符
    if (!/^[0-9A-F]+$/.test(uid)) {
      throw new Error('卡号格式无效，请使用芯片镜像生成的链接');
    }

    //鉴检查UID长度
    if (uid.length < 6 || uid.length > 32 || uid.length % 2 !== 0) {
      throw new Error('卡号长度无效，请核对完整UID');
    }
    return uid;
  }

  /**
   * 从浏览器URL查询 提取UID
   * @param {*} search 
   * @returns 提取UID
   */
  function fromSearch(search) {
    if (typeof search !== 'string') {
      throw new Error('链接参数无效');
    }

    const params = new URLSearchParams(search);
    const values = [];
    for (const [key, value] of params.entries()) {
      if (key.toLowerCase() === 'uid') {
        values.push(normalize(value));
      }
    }
    //如果没有UID参数
    if (!values.length) {
      return null;
    }

    //多个UID必须一致
    if (new Set(values).size !== 1) {
      throw new Error('链接包含不一致的卡号，请重新触碰卡片');
    }
    return values[0];
  }

  root.SHEEP_CARD_ID = Object.freeze({
    normalize,
    fromSearch
  });
})(globalThis);
