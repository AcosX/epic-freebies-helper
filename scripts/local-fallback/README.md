# 本地兜底领取流程

当 GitHub Actions 领取失败且短期无法修复（共享 IP 风控、验证码题型变化、模型端点不可达等），而本周免费游戏仍在有效期内时，在本地用「有头浏览器 + GLM-4.6v 代点 hCaptcha」完成领取。2026-09-20 实战验证：Shogun Showdown 与 Mindcop 两款均入库。

## 前置条件

- 一台可跑 Chromium 的 Linux 主机（以下以 VM3 为例），Node ≥ 22（内置 WebSocket）
- **有头模式**：Epic 商店在 headless 下被 Cloudflare 拦截（`cf_clearance` 绑定指纹无效），必须 Xvfb 虚拟显示器 + 有头 Chromium：

  ```bash
  systemctl stop chromium.service   # 若有常驻 headless 实例
  Xvfb :99 -screen 0 1920x1080x24 &
  DISPLAY=:99 chromium-browser \
    --remote-debugging-address=127.0.0.1 --remote-debugging-port=18800 \
    --disable-gpu --no-sandbox --no-first-run \
    --user-data-dir=<浏览器配置目录> --window-size=1920,1080 &
  ```

- **登录态**：保存在 user-data-dir（`EPIC_LOGIN_ID`/`REFRESH_EPIC_EG1` 有效期约一年）。若失效需先人工登录一次
- **GLM key 文件**（格式 `GLM_API_KEY=...`、`GLM_BASE_URL=...`、`GLM_MODEL=glm-4.6v`），路径用 `GLM_ENV_FILE` 覆盖
- 系统 python3 带 PIL；拖拽题 CV 分析需带 cv2 的 python，用 `PY_CV` 覆盖（默认 `/tmp/efh/.venv/bin/python`）

## 运行顺序

```bash
# 1. 续接导航：在已加载的商品页点 获取 → 继续 → 等 purchase iframe
#    （不要强制重新导航，可能触发 Cloudflare 质询卡死）
node epic-nav.cjs https://store.epicgames.com/p/<slug>

# 2. 求解 hCaptcha：自动点「添加到库」，逐轮识别题型（点击/相同形状/拖拽）并作答，最多 8 轮
node hcaptcha-solve.cjs

# 3. 核验拥有状态：以商品页出现「已在库中」为准（库页 URL 会 404）
node epic-verify.cjs https://store.epicgames.com/p/<slug> /tmp/verify.png
```

## 关键教训（都踩过）

- **「找不到添加到库按钮」≠ 失败**：购买成功后按钮变「已在库中」，求解器已把该状态判为 `PASS (owned)`
- hCaptcha 切片故意模糊/裁切，正确答案里就包含模糊的物体，「宁可漏选」的偏置是反的，判定提示词要包容
- GLM API 间歇空响应（status 200 但 text len 0）、全图调用 JSON 会截断：所有调用需重试 + `answer` 正则兜底
- 点击/拖拽在 challenge iframe session 派发 `Input` 事件（绕过命中测试）；`Page.captureScreenshot` 只能在 top-level target 执行
- 挑战会话卡死（连点「添加到库」无反应）时整个流程重启：刷新页面拿全新挑战

## 收尾

领取成功后杀掉有头实例与 Xvfb，恢复常驻 headless 服务（如有）。
