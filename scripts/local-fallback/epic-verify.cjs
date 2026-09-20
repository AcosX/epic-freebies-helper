// Epic 商品页拥有状态核验：轮询按钮直到出现「已在库中」或「获取」
// 用法：node epic-verify.cjs <商品页URL或其关键词> [截图保存路径]
const PRODUCT = process.argv[2] || 'epicgames.com/p/';
const SHOT = process.argv[3] || '/tmp/epic-verify.png';
const {execSync} = require('child_process');
const fs = require('fs');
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
ws.onopen = async () => {
  try {
    const {targetInfos} = await send('Target.getTargets');
    const page = targetInfos.find(t => t.type === 'page' && (t.url||'').includes(PRODUCT));
    if (!page) { console.log(JSON.stringify({error: 'no product page: ' + PRODUCT})); ws.close(); process.exit(1); }
    const {sessionId: ps} = await send('Target.attachToTarget', {targetId: page.targetId, flatten: true});
    // 已在商品页（nav 脚本刚导航过），直接轮询按钮状态
    for (let i = 0; i < 24; i++) {
      const v = await send('Runtime.evaluate', {expression: `(() => {
        const btns = [...document.querySelectorAll('button')].map(b => (b.innerText||'').trim()).filter(Boolean);
        const own = btns.find(t => /已在库中|已拥有|In Library|In Library/i.test(t));
        const get = btns.find(t => /^获取$|^Get$/.test(t));
        return JSON.stringify({url: location.href.slice(0, 80), ready: document.readyState, own: own || null, hasGet: !!get, nbtn: btns.length, sample: btns.slice(0, 8)});
      })()`, returnByValue: true}, ps);
      const s = JSON.parse(v.result.value);
      if (s.own || s.hasGet) {
        console.log(JSON.stringify(s));
        const shot = await send('Page.captureScreenshot', {format: 'png'}, ps);
        fs.writeFileSync(SHOT, Buffer.from(shot.data, 'base64'));
        console.error('screenshot saved ' + SHOT);
        ws.close(); process.exit(0);
      }
      console.error('waiting...', JSON.stringify(s).slice(0, 150));
      await sleep(2500);
    }
    console.log(JSON.stringify({error: 'no ownership button found'}));
    ws.close(); process.exit(0);
  } catch (e) {
    console.log(JSON.stringify({error: String(e).slice(0, 300)}));
    ws.close(); process.exit(0);
  }
};
ws.onerror = () => { console.log(JSON.stringify({error: 'ws error'})); process.exit(1); };
setTimeout(() => { console.log(JSON.stringify({error: 'timeout'})); process.exit(1); }, 90000);
