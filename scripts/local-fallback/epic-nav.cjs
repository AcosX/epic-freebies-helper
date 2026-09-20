// 续接导航：不重新导航（强制重导航可能触发 Cloudflare 质询卡死），在已加载的商品页直接点 获取 → 继续 → 等 purchase iframe
// 用法：node epic-nav.cjs <商品页URL或其关键词>（如 https://store.epicgames.com/p/mindcop-78e6c1 或 mindcop）
const PRODUCT = process.argv[2] || 'epicgames.com/p/';
const {execSync} = require('child_process');
const ver = JSON.parse(execSync('curl -s --max-time 10 http://127.0.0.1:18800/json/version').toString());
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
  await sleep(200);
  await send('Input.dispatchMouseEvent', {type: 'mouseReleased', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1}, sessionId);
}

ws.onopen = async () => {
  try {
    const targets = await send('Target.getTargets');
    const page = targets.targetInfos.find(t => t.type === 'page' && (t.url||'').includes(PRODUCT));
    if (!page) { console.log(JSON.stringify({status: 'no-page'})); ws.close(); process.exit(1); }
    const {sessionId: ps} = await send('Target.attachToTarget', {targetId: page.targetId, flatten: true});
    log('page target:', page.targetId.slice(0, 12));

    // 1. 等获取按钮（不导航，最多 45s）
    let cta = null;
    for (let i = 0; i < 22; i++) {
      const v = await evalIn(ps, `(() => {
        const btns = [...document.querySelectorAll('button')].map(b => ({t: (b.innerText||'').trim(), b}));
        const get = btns.find(x => /^获取$|^Get$/i.test(x.t));
        const own = btns.find(x => /已在库中|In Library/i.test(x.t));
        const ts = [...document.querySelectorAll('iframe')].some(f => (f.src||'').includes('challenges.cloudflare'));
        if (own) return JSON.stringify({own: true});
        if (get) { get.b.scrollIntoView({block: 'center'}); return JSON.stringify({get: true}); }
        return JSON.stringify({cf: ts, nbtn: btns.length});
      })()`);
      const s = JSON.parse(v);
      if (s.own) { console.log(JSON.stringify({status: 'already-in-library'})); ws.close(); process.exit(0); }
      if (s.get) { cta = true; break; }
      if (i % 5 === 0) log('waiting get...', JSON.stringify(s));
      await sleep(2000);
    }
    if (!cta) { console.log(JSON.stringify({status: 'no-get-button'})); ws.close(); process.exit(0); }
    await sleep(1000);
    const c = JSON.parse(await evalIn(ps, `(() => {
      const btns = [...document.querySelectorAll('button')].map(b => ({t: (b.innerText||'').trim(), b}));
      const get = btns.find(x => /^获取$|^Get$/i.test(x.t));
      if (!get) return '{"x":0,"y":0}';
      const r = get.b.getBoundingClientRect();
      return JSON.stringify({x: r.x + r.width/2, y: r.y + r.height/2});
    })()`));
    if (!c.x) { console.log(JSON.stringify({status: 'get-button-vanished'})); ws.close(); process.exit(0); }
    log('CTA: 获取 at', Math.round(c.x), Math.round(c.y));
    await clickAt(ps, c.x, c.y);

    // 2. 等「继续」弹窗
    let cont = null;
    for (let i = 0; i < 15; i++) {
      await sleep(2000);
      const v = await evalIn(ps, `(() => {
        const btns = [...document.querySelectorAll('button')].map(b => ({t: (b.innerText||'').trim(), b}));
        const con = btns.find(x => /^继续$|^Continue$/i.test(x.t));
        if (con) { const r = con.b.getBoundingClientRect(); return JSON.stringify({x: r.x + r.width/2, y: r.y + r.height/2}); }
        return JSON.stringify({});
      })()`);
      const s = JSON.parse(v);
      if (s.x) { cont = s; break; }
    }
    if (!cont) { console.log(JSON.stringify({status: 'no-continue-dialog'})); ws.close(); process.exit(0); }
    log('click 继续 at', Math.round(cont.x), Math.round(cont.y));
    await clickAt(ps, cont.x, cont.y);

    // 3. 等 purchase iframe
    for (let i = 0; i < 25; i++) {
      await sleep(2000);
      const v = await evalIn(ps, `(() => {
        const ifr = [...document.querySelectorAll('iframe')].find(f => (f.src||'').includes('/purchase'));
        if (!ifr) return JSON.stringify({ok: false});
        try {
          const txt = ifr.contentDocument && ifr.contentDocument.body ? ifr.contentDocument.body.innerText.slice(0, 150) : '';
          return JSON.stringify({ok: true, txt});
        } catch (e) { return JSON.stringify({ok: true, txt: '(cross-origin)'}); }
      })()`);
      const s = JSON.parse(v);
      if (s.ok) {
        console.log(JSON.stringify({status: 'purchase-iframe-ready', text: s.txt}));
        console.error('PAGE_TARGET=' + page.targetId);
        ws.close(); process.exit(0);
      }
      if (i % 5 === 4) log('waiting for purchase iframe...', i + 1);
    }
    console.log(JSON.stringify({status: 'no-purchase-iframe'}));
    ws.close(); process.exit(0);
  } catch (e) {
    console.log(JSON.stringify({error: String(e).slice(0, 300)}));
    ws.close(); process.exit(0);
  }
};
ws.onerror = () => { console.log(JSON.stringify({error: 'ws error'})); process.exit(1); };
setTimeout(() => { console.log(JSON.stringify({error: 'timeout'})); process.exit(1); }, 180000);
