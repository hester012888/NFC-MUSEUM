/* 寻羊记游客端：内容与到站状态分离，点亮/答题/核销以服务端为准 */
const $ = selector => document.querySelector(selector);

const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
  '&': '&amp;', 
  '<': '&lt;', 
  '>': '&gt;', 
  '"': '&quot;', 
  "'": '&#39;'
}[ch]));//html安全处理

/**
 * 全局状态对象
 */
const state = {
  project: window.SHEEP_CONFIG,//项目配置、点位、资源等
  progress: null,//进度
  online: false,//是否连接后端
  csrf: '',//防止跨站请求伪造的令牌
  cardUID: null,//当前nfc芯片用户身份识别
  view: 'intro',//当前页面
  pointId: null,//当前点位
  quiz: null,//当前问答状态
  busy: false,//是否执行重要操作
  refreshing: false//是否正在刷新
};

const text = key => state.project.ui?.[key] || key;//获取页面文字
const point = () => state.project.points.find(p => p.id === state.pointId);//获取当前点位
const record = id => state.progress?.points?.find(p => p.id === id);//获取用户点位记录
const arrived = id => Boolean(record(id)?.arrived);//判断是否到站
const count = () => state.progress?.badgeCount || 0;//获取徽章数量

/**
 * URL安全处理
 * @param {*} value 
 * @returns 
 * 
 */
const safeUrl = value => {
  if (typeof value !== 'string') return '';
  const local = value.startsWith('/assets/') &&
    !/[\\"'<>?#\u0000-\u001f]/.test(value) && !value.split('/').includes('..');
  return local || /^https:\/\//i.test(value) ? value : '';
};

// 子路径部署时 /assets/ 需要写成相对路径 ./assets/
const localUrl = value => {
  const url = safeUrl(value);
  return url.startsWith('/assets/') ? '.' + url : url;
};


const art = p => localUrl(p.media.cover || p.media.detail);//获取点位封面

const badgeArt = p => `<span class="badge-art badge-${p.id}" 
role="img" 
aria-label="${esc(p.badge.name)}徽章"></span>`;

/**
 * toast信息
 * @param {*} message 
 */
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.hidden = true; }, 3500);
}

/**
 * api请求
 * @param {*} path Url路径
 * @param {*} data 数据
 * @returns 
 */
async function api(path, data) {
  const headers = {};
  if (state.cardUID) {//当UID有值时
    ['X-Card-UID'] = state.cardUID;//添加请求头
  }
  if (data) {
    headers['Content-Type'] = 'application/json';
    headers['X-CSRF-Token'] = state.csrf;
  }
  const response = await fetch('.' + path, {
    method: data ? 'POST' : 'GET',//确认请求方式
    headers,//请求头
    body: data ? JSON.stringify(data) : undefined,//请求正文
    signal: AbortSignal.timeout(12000)//请求超时
  });
  const result = await response.json();
  if (!response.ok) {//请求失败处理
    throw Error(result.message || '连接失败，请稍后重试');
  }
  return result;
}

/* 到站弹窗：新点亮的徽章排队显示，弹过一个就不再重复弹 */
const pendingBadges = [];
const shownBadges = new Set();

/**
 * 更新用户进度
 * @param {*} next 
 * @returns 
 */
function applyProgress(next) {
  const prev = state.progress;//保存旧进度
  state.progress = next;//更新当前进度
  if (!prev) return;//首次加载时直接返回
  for (const p of next.points || []) {//遍历新进度的所有点位记录
    if (!p.arrived || shownBadges.has(p.id) || pendingBadges.includes(p.id)) continue;//过滤不需要弹窗的徽章（如果没到站/已经弹窗过/是否指定元素）
    if (prev.points?.find(x => x.id === p.id)?.arrived) continue;//过滤旧进度已经到站
    pendingBadges.push(p.id);//加入弹窗队列
  }
}

/**
 * 
 * @returns 
 */
function showArrivalBadge() {
  if (state.busy || $('#dialog').open) return;
  while (pendingBadges.length) {
    const id = pendingBadges.shift();
    const p = state.project.points.find(x => x.id === id);
    if (!p || !arrived(id)) continue;
    shownBadges.add(id);
    dialog(`<div class="arrival-celebration">
      <p class="arrival-kicker">到站成功</p>${badgeArt(p)}
      <h2>${esc(p.badge.name)}徽章已点亮</h2>
      <p>你已到达${esc(p.shortName)}，本站徽章已收入收藏。</p>
      <button class="primary wide" data-action="arrival-badges">查看我的徽章</button>
      <button class="quiet" data-action="dialog-cancel">继续探索</button>
    </div>`);
    return;
  }
}

$('#dialog').addEventListener('close', showArrivalBadge);

function dialog(content) {
  $('#dialog-body').innerHTML = content;
  $('#dialog').showModal();
}

function go(view) {
  document.querySelectorAll('audio,video').forEach(el => el.pause());
  state.view = view;
  render();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

const header = title => `<h1 class="page-title">${esc(title)}</h1>`;

const subhead = title => `<div class="subhead">
  <button class="back" data-action="overview">‹ 返回点位</button>
  <span class="eyebrow">${esc(title)}</span>
</div>`;

function progressBar() {
  const total = state.project.points.length;
  const bars = state.project.points.map((_, i) => `<i class="${i < count() ? 'lit' : ''}"></i>`).join('');
  return `<div class="progress-row"><span>已收集 ${count()}/${total}</span>
    <div class="progress-track">${bars}</div>
    <button class="back" data-action="refresh">刷新</button>
  </div>`;
}

function redeemControl(locked) {
  return `<div class="redeem-shell ${locked ? 'is-locked' : ''}">
    <span class="redeem-caption">${locked ? '集齐四站后解锁' : esc(text('slider'))}</span>
    <span class="redeem-arrow" aria-hidden="true">›</span>
    <input class="redeem" id="redeem" type="range" min="0" max="100" value="0"
      aria-label="${esc(text('slider'))}" ${locked ? 'disabled' : ''}>
  </div>`;
}

/* 各页面只负责返回 HTML；需要跳转时直接调 go() 并返回 null */
const views = {
  intro() {
    const p = state.project;
    return `<section class="intro">
      <div class="intro-brand"><h1>${esc(p.title)}</h1><p>—— 羊年藏品探索</p></div>
      <div class="motto">${esc(p.homepage.motto)}</div>
      <div class="intro-copy">
        <h2>${esc(p.homepage.title)}</h2>
        <p>${esc(p.homepage.subtitle)}</p>
        <div class="steps"><div><b>01</b>触碰打卡</div><div><b>02</b>收集徽章</div><div><b>03</b>解锁权益</div></div>
        <button class="primary" data-action="overview">${esc(p.homepage.startLabel)} →</button>
        <button class="quiet" data-action="rules">${esc(p.homepage.instructionsLabel)} ›</button>
        <p class="foot">${p.points.length}个点位 · 藏品探索 · 徽章收集</p>
      </div>
    </section>`;
  },

  overview() {
    const p = state.project;
    const cards = p.points.map((x, i) => `<button class="point-card ${arrived(x.id) ? 'is-lit' : 'unlit'}" data-point="${esc(x.id)}">
      <img decoding="async" src="${esc(art(x))}" alt="${esc(x.shortName)}">
      <span class="point-status">${arrived(x.id) ? '已点亮 · 可展开' : '未点亮 · 待解锁'}</span>
      <div class="point-copy"><h2>${esc(x.shortName)}</h2><small>${String(i + 1).padStart(2, '0')} · ${esc(x.era)}</small></div>
    </button>`).join('');
    return `${header(text('overview'))}
      <p class="lead">${esc(text('overviewLead'))}</p>${progressBar()}
      <div class="point-grid">${cards}</div>
      <p class="journey-note">触碰现场打卡机，点亮本站后解锁故事、视频、语音和问答。</p>`;
  },

  detail() {
    const x = point();
    if (!x) return go('overview');
    if (!arrived(x.id)) {
      toast('请先触碰本站打卡机，点亮后解锁内容');
      return go('overview');
    }
    const video = x.media.video && x.videoAuthorized
      ? `<video controls playsinline preload="metadata" src="${esc(localUrl(x.media.video))}"></video>`
      : '<div class="media-empty">本站视频暂未开放</div>';
    const audio = x.media.audio
      ? `<audio controls preload="metadata" src="${esc(localUrl(x.media.audio))}"></audio>`
      : '<div class="media-empty">本站语音暂未开放</div>';
    const images = [x.media.detail || x.media.cover, ...(x.media.gallery || [])]
      .filter(Boolean)
      .map(url => `<button data-image="${esc(localUrl(url))}" aria-label="查看藏品大图">
        <img loading="lazy" decoding="async" src="${esc(localUrl(url))}" alt="${esc(x.shortName)}">
      </button>`).join('');
    return `${subhead(x.id.replace('P', '') + '/' + String(state.project.points.length).padStart(2, '0'))}
      <img class="detail-hero" src="${esc(localUrl(x.media.detail) || art(x))}" alt="${esc(x.name)}">
      <h1 class="detail-title">${esc(x.name)}</h1>
      <p class="lead">${esc(x.era)} · <span class="pill lit">已到站</span></p>
      <p class="story">${esc(x.background)}</p>
      <section class="media-section"><h3>藏品视频</h3>${video}</section>
      <section class="media-section"><h3>聆听文物故事</h3>${audio}</section>
      <section class="media-section"><h3>藏品图集</h3><div class="gallery">${images}</div></section>
      <button class="primary wide" data-action="quiz-start">${esc(text('startQuiz'))}</button>`;
  },

  quiz() {
    const q = state.quiz, x = point();
    if (!q || !x) return go('detail');
    if (!arrived(x.id)) return go('overview');
    const current = q.items[q.index];
    const options = current.items.map((o, i) => `<button class="option ${q.selected === o.id ? 'selected' : ''}"
      data-option="${esc(o.id)}" ${q.result || state.busy ? 'disabled' : ''}>
      <span>${String.fromCharCode(65 + i)}.</span><span>${esc(o.label)}</span>
    </button>`).join('');
    const feedback = q.result ? `<div class="feedback ${q.result.correct ? '' : 'wrong'}">
      <strong>${q.result.correct ? '答对了！' : '这次没有答对'}</strong>
      ${esc(current.explanation || current.hint)}<br>答题不影响到站徽章。
    </div>` : '';
    const action = q.result ? 'quiz-next' : 'quiz-submit';
    const label = state.busy ? '正在提交…' : q.result ? (q.index === 0 ? '下一题' : '完成探索') : '提交答案';
    return `<div class="subhead"><button class="back" data-action="detail">‹ 返回点位内容</button>
        <span>${q.index + 1}/${q.items.length}</span></div>
      <img class="detail-hero" src="${esc(art(x))}" alt="${esc(x.shortName)}">
      <h1 class="question">${esc(current.title)}</h1>
      <p class="lead">${esc(current.hint)}</p>
      ${options}${feedback}
      <div class="quiz-actions">
        <button class="primary wide" data-action="${action}" 
        ${!q.result && q.selected === null || state.busy ? 'disabled' : ''}>
        ${label}
        </button>
        <button class="quiet" data-action="detail">跳过问答</button>
      </div>`;
  },

  complete() {
    return `${subhead('探索记录')}
      <div class="used-panel">
      <h1>本站探索完成</h1>
      <p>两道问答已完成，继续收藏你的藏品故事。</p>
      </div>
      <button class="primary wide" data-action="badges">查看我的徽章</button>
      <button class="quiet" data-action="overview">继续探索其他点位</button>`;
  },

  badges() {
    const p = state.project;
    const cards = p.points.map(x => `<button class="badge badge-card-${x.id} ${arrived(x.id) ? 'is-lit' : 'unlit'}" data-point="${esc(x.id)}">
      ${badgeArt(x)}<h2>${esc(x.badge.name)}</h2>
      <small>${arrived(x.id) ? '已获得' : '待点亮'} · ${esc(x.shortName)}</small>
    </button>`).join('');
    const all = count() === p.points.length;
    return `${header(text('badges'))}
      <p class="lead">收集四站主题徽章，留存你的寻羊足迹。</p>
      ${progressBar()}
      <div class="badges-grid">${cards}</div>
      <div class="achievement">
      <strong>${esc(p.routeBadge.name)}</strong><br>
        ${all ? '已集齐四站徽章，全线成就已解锁。' : '集齐四站徽章，解锁全线成就。'}
        <br>
        <button class="quiet" data-action="benefit">查看个人权益 ›</button>
      </div>`;
  },

  benefit() {
    const p = state.project;
    const status = state.progress?.entitlement?.status || 'locked';
    const statusText = status === 'used' ? esc(text('used')) : status === 'available' ? '待核销' : '待解锁';
    let footer = '';
    if (status === 'used') {
      footer = `<div class="used-panel"><strong>${esc(text('used'))}</strong><br>
        ${esc(new Date(state.progress.entitlement.usedAt).toLocaleString('zh-CN'))}</div>`;
    } else if (status === 'available') {
      footer = `<p class="staff">${esc(text('staff'))}</p>${redeemControl(false)}
        <p class="journey-note">核销后不可重复领取</p>`;
    } else {
      footer = `<p class="journey-note">集齐四站徽章后解锁，当前已收集 ${count()}/${p.points.length}。</p>
        ${redeemControl(true)}`;
    }
    return `${header(text('benefit'))}
      <p class="lead">${esc(p.entitlement.instructions)}</p>
      <section class="ticket"><div class="reward-art" role="img" aria-label="原方案权益配图"></div>
        <h2>${esc(p.entitlement.name)}</h2><span class="pill">${statusText}</span>
        <dl>
          <dt>领取地点</dt>
          <dd>${esc(p.entitlement.location)}</dd>
          <dt>有效时间</dt>
          <dd>${esc(p.entitlement.validity)}</dd>
          <dt>领取次数</dt>
          <dd>每人一次</dd>
        </dl>
      </section>${footer}`;
  }
};

function render() {
  const nav = $('#nav');
  $('#app').classList.toggle('intro-active', state.view === 'intro');
  nav.hidden = state.view === 'intro';
  nav.innerHTML = [
    ['overview', 'location', 'tabPoints'],
    ['badges', 'collection', 'tabBadges'],
    ['benefit', 'gift', 'tabBenefit']
  ].map(([view, icon, label]) => {
    const active = state.view === view ||
      view === 'overview' && ['detail', 'quiz', 'complete'].includes(state.view);
    return `<button data-action="${view}" class="${active ? 'active' : ''}">
      <span class="nav-emblem" aria-hidden="true"><span class="nav-symbol nav-symbol-${icon}"></span></span>
      <span class="nav-label">${esc(text(label))}</span>
    </button>`;
  }).join('');

  const html = (views[state.view] || views.overview)();
  if (html === null || html === undefined) return;
  $('#view').innerHTML = state.view === 'intro'
    ? html
    : `<section class="page">${html}</section>`;
  enhanceView();
}

function enhanceView() {
  if (state.view === 'intro') {
    const hero = localUrl(state.project.homepage.heroImage);
    const intro = $('.intro');
    if (hero && intro) intro.style.backgroundImage = `url("${hero}")`;
  }
  document.querySelectorAll('audio,video').forEach(el => {
    el.addEventListener('error', () => toast('媒体暂时无法播放，请稍后重试'));
  });

  const slider = $('#redeem');
  if (!slider) return;
  const arrow = slider.parentElement.querySelector('.redeem-arrow');
  const sync = () => {
    if (arrow) arrow.style.transform = `translateX(${(slider.clientWidth - 56) * Number(slider.value) / 100}px)`;
  };
  slider.addEventListener('input', sync);
  slider.addEventListener('change', () => {
    sync();
    if (slider.disabled || state.progress?.entitlement?.status !== 'available') return;
    if (Number(slider.value) >= 90) {
      slider.value = 0;
      dialog(`<h2>${esc(text('confirmTitle'))}</h2>
        <p>${esc(text('confirmBody'))}</p>
        <button class="primary" data-action="redeem-confirm">${esc(text('confirmButton'))}</button>
        <button class="quiet" data-action="dialog-cancel">${esc(text('cancelButton'))}</button>`);
    } else {
      slider.value = 0;
    }
  });
}

const quizKey = () => 'xunyang-quiz:' + (state.cardUID || 'preview');

function startQuiz() {
  if (!state.online || !arrived(state.pointId)) return toast('请先完成本站打卡');
  const key = quizKey();
  try {
    const saved = JSON.parse(sessionStorage.getItem(key));
    const valid = saved?.pointId === state.pointId &&
      saved.configVersion === state.project.configVersion &&
      saved.items?.length === 2 &&
      [0, 1].includes(saved.index) &&
      saved.items.every(x => point().game.steps[x.sourceIndex]?.id === x.id);
    if (valid) {
      state.quiz = saved;
      return go('quiz');
    }
  } catch (e) {
    // 缓存损坏时直接重新抽题
  }
  const items = point().game.steps.map((step, i) => ({ ...step, sourceIndex: i }));
  if (items.length < 2) return toast('本站题库尚未准备完成');
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  state.quiz = { pointId: state.pointId, items: items.slice(0, 2), index: 0, selected: null, result: null };
  saveQuiz();
  go('quiz');
}

function saveQuiz() {
  try {
    const key = quizKey();
    if (!state.quiz) return sessionStorage.removeItem(key);
    sessionStorage.setItem(key, JSON.stringify({ ...state.quiz, configVersion: state.project.configVersion }));
  } catch (e) {
    // 隐私模式下 sessionStorage 可能不可用，忽略
  }
}

async function refresh(announce = false) {
  if (!state.online) return toast('当前为离线浏览，请启动本目录预览服务查看打卡进度');
  if (state.refreshing) return;
  state.refreshing = true;
  try {
    const next = await api('/api/progress');
    const changed = JSON.stringify(next) !== JSON.stringify(state.progress);
    applyProgress(next);
    if (changed && state.view !== 'quiz') render();
    showArrivalBadge();
    if (announce) toast('进度已更新');
  } catch (e) {
    toast(e.message);
  } finally {
    state.refreshing = false;
  }
}

async function submit() {
  if (state.busy || !state.quiz || state.quiz.selected === null) return;
  const q = state.quiz, current = q.items[q.index];
  state.busy = true;
  render();
  try {
    const result = await api('/api/answer', {
      pointId: state.pointId,
      step: current.sourceIndex,
      questionId: current.id,
      answer: [q.selected]
    });
    q.result = { correct: result.correct };
    if (result.progress) applyProgress(result.progress);
    saveQuiz();
  } catch (e) {
    toast(e.message);
  } finally {
    state.busy = false;
    render();
    showArrivalBadge();
  }
}

async function redeem() {
  if (state.busy) return;
  state.busy = true;
  const btn = document.querySelector('[data-action="redeem-confirm"]');
  if (btn) btn.disabled = true;
  try {
    const result = await api('/api/use', { requestId: 'redeem-' + crypto.randomUUID() });
    applyProgress(result.progress);
    $('#dialog').close();
    render();
    toast(text('used'));
  } catch (e) {
    $('#dialog').close();
    await refresh();
    toast(e.message);
  } finally {
    state.busy = false;
  }
}

const actions = {
  overview: () => go('overview'),
  detail: () => go('detail'),
  badges: () => go('badges'),
  benefit: () => go('benefit'),
  rules: () => dialog(`<h2>${esc(state.project.homepage.instructionsLabel)}</h2><p>${esc(text('rules'))}</p>`),
  refresh: () => refresh(true),
  'quiz-start': startQuiz,
  'quiz-submit': submit,
  'quiz-next': () => {
    if (!state.quiz?.result) return;
    if (state.quiz.index === 0) {
      state.quiz.index = 1;
      state.quiz.selected = null;
      state.quiz.result = null;
      saveQuiz();
      render();
      window.scrollTo(0, 0);
    } else {
      state.quiz = null;
      saveQuiz();
      go('complete');
    }
  },
  'redeem-confirm': redeem,
  'arrival-badges': () => { $('#dialog').close(); go('badges'); },
  'dialog-cancel': () => $('#dialog').close()
};

document.addEventListener('click', event => {
  const node = event.target.closest('button');
  if (!node) return;
  if (node.dataset.point) {
    if (!arrived(node.dataset.point)) return toast('本站尚未点亮，请携带芯片道具触碰本站打卡机');
    state.pointId = node.dataset.point;
    return go('detail');
  }
  if (node.dataset.image) {
    return dialog(`<img class="full-image" src="${esc(node.dataset.image)}" alt="藏品大图">`);
  }
  if (node.dataset.option) {
    if (state.quiz.result || state.busy) return;
    state.quiz.selected = node.dataset.option;
    saveQuiz();
    return render();
  }
  actions[node.dataset.action]?.();
});

$('#dialog-close').onclick = () => $('#dialog').close();

async function boot() {
  render();
  if (location.protocol === 'file:') {
    $('#notice').hidden = false;
    $('#notice').textContent = '离线浏览：可查看页面框架；点位内容和打卡进度需通过本目录预览服务打开。';
    return;
  }
  try {
    state.cardUID = window.SHEEP_CARD_ID.fromSearch(location.search);
    const session = await api('/api/session');
    state.csrf = session.csrf;
    const [project, progress] = await Promise.all([
      api('/api/content'),
      api('/api/progress')
    ]);
    state.project = project;
    state.progress = progress;
    state.online = true;
    render();
  } catch (e) {
    $('#notice').hidden = false;
    $('#notice').textContent = '暂时无法获取打卡进度，可继续浏览内容。';
    toast(e.message);
  }
}

boot();
setInterval(() => {
  if (state.online && !document.hidden && !state.busy) refresh();
}, 5000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.online) refresh();
});
