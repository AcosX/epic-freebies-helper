// hCaptcha 求解器：本地兜底领取流程（2026-09-20 实战通关版，源自 v23）
// 前置：epic-nav.cjs 已把页面推进到 purchase iframe；本脚本点「添加到库」并求解 hCaptcha
// 点击题：hc-analyze.py 检测 9 宫格 → hc-tiles.py 裁切片 → GLM 逐张分类 → CDP 点击 → 提交
// 相同形状题：hc-board.py 全图标注 → GLM 一次选 N 个（max_tokens 2048 + answer 正则兜底）
// 拖拽题：hc-drag.py 定位 piece+轮廓(编号) → GLM 看标注图选匹配轮廓 → CDP 贝塞尔拖拽
//          CV 失败时降级为 GLM 直接定位坐标；拖不动最多重试 2 次
// 环境变量：EPIC_CDP（默认 http://127.0.0.1:18800）、GLM_ENV_FILE（GLM key 文件）、PY_CV（带 cv2 的 python）
const fs = require('fs');
const {execSync} = require('child_process');

const DIR = __dirname;
const CDP = process.env.EPIC_CDP || 'http://127.0.0.1:18800';
const ENV_FILE = process.env.GLM_ENV_FILE || '/root/.openclaw/workspace/secrets-epic-glm.env';
const PY_CV = process.env.PY_CV || '/tmp/efh/.venv/bin/python';

const env = fs.readFileSync(ENV_FILE, 'utf8');
const cfg = {};
env.split('\n').forEach(l => { const m = l.match(/^([A-Z_]+)=(.*)$/); if (m) cfg[m[1]] = m[2]; });

const ver = JSON.parse(execSync(`curl -s --max-time 10 ${CDP}/json/version`).toString());
const BWS = ver.webSocketDebuggerUrl;

const ws = new WebSocket(BWS);
let id = 0;
const pending = new Map();
function send(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const msgId = ++id;
    pending.set(msgId, {resolve, reject});
    ws.send(JSON.stringify({id: msgId, method, params, ...(sessionId ? {sessionId} : {})}));
  });
}
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) p.reject(new Error(JSON.stringify(m.error)));
    else p.resolve(m.result);
  }
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.error(new Date().toISOString().slice(11, 19), ...a);

async function evalIn(sessionId, expr) {
  const res = await send('Runtime.evaluate', {expression: expr, returnByValue: true}, sessionId);
  return res.result && res.result.value;
}
async function clickAt(sessionId, x, y) {
  await send('Input.dispatchMouseEvent', {type: 'mousePressed', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1}, sessionId);
  await sleep(180);
  await send('Input.dispatchMouseEvent', {type: 'mouseReleased', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1}, sessionId);
}
async function dragFromTo(sessionId, from, to) {
  const x0 = Math.round(from.x), y0 = Math.round(from.y);
  const x1 = Math.round(to.x), y1 = Math.round(to.y);
  await send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: x0, y: y0}, sessionId);
  await sleep(150);
  await send('Input.dispatchMouseEvent', {type: 'mousePressed', x: x0, y: y0, button: 'left', clickCount: 1}, sessionId);
  await sleep(100);
  const steps = 25;
  const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
  const dx = x1 - x0, dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len, ny = dx / len;
  const bow = Math.min(25, len * 0.08);
  const cx1 = mx + nx * bow, cy1 = my + ny * bow;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const bx = (1 - t) * (1 - t) * x0 + 2 * (1 - t) * t * cx1 + t * t * x1;
    const by = (1 - t) * (1 - t) * y0 + 2 * (1 - t) * t * cy1 + t * t * y1;
    await send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: Math.round(bx), y: Math.round(by)}, sessionId);
    await sleep(15);
  }
  await sleep(120);
  await send('Input.dispatchMouseEvent', {type: 'mouseReleased', x: x1, y: y1, button: 'left', clickCount: 1}, sessionId);
}
async function findChallengeSession() {
  const res = await send('Target.getTargets');
  const hc = res.targetInfos.filter(t => (t.url||'').includes('hcaptcha.html'));
  for (const t of hc) {
    const {sessionId} = await send('Target.attachToTarget', {targetId: t.targetId, flatten: true});
    const href = await evalIn(sessionId, 'location.href');
    if (href && href.includes('frame=challenge')) return sessionId;
    await send('Target.detachFromTarget', {sessionId});
  }
  return null;
}
async function readState(sessionId) {
  return JSON.parse(await evalIn(sessionId, `(() => {
    const prompt = document.querySelector('.prompt-text');
    const canvas = document.querySelector('canvas');
    const modalBg = document.querySelector('.challenge-modal .modal-bg');
    const modal = document.querySelector('.challenge-modal');
    const submit = document.querySelector('.button-submit');
    const err = document.querySelector('.error-text');
    const cr = canvas ? canvas.getBoundingClientRect() : null;
    const sr = submit ? submit.getBoundingClientRect() : null;
    const vis = el => { if (!el) return false; const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden' && parseFloat(s.opacity || '1') > 0.05; };
    return JSON.stringify({
      prompt: prompt ? prompt.innerText : null,
      hasCanvas: !!canvas,
      modalVisible: vis(modalBg) || vis(modal),
      canvasRect: cr ? {x: Math.round(cr.x), y: Math.round(cr.y), w: Math.round(cr.width), h: Math.round(cr.height)} : null,
      submitText: submit ? (submit.innerText || '').trim() : null,
      submitRect: sr ? {x: Math.round(sr.x), y: Math.round(sr.y), w: Math.round(sr.width), h: Math.round(sr.height)} : null,
      errText: err && vis(err) ? (err.innerText || '').trim() : null
    });
  })()`));
}
async function purchaseButtons(pageSession) {
  return JSON.parse(await evalIn(pageSession, `(() => {
    const ifr = [...document.querySelectorAll('iframe')].find(f => (f.src||'').includes('/purchase'));
    if (!ifr || !ifr.contentDocument) return JSON.stringify(null);
    const btns = [...ifr.contentDocument.querySelectorAll('button')].map(b => ({t: (b.innerText||'').trim(), b}));
    const list = btns.map(x => x.t).filter(Boolean);
    const pick = btns.find(x => /添加到库/.test(x.t)) || btns.find(x => /TRY AGAIN|重试/i.test(x.t));
    if (!pick) return JSON.stringify({list});
    const r = pick.b.getBoundingClientRect();
    const ir = ifr.getBoundingClientRect();
    return JSON.stringify({list, x: ir.x + r.x + r.width/2, y: ir.y + r.y + r.height/2, label: pick.t});
  })()`));
}
async function purchaseText(pageSession) {
  return (await evalIn(pageSession, `(() => {
    const ifr = [...document.querySelectorAll('iframe')].find(f => (f.src||'').includes('/purchase'));
    if (!ifr || !ifr.contentDocument) return 'no-purchase';
    return (ifr.contentDocument.body ? ifr.contentDocument.body.innerText : '').slice(0, 250);
  })()`)) || '';
}
async function findChallengeFramePageRect(pageSession) {
  return JSON.parse(await evalIn(pageSession, `(() => {
    function findInDoc(doc, ox, oy, depth) {
      if (depth > 4) return null;
      for (const f of doc.querySelectorAll('iframe')) {
        const r = f.getBoundingClientRect();
        const src = decodeURIComponent(f.src || '');
        if (src.includes('frame=challenge')) return {x: Math.round(ox + r.x), y: Math.round(oy + r.y), w: Math.round(r.width), h: Math.round(r.height)};
        try {
          if (f.contentDocument) {
            const res = findInDoc(f.contentDocument, ox + r.x, oy + r.y, depth + 1);
            if (res) return res;
          }
        } catch (e) {}
      }
      return null;
    }
    return JSON.stringify(findInDoc(document, 0, 0, 0));
  })()`));
}

// ---- GLM ----
async function glmRaw(b64, sys, user, maxTokens = 1024) {
  const body = {
    model: cfg.GLM_MODEL || 'glm-4.6v',
    messages: [
      {role: 'system', content: sys},
      {role: 'user', content: [
        {type: 'image_url', image_url: {url: `data:image/png;base64,${b64}`}},
        {type: 'text', text: user}
      ]}
    ],
    temperature: 0.1,
    max_tokens: maxTokens
  };
  const t0 = Date.now();
  const resp = await fetch(cfg.GLM_BASE_URL.replace(/\/$/, '') + '/chat/completions', {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg.GLM_API_KEY},
    body: JSON.stringify(body)
  });
  const data = await resp.json();
  const text = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
  return {ms: Date.now() - t0, text, status: resp.status};
}
async function glmTileAsk(b64, challengePrompt) {
  const sys = 'You are an expert at identifying animals and objects in images, including partial, small, or blurry crops from composite scenes. Examine the entire circular image slice carefully, including edges and corners.';
  const user = `这是视觉挑战里的一个圆形图片切片（合成场景的一部分，内容被故意裁切且可能模糊，这是挑战的正常设计）。挑战题目是：「${challengePrompt}」。请根据可见的形态、颜色、纹理、轮廓等特征判断切片中是否包含符合题目要求的对象。判定规则：即使对象只显示一部分、被裁切或有些模糊，只要其形态特征能辨认出符合题目要求，就判 true；只有当切片内容明显是其他东西（不符合题目）或纯粹是风景/背景时才判 false。不要因为图像模糊就排除——模糊的图像中很可能包含符合条件的对象。只输出一个 JSON（不要任何其他文字）：{"desc": "<切片内容详细描述，列出所有可见的动物/物体及其形态特征>", "match": <true 或 false>, "reason": "<一句话理由>"}`;
  for (let a = 1; a <= 2; a++) {
    const r = await glmRaw(b64, sys, user);
    if (r.text && r.text.length > 10) {
      try {
        const jm = r.text.match(/\{[\s\S]*\}/);
        if (jm) {
          const j = JSON.parse(jm[0]);
          return {desc: j.desc || '', match: j.match === true, ms: r.ms};
        }
      } catch (e) {}
    }
    log(`  tile retry (attempt ${a}, len ${(r.text||'').length})`);
    await sleep(1500);
  }
  return {desc: '', match: false, ms: 0, failed: true};
}
async function glmTileConfirm(b64, challengePrompt) {
  const sys = 'You are a strict verifier for visual challenges. You only confirm what is clearly and unambiguously visible.';
  const user = `严格复核。挑战题目：「${challengePrompt}」。这个圆形切片之前被初判为符合题目要求。请再次仔细观察：切片中是否确实存在清晰可辨、确定无疑的符合题目要求的内容？注意：模糊、疑似、可能是、被裁切得看不清的，都必须答 false。只有 100% 确定才答 true。只输出一个 JSON（不要任何其他文字）：{"confirm": <true 或 false>, "reason": "<一句话理由>"}`;
  for (let a = 1; a <= 2; a++) {
    const r = await glmRaw(b64, sys, user);
    if (r.text && r.text.length > 10) {
      try {
        const jm = r.text.match(/\{[\s\S]*\}/);
        if (jm) { const j = JSON.parse(jm[0]); return {confirm: j.confirm === true, reason: j.reason || ''}; }
      } catch (e) {}
    }
    await sleep(1500);
  }
  return {confirm: true, reason: 'confirm-call-failed-keep'}; // 复核调用失败不否决初判
}
async function glmBoardAsk(boardB64, prompt, countN) {
  const sys = 'You are an expert visual challenge solver. Always analyze the global context before local details. For numbered grid challenges, examine EVERY numbered cell carefully one by one before answering: first describe what each cell contains, then decide which match the requirement. Never skip a cell and never answer before checking all of them.';
  const user = `挑战题目：「${prompt}」。这张图是 3×3 拼图：挑战里的 9 个圆形切片被单独取出放在白色背景上，按行排列，每个切片右上角有红色数字编号（1-3 第一行，4-6 第二行，7-9 第三行），红色圆圈标出切片范围。请先逐格仔细观察每个编号切片里的具体内容，然后判断哪三个编号的图案是完全相同的形状（形状、构成、朝向一致）。${countN ? `answer 必须恰好包含 ${countN} 个编号。` : ''}只输出一个 JSON（不要任何其他文字）：{"cells": {"1": "<内容描述>", "2": "<内容描述>", "3": "<内容描述>", "4": "<内容描述>", "5": "<内容描述>", "6": "<内容描述>", "7": "<内容描述>", "8": "<内容描述>", "9": "<内容描述>"}, "answer": [<编号int>, ...], "reason": "<一句话理由>"}`;
  for (let a = 1; a <= 3; a++) {
    const r = await glmRaw(boardB64, sys, user, 2048);
    if (r.text && r.text.length > 15) return r.text;
    log(`  board retry (attempt ${a})`);
    await sleep(2500);
  }
  return '';
}
async function glmDragAsk(b64, prompt, nOut) {
  const sys = 'You are an expert at solving visual shape-matching and drag-and-drop challenges.';
  const user = `挑战题目：「${prompt}」。这张图是挑战画布的截图：绿色框（标有 PIECE）圈住的是左侧可拖动的图形，红色编号框（共 ${nOut} 个，编号 1-${nOut}）圈住的是右侧的候选轮廓（白色空心线条形状）。请仔细比较 PIECE 图形的形状（构成单元、比例、朝向、轮廓细节）与每个编号轮廓的白色线条形状，选出与 PIECE 形状完全匹配（可以放入）的轮廓编号。注意各轮廓可能相似，必须精确比较细节（单元数量、凹凸、旋转朝向）。只输出一个 JSON（不要任何其他文字）：{"match": <编号int>, "reason": "<一句话理由>"}`;
  for (let a = 1; a <= 3; a++) {
    const r = await glmRaw(b64, sys, user);
    if (r.text && r.text.length > 10) {
      try {
        const jm = r.text.match(/\{[\s\S]*\}/);
        if (jm) {
          const j = JSON.parse(jm[0]);
          const m = parseInt(j.match);
          if (m >= 1 && m <= nOut) return {n: m, reason: j.reason || '', ms: r.ms};
        }
      } catch (e) {}
    }
    log(`  drag retry (attempt ${a}, len ${(r.text||'').length})`);
    await sleep(2000);
  }
  return null;
}
async function glmDragLocate(b64, challengePrompt, w, h) {
  const sys = 'You are an expert at solving visual drag-and-drop challenges with precise visual grounding.';
  const user = `这是一张 hCaptcha 拖拽挑战的画布截图（画布尺寸 ${w}×${h} 像素）。挑战题目：「${challengePrompt}」。
请仔细观察画布：
1) 画布上有哪些可拖动的物体？每个物体的中心坐标（画布像素坐标，原点左上角，x 向右 0-${w}，y 向下 0-${h}）；
2) 画布上有哪些空槽/目标位置（通常是描边轮廓、虚线框或高亮区域）？每个的中心坐标；
3) 应该把哪个物体拖到哪个空槽（形状匹配）？
只输出一个 JSON（不要任何其他文字）：
{"pieces": [{"cx": <int>, "cy": <int>, "desc": "<描述>"}], "slots": [{"cx": <int>, "cy": <int>, "desc": "<描述>"}], "drag": {"fromCx": <int>, "fromCy": <int>, "toCx": <int>, "toCy": <int>, "reason": "<一句话>"}}`;
  for (let a = 1; a <= 4; a++) {
    const r = await glmRaw(b64, sys, user, 1500);
    if (r.text && r.text.length > 15) {
      try {
        const jm = r.text.match(/\{[\s\S]*\}/);
        if (jm) {
          const j = JSON.parse(jm[0]);
          const d = j.drag || j;
          if (typeof d.fromCx === 'number' && typeof d.toCx === 'number' && d.fromCx >= 0 && d.fromCx <= w && d.toCx >= 0 && d.toCx <= w && typeof d.fromCy === 'number' && typeof d.toCy === 'number') {
            return {fromCx: d.fromCx, fromCy: d.fromCy, toCx: d.toCx, toCy: d.toCy, reason: d.reason || '', pieces: j.pieces, slots: j.slots, ms: r.ms};
          }
        }
      } catch (e) {}
    }
    log(`  glm locate retry (attempt ${a}, len ${(r.text||'').length})`);
    await sleep(2500);
  }
  return null;
}
function parseCount(prompt) {
  const m = prompt.match(/([一二三四五六七八九\d])\s*个/);
  if (!m) return null;
  const map = {一:1,二:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
  return map[m[1]] || parseInt(m[1]) || null;
}

ws.onopen = async () => {
  try {
    // 动态发现 Epic 商品页 target（不再硬编码）
    const targets = await send('Target.getTargets');
    const page = targets.targetInfos.find(t => t.type === 'page' && /epicgames\.com\/p\//.test(t.url || ''));
    if (!page) { console.log(JSON.stringify({error: 'no epicgames product page open - run epic-nav.cjs first'})); ws.close(); process.exit(1); }
    const {sessionId: pageSession} = await send('Target.attachToTarget', {targetId: page.targetId, flatten: true});
    const report = {ok: true, rounds: []};
    let finalOutcome = null;

    for (let round = 1; round <= 8 && !finalOutcome; round++) {
      // 1. 确保挑战激活
      let chSession = null, st = null;
      for (let attempt = 0; attempt < 3 && !chSession; attempt++) {
        let ch = await findChallengeSession();
        if (ch) {
          let s = await readState(ch);
          if (s.prompt && s.hasCanvas && !s.modalVisible) { chSession = ch; st = s; break; }
          if (s.errText || s.modalVisible) {
            const c = JSON.parse(await evalIn(ch, `(() => { const el = document.querySelector('.challenge-modal .close'); if (!el) return '{"x":0,"y":0}'; const r = el.getBoundingClientRect(); return JSON.stringify({x: r.x + r.width/2, y: r.y + r.height/2}); })()`));
            if (c.x) { log('close error modal'); await clickAt(ch, c.x, c.y); }
            await sleep(1800);
            ch = await findChallengeSession();
            if (ch) { s = await readState(ch); if (s.prompt && s.hasCanvas && !s.modalVisible) { chSession = ch; st = s; break; } }
          }
        }
        const pb = await purchaseButtons(pageSession);
        log('purchase btns:', JSON.stringify(pb ? pb.list : null));
        if (!pb || !pb.x) {
          // 教训（2026-09-20 Mindcop）：购买成功后按钮变「已在库中」，找不到「添加到库」≠ 失败
          const pur = await purchaseText(pageSession);
          finalOutcome = /在库中|已拥有|开始游玩|下载/.test(pur) && !/添加到库/.test(pur) ? 'PASS (owned)' : 'no add-to-library button';
          break;
        }
        log('click', pb.label, 'at', Math.round(pb.x), Math.round(pb.y));
        await clickAt(pageSession, pb.x, pb.y);
        for (let i = 0; i < 20; i++) {
          await sleep(1000);
          const ch2 = await findChallengeSession();
          if (ch2) { const s2 = await readState(ch2); if (s2.prompt && s2.hasCanvas && !s2.modalVisible) { chSession = ch2; st = s2; break; } }
        }
      }
      if (!chSession) { if (!finalOutcome) finalOutcome = 'challenge not active'; break; }
      log(`[round ${round}] ACTIVE:`, st.prompt);
      await sleep(1200);

      // 2. canvas 定位
      st = await readState(chSession);
      const cv = st.canvasRect;
      if (!cv) { report.rounds.push({round, error: 'no canvas rect'}); continue; }
      const ifr = await findChallengeFramePageRect(pageSession);
      if (!ifr) { report.rounds.push({round, error: 'no iframe rect'}); continue; }
      const canvasPage = {x: ifr.x + cv.x, y: ifr.y + cv.y, w: cv.w, h: cv.h};
      log('canvas page rect:', JSON.stringify(canvasPage));

      const isDrag = /拖/.test(st.prompt);

      // 3. 截图 + 裁剪
      const shot = await send('Page.captureScreenshot', {format: 'png'}, pageSession);
      fs.writeFileSync('/tmp/hc-fullpage.png', Buffer.from(shot.data, 'base64'));
      execSync(`python3 -c "
from PIL import Image
img = Image.open('/tmp/hc-fullpage.png')
img.crop((${canvasPage.x}, ${canvasPage.y}, ${canvasPage.x + canvasPage.w}, ${canvasPage.y + canvasPage.h})).save('/tmp/hc-canvas-r${round}.png')
"`);

      if (isDrag) {
        // ---- 拖拽模式 ----
        let dragged = false, dragInfo = {};
        for (let dAttempt = 1; dAttempt <= 2 && !dragged; dAttempt++) {
          let drag;
          try {
            drag = JSON.parse(execSync(`${PY_CV} ${DIR}/hc-drag.py /tmp/hc-canvas-r${round}.png /tmp/hc-drag-r${round}.png 2>/dev/null`).toString());
          } catch (e) { drag = {error: String(e).slice(0, 100)}; }
          let from, to;
          if (drag.error || !drag.outlines || !drag.outlines.length) {
            log('CV drag analysis failed - GLM locate fallback:', JSON.stringify(drag).slice(0, 120));
            const canvasB64 = fs.readFileSync(`/tmp/hc-canvas-r${round}.png`).toString('base64');
            const loc = await glmDragLocate(canvasB64, st.prompt, cv.w, cv.h);
            if (!loc) { log('GLM locate failed too'); break; }
            log(`GLM locate (${loc.ms} ms): (${loc.fromCx},${loc.fromCy}) -> (${loc.toCx},${loc.toCy})`, (loc.reason || '').slice(0, 100));
            if (loc.pieces) log('pieces:', JSON.stringify(loc.pieces).slice(0, 200));
            if (loc.slots) log('slots:', JSON.stringify(loc.slots).slice(0, 200));
            from = {x: cv.x + loc.fromCx, y: cv.y + loc.fromCy};
            to = {x: cv.x + loc.toCx, y: cv.y + loc.toCy};
            dragInfo = {mode: 'glm-locate'};
          } else {
            log(`drag piece: (${drag.piece.cx},${drag.piece.cy}) outlines: ${drag.outlines.map(o => o.n + ':(' + o.cx + ',' + o.cy + ')').join(' ')}`);
            const debugB64 = fs.readFileSync(`/tmp/hc-drag-r${round}.png`).toString('base64');
            const pick = await glmDragAsk(debugB64, st.prompt, drag.outlines.length);
            if (!pick) { log('GLM drag pick failed'); break; }
            log(`GLM pick outline ${pick.n} (${pick.ms} ms):`, (pick.reason || '').slice(0, 120));
            const target = drag.outlines.find(o => o.n === pick.n) || drag.outlines[0];
            from = {x: cv.x + drag.piece.cx, y: cv.y + drag.piece.cy};
            to = {x: cv.x + target.cx, y: cv.y + target.cy};
            dragInfo = {pick: pick.n, outlines: drag.outlines.length};
          }
          log(`drag from (${Math.round(from.x)},${Math.round(from.y)}) to (${Math.round(to.x)},${Math.round(to.y)})`);
          await dragFromTo(chSession, from, to);
          await sleep(1200);
          // 拖拽后重截 canvas（piece 可能移动），检查 submit 是否脱离「跳过」
          const shot2 = await send('Page.captureScreenshot', {format: 'png'}, pageSession);
          fs.writeFileSync('/tmp/hc-fullpage.png', Buffer.from(shot2.data, 'base64'));
          execSync(`python3 -c "
from PIL import Image
img = Image.open('/tmp/hc-fullpage.png')
img.crop((${canvasPage.x}, ${canvasPage.y}, ${canvasPage.x + canvasPage.w}, ${canvasPage.y + canvasPage.h})).save('/tmp/hc-canvas-r${round}.png')
"`);
          const stD = await readState(chSession);
          dragInfo = {...dragInfo, submitAfter: stD.submitText};
          if (stD.submitText && !/跳过|skip/i.test(stD.submitText)) { dragged = true; }
          else log('submit still skip - piece not grabbed? retry drag');
        }
        report.rounds.push({round, prompt: st.prompt, mode: 'drag', ...dragInfo, dragged});
        if (!dragged) { await sleep(1500); continue; }
        // 提交
        const stS = await readState(chSession);
        if (stS.submitRect) {
          log('click submit at', Math.round(stS.submitRect.x + stS.submitRect.w / 2), Math.round(stS.submitRect.y + stS.submitRect.h / 2), '(' + stS.submitText + ')');
          await clickAt(chSession, stS.submitRect.x + stS.submitRect.w / 2, stS.submitRect.y + stS.submitRect.h / 2);
        }
      } else {
        // ---- 点击模式（v18）----
        const prep = JSON.parse(execSync(`python3 ${DIR}/hc-analyze.py /tmp/hc-canvas-r${round}.png /tmp/hc-num-r${round}.png 2>/dev/null`).toString());
        log('grid:', JSON.stringify(prep.grid), 'cells:', (prep.targets || []).length);
        if (prep.mode !== 'grid3x3' || !prep.targets || prep.targets.length !== 9) {
          report.rounds.push({round, error: 'grid detection failed', mode: prep.mode});
          await sleep(1500);
          continue;
        }

        const isSameShape = /相同/.test(st.prompt);
        let answer = [], tileInfo = {};
        if (isSameShape) {
          execSync(`python3 ${DIR}/hc-board.py /tmp/hc-canvas-r${round}.png /tmp/hc-board-r${round}.png ${prep.grid.x} ${prep.grid.y} ${prep.grid.w} ${prep.grid.h}`);
          const boardB64 = fs.readFileSync(`/tmp/hc-board-r${round}.png`).toString('base64');
          const countN = parseCount(st.prompt) || 3;
          const g = await glmBoardAsk(boardB64, st.prompt, countN);
          log('GLM board full:', g.slice(0, 500));
          try {
            const jm = g.match(/\{[\s\S]*\}/);
            if (jm) { const j = JSON.parse(jm[0]); tileInfo = j.cells || {}; answer = (j.answer || []).map(Number).filter(n => n >= 1 && n <= 9); }
          } catch (e) { log('parse err', String(e).slice(0, 80)); }
          // 正则兕底：JSON 解析失败时直接抠 answer 数组（v21 round 6 的教训）
          if (answer.length === 0 && g) {
            const am = g.match(/"answer"\s*:\s*\[([^\]]*)\]/);
            if (am) {
              answer = am[1].split(/[,，\s]+/).map(s => parseInt(s)).filter(n => n >= 1 && n <= 9);
              log('regex answer fallback:', JSON.stringify(answer));
            }
          }
          if (answer.length > countN) answer = answer.slice(0, countN);
        } else {
          execSync(`python3 ${DIR}/hc-tiles.py /tmp/hc-canvas-r${round}.png /tmp/hc-tile-r${round} ${prep.grid.x} ${prep.grid.y} ${prep.grid.w} ${prep.grid.h}`);
          const t0 = Date.now();
          const results = await Promise.all([1,2,3,4,5,6,7,8,9].map(async n => {
            await sleep((n - 1) * 500);
            const b64 = fs.readFileSync(`/tmp/hc-tile-r${round}-${n}.png`).toString('base64');
            return glmTileAsk(b64, st.prompt);
          }));
          log(`tiles done in ${Date.now() - t0} ms`);
          for (let n = 1; n <= 9; n++) {
            tileInfo[n] = {desc: results[n-1].desc, match: results[n-1].match, failed: !!results[n-1].failed};
            if (results[n-1].match) answer.push(n);
          }
          if ((answer.length === 0 || answer.length === 9)) {
            log('suspicious aggregate', JSON.stringify(answer), '- retry tiles once');
            const results2 = await Promise.all([1,2,3,4,5,6,7,8,9].map(async n => {
              await sleep((n - 1) * 500);
              const b64 = fs.readFileSync(`/tmp/hc-tile-r${round}-${n}.png`).toString('base64');
              return glmTileAsk(b64, st.prompt);
            }));
            answer = [];
            for (let n = 1; n <= 9; n++) {
              tileInfo[n] = {desc: results2[n-1].desc, match: results2[n-1].match};
              if (results2[n-1].match) answer.push(n);
            }
          }
        }
        log('tileInfo:', JSON.stringify(tileInfo));
        log('ANSWER numbers:', JSON.stringify(answer));
        if (answer.length === 0) { report.rounds.push({round, prompt: st.prompt, error: 'no answer', tiles: tileInfo}); await sleep(1500); continue; }

        const uniq = [...new Set(answer)];
        const plan = uniq.map(n => {
          const t = prep.targets.find(t => t.id === n);
          return {n, x: cv.x + t.x, y: cv.y + t.y};
        });
        log('plan:', JSON.stringify(plan.map(p => [p.n, Math.round(p.x), Math.round(p.y)])));
        for (const p of plan) {
          await clickAt(chSession, p.x, p.y);
          await sleep(600);
        }

        const stS = await readState(chSession);
        if (stS.submitRect) {
          log('click submit at', Math.round(stS.submitRect.x + stS.submitRect.w / 2), Math.round(stS.submitRect.y + stS.submitRect.h / 2), '(' + stS.submitText + ')');
          await clickAt(chSession, stS.submitRect.x + stS.submitRect.w / 2, stS.submitRect.y + stS.submitRect.h / 2);
        }
        report.rounds.push({round, prompt: st.prompt, tiles: tileInfo, answer: uniq});
      }

      // 7. 轮询结果
      await sleep(2500);
      let outcome = null, newPrompt = null;
      for (let i = 0; i < 15; i++) {
        const pur = await purchaseText(pageSession);
        if (/在库中|已拥有|开始游玩|下载/.test(pur) && !/添加到库/.test(pur)) { outcome = 'PASS'; break; }
        const cs2 = await findChallengeSession();
        if (!cs2) { outcome = 'challenge gone'; break; }
        const st2 = await readState(cs2);
        if (st2.errText) { outcome = 'FAIL: ' + st2.errText; break; }
        if (st2.prompt && st2.hasCanvas && st2.prompt !== st.prompt) { outcome = 'NEXT'; newPrompt = st2.prompt; break; }
        if (!st2.prompt || !st2.hasCanvas) { outcome = 'challenge gone'; break; }
        await sleep(1000);
      }
      log(`[round ${round}] outcome:`, outcome, newPrompt || '');
      const last = report.rounds[report.rounds.length - 1];
      if (last) last.outcome = outcome;
      if (outcome === 'PASS') { finalOutcome = 'PASS'; break; }
      if (outcome === 'challenge gone') {
        const pur = await purchaseText(pageSession);
        finalOutcome = /在库中|已拥有|开始游玩|下载/.test(pur) && !/添加到库/.test(pur) ? 'PASS' : 'UNCLEAR: ' + pur.slice(0, 120);
        break;
      }
      if (outcome && outcome.startsWith('FAIL')) await sleep(2000);
    }

    const purFinal = await purchaseText(pageSession);
    report.outcome = finalOutcome || 'max rounds reached';
    report.purchaseState = purFinal;
    console.log(JSON.stringify(report, null, 1));
    ws.close();
    process.exit(0);
  } catch (e) {
    console.log(JSON.stringify({error: String(e).slice(0, 400)}));
    ws.close();
    process.exit(0);
  }
};
ws.onerror = () => { console.log(JSON.stringify({error: 'ws error'})); process.exit(1); };
setTimeout(() => { console.log(JSON.stringify({error: 'timeout'})); process.exit(1); }, 900000);
