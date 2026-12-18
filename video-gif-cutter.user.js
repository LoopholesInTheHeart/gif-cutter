// ==UserScript==
// @name         网页视频转 GIF
// @namespace    http://tampermonkey.net/
// @version      1.6.1
// @description  自动识别网页中的 <video>（含 YouTube、X 等流式/MSE 视频）：在每个播放器下方嵌入“GIF 记点”工具条，直接显示 0.5×–10× 倍速按钮并记录开始/结束点，按时间码、毫秒或帧微调、单帧预览并生成下载 GIF；帧间压缩让 GIF 更小、截帧更快；X 等站点的 GIF 动画可一键整段转 GIF 下载；不拦截原生右键菜单。
// @author       You
// @match        http://*/*
// @match        https://*/*
// @icon         data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    if (document.getElementById('bili-gif-studio')) return;

    // 通用模式匹配所有 http/https 页面和其中的 iframe（视频可能嵌在 iframe 里）。
    // 已知站点保留各自的规则：B站/AcFun 只在顶层运行；Age动漫只在顶层和 m3u8.wuzhoupai.com 云播放器 iframe 运行；
    // 其他 wuzhoupai.com 子域（如 VIP 西瓜的 yyds）不运行；嵌在这些站点里的其他 iframe 也不运行，避免广告视频冒出按钮。
    const IS_TOP_FRAME = window.top === window;
    const HOST_NAME = location.hostname;
    const TEST_SITE = typeof globalThis.__BILI_GIF_TEST_SITE__ === 'string' ? globalThis.__BILI_GIF_TEST_SITE__ : '';
    const IS_BILIBILI = TEST_SITE === 'bilibili' || /(^|\.)bilibili\.com$/i.test(HOST_NAME);
    const IS_ACFUN = TEST_SITE === 'acfun' || /(^|\.)acfun\.cn$/i.test(HOST_NAME);
    const IS_WUZHOUPAI = /(^|\.)wuzhoupai\.com$/i.test(HOST_NAME);
    const IS_AGEDM_PLAYER = HOST_NAME === 'm3u8.wuzhoupai.com';
    const IS_AGEDM_TOP = IS_TOP_FRAME && /^(www\.)?agedm\.io$/i.test(HOST_NAME);
    const IS_X = TEST_SITE === 'x' || /(^|\.)(x|twitter)\.com$/i.test(HOST_NAME);
    const IS_GENERIC = !IS_BILIBILI && !IS_ACFUN && !IS_WUZHOUPAI && !IS_AGEDM_TOP;
    if ((IS_BILIBILI || IS_ACFUN) && !IS_TOP_FRAME) return;
    if (IS_WUZHOUPAI && !IS_AGEDM_PLAYER) return;
    if (!IS_TOP_FRAME && IS_GENERIC) {
        try {
            const ancestors = Array.from(location.ancestorOrigins || []);
            if (ancestors.some((origin) => /^https?:\/\/([^/]+\.)?(bilibili\.com|acfun\.cn|agedm\.io)(:\d+)?$/i.test(origin))) return;
        } catch (err) { /* 浏览器不提供 ancestorOrigins 时按通用 iframe 处理 */ }
    }

    function bootstrap() {

    const HOST_TAG = 'bili-gif-studio';
    const MAX_GIF_FRAMES = 240;
    const MAX_GIF_PIXELS = 60_000_000;
    const QUICK_GIF_MAX_MS = 60_000;
    // 帧间压缩允许丢失的 RGB 欧氏距离上限：像素颜色与上一帧显示的颜色相差不超过它时保留旧色（不重画）。
    // 24 很温和，实测对软画面/慢镜头能省掉大部分体积；设为 0 则只合并完全相同的像素。
    const FRAME_DELTA_TOLERANCE = 24;
    const PREVIEW_CARD_SELECTOR = '.bili-video-card, .video-card, .bili-live-card, .feed-card, .bili-dyn-item, .bili-comments, [class*="video-card"], [class*="live-card"], [class*="feed-card"]';
    const STYLE = `
:host {
  --pink: #fb7299;
  --pink-soft: #ff9dbb;
  --cyan: #67d7e8;
  --text: #f2f4f9;
  --muted: #97a2b8;
  --faint: #7e8aa2;
  --line: rgba(255, 255, 255, .09);
  --mono: "Cascadia Code", "SFMono-Regular", "JetBrains Mono", Consolas, monospace;
  --sans: "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", "Microsoft YaHei", system-ui, -apple-system, "Segoe UI", sans-serif;
  font-family: var(--sans);
  color: var(--text);
  line-height: 1.5;
  text-align: left;
  font-size: 14px;
  -webkit-font-smoothing: antialiased;
}
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
button, input, select { font: inherit; color: inherit; }
button { cursor: pointer; }
p, h2, h3 { margin: 0; }
svg { display: block; }

.launcher {
  position: fixed;
  right: 24px;
  bottom: 92px;
  z-index: 2;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 9px;
  height: 46px;
  padding: 0 17px 0 13px;
  border: 1px solid rgba(255, 255, 255, .28);
  border-radius: 15px;
  background: linear-gradient(135deg, #ff96b6 0%, #fb7299 52%, #f25b8b 100%);
  color: #2a0915;
  font-family: var(--sans);
  font-size: 13.5px;
  font-weight: 800;
  letter-spacing: .01em;
  box-shadow: 0 12px 30px rgba(251, 114, 153, .34), 0 3px 10px rgba(10, 12, 20, .28), inset 0 1px 0 rgba(255, 255, 255, .42);
  transition: transform .18s ease, box-shadow .18s ease, filter .18s ease;
}
.launcher:hover { transform: translateY(-2px); filter: saturate(1.06); box-shadow: 0 16px 34px rgba(251, 114, 153, .42), 0 4px 12px rgba(10, 12, 20, .3), inset 0 1px 0 rgba(255, 255, 255, .42); }
.launcher:active { transform: translateY(0); }
.launcher:focus-visible { outline: 2px solid #fff; outline-offset: 3px; }
.launcher-icon { display: inline-flex; align-items: center; justify-content: center; width: 27px; height: 27px; border-radius: 9px; background: rgba(42, 9, 21, .14); }
.launcher-icon svg { width: 17px; height: 17px; }

.toolbar { display: block; width: 100%; margin: 8px 0 10px; pointer-events: auto; font-family: var(--sans); color: var(--text); }
.toolbar.is-embed { margin: 0; padding: 6px 8px; box-sizing: border-box; }
.toolbar-inner { pointer-events: auto; display: flex; align-items: center; flex-wrap: wrap; gap: 7px 6px; padding: 7px 9px; border: 1px solid rgba(255, 255, 255, .1); border-radius: 12px; background: rgba(15, 18, 28, .96); box-shadow: 0 4px 14px rgba(0, 0, 0, .18), inset 0 1px 0 rgba(255, 255, 255, .05); -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px); }
.tb-brand { flex: none; display: inline-flex; align-items: center; gap: 6px; padding: 0 3px 0 2px; color: #ff9dbb; font: 700 11px/1 var(--mono); letter-spacing: .06em; white-space: nowrap; }
.tb-brand svg { width: 15px; height: 15px; }
.tb-point { flex: none; display: inline-flex; align-items: center; gap: 5px; height: 30px; padding: 0 8px; border: 1px solid rgba(255, 255, 255, .07); border-radius: 8px; background: rgba(255, 255, 255, .032); font-size: 11px; }
.tb-dot { flex: none; width: 6px; height: 6px; border-radius: 50%; background: #fb7299; box-shadow: 0 0 0 3px rgba(251, 114, 153, .14); }
.tb-point[data-kind="end"] .tb-dot { background: #67d7e8; box-shadow: 0 0 0 3px rgba(103, 215, 232, .13); }
.tb-label { color: #9aa6bd; font-weight: 500; white-space: nowrap; }
.tb-value { color: #f2f4f9; font: 600 11.5px/1 var(--mono); white-space: nowrap; font-variant-numeric: tabular-nums; }
.tb-point[data-empty="true"] .tb-value { color: #7b879f; font: 500 11px/1 var(--sans); }
.tb-point.is-bad .tb-value { color: #ffb1ad; }
.tb-btn { flex: none; display: inline-flex; align-items: center; justify-content: center; gap: 5px; height: 30px; padding: 0 10px; border-radius: 8px; font-family: var(--sans); font-size: 11.5px; font-weight: 700; line-height: 1; white-space: nowrap; transition: background .16s ease, border-color .16s ease, color .16s ease, transform .16s ease, filter .16s ease; }
.tb-btn svg { width: 12px; height: 12px; }
.tb-btn:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.tb-btn:active { transform: translateY(1px); }
.tb-record { border: 1px solid rgba(251, 114, 153, .25); background: rgba(251, 114, 153, .11); color: #ffa8c3; }
.tb-record:hover { background: rgba(251, 114, 153, .19); border-color: rgba(251, 114, 153, .4); color: #ffd0dd; }
.tb-record.has-mark { background: rgba(251, 114, 153, .16); border-color: rgba(251, 114, 153, .34); }
.tb-sep { flex: none; width: 1px; height: 18px; background: rgba(255, 255, 255, .09); }
.tb-open { margin-left: auto; padding: 0 12px; border: 1px solid rgba(255, 255, 255, .24); background: linear-gradient(135deg, #ff9bb9, #fb7299 60%, #f45a88); color: #2b0814; font-weight: 800; box-shadow: 0 4px 12px rgba(251, 114, 153, .2), inset 0 1px 0 rgba(255, 255, 255, .32); }
.tb-open:hover { filter: brightness(1.04); transform: translateY(-1px); }
.tb-open:active { transform: translateY(0); }
.tb-speed { flex: none; display: inline-flex; align-items: center; gap: 2px; height: 30px; padding: 2px 3px; border: 1px solid rgba(255, 255, 255, .07); border-radius: 9px; background: rgba(255, 255, 255, .028); }
.tb-speed-label { flex: none; padding: 0 4px 0 5px; color: #8c98ae; font: 600 10.5px/1 var(--sans); white-space: nowrap; }
.speed-btn { flex: none; display: inline-flex; align-items: center; justify-content: center; min-width: 27px; height: 24px; padding: 0 5px; border: 0; border-radius: 6px; background: transparent; color: #b9c3d7; font: 600 10.5px/1 var(--mono); white-space: nowrap; font-variant-numeric: tabular-nums; transition: background .14s ease, color .14s ease; }
.speed-btn:hover { color: #fff; background: rgba(255, 255, 255, .09); }
.speed-btn:focus-visible { outline: 2px solid #fff; outline-offset: 1px; }
.speed-btn.is-active { color: #2b0814; background: linear-gradient(135deg, #ffb3cb, #fb7299); box-shadow: 0 2px 8px rgba(251, 114, 153, .24); font-weight: 800; }
.tb-gif-download { border: 1px solid rgba(103, 215, 232, .3); background: rgba(103, 215, 232, .1); color: #9cecf6; }
.tb-gif-download:hover { background: rgba(103, 215, 232, .18); border-color: rgba(103, 215, 232, .46); color: #d7fbff; }
.tb-gif-download:disabled { opacity: .65; cursor: wait; }

/* 通用站点：记录点反馈用的短暂提示（不拦截右键菜单，不修改播放器 DOM 的事件） */
.gif-toast { position: fixed; left: 50%; bottom: 28px; z-index: 5; transform: translateX(-50%); max-width: min(90vw, 460px); padding: 10px 16px; border: 1px solid rgba(255, 255, 255, .14); border-radius: 999px; background: rgba(15, 18, 28, .96); color: #f5f7fb; box-shadow: 0 12px 36px rgba(0, 0, 0, .4), inset 0 1px 0 rgba(255, 255, 255, .06); font-family: var(--sans); font-size: 12.5px; font-weight: 600; line-height: 1.4; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none; }
.gif-toast[hidden] { display: none !important; }

.overlay {
  position: fixed;
  inset: 0;
  z-index: 1;
  pointer-events: auto;
  display: grid;
  place-items: center;
  padding: 18px;
  background: rgba(5, 7, 12, .74);
  -webkit-backdrop-filter: blur(10px) saturate(120%);
  backdrop-filter: blur(10px) saturate(120%);
  font-family: var(--sans);
  animation: fade-in .18s ease-out both;
}
.panel {
  position: relative;
  width: min(780px, 100%);
  max-height: calc(100vh - 32px);
  max-height: calc(100dvh - 32px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 20px 30px 19px;
  border: 1px solid rgba(255, 255, 255, .1);
  border-radius: 24px;
  background:
    radial-gradient(720px 260px at 96% -6%, rgba(251, 114, 153, .22), transparent 65%),
    radial-gradient(620px 300px at -8% 108%, rgba(103, 215, 232, .1), transparent 70%),
    linear-gradient(180deg, #151925 0%, #0f121b 100%);
  color: var(--text);
  box-shadow: 0 36px 90px rgba(0, 0, 0, .66), 0 0 0 1px rgba(0, 0, 0, .4), inset 0 1px 0 rgba(255, 255, 255, .06);
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, .18) transparent;
  animation: panel-in .24s cubic-bezier(.2, .8, .2, 1) both;
}
.panel::-webkit-scrollbar { width: 8px; }
.panel::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, .16); border-radius: 99px; border: 2px solid transparent; background-clip: padding-box; }
.panel:focus { outline: none; }

.panel-head { position: relative; padding-right: 40px; margin-bottom: 10px; }
.eyebrow { display: flex; align-items: center; gap: 8px; color: #ff9dbb; font: 600 10.5px/1.2 var(--mono); letter-spacing: .15em; }
.eyebrow-dot { width: 5px; height: 5px; border-radius: 50%; background: var(--pink); box-shadow: 0 0 0 4px rgba(251, 114, 153, .14); }
.panel-title { margin-top: 7px; font-size: clamp(26px, 3vw, 32px); line-height: 1.18; font-weight: 800; letter-spacing: -.035em; color: #f7f8fc; }
.panel-title em { font-family: Georgia, "Times New Roman", serif; font-style: italic; font-weight: 700; color: var(--pink); letter-spacing: -.02em; }
.lede { margin-top: 5px; color: var(--muted); font-size: 12.5px; line-height: 1.6; }
.icon-btn {
  position: absolute;
  top: -2px;
  right: 0;
  width: 34px;
  height: 34px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, .09);
  border-radius: 11px;
  background: rgba(255, 255, 255, .045);
  color: #b4bfd4;
  transition: background .16s ease, color .16s ease, border-color .16s ease;
}
.icon-btn:hover { background: rgba(255, 255, 255, .1); color: #fff; border-color: rgba(255, 255, 255, .16); }
.icon-btn svg { width: 15px; height: 15px; }
.icon-btn:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }

.video-line { display: flex; align-items: center; flex-wrap: wrap; gap: 7px 10px; min-height: 34px; padding: 6px 11px; margin-bottom: 10px; border: 1px solid rgba(255, 255, 255, .055); border-radius: 11px; background: rgba(255, 255, 255, .032); }
.video-badge { flex: none; padding: 3px 7px; border: 1px solid rgba(251, 114, 153, .18); border-radius: 6px; background: rgba(251, 114, 153, .1); color: #ff9dbb; font-size: 10.5px; font-weight: 700; line-height: 1.3; white-space: nowrap; }
.video-title { flex: 1 1 160px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #e9ecf3; font-size: 12.5px; font-weight: 600; }
.video-meta { flex: none; margin-left: auto; color: #909cb3; font: 11.5px/1.4 var(--mono); white-space: nowrap; font-variant-numeric: tabular-nums; }

.card { padding: 12px 17px 11px; margin-bottom: 10px; border: 1px solid rgba(255, 255, 255, .075); border-radius: 16px; background: rgba(255, 255, 255, .032); }
.section-head { display: flex; align-items: center; justify-content: space-between; gap: 8px 14px; flex-wrap: wrap; margin-bottom: 9px; }
.section-title { display: inline-flex; align-items: center; gap: 8px; color: #eef1f7; font-size: 13.5px; font-weight: 700; line-height: 1.3; letter-spacing: .01em; white-space: nowrap; }
.num { display: inline-flex; align-items: center; padding: 3px 5px; border: 1px solid rgba(251, 114, 153, .18); border-radius: 5px; background: rgba(251, 114, 153, .11); color: #ff9dbb; font: 600 10px/1 var(--mono); letter-spacing: .04em; }
.local-note { display: inline-flex; align-items: center; gap: 5px; color: var(--faint); font-size: 11px; line-height: 1.4; white-space: nowrap; }
.local-note svg { width: 12px; height: 12px; opacity: .8; }

.segmented { display: inline-flex; align-items: center; gap: 2px; padding: 3px; border: 1px solid var(--line); border-radius: 10px; background: #0a0d15; }
.seg-btn { display: inline-flex; align-items: baseline; gap: 3px; padding: 5px 11px; border: 0; border-radius: 7px; background: transparent; color: #929eb4; font-size: 12px; font-weight: 600; line-height: 1.35; transition: background .16s ease, color .16s ease; }
.seg-btn span { font: 500 9.5px/1 var(--mono); opacity: .62; }
.seg-btn:hover { color: #e9ecf3; }
.seg-btn.is-active { background: #f3f5fa; color: #11141d; box-shadow: 0 2px 7px rgba(0, 0, 0, .25); }
.seg-btn:focus-visible { outline: 2px solid #fff; outline-offset: 1px; }
.seg-btn:disabled { cursor: default; opacity: .55; }

.range-grid { display: grid; grid-template-columns: minmax(0, 1fr) 34px minmax(0, 1fr); gap: 8px; align-items: start; }
.field { min-width: 0; }
.field-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 24px; margin-bottom: 6px; }
.field-label { display: inline-flex; align-items: center; gap: 6px; color: #aab4c8; font-size: 12px; font-weight: 600; line-height: 1.35; }
.field-tag { padding: 2px 5px; border-radius: 4px; background: rgba(255, 255, 255, .06); color: #8995ac; font-size: 10px; font-weight: 500; line-height: 1.25; letter-spacing: .03em; }
.peek-btn { flex: none; display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 7px; border: 1px solid rgba(103, 215, 232, .2); border-radius: 6px; background: rgba(103, 215, 232, .075); color: #9fe2ed; font-size: 10.5px; font-weight: 600; line-height: 1; white-space: nowrap; transition: background .16s ease, border-color .16s ease, color .16s ease; }
.peek-btn svg { width: 12px; height: 12px; }
.peek-btn:hover { background: rgba(103, 215, 232, .14); border-color: rgba(103, 215, 232, .34); color: #d3f7fc; }
.peek-btn:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.peek-btn:disabled { cursor: default; opacity: .45; }
.input-shell { position: relative; display: flex; align-items: center; height: 50px; border: 1px solid rgba(255, 255, 255, .1); border-radius: 12px; background: #0a0d15; transition: border-color .16s ease, box-shadow .16s ease; }
.input-shell:focus-within { border-color: rgba(251, 114, 153, .8); box-shadow: 0 0 0 3px rgba(251, 114, 153, .16); }
.input-shell:has(.num-input[aria-invalid="true"]) { border-color: rgba(255, 123, 123, .68); box-shadow: 0 0 0 3px rgba(255, 123, 123, .1); }
.input-shell:has(.num-input:disabled) { opacity: .6; }
.num-input { width: 100%; height: 100%; min-width: 0; padding: 0 48px 0 13px; border: 0; border-radius: inherit; outline: none; background: transparent; color: #f5f7fb; font: 600 20px/1 var(--mono); letter-spacing: -.03em; font-variant-numeric: tabular-nums; }
.num-input:focus-visible { outline: none; }
.num-input::placeholder { color: #5f6b82; font-size: 14px; font-weight: 500; letter-spacing: 0; }
.unit { position: absolute; right: 13px; top: 50%; transform: translateY(-50%); color: #8c98ae; font-size: 11.5px; font-weight: 500; pointer-events: none; }
.field-foot { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 4px 8px; min-height: 25px; margin-top: 5px; }
.time-hint { color: #8e9ab0; font: 11.5px/1.4 var(--mono); font-variant-numeric: tabular-nums; white-space: nowrap; }
.quick-picks { display: inline-flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 4px; margin-left: auto; }
.pick-btn { flex: none; height: 24px; padding: 0 6px; border: 1px solid rgba(255, 255, 255, .09); border-radius: 6px; background: rgba(255, 255, 255, .035); color: #aeb9cd; font-size: 10.5px; font-weight: 600; line-height: 22px; white-space: nowrap; transition: background .16s ease, border-color .16s ease, color .16s ease; }
.pick-btn:hover { background: rgba(255, 255, 255, .075); border-color: rgba(255, 255, 255, .16); color: #f0f3f9; }
.pick-btn[data-pick="recordStart"], .pick-btn[data-pick="recordEnd"] { border-color: rgba(251, 114, 153, .2); background: rgba(251, 114, 153, .09); color: #ffa2c0; }
.pick-btn[data-pick="recordStart"]:hover, .pick-btn[data-pick="recordEnd"]:hover { background: rgba(251, 114, 153, .17); border-color: rgba(251, 114, 153, .34); color: #ffd0dd; }
.pick-btn:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.pick-btn:disabled { cursor: not-allowed; opacity: .38; border-color: rgba(255, 255, 255, .07); background: rgba(255, 255, 255, .02); color: #7a879f; }
.range-bridge { display: flex; align-items: center; gap: 3px; height: 50px; margin-top: 30px; color: #5d6981; }
.range-bridge span { flex: 1; height: 1px; background: rgba(255, 255, 255, .1); }
.range-bridge svg { flex: none; width: 13px; height: 13px; }
.offset-row { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 7px; margin-top: 9px; padding: 7px 9px; border: 1px dashed rgba(255, 255, 255, .085); border-radius: 10px; background: rgba(7, 9, 15, .34); }
.offset-label { color: #9da8bd; font-size: 11.5px; font-weight: 500; line-height: 1.4; white-space: nowrap; }
.offset-input-shell { position: relative; display: inline-flex; align-items: center; flex: none; }
.offset-input { width: 84px; height: 28px; padding: 0 25px 0 8px; border: 1px solid var(--line); border-radius: 8px; outline: none; background: rgba(7, 9, 15, .65); color: #eef1f8; font: 600 12px/1 var(--mono); font-variant-numeric: tabular-nums; transition: border-color .16s ease, box-shadow .16s ease; }
.offset-input:focus-visible { border-color: rgba(251, 114, 153, .8); box-shadow: 0 0 0 3px rgba(251, 114, 153, .16); }
.offset-input[aria-invalid="true"] { border-color: rgba(255, 123, 123, .68); box-shadow: 0 0 0 3px rgba(255, 123, 123, .1); }
.offset-input:disabled { opacity: .55; }
.offset-unit { position: absolute; right: 8px; color: #8490a7; font-size: 10.5px; pointer-events: none; }
.offset-apply { flex: none; height: 28px; padding: 0 10px; border: 1px solid rgba(103, 215, 232, .22); border-radius: 8px; background: rgba(103, 215, 232, .085); color: #9fe2ed; font-size: 11.5px; font-weight: 600; line-height: 1; white-space: nowrap; transition: background .16s ease, border-color .16s ease; }
.offset-apply:hover { background: rgba(103, 215, 232, .15); border-color: rgba(103, 215, 232, .36); }
.offset-apply:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.offset-apply:disabled { cursor: default; opacity: .45; }
.offset-preview { margin-left: auto; color: #94a0b8; font: 11.5px/1.4 var(--mono); font-variant-numeric: tabular-nums; white-space: nowrap; }
.offset-preview.is-warn { color: #ffb1ad; }
.range-foot { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 3px 12px; margin-top: 8px; padding-top: 8px; border-top: 1px dashed rgba(255, 255, 255, .085); font-size: 11.5px; line-height: 1.5; }
.range-summary { color: #dfe5f0; font-weight: 600; font-variant-numeric: tabular-nums; }
.range-summary.is-warn { color: #ffb1ad; }
.range-mode-hint { color: #8592a9; }

.settings-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.3fr); gap: 9px; align-items: stretch; }
.settings-grid.is-four { grid-template-columns: repeat(3, minmax(0, 1fr)) minmax(0, 1.34fr); }
.select-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.select-label { display: flex; align-items: baseline; justify-content: space-between; gap: 4px; color: #9da8bd; font-size: 11.5px; font-weight: 500; line-height: 1.3; white-space: nowrap; }
.select-label > span { color: #6f7c94; font-size: 10px; }
.select-shell { position: relative; display: block; }
.select-shell::after { content: ""; position: absolute; right: 12px; top: 50%; width: 6px; height: 6px; border-right: 1.5px solid #9aa6bd; border-bottom: 1.5px solid #9aa6bd; transform: translateY(-70%) rotate(45deg); pointer-events: none; }
.select-shell select { display: block; width: 100%; height: 42px; padding: 0 28px 0 11px; border: 1px solid var(--line); border-radius: 10px; outline: none; background: rgba(7, 9, 15, .6); color: #eef1f8; font-size: 13px; font-weight: 600; line-height: 42px; cursor: pointer; appearance: none; -webkit-appearance: none; transition: border-color .16s ease, box-shadow .16s ease; }
.select-shell select:hover { border-color: rgba(255, 255, 255, .16); }
.select-shell select:focus-visible { border-color: rgba(251, 114, 153, .8); box-shadow: 0 0 0 3px rgba(251, 114, 153, .16); }
.select-shell select:disabled { cursor: default; opacity: .6; }
.select-shell option { background: #151a26; color: #eef1f8; }
.switch-field { position: relative; align-self: end; display: flex; align-items: center; gap: 9px; min-height: 64px; padding: 7px 10px; border: 1px solid var(--line); border-radius: 10px; background: rgba(7, 9, 15, .6); cursor: pointer; transition: border-color .16s ease; }
.switch-field:hover { border-color: rgba(255, 255, 255, .16); }
.switch-field input { position: absolute; width: 1px; height: 1px; margin: 0; opacity: 0; }
.switch-ui { position: relative; flex: none; width: 34px; height: 19px; border-radius: 99px; background: #293044; transition: background .18s ease; }
.switch-ui::after { content: ""; position: absolute; left: 3px; top: 3px; width: 13px; height: 13px; border-radius: 50%; background: #9ba5bb; transition: transform .18s ease, background .18s ease; }
.switch-field input:checked + .switch-ui { background: var(--pink); }
.switch-field input:checked + .switch-ui::after { transform: translateX(15px); background: #fff; }
.switch-field input:focus-visible + .switch-ui { outline: 2px solid #fff; outline-offset: 2px; }
.switch-field input:disabled + .switch-ui, .switch-field input:disabled ~ .switch-copy { opacity: .55; }
.switch-field:has(input:disabled) { cursor: default; }
.switch-copy { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.switch-copy strong { color: #e9edf5; font-size: 12px; font-weight: 600; line-height: 1.4; white-space: nowrap; }
.switch-copy small { color: #7f8ca4; font-size: 10px; line-height: 1.4; white-space: nowrap; }

.action-row { display: flex; align-items: center; gap: 9px; margin-top: 11px; }
.btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; height: 46px; border: 0; border-radius: 13px; text-decoration: none; white-space: nowrap; font-family: var(--sans); font-weight: 800; line-height: 1; transition: transform .16s ease, filter .16s ease, box-shadow .16s ease, background .16s ease; }
.btn svg { flex: none; width: 16px; height: 16px; }
.btn-primary { flex: 1; padding: 0 20px; background: linear-gradient(135deg, #ff9bb9 0%, #fb7299 48%, #f45a88 100%); color: #2b0814; font-size: 14px; letter-spacing: .01em; box-shadow: 0 10px 24px rgba(251, 114, 153, .25), inset 0 1px 0 rgba(255, 255, 255, .38); }
.btn-primary:hover { transform: translateY(-1px); filter: brightness(1.035); box-shadow: 0 14px 28px rgba(251, 114, 153, .31), inset 0 1px 0 rgba(255, 255, 255, .38); }
.btn-primary:active { transform: translateY(0); }
.btn-primary:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.btn-primary:disabled { cursor: default; filter: none; transform: none; opacity: .82; box-shadow: none; }
.btn-primary .btn-spinner { display: none; width: 15px; height: 15px; border: 2px solid rgba(43, 8, 20, .25); border-top-color: #2b0814; border-radius: 50%; animation: spin .7s linear infinite; }
.btn-primary.is-busy .btn-icon { display: none; }
.btn-primary.is-busy .btn-spinner { display: inline-block; }
.btn-cancel { flex: none; height: 46px; padding: 0 17px; border: 1px solid rgba(255, 255, 255, .13); background: rgba(255, 255, 255, .04); color: #e6eaf3; font-size: 12.5px; font-weight: 600; }
.btn-cancel:hover { background: rgba(255, 255, 255, .085); }
.btn-cancel:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.btn-cancel:disabled { cursor: default; opacity: .55; }

.status { margin-top: 8px; padding: 8px 11px; border: 1px solid transparent; border-radius: 10px; background: rgba(255, 255, 255, .04); color: #b8c3d8; font-size: 12px; line-height: 1.55; overflow-wrap: anywhere; }
.status[data-kind="error"] { border-color: rgba(255, 110, 110, .22); background: rgba(255, 107, 107, .085); color: #ffc3c3; }
.status[data-kind="ok"] { border-color: rgba(104, 224, 185, .18); background: rgba(104, 224, 185, .075); color: #b9f1e0; }
.status[data-kind="info"] { border-color: rgba(255, 255, 255, .07); background: rgba(255, 255, 255, .035); color: #b1bdd2; }

.progress { margin-top: 10px; }
.progress-head { display: flex; justify-content: space-between; gap: 12px; margin-bottom: 6px; color: #bac5d9; font-size: 11.5px; line-height: 1.45; }
.progress-head span:last-child { flex: none; color: #ffa0be; font-family: var(--mono); font-variant-numeric: tabular-nums; }
.progress-track { height: 5px; overflow: hidden; border-radius: 99px; background: rgba(255, 255, 255, .075); }
.progress-track span { display: block; width: 0; height: 100%; border-radius: inherit; background: linear-gradient(90deg, #fb7299 0%, #ffb36b 52%, #67d7e8 100%); transition: width .18s ease; }

.preview-section { margin-top: 12px; padding-top: 12px; border-top: 1px solid rgba(255, 255, 255, .075); }
.preview-head { margin-bottom: 9px; }
.result-meta { color: #929eb5; font: 11px/1.45 var(--mono); text-align: right; font-variant-numeric: tabular-nums; }
.stage {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 154px;
  padding: 13px;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 16px;
  background-color: #090c13;
  background-image:
    linear-gradient(45deg, rgba(255, 255, 255, .026) 25%, transparent 25%, transparent 75%, rgba(255, 255, 255, .026) 75%),
    linear-gradient(45deg, rgba(255, 255, 255, .026) 25%, transparent 25%, transparent 75%, rgba(255, 255, 255, .026) 75%);
  background-size: 20px 20px;
  background-position: 0 0, 10px 10px;
}
.stage.has-image { min-height: 0; }
.empty-state { text-align: center; color: #8592a9; }
.empty-icon { display: inline-flex; align-items: center; justify-content: center; width: 42px; height: 42px; margin-bottom: 9px; border: 1px solid rgba(255, 255, 255, .075); border-radius: 12px; background: rgba(255, 255, 255, .04); color: #929db3; }
.empty-icon svg { width: 20px; height: 20px; }
.empty-state p { color: #b7c1d5; font-size: 12.5px; font-weight: 600; line-height: 1.5; }
.empty-state small { display: block; margin-top: 2px; color: #7e8aa1; font-size: 11px; line-height: 1.5; }
.stage-badge { position: absolute; top: 21px; left: 21px; z-index: 1; max-width: calc(100% - 42px); overflow: hidden; text-overflow: ellipsis; padding: 5px 9px; border: 1px solid rgba(255, 255, 255, .14); border-radius: 8px; background: rgba(9, 12, 19, .82); color: #f1f4f9; font-size: 11px; font-weight: 600; line-height: 1.4; letter-spacing: .01em; white-space: nowrap; box-shadow: 0 4px 12px rgba(0, 0, 0, .3); -webkit-backdrop-filter: blur(8px); backdrop-filter: blur(8px); pointer-events: none; }
#previewImg { display: block; width: auto; height: auto; max-width: 100%; max-height: min(38vh, 320px); border-radius: 10px; background: #000; box-shadow: 0 14px 34px rgba(0, 0, 0, .5); }
.download-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; margin-top: 11px; }
.btn-download { height: 42px; padding: 0 17px; border-radius: 12px; background: linear-gradient(135deg, #9aeaf4 0%, #62d1e1 100%); color: #06242d; font-size: 13px; letter-spacing: .01em; box-shadow: 0 8px 20px rgba(95, 206, 222, .18), inset 0 1px 0 rgba(255, 255, 255, .45); }
.btn-download:hover { transform: translateY(-1px); filter: brightness(1.03); box-shadow: 0 12px 25px rgba(95, 206, 222, .25), inset 0 1px 0 rgba(255, 255, 255, .45); }
.btn-download:active { transform: translateY(0); }
.btn-download:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.download-hint { flex: 1 1 180px; color: #7f8ba2; font-size: 11px; line-height: 1.55; }

@keyframes fade-in { from { opacity: 0; } to { opacity: 1; } }
@keyframes panel-in { from { opacity: 0; transform: translateY(10px) scale(.985); } to { opacity: 1; transform: translateY(0) scale(1); } }
@keyframes spin { to { transform: rotate(360deg); } }

@media (max-width: 680px) {
  .overlay { padding: 8px; }
  .panel { max-height: calc(100vh - 16px); max-height: calc(100dvh - 16px); padding: 20px 16px 17px; border-radius: 22px; }
  .panel-head { padding-right: 38px; }
  .icon-btn { top: -2px; right: -2px; width: 32px; height: 32px; }
  .lede { font-size: 12px; }
  .card { padding: 13px 13px 12px; }
  .range-grid { grid-template-columns: minmax(0, 1fr); gap: 10px; }
  .range-bridge { display: none; }
  .range-mode-hint { text-align: left; }
  .local-note { display: none; }
  .settings-grid, .settings-grid.is-four { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .switch-field { grid-column: 1 / -1; min-height: 52px; }
  .select-label { white-space: normal; }
  .tb-brand, .tb-sep { display: none; }
  .toolbar-inner { gap: 6px; padding: 6px; }
  .tb-point { padding: 0 7px; }
  .tb-btn { padding: 0 8px; }
  .tb-open { padding: 0 10px; }
  .offset-row { padding: 7px 8px; }
  .launcher { right: 14px; bottom: 76px; height: 44px; padding: 0 14px 0 10px; }
  .result-meta { text-align: left; }
  .btn-primary { height: 46px; padding: 0 12px; }
}
@media (max-width: 390px) {
  .video-title { flex-basis: 100%; }
  .video-meta { margin-left: 0; }
  .switch-copy small { white-space: normal; }
}
@media (prefers-reduced-motion: reduce) {
  .overlay, .panel, .btn-primary .btn-spinner { animation: none !important; }
  .launcher, .btn, .progress-track span, .icon-btn, .pick-btn, .peek-btn, .offset-apply, .offset-input, .tb-btn, .seg-btn, .switch-ui, .switch-ui::after { transition: none !important; }
}
`;

    const TOOLBAR_MARKUP = `
<div id="toolbar" class="toolbar" hidden>
  <div class="toolbar-inner" role="group" aria-label="GIF 记录点工具">
    <span class="tb-brand" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 9h18M8 5v14M16 5v14"/></svg>
      GIF 记点
    </span>
    <span id="tbStartPoint" class="tb-point" data-kind="start" data-empty="true" title="尚未记录开始点">
      <span class="tb-dot" aria-hidden="true"></span><span class="tb-label">开始</span><span id="tbStartValue" class="tb-value">未记录</span>
    </span>
    <button id="tbRecordStart" class="tb-btn tb-record" type="button" title="按当前播放位置记录开始的 GIF 截取点（不会暂停视频）">记录开始点</button>
    <span class="tb-sep" aria-hidden="true"></span>
    <span id="tbEndPoint" class="tb-point" data-kind="end" data-empty="true" title="尚未记录结束点">
      <span class="tb-dot" aria-hidden="true"></span><span class="tb-label">结束</span><span id="tbEndValue" class="tb-value">未记录</span>
    </span>
    <button id="tbRecordEnd" class="tb-btn tb-record" type="button" title="按当前播放位置记录结束的 GIF 截取点（不会暂停视频）">记录结束点</button>
    <div class="tb-speed" role="group" aria-label="播放倍速切换">
      <span class="tb-speed-label" aria-hidden="true">倍速</span>
      <button class="speed-btn" type="button" data-rate="0.5" title="0.5 倍速播放" aria-pressed="false">0.5×</button>
      <button class="speed-btn" type="button" data-rate="1" title="1 倍速播放" aria-pressed="false">1×</button>
      <button class="speed-btn" type="button" data-rate="1.5" title="1.5 倍速播放" aria-pressed="false">1.5×</button>
      <button class="speed-btn" type="button" data-rate="2" title="2 倍速播放" aria-pressed="false">2×</button>
      <button class="speed-btn" type="button" data-rate="3" title="3 倍速播放" aria-pressed="false">3×</button>
      <button class="speed-btn" type="button" data-rate="5" title="5 倍速播放" aria-pressed="false">5×</button>
      <button class="speed-btn" type="button" data-rate="10" title="10 倍速播放" aria-pressed="false">10×</button>
    </div>
    <button id="tbDownloadGif" class="tb-btn tb-gif-download" type="button" hidden title="把这个 GIF 动画整段转为 GIF 文件并直接下载">下载 GIF</button>
    <button id="tbOpenEditor" class="tb-btn tb-open" type="button" aria-haspopup="dialog" aria-controls="panel" title="打开 GIF 编辑页">
      编辑 GIF
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h13M12 6l6 6-6 6"/></svg>
    </button>
  </div>
</div>
`;

    const AGEDM_NOTICE_STYLE = `
:host { display: block; width: 100%; }
*, *::before, *::after { box-sizing: border-box; }
.note { margin: 10px 0 2px; padding: 10px 14px; border: 1px solid rgba(251, 191, 36, .28); border-radius: 10px; background: rgba(60, 42, 8, .82); color: #ffe8b0; font: 500 13px/1.7 -apple-system, BlinkMacSystemFont, "Microsoft YaHei", "PingFang SC", sans-serif; }
.note strong { color: #ffd166; font-weight: 700; }
.note b { color: #fff; font-weight: 700; }
`;

    const AGEDM_NOTICE_MARKUP = `
<div class="note" role="status"><strong>GIF 记点暂不可用：</strong>当前「VIP 西瓜」线路的视频直连跨域 CDN，浏览器禁止脚本读取画面，无法截取。请在下方切换播放源（<b>非凡 / 暴风 / 无尽 / 红牛 / 计算云</b>）并点选剧集，播放器下方会自动出现 GIF 记点工具条。</div>
`;

    const MARKUP = `
<button id="launcher" class="launcher" type="button" aria-haspopup="dialog" aria-controls="panel" title="把当前视频截成 GIF">
  <span class="launcher-icon" aria-hidden="true">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 9h18M8 5v14M16 5v14"/></svg>
  </span>
  <span>截取 GIF</span>
</button>

<div id="overlay" class="overlay" hidden>
  <section id="panel" class="panel" role="dialog" aria-modal="true" aria-labelledby="panelTitle" aria-describedby="panelDesc" tabindex="-1">
    <header class="panel-head">
      <div class="eyebrow"><span class="eyebrow-dot" aria-hidden="true"></span>VIDEO · CLIP TO GIF</div>
      <h2 id="panelTitle" class="panel-title">把这一帧，做成 <em>GIF</em>。</h2>
      <p id="panelDesc" class="lede">选好起止时间，生成后即可在下方预览并下载。</p>
      <button id="closeBtn" class="icon-btn" type="button" aria-label="关闭截取面板" title="关闭（Esc）">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
      </button>
    </header>

    <div class="video-line">
      <span class="video-badge">当前视频</span>
      <span id="videoTitle" class="video-title">正在读取视频…</span>
      <span id="videoMeta" class="video-meta"></span>
    </div>

    <div id="controls">
      <section class="card" aria-labelledby="rangeTitle">
        <div class="section-head">
          <h3 id="rangeTitle" class="section-title"><span class="num">01</span>截取范围</h3>
          <div class="segmented" role="group" aria-label="输入单位">
            <button class="seg-btn is-active" type="button" data-mode="time" aria-pressed="true">时间 <span>ms</span></button>
            <button class="seg-btn" type="button" data-mode="frame" aria-pressed="false">帧 <span>frame</span></button>
          </div>
        </div>
        <div class="range-grid">
          <div class="field">
            <div class="field-head">
              <label class="field-label" for="startInput">开始 <span class="field-tag">入点</span></label>
              <button class="peek-btn" type="button" data-preview="start" title="预览开始时间对应的单帧画面" aria-label="预览开始时间对应的单帧画面">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><circle cx="12" cy="12" r="2.6"/></svg>
                预览此帧
              </button>
            </div>
            <div class="input-shell">
              <input id="startInput" class="num-input" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" placeholder="4:07 或 1:02:03.456" aria-label="开始时间">
              <span id="startUnit" class="unit">时间</span>
            </div>
            <div class="field-foot">
              <span id="startHint" class="time-hint">—</span>
              <div class="quick-picks" role="group" aria-label="开始时间快捷选择">
                <button class="pick-btn" type="button" data-target="start" data-pick="recordStart" title="使用记录的开始点">开始点</button>
                <button class="pick-btn" type="button" data-target="start" data-pick="recordEnd" title="使用记录的结束点">结束点</button>
                <button class="pick-btn" type="button" data-target="start" data-pick="videoStart" title="设为视频开头">视频开始</button>
                <button class="pick-btn" type="button" data-target="start" data-pick="current" title="使用当前暂停位置">当前</button>
              </div>
            </div>
          </div>
          <div class="range-bridge" aria-hidden="true">
            <span></span>
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2 8h11M9 4l4 4-4 4"/></svg>
            <span></span>
          </div>
          <div class="field">
            <div class="field-head">
              <label class="field-label" for="endInput">结束 <span class="field-tag">出点</span></label>
              <button class="peek-btn" type="button" data-preview="end" title="预览结束时间对应的单帧画面" aria-label="预览结束时间对应的单帧画面">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><circle cx="12" cy="12" r="2.6"/></svg>
                预览此帧
              </button>
            </div>
            <div class="input-shell">
              <input id="endInput" class="num-input" type="text" inputmode="decimal" autocomplete="off" spellcheck="false" placeholder="4:07 或 1:02:03.456" aria-label="结束时间">
              <span id="endUnit" class="unit">时间</span>
            </div>
            <div class="field-foot">
              <span id="endHint" class="time-hint">—</span>
              <div class="quick-picks" role="group" aria-label="结束时间快捷选择">
                <button class="pick-btn" type="button" data-target="end" data-pick="recordStart" title="使用记录的开始点">开始点</button>
                <button class="pick-btn" type="button" data-target="end" data-pick="recordEnd" title="使用记录的结束点">结束点</button>
                <button class="pick-btn" type="button" data-target="end" data-pick="videoEnd" title="设为视频结尾">视频结束</button>
                <button class="pick-btn" type="button" data-target="end" data-pick="current" title="使用当前暂停位置">当前</button>
              </div>
            </div>
          </div>
        </div>
        <div class="offset-row">
          <label class="offset-label" for="offsetInput">结束 = 开始 +</label>
          <span class="offset-input-shell">
            <input id="offsetInput" class="offset-input" type="text" inputmode="decimal" value="2.000" autocomplete="off" spellcheck="false" aria-label="结束时间比开始时间多的秒数">
            <span class="offset-unit">秒</span>
          </span>
          <button id="applyOffsetBtn" class="offset-apply" type="button" title="把结束时间设为开始时间加上这个秒数">设为结束</button>
          <span id="offsetPreview" class="offset-preview">—</span>
        </div>
        <div class="range-foot">
          <p id="rangeSummary" class="range-summary">等待有效的起止范围</p>
          <p id="rangeModeHint" class="range-mode-hint">时间可精确到 1 毫秒（0.001 秒）</p>
        </div>
      </section>

      <section class="card" aria-labelledby="settingsTitle">
        <div class="section-head">
          <h3 id="settingsTitle" class="section-title"><span class="num">02</span>输出设置</h3>
          <span class="local-note">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>
            本机处理，不上传视频
          </span>
        </div>
        <div id="settingsGrid" class="settings-grid">
          <label class="select-field">
            <span class="select-label">GIF 帧率</span>
            <span class="select-shell">
              <select id="gifFps" aria-label="GIF 帧率">
                <option value="10">10 fps</option>
                <option value="12">12 fps</option>
                <option value="15" selected>15 fps · 推荐</option>
                <option value="20">20 fps</option>
                <option value="24">24 fps</option>
                <option value="30">30 fps</option>
              </select>
            </span>
          </label>
          <label class="select-field">
            <span class="select-label">输出宽度</span>
            <span class="select-shell">
              <select id="widthSel" aria-label="GIF 输出宽度">
                <option value="320">320 px · 轻巧</option>
                <option value="480" selected>480 px · 推荐</option>
                <option value="640">640 px · 清晰</option>
                <option value="960">960 px · 大屏</option>
              </select>
            </span>
          </label>
          <label id="sourceFpsField" class="select-field" for="sourceFps" hidden>
            <span class="select-label">源帧率 <span>用于帧换算</span></span>
            <span class="select-shell">
              <select id="sourceFps" aria-label="源视频帧率（用于帧与时间换算）">
                <option value="23.976">23.976 fps</option>
                <option value="24">24 fps</option>
                <option value="25">25 fps</option>
                <option value="29.97">29.97 fps</option>
                <option value="30" selected>30 fps</option>
                <option value="48">48 fps</option>
                <option value="50">50 fps</option>
                <option value="59.94">59.94 fps</option>
                <option value="60">60 fps</option>
              </select>
            </span>
          </label>
          <label class="switch-field" for="dither">
            <input id="dither" type="checkbox">
            <span class="switch-ui" aria-hidden="true"></span>
            <span class="switch-copy"><strong>颜色抖动</strong><small>渐变更细腻，文件明显更大</small></span>
          </label>
        </div>
      </section>
    </div>

    <div class="action-row">
      <button id="generateBtn" class="btn btn-primary" type="button">
        <span class="btn-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4l14 8-14 8V4z"/></svg></span>
        <span class="btn-spinner" aria-hidden="true"></span>
        <span id="generateLabel">生成并预览 GIF</span>
      </button>
      <button id="cancelBtn" class="btn btn-cancel" type="button" hidden>取消</button>
    </div>
    <p id="status" class="status" role="status" aria-live="polite" hidden></p>
    <div id="progress" class="progress" hidden>
      <div class="progress-head"><span id="progressText">准备截取…</span><span id="progressPct">0%</span></div>
      <div id="progressTrack" class="progress-track" role="progressbar" aria-label="GIF 生成进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span id="progressBar"></span></div>
    </div>

    <section id="previewSection" class="preview-section" aria-labelledby="previewTitle">
      <div class="section-head preview-head">
        <h3 id="previewTitle" class="section-title"><span class="num">03</span>预览与下载</h3>
        <span id="resultMeta" class="result-meta"></span>
      </div>
      <div id="stage" class="stage">
        <span id="stageBadge" class="stage-badge" hidden></span>
        <div id="emptyState" class="empty-state">
          <span class="empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M8 5v14M16 5v14M3 9h5M3 15h5M16 9h5M16 15h5"/></svg></span>
          <p>GIF 会出现在这里</p>
          <small>点“预览此帧”看单帧，生成后循环播放 GIF</small>
        </div>
        <img id="previewImg" alt="生成的 GIF 动画预览" hidden>
      </div>
      <div class="download-row">
        <a id="downloadLink" class="btn btn-download" download hidden>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11M7.5 11.5L12 16l4.5-4.5M5 20h14"/></svg>
          <span>下载 GIF</span>
        </a>
        <span id="downloadHint" class="download-hint">生成后可下载，保存由浏览器自带的下载功能完成</span>
      </div>
    </section>
  </section>
</div>

<div id="gifToast" class="gif-toast" role="status" aria-live="polite" hidden></div>
`;

    function decodeHtmlText(text) {
        return text.replace(/&(#x?[0-9a-fA-F]+|amp|lt|gt|quot|apos|nbsp);/g, (match, code) => {
            if (code === 'amp') return '&';
            if (code === 'lt') return '<';
            if (code === 'gt') return '>';
            if (code === 'quot') return '"';
            if (code === 'apos') return "'";
            if (code === 'nbsp') return '\u00a0';
            if (code[0] === '#') {
                const num = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
                if (Number.isFinite(num)) return String.fromCodePoint(num);
            }
            return match;
        });
    }

    // 不用 innerHTML/DOMParser（YouTube 等启用 Trusted Types 的站点会直接抛 TypeError），
    // 用浏览器原生 DOM API 解析本项目固定的静态界面标记；所有文本都走 createTextNode，不执行任何页面字符串。
    function buildMarkupFragment(html) {
        const SVG_NS = 'http://www.w3.org/2000/svg';
        const VOID_TAGS = { area: 1, base: 1, br: 1, col: 1, embed: 1, hr: 1, img: 1, input: 1, link: 1, meta: 1, source: 1, track: 1, wbr: 1 };
        const root = document.createDocumentFragment();
        const stack = [{ node: root, tag: '', svg: false }];
        const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)/g;
        const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
        let match;
        while ((match = tokenRe.exec(html)) !== null) {
            if (match[0].startsWith('<!--')) continue;
            if (match[5] !== undefined) {
                if (match[5]) stack[stack.length - 1].node.appendChild(document.createTextNode(decodeHtmlText(match[5])));
                continue;
            }
            if (match[1]) {
                const closeTag = match[1].toLowerCase();
                for (let i = stack.length - 1; i > 0; i--) {
                    if (stack[i].tag.toLowerCase() === closeTag) {
                        stack.length = i;
                        break;
                    }
                }
                continue;
            }
            const tag = match[2];
            const attrs = match[3] || '';
            const parent = stack[stack.length - 1];
            const inSvg = parent.svg || tag.toLowerCase() === 'svg';
            const el = inSvg ? document.createElementNS(SVG_NS, tag) : document.createElement(tag);
            attrRe.lastIndex = 0;
            let attr;
            while ((attr = attrRe.exec(attrs)) !== null) {
                const name = attr[1];
                const value = attr[2] !== undefined ? attr[2] : (attr[3] !== undefined ? attr[3] : (attr[4] !== undefined ? attr[4] : ''));
                try { el.setAttribute(name, decodeHtmlText(value)); } catch (err) { /* 忽略非法属性名 */ }
            }
            parent.node.appendChild(el);
            if (match[4] !== '/' && !VOID_TAGS[tag.toLowerCase()]) stack.push({ node: el, tag, svg: inSvg });
        }
        return root;
    }

    function fillShadow(root, styleText, markup) {
        const styleEl = document.createElement('style');
        styleEl.textContent = styleText;
        root.appendChild(styleEl);
        root.appendChild(buildMarkupFragment(markup));
    }

    const host = document.createElement(HOST_TAG);
    host.id = 'bili-gif-studio';
    host.style.cssText = 'all: initial !important; position: fixed !important; inset: 0 !important; z-index: 2147483647 !important; display: block !important; pointer-events: none !important;';
    const shadow = host.attachShadow({ mode: 'open' });
    fillShadow(shadow, STYLE, MARKUP);
    document.documentElement.appendChild(host);

    // 记录点工具条独立成一个 host，按正常文档流嵌在播放器和 B 站原生点赞/收藏栏之间，避免遮住页面内容。
    const barHost = document.createElement('bili-gif-bar');
    barHost.id = 'bili-gif-bar';
    barHost.style.cssText = 'all: initial; display: none; width: auto;';
    const barShadow = barHost.attachShadow({ mode: 'open' });
    fillShadow(barShadow, STYLE, TOOLBAR_MARKUP);

    const $ = (id) => shadow.getElementById(id) || barShadow.getElementById(id);
    const refs = {
        launcher: $('launcher'),
        toolbar: $('toolbar'),
        tbStartPoint: $('tbStartPoint'),
        tbStartValue: $('tbStartValue'),
        tbEndPoint: $('tbEndPoint'),
        tbEndValue: $('tbEndValue'),
        tbRecordStart: $('tbRecordStart'),
        tbRecordEnd: $('tbRecordEnd'),
        tbDownloadGif: $('tbDownloadGif'),
        tbSpeedBtns: Array.from(barShadow.querySelectorAll('.speed-btn')),
        tbOpenEditor: $('tbOpenEditor'),
        overlay: $('overlay'),
        panel: $('panel'),
        closeBtn: $('closeBtn'),
        videoTitle: $('videoTitle'),
        videoMeta: $('videoMeta'),
        controls: $('controls'),
        modeBtns: Array.from(shadow.querySelectorAll('.seg-btn')),
        pickBtns: Array.from(shadow.querySelectorAll('[data-pick]')),
        peekBtns: Array.from(shadow.querySelectorAll('.peek-btn')),
        startInput: $('startInput'),
        endInput: $('endInput'),
        startUnit: $('startUnit'),
        endUnit: $('endUnit'),
        startHint: $('startHint'),
        endHint: $('endHint'),
        offsetInput: $('offsetInput'),
        applyOffsetBtn: $('applyOffsetBtn'),
        offsetPreview: $('offsetPreview'),
        rangeSummary: $('rangeSummary'),
        rangeModeHint: $('rangeModeHint'),
        settingsGrid: $('settingsGrid'),
        gifFps: $('gifFps'),
        widthSel: $('widthSel'),
        sourceFpsField: $('sourceFpsField'),
        sourceFps: $('sourceFps'),
        dither: $('dither'),
        generateBtn: $('generateBtn'),
        generateLabel: $('generateLabel'),
        cancelBtn: $('cancelBtn'),
        status: $('status'),
        progress: $('progress'),
        progressText: $('progressText'),
        progressPct: $('progressPct'),
        progressTrack: $('progressTrack'),
        progressBar: $('progressBar'),
        previewSection: $('previewSection'),
        stage: $('stage'),
        stageBadge: $('stageBadge'),
        emptyState: $('emptyState'),
        previewImg: $('previewImg'),
        resultMeta: $('resultMeta'),
        downloadLink: $('downloadLink'),
        downloadHint: $('downloadHint'),
        gifToast: $('gifToast'),
    };

    const state = {
        session: 0,
        panelOpen: false,
        generating: false,
        video: null,
        mode: 'time',
        job: null,
        currentJob: null,
        result: null,
        still: null,
        marks: { startMs: null, endMs: null },
        marksHref: '',
        marksVideo: null,
        frameBusy: false,
        quickGifBusy: false,
    };
    let savedHtmlOverflow = null;

    /* ---------------------------------------------------------------------
     * 基础工具
     * ------------------------------------------------------------------- */

    function clamp(value, min, max) {
        return Math.min(max, Math.max(min, value));
    }

    function pad(value, length) {
        return String(value).padStart(length, '0');
    }

    function formatClock(ms) {
        const total = Math.max(0, Math.round(Number(ms) || 0));
        const hours = Math.floor(total / 3600000);
        const minutes = Math.floor((total % 3600000) / 60000);
        const seconds = Math.floor((total % 60000) / 1000);
        const millis = total % 1000;
        const head = hours > 0 ? pad(hours, 2) + ':' : '';
        return head + pad(minutes, 2) + ':' + pad(seconds, 2) + '.' + pad(millis, 3);
    }

    // 支持纯秒数（12.345）、分:秒（4:07 / 4:07.250）和时:分:秒（1:02:03.456），也接受中文冒号。
    function parseTimeText(raw) {
        const text = String(raw == null ? '' : raw).trim().replace(/：/g, ':').replace(/\s+/g, '');
        if (!text) return { ok: false };
        const parts = text.split(':');
        if (parts.length > 3) return { ok: false };
        const decimalPattern = /^\d+(?:\.\d*)?$/;
        const integerPattern = /^\d+$/;
        let totalSeconds = 0;
        if (parts.length === 1) {
            if (!decimalPattern.test(parts[0])) return { ok: false };
            totalSeconds = Number(parts[0]);
        } else if (parts.length === 2) {
            if (!integerPattern.test(parts[0]) || !decimalPattern.test(parts[1])) return { ok: false };
            const seconds = Number(parts[1]);
            if (seconds >= 60) return { ok: false };
            totalSeconds = Number(parts[0]) * 60 + seconds;
        } else {
            if (!integerPattern.test(parts[0]) || !integerPattern.test(parts[1]) || !decimalPattern.test(parts[2])) return { ok: false };
            const minutes = Number(parts[1]);
            const seconds = Number(parts[2]);
            if (minutes >= 60 || seconds >= 60) return { ok: false };
            totalSeconds = Number(parts[0]) * 3600 + minutes * 60 + seconds;
        }
        if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return { ok: false };
        const ms = Math.round(totalSeconds * 1000);
        if (!Number.isSafeInteger(ms)) return { ok: false };
        return { ok: true, ms };
    }

    function formatSecondsHint(ms) {
        return (Math.max(0, Math.round(ms)) / 1000).toFixed(3) + ' 秒';
    }

    function formatStamp(ms) {
        const total = Math.max(0, Math.round(Number(ms) || 0));
        const hours = Math.floor(total / 3600000);
        const minutes = Math.floor((total % 3600000) / 60000);
        const seconds = Math.floor((total % 60000) / 1000);
        const millis = total % 1000;
        return (hours > 0 ? hours + 'h' : '') + pad(minutes, 2) + 'm' + pad(seconds, 2) + '.' + pad(millis, 3) + 's';
    }

    function formatBytes(bytes) {
        if (!Number.isFinite(bytes) || bytes < 1024) return Math.max(0, Math.round(bytes || 0)) + ' B';
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
        return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
    }

    function makeFilename(title, startMs, endMs) {
        let name = String(title || 'video')
            .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ')
            .replace(/\s+/g, ' ')
            .replace(/^[. ]+|[. ]+$/g, '')
            .slice(0, 50)
            .replace(/^[. ]+|[. ]+$/g, '');
        if (!name) name = 'video';
        return name + '_' + formatStamp(startMs) + '-' + formatStamp(endMs) + '.gif';
    }

    function estimateFrameCount(durationMs, fps) {
        return Math.max(1, Math.round((durationMs * fps) / 1000));
    }

    function getDurationMs(video) {
        return Math.max(0, Math.floor(video.duration * 1000 + 1e-6));
    }

    function isUsableVideo(video) {
        return !!(video && video.isConnected && Number.isFinite(video.duration) && video.duration > 0.0009 &&
            video.videoWidth > 0 && video.videoHeight > 0);
    }

    function maxEndFrameFor(durationMs, fps) {
        let frame = Math.floor((durationMs * fps) / 1000) + 2;
        while (frame > 0 && Math.round((frame * 1000) / fps) > durationMs) frame--;
        return frame;
    }

    function cleanTitle(raw) {
        return String(raw || '')
            .replace(/\s+/g, ' ')
            .trim()
            .replace(/\s*[_\-|]\s*哔哩哔哩[_\s-]*bilibili\s*$/i, '')
            .replace(/\s*[-_|]\s*哔哩哔哩.*$/, '')
            .replace(/\s*[_\-|]\s*AcFun弹幕视频网.*$/i, '')
            .replace(/\s*[-–—]\s*AGE动漫.*$/i, '')
            .replace(/\s*[-–—]\s*YouTube\s*$/i, '')
            .trim();
    }

    let externalVideoTitle = '';

    function getVideoTitle() {
        if (IS_AGEDM_PLAYER && externalVideoTitle) return externalVideoTitle;
        const heading = document.querySelector('h1.video-title, h1.media-title, h1.title, h1[title]');
        if (heading) {
            const text = cleanTitle(heading.getAttribute('title') || heading.textContent || '');
            if (text) return text;
        }
        const meta = document.querySelector('meta[property="og:title"], meta[name="title"]');
        if (meta) {
            const text = cleanTitle(meta.getAttribute('content') || '');
            if (text) return text;
        }
        return cleanTitle(document.title) || '视频';
    }

    /* ---------------------------------------------------------------------
     * Age动漫：标题/剧集由顶层播放页通过 postMessage 传给 m3u8.wuzhoupai.com 的播放器 iframe
     * ------------------------------------------------------------------- */

    function readAgedmFrameMeta() {
        let title = '';
        let episode = '';
        try {
            if (typeof videosInfo !== 'undefined' && videosInfo) {
                title = String(videosInfo.title || '').trim();
                episode = String(videosInfo.episode || '').trim();
            }
        } catch (err) { /* 读不到页面变量时用 DOM 兜底 */ }
        if (!title) {
            const meta = document.querySelector('meta[property="og:title"]');
            title = cleanTitle(meta ? meta.getAttribute('content') : '');
        }
        if (!title) title = cleanTitle(document.title);
        if (!episode) {
            // document.title 形如 “番名 第01集 - 在线播放 - AGE动漫”，从中拆出剧集名。
            const docTitle = cleanTitle(document.title).replace(/\s*[-–—]\s*在线播放\s*[-–—]\s*AGE动漫.*$/i, '').trim();
            if (title && docTitle.startsWith(title) && docTitle.length > title.length) episode = docTitle.slice(title.length).trim();
        }
        return { title, episode, href: location.href };
    }

    function postAgedmMeta(iframe) {
        if (!iframe || !iframe.contentWindow) return;
        const meta = readAgedmFrameMeta();
        try {
            iframe.contentWindow.postMessage({
                source: 'bili-gif-studio', type: 'agedm-meta',
                title: meta.title, episode: meta.episode, href: meta.href,
            }, '*');
        } catch (err) { /* iframe 正在跳转时忽略 */ }
    }

    function handleAgedmMetaMessage(event) {
        if (!IS_AGEDM_PLAYER || window.parent === window || event.source !== window.parent) return;
        const data = event.data;
        if (!data || data.source !== 'bili-gif-studio' || data.type !== 'agedm-meta') return;
        const ancestors = location.ancestorOrigins ? Array.from(location.ancestorOrigins) : [];
        if (ancestors.length && !/^https?:\/\/(www\.)?agedm\.io(?::\d+)?$/i.test(ancestors[0])) return;
        const title = cleanTitle([data.title, data.episode].filter(Boolean).join(' '));
        if (!title || title === externalVideoTitle) return;
        externalVideoTitle = title;
        if (state.panelOpen && isUsableVideo(state.video)) refreshVideoInfo(state.video);
    }

    /* ---------------------------------------------------------------------
     * 调色板与 GIF 编码（全部在本机完成）
     * ------------------------------------------------------------------- */

    function buildPalette(frames, pixelCount, maxColors) {
        const limit = Math.min(256, Math.max(2, maxColors || 256));
        const histogram = new Uint32Array(32768);
        const sumR = new Float64Array(32768);
        const sumG = new Float64Array(32768);
        const sumB = new Float64Array(32768);
        const total = frames.length * pixelCount;
        const stride = Math.max(1, Math.floor(total / 300000));
        let globalPixel = 0;
        let nextSample = 0;

        for (let f = 0; f < frames.length; f++) {
            const data = frames[f];
            for (let p = 0; p < pixelCount; p++, globalPixel++) {
                if (globalPixel < nextSample) continue;
                const i = p << 2;
                const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
                histogram[key]++;
                sumR[key] += data[i];
                sumG[key] += data[i + 1];
                sumB[key] += data[i + 2];
                nextSample += stride;
            }
        }

        const entries = [];
        for (let key = 0; key < 32768; key++) {
            const count = histogram[key];
            if (!count) continue;
            entries.push({
                r: Math.round(sumR[key] / count),
                g: Math.round(sumG[key] / count),
                b: Math.round(sumB[key] / count),
                count,
                r5: (key >> 10) & 31,
                g5: (key >> 5) & 31,
                b5: key & 31,
            });
        }

        function makeBox(list) {
            let count = 0;
            let rMin = 31, rMax = 0, gMin = 31, gMax = 0, bMin = 31, bMax = 0;
            for (let i = 0; i < list.length; i++) {
                const e = list[i];
                count += e.count;
                if (e.r5 < rMin) rMin = e.r5;
                if (e.r5 > rMax) rMax = e.r5;
                if (e.g5 < gMin) gMin = e.g5;
                if (e.g5 > gMax) gMax = e.g5;
                if (e.b5 < bMin) bMin = e.b5;
                if (e.b5 > bMax) bMax = e.b5;
            }
            return { entries: list, count, rMin, rMax, gMin, gMax, bMin, bMax };
        }

        const boxes = entries.length ? [makeBox(entries)] : [];
        while (boxes.length > 0 && boxes.length < limit) {
            let bestIndex = -1;
            let bestScore = -1;
            for (let i = 0; i < boxes.length; i++) {
                const box = boxes[i];
                if (box.entries.length < 2) continue;
                const spread = Math.max(box.rMax - box.rMin, box.gMax - box.gMin, box.bMax - box.bMin);
                const score = box.count * (spread + 1);
                if (score > bestScore) {
                    bestScore = score;
                    bestIndex = i;
                }
            }
            if (bestIndex < 0) break;

            const box = boxes[bestIndex];
            const rRange = box.rMax - box.rMin;
            const gRange = box.gMax - box.gMin;
            const bRange = box.bMax - box.bMin;
            const channel = rRange >= gRange && rRange >= bRange ? 'r5' : (gRange >= bRange ? 'g5' : 'b5');
            box.entries.sort((a, b) => a[channel] - b[channel]);

            let split = 1;
            let accumulated = 0;
            for (let i = 0; i < box.entries.length - 1; i++) {
                accumulated += box.entries[i].count;
                split = i + 1;
                if (accumulated * 2 >= box.count) break;
            }
            split = clamp(split, 1, box.entries.length - 1);
            const left = box.entries.slice(0, split);
            const right = box.entries.slice(split);
            boxes.splice(bestIndex, 1, makeBox(left), makeBox(right));
        }

        let colors = boxes.map((box) => {
            let r = 0, g = 0, b = 0;
            for (let i = 0; i < box.entries.length; i++) {
                const e = box.entries[i];
                r += e.r * e.count;
                g += e.g * e.count;
                b += e.b * e.count;
            }
            return [Math.round(r / box.count), Math.round(g / box.count), Math.round(b / box.count)];
        });

        const seen = new Set();
        colors = colors.filter((color) => {
            const key = (color[0] << 16) | (color[1] << 8) | color[2];
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
        if (!colors.length) colors = [[0, 0, 0]];

        const bits = Math.max(1, Math.ceil(Math.log2(Math.max(2, colors.length))));
        const tableSize = 1 << bits;
        const table = new Uint8Array(tableSize * 3);
        for (let i = 0; i < colors.length; i++) {
            table[i * 3] = colors[i][0];
            table[i * 3 + 1] = colors[i][1];
            table[i * 3 + 2] = colors[i][2];
        }
        return { colors, table, bits, tableSize };
    }

    function buildLut(palette) {
        const colors = palette.colors;
        const n = colors.length;
        const pr = new Float32Array(n);
        const pg = new Float32Array(n);
        const pb = new Float32Array(n);
        for (let i = 0; i < n; i++) {
            pr[i] = colors[i][0];
            pg[i] = colors[i][1];
            pb[i] = colors[i][2];
        }
        const lut = new Uint8Array(32768);
        for (let key = 0; key < 32768; key++) {
            const r = ((key >> 10) & 31) * 8 + 4;
            const g = ((key >> 5) & 31) * 8 + 4;
            const b = (key & 31) * 8 + 4;
            let best = 0;
            let bestDistance = Infinity;
            for (let j = 0; j < n; j++) {
                const dr = r - pr[j];
                const dg = g - pg[j];
                const db = b - pb[j];
                const distance = dr * dr + dg * dg + db * db;
                if (distance < bestDistance) {
                    bestDistance = distance;
                    best = j;
                    if (distance === 0) break;
                }
            }
            lut[key] = best;
        }
        return lut;
    }

    function mapFrame(rgba, width, height, palette, lut, dither) {
        const count = width * height;
        const out = new Uint8Array(count);
        let pixel = 0;
        let i = 0;
        if (!dither) {
            for (; pixel < count; pixel++, i += 4) {
                out[pixel] = lut[((rgba[i] >> 3) << 10) | ((rgba[i + 1] >> 3) << 5) | (rgba[i + 2] >> 3)];
            }
            return out;
        }

        const colors = palette.colors;
        const n = colors.length;
        const palR = new Uint8Array(n);
        const palG = new Uint8Array(n);
        const palB = new Uint8Array(n);
        for (let j = 0; j < n; j++) {
            palR[j] = colors[j][0];
            palG[j] = colors[j][1];
            palB[j] = colors[j][2];
        }
        const size = width + 2;
        let errR = new Float32Array(size), errG = new Float32Array(size), errB = new Float32Array(size);
        let nextR = new Float32Array(size), nextG = new Float32Array(size), nextB = new Float32Array(size);

        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++, pixel++, i += 4) {
                let r = rgba[i] + errR[x + 1];
                let g = rgba[i + 1] + errG[x + 1];
                let b = rgba[i + 2] + errB[x + 1];
                if (r < 0) r = 0; else if (r > 255) r = 255;
                if (g < 0) g = 0; else if (g > 255) g = 255;
                if (b < 0) b = 0; else if (b > 255) b = 255;
                const ci = lut[((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)];
                out[pixel] = ci;
                const er = r - palR[ci];
                const eg = g - palG[ci];
                const eb = b - palB[ci];
                errR[x + 2] += er * 0.4375;
                nextR[x] += er * 0.1875;
                nextR[x + 1] += er * 0.3125;
                nextR[x + 2] += er * 0.0625;
                errG[x + 2] += eg * 0.4375;
                nextG[x] += eg * 0.1875;
                nextG[x + 1] += eg * 0.3125;
                nextG[x + 2] += eg * 0.0625;
                errB[x + 2] += eb * 0.4375;
                nextB[x] += eb * 0.1875;
                nextB[x + 1] += eb * 0.3125;
                nextB[x + 2] += eb * 0.0625;
            }
            let swap = errR; errR = nextR; nextR = swap; nextR.fill(0);
            swap = errG; errG = nextG; nextG = swap; nextG.fill(0);
            swap = errB; errB = nextB; nextB = swap; nextB.fill(0);
        }
        return out;
    }

    // 帧间压缩：后续帧里与上一帧显示颜色相同/足够接近的像素写成透明索引，解码时保留上一帧，只重画真正变化的像素。
    // tolerance 是 RGB 欧氏距离上限。调用方需给调色板留出至少 1 个空位（captureGif 用 255 色建表），返回透明索引。
    function applyFrameDelta(frames, pixelCount, palette, tolerance) {
        const colors = palette.colors;
        const transparentIndex = colors.length;
        if (transparentIndex >= palette.tableSize) {
            palette.bits += 1;
            palette.tableSize = 1 << palette.bits;
            const table = new Uint8Array(palette.tableSize * 3);
            table.set(palette.table);
            palette.table = table;
        }
        const palR = new Uint8Array(transparentIndex);
        const palG = new Uint8Array(transparentIndex);
        const palB = new Uint8Array(transparentIndex);
        for (let i = 0; i < transparentIndex; i++) {
            palR[i] = colors[i][0];
            palG[i] = colors[i][1];
            palB[i] = colors[i][2];
        }
        const prevDisplayed = new Uint8Array(pixelCount);
        const maxDistance = Math.max(0, Number(tolerance) || 0);
        const toleranceSq = maxDistance * maxDistance;
        for (let f = 0; f < frames.length; f++) {
            const cur = frames[f];
            if (f === 0) {
                prevDisplayed.set(cur);
                continue;
            }
            for (let p = 0; p < pixelCount; p++) {
                const c = cur[p];
                const prev = prevDisplayed[p];
                if (c === prev) {
                    cur[p] = transparentIndex;
                    continue;
                }
                if (toleranceSq > 0) {
                    const dr = palR[c] - palR[prev];
                    const dg = palG[c] - palG[prev];
                    const db = palB[c] - palB[prev];
                    if (dr * dr + dg * dg + db * db <= toleranceSq) {
                        cur[p] = transparentIndex;
                        continue;
                    }
                }
                prevDisplayed[p] = c;
            }
        }
        return transparentIndex;
    }

    class ByteWriter {
        constructor(capacity) {
            this.data = new Uint8Array(Math.max(1024, capacity || 65536));
            this.length = 0;
        }
        _ensure(extra) {
            const need = this.length + extra;
            if (need <= this.data.length) return;
            let capacity = this.data.length;
            while (capacity < need) capacity = capacity < 1048576 ? capacity * 2 : Math.ceil(capacity * 1.5);
            const next = new Uint8Array(capacity);
            next.set(this.data.subarray(0, this.length));
            this.data = next;
        }
        byte(value) {
            this._ensure(1);
            this.data[this.length++] = value & 255;
        }
        u16(value) {
            this._ensure(2);
            this.data[this.length++] = value & 255;
            this.data[this.length++] = (value >> 8) & 255;
        }
        bytes(arr, start, len) {
            start = start || 0;
            len = len === undefined ? arr.length - start : len;
            this._ensure(len);
            this.data.set(start === 0 && len === arr.length ? arr : arr.subarray(start, start + len), this.length);
            this.length += len;
        }
        ascii(text) {
            for (let i = 0; i < text.length; i++) this.byte(text.charCodeAt(i));
        }
    }

    const LZW_MASKS = [0, 1, 3, 7, 15, 31, 63, 127, 255, 511, 1023, 2047, 4095, 8191, 16383, 32767, 65535];
    const LZW_HSIZE = 5003;

    // GIF LZW 编码：开放寻址双哈希 + GIF 子块输出
    function writeLzw(writer, pixels, colorDepth) {
        const initCodeSize = Math.max(2, colorDepth);
        const initBits = initCodeSize + 1;
        const clearCode = 1 << initCodeSize;
        const eofCode = clearCode + 1;
        const hsize = LZW_HSIZE;
        const htab = new Int32Array(hsize);
        const codetab = new Int32Array(hsize);
        htab.fill(-1);

        let curAccum = 0;
        let curBits = 0;
        let nBits = initBits;
        let maxcode = (1 << nBits) - 1;
        let freeEnt = clearCode + 2;
        let clearFlag = false;
        const packet = new Uint8Array(256);
        let aCount = 0;

        let hshift = 0;
        for (let fcode = hsize; fcode < 65536; fcode *= 2) ++hshift;
        hshift = 8 - hshift;

        function flushBlock() {
            if (aCount > 0) {
                writer.byte(aCount);
                writer.bytes(packet, 0, aCount);
                aCount = 0;
            }
        }

        function output(code) {
            curAccum &= LZW_MASKS[curBits];
            if (curBits > 0) curAccum |= code << curBits;
            else curAccum = code;
            curBits += nBits;
            while (curBits >= 8) {
                packet[aCount++] = curAccum & 255;
                if (aCount >= 254) flushBlock();
                curAccum >>>= 8;
                curBits -= 8;
            }
            if (freeEnt > maxcode || clearFlag) {
                if (clearFlag) {
                    nBits = initBits;
                    maxcode = (1 << nBits) - 1;
                    clearFlag = false;
                } else {
                    ++nBits;
                    maxcode = nBits === 12 ? 1 << nBits : (1 << nBits) - 1;
                }
            }
            if (code === eofCode) {
                while (curBits > 0) {
                    packet[aCount++] = curAccum & 255;
                    if (aCount >= 254) flushBlock();
                    curAccum >>>= 8;
                    curBits -= 8;
                }
                flushBlock();
            }
        }

        writer.byte(initCodeSize);
        output(clearCode);
        let ent = pixels[0];
        const length = pixels.length;
        for (let idx = 1; idx < length; idx++) {
            next_block: {
                const c = pixels[idx];
                const fcode = (c << 12) + ent;
                let i = (c << hshift) ^ ent;
                if (htab[i] === fcode) {
                    ent = codetab[i];
                    break next_block;
                }
                const disp = i === 0 ? 1 : hsize - i;
                while (htab[i] >= 0) {
                    i -= disp;
                    if (i < 0) i += hsize;
                    if (htab[i] === fcode) {
                        ent = codetab[i];
                        break next_block;
                    }
                }
                output(ent);
                ent = c;
                if (freeEnt < 4096) {
                    codetab[i] = freeEnt++;
                    htab[i] = fcode;
                } else {
                    htab.fill(-1);
                    freeEnt = clearCode + 2;
                    clearFlag = true;
                    output(clearCode);
                }
            }
        }
        output(ent);
        output(eofCode);
        writer.byte(0);
    }

    function buildDelays(durationMs, frameCount) {
        const totalCs = Math.max(2 * frameCount, Math.round(durationMs / 10));
        const delays = new Array(frameCount);
        for (let i = 0; i < frameCount; i++) {
            delays[i] = Math.round(((i + 1) * totalCs) / frameCount) - Math.round((i * totalCs) / frameCount);
        }
        return delays;
    }

    function encodeGif(frames, width, height, palette, delays, transparentIndex) {
        const writer = new ByteWriter(65536);
        writer.ascii('GIF89a');
        writer.u16(width);
        writer.u16(height);
        writer.byte(0x80 | 0x70 | (palette.bits - 1));
        writer.byte(0);
        writer.byte(0);
        writer.bytes(palette.table);

        // Netscape 循环扩展：无限循环
        writer.byte(0x21);
        writer.byte(0xFF);
        writer.byte(0x0B);
        writer.ascii('NETSCAPE2.0');
        writer.byte(0x03);
        writer.byte(0x01);
        writer.u16(0);
        writer.byte(0x00);

        for (let i = 0; i < frames.length; i++) {
            const delay = clamp(Math.round(delays[i] || 0), 0, 65535);
            // 图形控制扩展：disposal=1（保留画面）；帧间压缩时后续帧用透明索引保留上一帧像素
            const useTransparency = Number.isInteger(transparentIndex) && transparentIndex >= 0 && i > 0;
            writer.byte(0x21);
            writer.byte(0xF9);
            writer.byte(0x04);
            writer.byte(useTransparency ? 0x05 : 0x04);
            writer.u16(delay);
            writer.byte(useTransparency ? transparentIndex : 0x00);
            writer.byte(0x00);
            // 图像描述符：整幅画面
            writer.byte(0x2C);
            writer.u16(0);
            writer.u16(0);
            writer.u16(width);
            writer.u16(height);
            writer.byte(0x00);
            writeLzw(writer, frames[i], palette.bits);
        }
        writer.byte(0x3B);
        return writer.data.subarray(0, writer.length);
    }

    /* ---------------------------------------------------------------------
     * 页面视频定位与面板状态
     * ------------------------------------------------------------------- */

    function pickVideo() {
        const videos = document.querySelectorAll('video');
        let best = null;
        let bestScore = -1;
        for (let i = 0; i < videos.length; i++) {
            const video = videos[i];
            if (!video.isConnected) continue;
            // 推荐卡片/动态里的悬停预览是一闪而过的，不拿它当截取目标，避免首页卡片上按钮乱闪。
            if (video.closest(PREVIEW_CARD_SELECTOR)) continue;
            const style = getComputedStyle(video);
            if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
            // 已知站点的播放器容器才给优先级；通用站点只按可见面积/是否在播放/是否有记录点评分，避免被同名 class 误导。
            let primary = false;
            let wrapped = false;
            if (IS_BILIBILI) {
                primary = !!video.closest('#bilibili-player');
                wrapped = !primary && !!video.closest('.bpx-player-container, .bilibili-player, #playerWrap, .bpx-player-video-wrap');
            } else if (IS_ACFUN) {
                primary = !!video.closest('.player-box');
                wrapped = !primary && !!video.closest('#playerWrap, .bpx-player-container, .bilibili-player');
            } else if (IS_AGEDM_PLAYER) {
                primary = !!video.closest('.art-video-player');
            }
            const rect = video.getBoundingClientRect();
            const visibleWidth = Math.max(0, Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0));
            const visibleHeight = Math.max(0, Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0));
            const area = visibleWidth * visibleHeight;
            if (!primary && !wrapped && area < 4000) continue;
            let score = area + (primary ? 1e10 : (wrapped ? 1e9 : 0));
            if (isUsableVideo(video)) score += 1e6;
            if (!video.paused) score += 100;
            if (video === state.marksVideo || (IS_GENERIC && hasGenericMarks(video))) score += 5e5;
            if (score > bestScore) {
                bestScore = score;
                best = video;
            }
        }
        return best;
    }

    function syncLauncher() {
        if (!host.isConnected) document.documentElement.appendChild(host);
        if (state.panelOpen || IS_AGEDM_PLAYER || IS_AGEDM_TOP) {
            refs.launcher.hidden = true;
            return;
        }
        if (IS_GENERIC) {
            // 通用站点：只要已经给视频嵌入了工具条，就不再显示会盖住页面内容的右下角悬浮按钮；只有布局特殊、嵌不进去时保留悬浮按钮作为兜底入口。
            refs.launcher.hidden = genericToolbars.size > 0 || !isUsableVideo(pickVideo());
            return;
        }
        refs.launcher.hidden = !isUsableVideo(pickVideo());
    }

    function getPlayerElement(video) {
        if (!video) return null;
        return video.closest('#bilibili-player') || video.closest('.bpx-player-container') ||
            video.closest('.bilibili-player') || video.closest('#playerWrap') || video;
    }

    function getBarAnchor(video) {
        if (IS_AGEDM_PLAYER) {
            // 云播放器页面的视频铺满整个 iframe，外层是绝对定位的 #loading；把 #loading 改成占满“除工具条外”的高度，工具条嵌在它下面。
            return document.getElementById('loading') || video.closest('.art-video-player');
        }
        const player = getPlayerElement(video);
        if (!player) return null;
        return player.closest('#playerWrap') || player.closest('.player-wrap') || player.closest('.player-box') || player;
    }

    function resetAgedmFrameLayout() {
        if (!IS_AGEDM_PLAYER) return;
        const holder = document.getElementById('loading');
        if (!holder) return;
        ['position', 'inset', 'width', 'z-index', 'height'].forEach((prop) => holder.style.removeProperty(prop));
    }

    function applyAgedmFrameLayout() {
        if (!IS_AGEDM_PLAYER) return;
        const holder = document.getElementById('loading');
        if (!holder) return;
        // reserve 高度实测自工具条（含换行），确保窄 iframe 里工具条变高也不会被裁切。
        const reserve = Math.max(40, Math.round(barHost.getBoundingClientRect().height));
        holder.style.setProperty('position', 'relative', 'important');
        holder.style.setProperty('inset', 'auto', 'important');
        holder.style.setProperty('width', '100%', 'important');
        holder.style.setProperty('z-index', 'auto', 'important');
        holder.style.setProperty('height', 'calc(100% - ' + reserve + 'px)', 'important');
    }

    function syncMarksForLocation() {
        if (state.marksHref && state.marksHref !== location.href) {
            const hadMarks = state.marks.startMs != null || state.marks.endMs != null;
            state.marks = { startMs: null, endMs: null };
            state.marksHref = '';
            state.marksVideo = null;
            if (hadMarks) {
                updateMarksUI();
                syncPickAvailability(state.generating);
            }
        }
    }

    // 把一组记录点渲染进任意一套工具条 UI（B站/AcFun/Age动漫的主工具条，或通用站点每个视频各自的工具条）。
    function renderMarksInto(ui, startMs, endMs) {
        const badPair = startMs != null && endMs != null && endMs <= startMs;

        if (startMs == null) {
            ui.tbStartPoint.dataset.empty = 'true';
            ui.tbStartPoint.classList.remove('is-bad');
            ui.tbStartPoint.title = '尚未记录开始点';
            ui.tbStartValue.textContent = '未记录';
            ui.tbRecordStart.classList.remove('has-mark');
            ui.tbRecordStart.title = '按当前播放位置记录开始的 GIF 截取点（不会暂停视频）';
        } else {
            ui.tbStartPoint.dataset.empty = 'false';
            ui.tbStartPoint.classList.toggle('is-bad', badPair);
            ui.tbStartValue.textContent = formatClock(startMs);
            ui.tbStartPoint.title = '已记录开始点 ' + formatClock(startMs);
            ui.tbRecordStart.classList.add('has-mark');
            ui.tbRecordStart.title = '重新记录开始点（当前 ' + formatClock(startMs) + '，不会暂停视频）';
        }
        if (endMs == null) {
            ui.tbEndPoint.dataset.empty = 'true';
            ui.tbEndPoint.classList.remove('is-bad');
            ui.tbEndPoint.title = '尚未记录结束点';
            ui.tbEndValue.textContent = '未记录';
            ui.tbRecordEnd.classList.remove('has-mark');
            ui.tbRecordEnd.title = '按当前播放位置记录结束的 GIF 截取点（不会暂停视频）';
        } else {
            ui.tbEndPoint.dataset.empty = 'false';
            ui.tbEndPoint.classList.toggle('is-bad', badPair);
            ui.tbEndValue.textContent = formatClock(endMs);
            ui.tbEndPoint.title = '已记录结束点 ' + formatClock(endMs);
            ui.tbRecordEnd.classList.add('has-mark');
            ui.tbRecordEnd.title = '重新记录结束点（当前 ' + formatClock(endMs) + '，不会暂停视频）';
        }
        if (badPair) {
            ui.tbStartPoint.title = '开始点不早于结束点，请重新记录或到编辑页调整';
            ui.tbEndPoint.title = '结束点不晚于开始点，请重新记录或到编辑页调整';
        }
    }

    function updateMarksUI() {
        renderMarksInto(refs, state.marks.startMs, state.marks.endMs);
    }

    function renderSpeedButtons(ui, video) {
        if (!ui || !ui.tbSpeedBtns) return;
        const actual = video && Number.isFinite(video.playbackRate) && video.playbackRate > 0 ? video.playbackRate : 1;
        ui.tbSpeedBtns.forEach((btn) => {
            const rate = Number(btn.dataset.rate);
            const active = Number.isFinite(rate) && Math.abs(rate - actual) < 0.01;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
            btn.title = rate + ' 倍速播放' + (active ? '（当前）' : '');
        });
    }

    // 直接修改当前视频的 playbackRate；不暂停视频，也不通过站点自己的倍速菜单。
    function applyPlaybackRate(ui, video, rate) {
        if (!video || !Number.isFinite(rate) || rate <= 0 || rate > 16) return;
        try { video.playbackRate = rate; } catch (err) { return; }
        renderSpeedButtons(ui, video);
    }

    function syncPickAvailability(busy) {
        refs.pickBtns.forEach((btn) => {
            const pick = btn.dataset.pick;
            const targetLabel = btn.dataset.target === 'end' ? '结束时间' : '开始时间';
            if (pick === 'recordStart') {
                const has = state.marks.startMs != null;
                btn.disabled = !!busy || !has;
                btn.title = has ? '用记录的开始点 ' + formatClock(state.marks.startMs) + ' 填入' + targetLabel : '尚未记录开始点：先点播放器下方的“记录开始点”';
            } else if (pick === 'recordEnd') {
                const has = state.marks.endMs != null;
                btn.disabled = !!busy || !has;
                btn.title = has ? '用记录的结束点 ' + formatClock(state.marks.endMs) + ' 填入' + targetLabel : '尚未记录结束点：先点播放器下方的“记录结束点”';
            }
        });
    }

    function recordPoint(kind, targetVideo) {
        const video = targetVideo && targetVideo.isConnected ? targetVideo : pickVideo();
        if (!isUsableVideo(video)) return;
        syncMarksForLocation();
        if (!state.marksHref) state.marksHref = location.href;
        if (state.marksVideo !== video) {
            state.marks = { startMs: null, endMs: null };
            state.marksVideo = video;
        }
        const durationMs = getDurationMs(video);
        const ms = clamp(Math.round((Number.isFinite(video.currentTime) ? video.currentTime : 0) * 1000), 0, durationMs);
        state.marks[kind === 'start' ? 'startMs' : 'endMs'] = ms;
        updateMarksUI();
        syncPickAvailability(state.generating);
        if (IS_GENERIC) showToast((kind === 'start' ? '已记录开始点 ' : '已记录结束点 ') + formatClock(ms) + '（视频继续播放）');
    }

    function syncToolbar() {
        if (!host.isConnected) document.documentElement.appendChild(host);
        syncMarksForLocation();
        const hide = () => {
            if (barHost.style.display !== 'none') barHost.style.display = 'none';
            if (!refs.toolbar.hidden) refs.toolbar.hidden = true;
            resetAgedmFrameLayout();
        };
        // 主工具条只用于 B站、AcFun、Age动漫云播放器 iframe；通用站点每个视频各自嵌入独立工具条（genericToolbars），不使用主 barHost。
        if (!IS_BILIBILI && !IS_ACFUN && !IS_AGEDM_PLAYER) {
            hide();
            return;
        }
        const video = pickVideo();
        if (!isUsableVideo(video)) {
            hide();
            return;
        }
        const anchor = getBarAnchor(video);
        const parent = anchor && anchor.parentElement;
        if (!anchor || !parent) {
            hide();
            return;
        }
        const anchorRect = anchor.getBoundingClientRect();
        if (anchorRect.width < 1 || anchorRect.height < 1) {
            hide();
            return;
        }
        // 嵌入页面正常文档流：B站紧跟 #playerWrap（原点赞/收藏栏前）、AcFun 紧跟 .player-box、Age动漫播放器 iframe 紧跟 #loading。
        if (barHost.parentElement !== parent || barHost.previousElementSibling !== anchor) {
            parent.insertBefore(barHost, anchor.nextSibling);
        }
        barHost.style.display = 'block';
        if (refs.toolbar.hidden) refs.toolbar.hidden = false;
        applyAgedmFrameLayout();
        renderSpeedButtons(refs, video);
    }

    let toolbarRaf = 0;
    function scheduleToolbarSync() {
        if (toolbarRaf) return;
        toolbarRaf = requestAnimationFrame(() => {
            toolbarRaf = 0;
            syncToolbar();
        });
    }

    let agedmNoticeHost = null;

    function agedmFrameHost(iframe) {
        try {
            return new URL(iframe.src || iframe.getAttribute('src') || '', location.href).hostname;
        } catch (err) {
            return '';
        }
    }

    // 顶层 Age动漫播放页：给可截取的云播放器 iframe 传番名/剧集名；当前是 VIP 西瓜直连源时，在播放器下方嵌入一条切换线路提示。
    function syncAgedmTop() {
        if (!IS_AGEDM_TOP) return;
        const iframe = document.getElementById('iframeForVideo');
        if (!iframe) {
            if (agedmNoticeHost) agedmNoticeHost.style.display = 'none';
            return;
        }
        const frameHost = agedmFrameHost(iframe);
        if (frameHost === 'm3u8.wuzhoupai.com') postAgedmMeta(iframe);
        if (frameHost !== 'yyds.wuzhoupai.com') {
            if (agedmNoticeHost && agedmNoticeHost.style.display !== 'none') agedmNoticeHost.style.display = 'none';
            return;
        }
        if (!agedmNoticeHost) {
            agedmNoticeHost = document.createElement('bili-gif-note');
            agedmNoticeHost.id = 'bili-gif-note';
            agedmNoticeHost.style.cssText = 'all: initial; display: none; width: auto;';
            const sr = agedmNoticeHost.attachShadow({ mode: 'open' });
            fillShadow(sr, AGEDM_NOTICE_STYLE, AGEDM_NOTICE_MARKUP);
        }
        const wrap = iframe.closest('.video_play_wrapper') || iframe.parentElement;
        const parent = wrap && wrap.parentElement;
        if (!parent) {
            agedmNoticeHost.style.display = 'none';
            return;
        }
        if (agedmNoticeHost.parentElement !== parent || agedmNoticeHost.previousElementSibling !== wrap) {
            parent.insertBefore(agedmNoticeHost, wrap.nextSibling);
        }
        agedmNoticeHost.style.display = 'block';
    }

    /* ---------------------------------------------------------------------
     * 通用站点：任意可识别的 <video>（包括 YouTube、X 等 blob/MSE 流式视频）
     * 自动找每个播放器自己的根节点，把独立工具条嵌在它下面；不写站点规则、不拦截右键、不改播放器内部控件。
     * ------------------------------------------------------------------- */

    let gifToastTimer = 0;
    const videoMarks = new WeakMap();       // video -> { startMs, endMs, href }
    const genericToolbars = new Map();      // playerRoot -> { root, video, host, ui }

    function hideToast() {
        if (!refs.gifToast || refs.gifToast.hidden) return;
        refs.gifToast.hidden = true;
        if (gifToastTimer) {
            clearTimeout(gifToastTimer);
            gifToastTimer = 0;
        }
    }

    function showToast(text, durationMs) {
        if (!refs.gifToast) return;
        refs.gifToast.textContent = text;
        refs.gifToast.hidden = false;
        if (gifToastTimer) clearTimeout(gifToastTimer);
        gifToastTimer = setTimeout(() => {
            refs.gifToast.hidden = true;
            gifToastTimer = 0;
        }, Number.isFinite(durationMs) ? durationMs : 2200);
    }

    function getGenericMarks(video) {
        if (!video) return null;
        const entry = videoMarks.get(video);
        return entry && entry.href === location.href ? entry : null;
    }

    function getOrCreateGenericMarks(video) {
        let entry = videoMarks.get(video);
        if (!entry || entry.href !== location.href) {
            entry = { startMs: null, endMs: null, href: location.href };
            videoMarks.set(video, entry);
        }
        return entry;
    }

    function hasGenericMarks(video) {
        const marks = getGenericMarks(video);
        return !!(marks && (marks.startMs != null || marks.endMs != null));
    }

    function isFixedLayerElement(el) {
        let node = el;
        for (let depth = 0; node && node !== document.body && node !== document.documentElement && depth < 16; depth++, node = node.parentElement) {
            if (getComputedStyle(node).position === 'fixed') return true;
        }
        return false;
    }

    // 从 <video> 向上找“播放器根节点”：第一个位于正常文档流、父容器不裁剪溢出、且父容器里还有其它可见流式兄弟内容（标题/简介/等）的祖先。
    // YouTube：videos → .html5-video-container → #movie_player → … → div#player（父级 #primary-inner 里还有 #below），工具条就会插在 div#player 之后、#below 之前。
    // 这样不依赖站点规则，工具条作为正常块级内容把标题/点赞等自然下推，而不是盖在视频或页面上。
    function findGenericPlayerRoot(video) {
        const videoRect = video.getBoundingClientRect();
        let node = video;
        for (let depth = 0; depth < 16 && node && node.parentElement; depth++) {
            const parent = node.parentElement;
            if (parent === document.documentElement) break;
            if (parent === document.body) return node;
            const parentStyle = getComputedStyle(parent);
            if (parentStyle.display === 'contents') { node = parent; continue; }
            const nodeRect = node.getBoundingClientRect();
            // 一旦包裹层高度已经明显大于视频本身（例如升到了整条推文/含正文的整块内容列），说明找不到“紧贴播放器”的根节点，宁可不插也不要塞到错误的位置。
            // 注意不能按宽度一刀切：X 上小尺寸 GIF（如 238×426）可能居中显示在一个整列宽度的媒体包裹层里，根节点比视频宽是正常的。
            if (nodeRect.height > videoRect.height * 1.5 + 48) return null;
            const nodeHasSize = nodeRect.width >= Math.max(120, videoRect.width * 0.5) && nodeRect.height >= Math.max(60, videoRect.height * 0.5);
            const overflowVisible = !/(hidden|clip|auto|scroll)/.test(parentStyle.overflowX + ' ' + parentStyle.overflowY);
            const rowLayout = /flex|grid/.test(parentStyle.display) && !/column/.test(parentStyle.flexDirection || '');
            if (nodeHasSize && overflowVisible && !rowLayout) {
                let hasFlowSibling = false;
                const kids = parent.children;
                for (let i = 0; i < kids.length; i++) {
                    const sibling = kids[i];
                    if (sibling === node) continue;
                    if (['SCRIPT', 'STYLE', 'LINK', 'TEMPLATE', 'NOSCRIPT'].includes(sibling.tagName)) continue;
                    const sibStyle = getComputedStyle(sibling);
                    if (sibStyle.display === 'none' || sibStyle.visibility === 'hidden' || Number(sibStyle.opacity) === 0) continue;
                    // 播放器控件通常是 absolute/fixed 覆盖层，不算页面内容；只有普通文档流里的兄弟块才算“播放器之外的内容”。
                    if (sibStyle.position === 'absolute' || sibStyle.position === 'fixed') continue;
                    const sibRect = sibling.getBoundingClientRect();
                    if (sibRect.width >= 16 && sibRect.height >= 8) { hasFlowSibling = true; break; }
                }
                if (hasFlowSibling) return node;
            }
            node = parent;
        }
        return node && node !== document.body && node !== document.documentElement ? node : null;
    }

    function renderGenericToolbar(entry) {
        const marks = getGenericMarks(entry.video);
        renderMarksInto(entry.ui, marks ? marks.startMs : null, marks ? marks.endMs : null);
        renderSpeedButtons(entry.ui, entry.video);
        const gifLike = isGifLikeVideo(entry.video);
        if (entry.ui.tbDownloadGif.hidden !== !gifLike) entry.ui.tbDownloadGif.hidden = !gifLike;
    }

    function updateGenericToolbars() {
        genericToolbars.forEach((entry) => renderGenericToolbar(entry));
    }

    function findGenericToolbarForVideo(video) {
        if (!video) return null;
        let found = null;
        genericToolbars.forEach((entry) => {
            if (!found && entry.video === video) found = entry;
        });
        return found;
    }

    // 判断一个 <video> 实际上是“GIF 动画”：X 把 GIF 转成静音循环的 MP4（常见 src 为 video.twimg.com/tweet_video/…）。
    // 其他站点上带 loop + muted 的短小动画视频（如 gifv / 表情视频）也提供“下载 GIF”入口；普通正片、直播不显示。
    function isGifLikeVideo(video) {
        if (!isUsableVideo(video)) return false;
        const durationMs = getDurationMs(video);
        if (!(durationMs > 0)) return false;
        const src = String(video.currentSrc || video.src || '');
        if (IS_X) {
            // X 的 GIF 用 video.twimg.com/tweet_video/…mp4（或封面 pbs.twimg.com/tweet_video_thumb/…）；普通视频是 blob: + amplify_video/ext_tw_video 封面。
            if (/\/tweet_video\//i.test(src) || /tweet_video_thumb/i.test(String(video.poster || ''))) return true;
            return !!video.loop && !!video.muted && durationMs <= 120000 && !video.poster;
        }
        return !!video.loop && !!video.muted && !video.controls && durationMs <= 30000;
    }

    // 把整段 GIF 动画转成真正的 .gif 文件时，在 240 帧 / 6000 万像素上限内自动选一个够清晰的帧率和宽度。
    function quickGifParams(video) {
        const durationMs = getDurationMs(video);
        const srcW = Math.round(video.videoWidth || 0);
        const srcH = Math.round(video.videoHeight || 0);
        if (!(durationMs > 0) || durationMs > QUICK_GIF_MAX_MS || !(srcW > 0) || !(srcH > 0)) return null;
        const fpsList = [15, 12, 10, 8, 6, 5, 4, 3, 2, 1];
        for (const maxW of [480, 360, 320, 240]) {
            let outW = Math.min(maxW, srcW);
            outW -= outW % 2;
            if (outW < 2) outW = 2;
            let outH = Math.max(2, Math.round((outW * srcH) / srcW));
            outH -= outH % 2;
            if (outH < 2) outH = 2;
            for (const fps of fpsList) {
                const frameCount = estimateFrameCount(durationMs, fps);
                if (frameCount <= MAX_GIF_FRAMES && frameCount * outW * outH <= MAX_GIF_PIXELS) {
                    return { durationMs, fps, outW, outH, frameCount };
                }
            }
        }
        return null;
    }

    function triggerBlobDownload(blob, filename) {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.rel = 'noopener';
        link.style.display = 'none';
        (document.body || document.documentElement).appendChild(link);
        try {
            link.click();
        } finally {
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 30000);
        }
    }

    function isCrossOriginHttpUrl(raw) {
        if (!raw) return false;
        try {
            const url = new URL(raw, location.href);
            return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== location.origin;
        } catch (err) {
            return false;
        }
    }

    async function fetchVideoBlob(url, signal) {
        let res;
        try {
            // video.twimg.com 对非 X 的 Referer 返回 403；跨域请求不发送 Referer、不带 cookie，且需要 CDN 的 CORS 许可。
            res = await fetch(url, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', signal });
        } catch (err) {
            if (err && err.name === 'AbortError') throw err;
            throw new Error('浏览器无法直接读取 GIF 源文件（跨域限制或网络失败）。');
        }
        if (!res.ok) throw new Error('读取 GIF 源文件失败（HTTP ' + res.status + '）。');
        const blob = await res.blob();
        if (!blob.size) throw new Error('读取到的 GIF 源文件为空。');
        return blob;
    }

    // 把跨域 MP4 先 fetch 成 blob，再放进一个临时的同源 <video> 里解码，避免画布被跨域污染（X 的 GIF 是 cross-origin 的 tweet_video/*.mp4）。
    async function openTempGifVideo(blob, signal) {
        const objectUrl = URL.createObjectURL(blob);
        const temp = document.createElement('video');
        temp.muted = true;
        temp.playsInline = true;
        temp.preload = 'auto';
        temp.style.cssText = 'position:fixed;left:-10000px;top:0;width:2px;height:2px;opacity:0.01;pointer-events:none;z-index:-1;';
        (document.body || document.documentElement).appendChild(temp);
        const cleanup = () => {
            try { temp.pause(); } catch (err) { /* 忽略 */ }
            try { temp.removeAttribute('src'); temp.load(); } catch (err) { /* 忽略 */ }
            temp.remove();
            URL.revokeObjectURL(objectUrl);
        };
        try {
            temp.src = objectUrl;
            await waitForLoadedFrame(temp, signal);
            if (!isUsableVideo(temp)) throw new Error('读取到的 GIF 源视频没有可用画面。');
        } catch (err) {
            cleanup();
            throw err;
        }
        return { video: temp, cleanup };
    }

    // 点击工具条上的“下载 GIF”：把当前循环动画整段本地转成 GIF 并直接交给浏览器下载，不用打开编辑页或右键菜单。
    async function downloadGifLikeVideo(video, triggerButton) {
        if (!isGifLikeVideo(video)) return;
        if (state.panelOpen || state.quickGifBusy || state.generating || state.frameBusy) {
            showToast(state.panelOpen ? '请先关闭编辑页，再一键下载 GIF。' : '正在生成 GIF，请稍候…');
            return;
        }
        const params = quickGifParams(video);
        if (!params) {
            showToast('这个动画太长或尺寸过大，无法一键转成 GIF；请点“编辑 GIF”截取片段。', 3600);
            return;
        }
        state.quickGifBusy = true;
        const oldLabel = triggerButton ? triggerButton.textContent : '';
        if (triggerButton) {
            triggerButton.disabled = true;
            triggerButton.textContent = '生成中…';
        }
        showToast('正在把动画转成 GIF…', 60000);
        let completed = null;
        let failure = '';
        let originalTime = 0;
        let wasPlaying = false;
        let pausedByUs = false;
        let lastPct = -1;
        const job = { ctrl: new AbortController(), done: null, session: state.session };
        let releaseDone;
        job.done = new Promise((resolve) => { releaseDone = resolve; });
        const onProgress = (fraction, text) => {
            if (text && text.indexOf('编码') >= 0) {
                if (lastPct < 92) {
                    lastPct = 92;
                    showToast('正在编码 GIF…', 60000);
                }
                return;
            }
            const pct = Math.min(90, Math.round(fraction * 100));
            if (pct - lastPct >= 5) {
                lastPct = pct;
                showToast('正在把动画转成 GIF… ' + pct + '%', 60000);
            }
        };
        try {
            if (state.job && state.job.done) {
                try { await state.job.done; } catch (err) { /* 忽略上一个任务的收尾异常 */ }
            }
            if (!isUsableVideo(video)) throw new Error('视频画面已不可用，请等待加载后重试。');
            state.job = job;
            state.currentJob = job;
            const sourceUrl = video.currentSrc || video.src || '';
            let captured = null;
            let usedParams = params;
            let fetchErr = null;
            if (isCrossOriginHttpUrl(sourceUrl)) {
                // X 等站点的 GIF 是跨域直接 MP4（X 为 video.twimg.com/tweet_video/*.mp4）。先把源文件取成 blob，再用临时同源 <video> 解码：
                // 这样 canvas 不会被跨域污染；也不依赖读取站点已经绘制的画面。失败时再回退到直接读页面 <video>。
                try {
                    showToast('正在读取 GIF 源文件…', 60000);
                    const bytes = await fetchVideoBlob(sourceUrl, job.ctrl.signal);
                    const temp = await openTempGifVideo(bytes, job.ctrl.signal);
                    try {
                        const tempParams = quickGifParams(temp.video);
                        if (!tempParams) throw new Error('这个动画太长或尺寸过大，无法一键转成 GIF。');
                        usedParams = tempParams;
                        captured = await captureGif({
                            video: temp.video,
                            startMs: 0,
                            endMs: tempParams.durationMs,
                            gifFps: tempParams.fps,
                            outW: tempParams.outW,
                            outH: tempParams.outH,
                            dither: false,
                            signal: job.ctrl.signal,
                            onProgress,
                        });
                    } finally {
                        temp.cleanup();
                    }
                } catch (err) {
                    if (err && err.name === 'AbortError') throw err;
                    fetchErr = err;
                }
            }
            if (!captured) {
                // 同源 / blob: / 已允许 canvas 读取的视频：直接从页面上的 <video> 取帧（原来编辑页/生成用的路径）。
                let directErr = null;
                try {
                    originalTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
                    wasPlaying = !video.paused && !video.ended;
                    try {
                        video.pause();
                    } catch (err) {
                        throw new Error('无法暂停视频，请先手动暂停后重试。');
                    }
                    pausedByUs = true;
                    await waitForLoadedFrame(video, job.ctrl.signal);
                    usedParams = quickGifParams(video) || usedParams;
                    captured = await captureGif({
                        video,
                        startMs: 0,
                        endMs: usedParams.durationMs,
                        gifFps: usedParams.fps,
                        outW: usedParams.outW,
                        outH: usedParams.outH,
                        dither: false,
                        signal: job.ctrl.signal,
                        onProgress,
                    });
                } catch (err) {
                    directErr = err;
                }
                if (!captured) throw directErr || fetchErr || new Error('无法读取这个 GIF 的视频数据。');
            }
            const blob = new Blob([captured.bytes], { type: 'image/gif' });
            if (!blob.size) throw new Error('生成的 GIF 为空，请重试。');
            completed = {
                blob,
                filename: makeFilename(getVideoTitle(), 0, usedParams.durationMs).replace(/\.gif$/i, '_GIF.gif'),
                width: usedParams.outW,
                height: usedParams.outH,
                frameCount: captured.frameCount,
            };
        } catch (err) {
            console.error('[Bili GIF]', err);
            const friendly = userFacingError(err);
            failure = friendly.indexOf('生成失败：') === 0 ? friendly.replace('生成失败：', '下载 GIF 失败：') : friendly;
        } finally {
            if (pausedByUs && video.isConnected) {
                try { await restoreVideo(video, originalTime, wasPlaying); } catch (err) { /* 忽略恢复异常 */ }
            }
            if (state.job === job) state.job = null;
            if (state.currentJob === job) state.currentJob = null;
            releaseDone();
            state.quickGifBusy = false;
            if (triggerButton) {
                triggerButton.disabled = false;
                triggerButton.textContent = oldLabel || '下载 GIF';
            }
        }
        if (completed) {
            triggerBlobDownload(completed.blob, completed.filename);
            showToast('已下载 GIF：' + completed.width + '×' + completed.height + '，' + completed.frameCount + ' 帧', 3200);
        } else if (failure) {
            showToast(failure, 4200);
        }
    }

    function recordGenericPoint(video, kind) {
        if (!isUsableVideo(video)) return;
        syncMarksForLocation();
        const marks = getOrCreateGenericMarks(video);
        const durationMs = getDurationMs(video);
        const ms = clamp(Math.round((Number.isFinite(video.currentTime) ? video.currentTime : 0) * 1000), 0, durationMs);
        marks[kind === 'start' ? 'startMs' : 'endMs'] = ms;
        updateGenericToolbars();
        if (state.panelOpen && state.video === video) {
            state.marks = { startMs: marks.startMs, endMs: marks.endMs };
            state.marksVideo = video;
            state.marksHref = location.href;
            updateMarksUI();
            syncPickAvailability(state.generating);
        }
        showToast((kind === 'start' ? '已记录开始点 ' : '已记录结束点 ') + formatClock(ms) + '（视频继续播放）');
    }

    function createGenericToolbar(root, video) {
        const bar = document.createElement('bili-gif-bar');
        bar.className = 'bili-gif-inline';
        bar.style.cssText = 'all: initial; display: block; width: auto; max-width: 100%;';
        const barRoot = bar.attachShadow({ mode: 'open' });
        fillShadow(barRoot, STYLE, TOOLBAR_MARKUP);
        const el = (id) => barRoot.getElementById(id);
        const ui = {
            toolbar: el('toolbar'),
            tbStartPoint: el('tbStartPoint'),
            tbStartValue: el('tbStartValue'),
            tbEndPoint: el('tbEndPoint'),
            tbEndValue: el('tbEndValue'),
            tbRecordStart: el('tbRecordStart'),
            tbRecordEnd: el('tbRecordEnd'),
            tbDownloadGif: el('tbDownloadGif'),
            tbSpeedBtns: Array.from(barRoot.querySelectorAll('.speed-btn')),
            tbOpenEditor: el('tbOpenEditor'),
        };
        ui.toolbar.hidden = false;
        const entry = { root, video, host: bar, ui };
        ui.tbRecordStart.addEventListener('click', (event) => {
            event.preventDefault();
            recordGenericPoint(entry.video, 'start');
        });
        ui.tbRecordEnd.addEventListener('click', (event) => {
            event.preventDefault();
            recordGenericPoint(entry.video, 'end');
        });
        ui.tbSpeedBtns.forEach((btn) => {
            btn.addEventListener('click', (event) => {
                event.preventDefault();
                applyPlaybackRate(ui, entry.video, Number(btn.dataset.rate));
            });
        });
        ui.tbDownloadGif.addEventListener('click', (event) => {
            event.preventDefault();
            void downloadGifLikeVideo(entry.video, ui.tbDownloadGif);
        });
        ui.tbOpenEditor.addEventListener('click', (event) => {
            event.preventDefault();
            if (isUsableVideo(entry.video)) openPanel(entry.video);
        });
        // 阻止工具条自己的点击/键盘事件被站点播放器或页面快捷键接管；按钮默认行为保留。
        ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'contextmenu', 'touchstart', 'touchend'].forEach((type) => {
            ui.toolbar.addEventListener(type, (event) => { event.stopPropagation(); });
        });
        ui.toolbar.addEventListener('keydown', (event) => { event.stopPropagation(); });
        ui.toolbar.addEventListener('keyup', (event) => { event.stopPropagation(); });
        root.parentElement.insertBefore(bar, root.nextSibling);
        return entry;
    }

    // 通用站点：自动给每个可识别、可截取的视频找到自己的播放器根节点，并在它下方嵌入一条独立的“GIF 记点”工具条。
    // 不拦截右键菜单、不改播放器内部 DOM/控制条；同一页面多个视频各有各的工具条和记录点。
    function syncGenericToolbars() {
        if (!IS_GENERIC) return;
        const targets = new Map();
        const videos = document.querySelectorAll('video');
        for (let i = 0; i < videos.length; i++) {
            const video = videos[i];
            if (!isUsableVideo(video)) continue;
            if (video.closest(PREVIEW_CARD_SELECTOR)) continue;
            const style = getComputedStyle(video);
            if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
            const rect = video.getBoundingClientRect();
            // X 上不少表情 GIF 的原始尺寸很小（例如示例里的 238×426，宽度不到 240px）；门槛放低到 160×90，避免小尺寸 GIF 被漏掉。
            if (rect.width < 160 || rect.height < 90) continue;
            const root = findGenericPlayerRoot(video);
            if (!root || !root.parentElement || root === document.body || root === document.documentElement) continue;
            const rootStyle = getComputedStyle(root);
            if (rootStyle.position === 'fixed' || rootStyle.position === 'absolute' || isFixedLayerElement(root)) continue;
            const parent = root.parentElement;
            if (parent !== document.body) {
                const parentStyle = getComputedStyle(parent);
                if (/(hidden|clip|auto|scroll)/.test(parentStyle.overflowX + ' ' + parentStyle.overflowY)) continue;
            }
            const area = rect.width * rect.height;
            const score = area + (video.paused ? 0 : 1000) + (hasGenericMarks(video) ? 5e5 : 0);
            const prev = targets.get(root);
            if (!prev || score > prev.score) targets.set(root, { video, score });
        }
        for (const [root, entry] of genericToolbars) {
            if (!targets.has(root) || !root.isConnected) {
                entry.host.remove();
                genericToolbars.delete(root);
            }
        }
        targets.forEach((target, root) => {
            let entry = genericToolbars.get(root);
            if (!entry) {
                entry = createGenericToolbar(root, target.video);
                genericToolbars.set(root, entry);
            } else {
                entry.video = target.video;
            }
            const parent = root.parentElement;
            if (parent && (entry.host.parentElement !== parent || entry.host.previousElementSibling !== root)) {
                parent.insertBefore(entry.host, root.nextSibling);
            }
            entry.host.style.display = 'block';
        });
        updateGenericToolbars();
    }

    function refreshVideoInfo(video) {
        state.video = video;
        const title = getVideoTitle();
        refs.videoTitle.textContent = title;
        refs.videoTitle.title = title;
        refs.videoMeta.textContent = video.videoWidth + '×' + video.videoHeight + ' · ' + formatClock(getDurationMs(video));
    }

    function lockScroll(lock) {
        if (lock) {
            if (savedHtmlOverflow === null) savedHtmlOverflow = document.documentElement.style.overflow;
            document.documentElement.style.overflow = 'hidden';
        } else if (savedHtmlOverflow !== null) {
            document.documentElement.style.overflow = savedHtmlOverflow;
            savedHtmlOverflow = null;
        }
    }

    function setStatus(kind, text) {
        if (!text) {
            hideStatus();
            return;
        }
        refs.status.textContent = text;
        refs.status.dataset.kind = kind || 'info';
        refs.status.setAttribute('role', kind === 'error' ? 'alert' : 'status');
        refs.status.hidden = false;
    }

    function hideStatus() {
        refs.status.hidden = true;
        refs.status.textContent = '';
        delete refs.status.dataset.kind;
    }

    function clearInvalid() {
        refs.startInput.removeAttribute('aria-invalid');
        refs.endInput.removeAttribute('aria-invalid');
        refs.offsetInput.removeAttribute('aria-invalid');
    }

    function markInvalid(field) {
        clearInvalid();
        if (field === 'start') refs.startInput.setAttribute('aria-invalid', 'true');
        if (field === 'end') refs.endInput.setAttribute('aria-invalid', 'true');
        if (field === 'offset') refs.offsetInput.setAttribute('aria-invalid', 'true');
    }

    function showProgress(fraction, text) {
        const pct = clamp(Math.round(fraction * 100), 0, 100);
        refs.progress.hidden = false;
        refs.progressText.textContent = text;
        refs.progressPct.textContent = pct + '%';
        refs.progressBar.style.width = pct + '%';
        refs.progressTrack.setAttribute('aria-valuenow', String(pct));
    }

    function hideProgress() {
        refs.progress.hidden = true;
        refs.progressBar.style.width = '0%';
        refs.progressPct.textContent = '0%';
        refs.progressTrack.setAttribute('aria-valuenow', '0');
    }

    function setBusyUI(busy) {
        refs.controls.querySelectorAll('input, select, button').forEach((el) => {
            el.disabled = busy;
        });
        refs.generateBtn.disabled = busy;
        refs.generateBtn.classList.toggle('is-busy', busy);
        refs.generateLabel.textContent = busy ? '正在生成 GIF…' : '生成并预览 GIF';
        refs.cancelBtn.hidden = !busy;
        refs.cancelBtn.disabled = false;
        refs.cancelBtn.textContent = '取消';
        refs.panel.setAttribute('aria-busy', busy ? 'true' : 'false');
        syncPickAvailability(busy);
    }

    function outputSizeFor(video, targetWidth) {
        const sourceWidth = Math.max(1, video.videoWidth || targetWidth);
        const sourceHeight = Math.max(1, video.videoHeight || Math.round((sourceWidth * 9) / 16));
        const width = Math.max(1, Math.min(targetWidth, sourceWidth));
        const height = Math.max(1, Math.round((sourceHeight * width) / sourceWidth));
        return { width, height };
    }

    function writeRangeInputs(startMs, endMs) {
        if (state.mode === 'time') {
            refs.startInput.value = formatClock(startMs);
            refs.endInput.value = formatClock(endMs);
            return;
        }
        const fps = Number(refs.sourceFps.value) || 30;
        const durationMs = state.video ? getDurationMs(state.video) : Infinity;
        const endFrame = Math.min(Math.round((endMs * fps) / 1000), Number.isFinite(durationMs) ? maxEndFrameFor(durationMs, fps) : Number.MAX_SAFE_INTEGER);
        const safeEnd = Math.max(0, endFrame);
        const startFrame = clamp(Math.round((startMs * fps) / 1000), 0, Math.max(0, safeEnd - 1));
        refs.startInput.value = String(startFrame);
        refs.endInput.value = String(safeEnd);
    }

    function convertModeInputs(toMode) {
        const fps = Number(refs.sourceFps.value) || 30;
        const durationMs = state.video ? getDurationMs(state.video) : Infinity;
        const fields = [
            { el: refs.startInput, isEnd: false },
            { el: refs.endInput, isEnd: true },
        ];
        for (const field of fields) {
            const raw = field.el.value.trim();
            if (!raw) continue;
            let ms;
            if (state.mode === 'time') {
                const parsed = parseTimeText(raw);
                if (!parsed.ok) continue;
                ms = parsed.ms;
            } else {
                const value = Number(raw);
                if (!Number.isFinite(value) || value < 0) continue;
                ms = Math.round((value * 1000) / fps);
            }
            if (toMode === 'frame') {
                let frame = Math.round((ms * fps) / 1000);
                if (Number.isFinite(durationMs)) {
                    const maxEnd = Math.max(0, maxEndFrameFor(durationMs, fps));
                    frame = field.isEnd ? clamp(frame, 0, maxEnd) : clamp(frame, 0, Math.max(0, maxEnd - 1));
                } else {
                    frame = Math.max(0, frame);
                }
                field.el.value = String(frame);
            } else {
                field.el.value = formatClock(ms);
            }
        }
    }

    function syncModeUI() {
        const isFrame = state.mode === 'frame';
        refs.modeBtns.forEach((btn) => {
            const active = btn.dataset.mode === state.mode;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        refs.startUnit.textContent = isFrame ? '帧' : '时间';
        refs.endUnit.textContent = isFrame ? '帧' : '时间';
        refs.startInput.setAttribute('inputmode', isFrame ? 'numeric' : 'decimal');
        refs.endInput.setAttribute('inputmode', isFrame ? 'numeric' : 'decimal');
        refs.startInput.setAttribute('placeholder', isFrame ? '帧号，例如 36' : '4:07 或 1:02:03.456');
        refs.endInput.setAttribute('placeholder', isFrame ? '帧号，例如 66' : '4:07 或 1:02:03.456');
        refs.sourceFpsField.hidden = !isFrame;
        refs.settingsGrid.classList.toggle('is-four', isFrame);
        refs.rangeModeHint.textContent = isFrame ? '帧号从 0 开始，结束帧不含在片段内' : '时间可精确到 1 毫秒（0.001 秒）';
    }

    function setMode(nextMode) {
        if (state.generating || nextMode === state.mode || (nextMode !== 'time' && nextMode !== 'frame')) return;
        convertModeInputs(nextMode);
        state.mode = nextMode;
        clearInvalid();
        syncModeUI();
        hideStatus();
        invalidateResult();
        refreshSummary();
    }

    function parseOne(which, video) {
        const durationMs = getDurationMs(video);
        const raw = (which === 'start' ? refs.startInput : refs.endInput).value.trim();
        const label = which === 'start' ? '开始' : '结束';

        if (state.mode === 'time') {
            if (!raw) return { ok: false, error: '请填写' + label + '时间。', field: which };
            const parsed = parseTimeText(raw);
            if (!parsed.ok) {
                return {
                    ok: false,
                    error: label + '时间格式无效。可输入秒数（如 247.5）、分:秒（如 4:07）或 时:分:秒（如 1:02:03.456）。',
                    field: which,
                };
            }
            if (which === 'start' && parsed.ms >= durationMs) {
                return { ok: false, error: '开始时间必须早于视频结束（当前视频时长 ' + formatClock(durationMs) + '）。', field: 'start' };
            }
            if (which === 'end' && parsed.ms > durationMs) {
                return { ok: false, error: '结束时间超出了视频时长（最长 ' + formatClock(durationMs) + '）。', field: 'end' };
            }
            return { ok: true, ms: parsed.ms, durationMs };
        }

        const fps = Number(refs.sourceFps.value);
        if (!Number.isFinite(fps) || fps <= 0) return { ok: false, error: '源帧率设置无效，请重新选择源帧率。', field: 'form' };
        if (!raw) return { ok: false, error: '请填写' + label + '帧号。', field: which };
        const frame = Number(raw);
        if (!Number.isFinite(frame)) return { ok: false, error: '请输入有效的' + label + '帧号。', field: which };
        if (!Number.isInteger(frame)) return { ok: false, error: label + '帧号必须是整数。', field: which };
        if (frame < 0) return { ok: false, error: label + '帧号不能小于 0。', field: which };
        const maxEnd = maxEndFrameFor(durationMs, fps);
        if (maxEnd < 1) return { ok: false, error: '视频时长过短，无法按当前源帧率截取。', field: 'form' };
        if (which === 'start') {
            if (frame >= maxEnd) return { ok: false, error: '开始帧超出了视频范围（当前源帧率下最晚从第 ' + (maxEnd - 1) + ' 帧开始）。', field: 'start' };
        } else if (frame > maxEnd) {
            return { ok: false, error: '结束帧超出了视频范围（当前源帧率下结束帧最多填 ' + maxEnd + '，该帧不含在片段内）。', field: 'end' };
        }
        return { ok: true, ms: Math.round((frame * 1000) / fps), frame, durationMs };
    }

    function parseRange(video) {
        const start = parseOne('start', video);
        if (!start.ok) return start;
        const end = parseOne('end', video);
        if (!end.ok) return end;
        if (end.ms <= start.ms) {
            return {
                ok: false,
                error: state.mode === 'time'
                    ? '结束时间必须晚于开始时间（至少相差 1 毫秒）。'
                    : '结束帧必须大于开始帧（结束帧不包含在片段内）。',
                field: 'end',
            };
        }
        return { ok: true, startMs: start.ms, endMs: end.ms, durationMs: getDurationMs(video) };
    }

    function updateFieldHint(input, hintEl) {
        const raw = input.value.trim();
        if (!raw) {
            hintEl.textContent = '—';
            return;
        }
        if (state.mode === 'time') {
            const parsed = parseTimeText(raw);
            hintEl.textContent = parsed.ok ? formatSecondsHint(parsed.ms) : '—';
            return;
        }
        const value = Number(raw);
        const fps = Number(refs.sourceFps.value);
        if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value) || !Number.isFinite(fps) || fps <= 0) {
            hintEl.textContent = '—';
            return;
        }
        hintEl.textContent = formatClock(Math.round((value * 1000) / fps));
    }

    function refreshSummary() {
        updateFieldHint(refs.startInput, refs.startHint);
        updateFieldHint(refs.endInput, refs.endHint);
        refreshOffsetPreview();
        const video = state.video;
        if (state.mode === 'frame' && video && isUsableVideo(video)) {
            const fps = Number(refs.sourceFps.value);
            if (Number.isFinite(fps) && fps > 0) {
                const maxEnd = Math.max(0, maxEndFrameFor(getDurationMs(video), fps));
                refs.rangeModeHint.textContent = '从 0 开始编号，结束帧不含在内 · 结束最多填 ' + maxEnd;
            }
        } else if (state.mode === 'time') {
            refs.rangeModeHint.textContent = '时间可精确到 1 毫秒（0.001 秒）';
        }
        if (!video || !isUsableVideo(video)) {
            refs.rangeSummary.textContent = '等待有效的起止范围';
            refs.rangeSummary.classList.remove('is-warn');
            return;
        }
        const parsed = parseRange(video);
        if (!parsed.ok) {
            refs.rangeSummary.textContent = '等待有效的起止范围';
            refs.rangeSummary.classList.remove('is-warn');
            return;
        }
        const clipMs = parsed.endMs - parsed.startMs;
        const fps = Number(refs.gifFps.value) || 15;
        const targetWidth = Number(refs.widthSel.value) || 480;
        const count = estimateFrameCount(clipMs, fps);
        const size = outputSizeFor(video, targetWidth);
        const over = count > MAX_GIF_FRAMES || count * size.width * size.height > MAX_GIF_PIXELS;
        let text = '片段 ' + (clipMs / 1000).toFixed(3) + ' 秒 · 将生成 ' + count + ' 帧';
        if (over) text += ' · 超出上限';
        refs.rangeSummary.textContent = text;
        refs.rangeSummary.classList.toggle('is-warn', over);
    }

    function parseOffsetSeconds(raw) {
        const text = String(raw == null ? '' : raw).trim().replace(/\s+/g, '');
        if (!/^\d+(?:\.\d*)?$/.test(text)) return { ok: false };
        const seconds = Number(text);
        if (!Number.isFinite(seconds) || seconds <= 0) return { ok: false };
        const ms = Math.round(seconds * 1000);
        if (!Number.isSafeInteger(ms) || ms <= 0) return { ok: false };
        return { ok: true, ms };
    }

    function currentStartMsForPreview(video) {
        const raw = refs.startInput.value.trim();
        if (!raw) return null;
        if (state.mode === 'time') {
            const parsed = parseTimeText(raw);
            return parsed.ok ? parsed.ms : null;
        }
        const fps = Number(refs.sourceFps.value);
        const value = Number(raw);
        if (!Number.isFinite(fps) || fps <= 0 || !Number.isFinite(value) || value < 0 || !Number.isInteger(value)) return null;
        return Math.round((value * 1000) / fps);
    }

    function refreshOffsetPreview() {
        const video = state.video;
        const preview = refs.offsetPreview;
        if (!video || !isUsableVideo(video)) {
            preview.textContent = '—';
            preview.classList.remove('is-warn');
            return;
        }
        const offset = parseOffsetSeconds(refs.offsetInput.value);
        const startMs = currentStartMsForPreview(video);
        if (!offset.ok || startMs == null) {
            preview.textContent = '—';
            preview.classList.remove('is-warn');
            return;
        }
        const endMs = startMs + offset.ms;
        if (endMs > getDurationMs(video)) {
            preview.textContent = '超出视频时长';
            preview.classList.add('is-warn');
        } else if (endMs <= startMs) {
            preview.textContent = '—';
            preview.classList.remove('is-warn');
        } else {
            preview.textContent = '→ ' + formatClock(endMs);
            preview.classList.remove('is-warn');
        }
    }

    function applyOffset() {
        if (state.generating || state.frameBusy) return;
        const video = state.video;
        if (!isUsableVideo(video)) {
            setStatus('error', '未找到可用的视频画面，请稍后重试。');
            return;
        }
        const startParsed = parseOne('start', video);
        if (!startParsed.ok) {
            markInvalid('start');
            setStatus('error', startParsed.error);
            return;
        }
        const offset = parseOffsetSeconds(refs.offsetInput.value);
        if (!offset.ok) {
            markInvalid('offset');
            setStatus('error', '加时秒数格式无效，请输入至少 0.001 秒的正数（如 2、0.5、3.250）。');
            refs.offsetInput.focus();
            return;
        }
        const durationMs = getDurationMs(video);
        const endMs = startParsed.ms + offset.ms;
        if (endMs > durationMs) {
            markInvalid('offset');
            setStatus('error', '开始时间 + 加时超过了视频时长（视频最长 ' + formatClock(durationMs) + '），请减小加时秒数或调整开始时间。');
            refs.offsetInput.focus();
            return;
        }
        if (state.mode === 'frame') {
            const fps = Number(refs.sourceFps.value);
            const maxEnd = maxEndFrameFor(durationMs, fps);
            const startFrame = startParsed.frame;
            const endFrame = Math.min(Math.round((endMs * fps) / 1000), maxEnd);
            if (endFrame <= startFrame) {
                markInvalid('offset');
                setStatus('error', '加时太短，在当前源帧率下不足 1 帧，请增加加时秒数。');
                refs.offsetInput.focus();
                return;
            }
            refs.endInput.value = String(endFrame);
        } else {
            refs.endInput.value = formatClock(endMs);
        }
        refs.offsetInput.value = (offset.ms / 1000).toFixed(3);
        cleanInvalidFor('end');
        cleanInvalidFor('offset');
        hideStatus();
        invalidateResult();
        refreshSummary();
    }

    function cleanInvalidFor(field) {
        if (field === 'start') refs.startInput.removeAttribute('aria-invalid');
        if (field === 'end') refs.endInput.removeAttribute('aria-invalid');
        if (field === 'offset') refs.offsetInput.removeAttribute('aria-invalid');
    }

    function normalizeRangeInput(input) {
        const raw = input.value.trim();
        if (raw) {
            if (state.mode === 'time') {
                const parsed = parseTimeText(raw);
                if (parsed.ok) {
                    const next = formatClock(parsed.ms);
                    if (input.value !== next) input.value = next;
                }
            } else {
                const value = Number(raw);
                if (Number.isFinite(value)) {
                    const next = String(Math.round(value));
                    if (input.value !== next) input.value = next;
                }
            }
        }
        refreshSummary();
    }

    function resetPreviewUI() {
        refs.previewImg.hidden = true;
        refs.previewImg.removeAttribute('src');
        refs.previewImg.alt = '生成的 GIF 动画预览';
        refs.emptyState.hidden = false;
        refs.stage.classList.remove('has-image');
        refs.stageBadge.hidden = true;
        refs.stageBadge.textContent = '';
        refs.downloadLink.hidden = true;
        refs.downloadLink.removeAttribute('href');
        refs.downloadLink.removeAttribute('download');
        refs.downloadLink.removeAttribute('title');
        refs.resultMeta.textContent = '';
        refs.downloadHint.textContent = '生成后可下载，保存由浏览器自带的下载功能完成';
    }

    function invalidateResult() {
        const oldResult = state.result;
        const oldStill = state.still;
        state.result = null;
        state.still = null;
        if (oldResult && oldResult.url) URL.revokeObjectURL(oldResult.url);
        if (oldStill && oldStill.url) URL.revokeObjectURL(oldStill.url);
        resetPreviewUI();
    }

    function showResult(result) {
        invalidateResult();
        const url = URL.createObjectURL(result.blob);
        state.result = Object.assign({}, result, { url });
        refs.previewImg.src = url;
        refs.previewImg.alt = result.width + '×' + result.height + ' GIF 动画预览，共 ' + result.frameCount + ' 帧';
        refs.previewImg.hidden = false;
        refs.emptyState.hidden = true;
        refs.stage.classList.add('has-image');
        refs.stageBadge.hidden = true;
        refs.downloadLink.href = url;
        refs.downloadLink.download = result.filename;
        refs.downloadLink.title = '下载 ' + result.filename;
        refs.downloadLink.hidden = false;
        refs.resultMeta.textContent = result.width + '×' + result.height + ' · ' + result.frameCount + ' 帧 · ' + result.fps + ' fps · ' + formatBytes(result.blob.size);
        refs.downloadHint.textContent = '已就绪，点击后由浏览器自带的下载功能保存';
    }

    function showStill(still) {
        invalidateResult();
        const url = URL.createObjectURL(still.blob);
        state.still = Object.assign({}, still, { url });
        refs.previewImg.src = url;
        refs.previewImg.alt = still.alt;
        refs.previewImg.hidden = false;
        refs.emptyState.hidden = true;
        refs.stage.classList.add('has-image');
        refs.stageBadge.textContent = still.badge;
        refs.stageBadge.hidden = false;
        refs.resultMeta.textContent = still.meta;
        refs.downloadHint.textContent = '单帧预览不会生成文件；点击“生成并预览 GIF”后可下载动态 GIF';
    }

    function revealPreview(session) {
        const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        requestAnimationFrame(() => {
            if (state.session !== session || !state.panelOpen) return;
            try {
                refs.previewSection.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'nearest' });
            } catch (err) { /* 忽略旧浏览器的滚动参数差异 */ }
        });
    }

    function chooseInitialRange(video) {
        const durationMs = getDurationMs(video);
        const desired = Math.min(2000, durationMs);
        const startMark = state.marks.startMs;
        const endMark = state.marks.endMs;
        if (startMark != null && endMark != null && startMark < durationMs && endMark > startMark && endMark <= durationMs) {
            return { start: startMark, end: endMark };
        }
        if (startMark != null && startMark < durationMs) {
            const start = startMark;
            const end = Math.min(durationMs, start + desired);
            if (end > start) return { start, end };
        }
        if (endMark != null) {
            const end = clamp(endMark, 0, durationMs);
            if (end > 0) return { start: Math.max(0, end - desired), end };
        }
        const current = clamp(Math.round((Number.isFinite(video.currentTime) ? video.currentTime : 0) * 1000), 0, durationMs);
        let start = current;
        let end = Math.min(durationMs, start + desired);
        if (end - start < Math.min(300, desired)) {
            end = durationMs;
            start = Math.max(0, end - desired);
        }
        return { start, end };
    }

    function openPanel(targetVideo) {
        if (state.quickGifBusy) {
            showToast('正在生成 GIF，请稍候…');
            return;
        }
        const explicitVideo = targetVideo && targetVideo.nodeType === 1 ? targetVideo : null;
        const video = explicitVideo ? (isUsableVideo(explicitVideo) ? explicitVideo : null) : pickVideo();
        if (!isUsableVideo(video)) {
            syncLauncher();
            syncToolbar();
            return;
        }
        hideToast();
        syncMarksForLocation();
        if (IS_GENERIC) {
            // 通用站点：每个视频的记录点独立保存在 videoMarks；打开某个视频时把它的记录点复制为编辑会话的 state.marks。
            const marks = getGenericMarks(video);
            state.marks = marks ? { startMs: marks.startMs, endMs: marks.endMs } : { startMs: null, endMs: null };
            state.marksHref = location.href;
            state.marksVideo = video;
        } else if (state.marksVideo && state.marksVideo !== video) {
            // 同一页面有多个视频（如 X 信息流）：别的视频的记录点不能带到这个视频上。
            state.marks = { startMs: null, endMs: null };
            state.marksHref = '';
            state.marksVideo = null;
            updateMarksUI();
            syncPickAvailability(state.generating);
        }
        state.session++;
        state.panelOpen = true;
        state.generating = false;
        state.frameBusy = false;
        // 打开面板就暂停，既方便按当前帧取时间，也避免背后的声音干扰预览。
        if (!video.paused && !video.ended) {
            try { video.pause(); } catch (err) { /* 忽略 */ }
        }
        refreshVideoInfo(video);
        hideStatus();
        hideProgress();
        clearInvalid();
        invalidateResult();
        setBusyUI(false);
        updateMarksUI();

        const range = chooseInitialRange(video);
        writeRangeInputs(range.start, range.end);
        syncModeUI();
        refreshSummary();

        refs.launcher.hidden = true;
        refs.overlay.hidden = false;
        lockScroll(true);
        syncToolbar();
        refs.panel.focus({ preventScroll: true });
    }

    function closePanel() {
        if (!state.panelOpen) return;
        state.panelOpen = false;
        state.generating = false;
        state.frameBusy = false;
        state.session++;
        if (state.currentJob) state.currentJob.ctrl.abort();
        refs.overlay.hidden = true;
        refs.launcher.hidden = true;
        lockScroll(false);
        hideStatus();
        hideProgress();
        clearInvalid();
        setBusyUI(false);
        invalidateResult();
        syncLauncher();
        syncToolbar();
        // B站/AcFun 回到右下角悬浮按钮；Age动漫/通用站点回到嵌入工具条的“编辑 GIF”。
        let focusTarget = !refs.launcher.hidden ? refs.launcher : (refs.toolbar.hidden ? null : refs.tbOpenEditor);
        if (!focusTarget && IS_GENERIC) {
            const entry = findGenericToolbarForVideo(state.video);
            if (entry) focusTarget = entry.ui.tbOpenEditor;
        }
        if (focusTarget) {
            try { focusTarget.focus({ preventScroll: true }); } catch (err) { /* 忽略焦点恢复失败 */ }
        }
    }

    function setEndpointMs(target, ms) {
        const video = state.video;
        const durationMs = getDurationMs(video);
        const fps = Number(refs.sourceFps.value) || 30;
        const input = target === 'start' ? refs.startInput : refs.endInput;
        if (state.mode === 'time') {
            input.value = formatClock(clamp(ms, 0, durationMs));
        } else {
            const maxEnd = Math.max(0, maxEndFrameFor(durationMs, fps));
            let frame = Math.round((ms * fps) / 1000);
            frame = target === 'start' ? clamp(frame, 0, Math.max(0, maxEnd - 1)) : clamp(frame, 0, maxEnd);
            input.value = String(frame);
        }
        input.removeAttribute('aria-invalid');
        hideStatus();
        invalidateResult();
        refreshSummary();
    }

    function applyPick(target, pick) {
        if (state.generating || state.frameBusy || (target !== 'start' && target !== 'end')) return;
        const video = state.video;
        if (!isUsableVideo(video)) return;
        let ms = null;
        if (pick === 'current') {
            // “当前”始终指打开编辑页时暂停的那个视频（多视频页面不能再用 pickVideo 换成别的视频）。
            ms = clamp(Math.round((Number.isFinite(video.currentTime) ? video.currentTime : 0) * 1000), 0, getDurationMs(video));
        } else if (pick === 'recordStart' || pick === 'recordEnd') {
            ms = pick === 'recordStart' ? state.marks.startMs : state.marks.endMs;
            if (ms == null) return;
        } else if (pick === 'videoStart') {
            ms = 0;
        } else if (pick === 'videoEnd') {
            ms = getDurationMs(video);
        } else {
            return;
        }
        ms = clamp(ms, 0, getDurationMs(state.video));
        setEndpointMs(target, ms);
    }

    /* ---------------------------------------------------------------------
     * 逐帧截取、压缩与生成
     * ------------------------------------------------------------------- */

    function abortError() {
        const err = new Error('已取消');
        err.name = 'AbortError';
        return err;
    }

    function throwIfAborted(signal) {
        if (signal && signal.aborted) throw abortError();
    }

    function afterPaint(signal, frameCount) {
        let left = frameCount || 2;
        return new Promise((resolve, reject) => {
            const step = () => {
                left -= 1;
                if (left > 0) {
                    requestAnimationFrame(step);
                    return;
                }
                if (signal && signal.aborted) reject(abortError());
                else resolve();
            };
            requestAnimationFrame(step);
        });
    }

    function waitForLoadedFrame(video, signal) {
        if (video.readyState >= 2 && video.videoWidth > 0) return Promise.resolve();
        return new Promise((resolve, reject) => {
            let settled = false;
            let timer = null;
            const cleanup = () => {
                video.removeEventListener('loadeddata', onLoaded);
                if (signal) signal.removeEventListener('abort', onAbort);
                if (timer) clearTimeout(timer);
            };
            const finish = (err) => {
                if (settled) return;
                settled = true;
                cleanup();
                if (err) reject(err);
                else resolve();
            };
            const onLoaded = () => finish();
            const onAbort = () => finish(abortError());
            video.addEventListener('loadeddata', onLoaded, { once: true });
            if (signal) signal.addEventListener('abort', onAbort, { once: true });
            timer = setTimeout(() => finish(new Error('视频画面尚未加载完成，请稍后重试。')), 10000);
        });
    }

    async function seekAndPaint(video, timeSec, signal) {
        throwIfAborted(signal);
        const target = clamp(timeSec, 0, Math.max(0, video.duration - 0.001));
        if (Math.abs(video.currentTime - target) > 0.0005) {
            await new Promise((resolve, reject) => {
                let settled = false;
                let timer = null;
                const cleanup = () => {
                    video.removeEventListener('seeked', onSeeked);
                    if (signal) signal.removeEventListener('abort', onAbort);
                    if (timer) clearTimeout(timer);
                };
                const finish = (err) => {
                    if (settled) return;
                    settled = true;
                    cleanup();
                    if (err) reject(err);
                    else resolve();
                };
                const onSeeked = () => finish();
                const onAbort = () => finish(abortError());
                video.addEventListener('seeked', onSeeked, { once: true });
                if (signal) signal.addEventListener('abort', onAbort, { once: true });
                timer = setTimeout(() => finish(new Error('视频跳转超时，请检查网络后重试。')), 15000);
                try {
                    video.currentTime = target;
                } catch (err) {
                    finish(new Error('无法跳转到所选时间。'));
                }
            });
        }
        // seeked 后再等一帧，让新画面真正呈现到 <video>，再交给 canvas。
        // 每帧少等一帧约省 16ms，10 秒 150 帧能省 2 秒多；150 帧 1080p H.264 实测无重帧/丢帧。
        await afterPaint(signal, 1);
        throwIfAborted(signal);
    }

    async function restoreVideo(video, originalTime, wasPlaying) {
        try { video.pause(); } catch (err) { /* 忽略 */ }
        try {
            if (video.isConnected) {
                const maxTime = Math.max(0, (Number.isFinite(video.duration) ? video.duration : 0) - 0.001);
                const target = clamp(Number(originalTime) || 0, 0, maxTime);
                if (Math.abs(video.currentTime - target) > 0.002) {
                    await new Promise((resolve) => {
                        let settled = false;
                        let timer = null;
                        const finish = () => {
                            if (settled) return;
                            settled = true;
                            video.removeEventListener('seeked', finish);
                            if (timer) clearTimeout(timer);
                            resolve();
                        };
                        timer = setTimeout(finish, 3000);
                        video.addEventListener('seeked', finish, { once: true });
                        try { video.currentTime = target; } catch (err) { finish(); }
                    });
                }
            }
        } catch (err) { /* 恢复播放位置失败不打断主流程 */ }
        if (wasPlaying && video.isConnected) {
            try {
                const promise = video.play();
                if (promise && typeof promise.catch === 'function') promise.catch(() => {});
            } catch (err) { /* 自动播放可能受策略限制 */ }
        }
    }

    async function drawFrameToCanvas(ctx, video, outW, outH) {
        if (typeof createImageBitmap === 'function') {
            let bitmap = null;
            try {
                // 先让浏览器在后台缩放到目标尺寸再贴到画布，比 drawImage(video, …) 在软件渲染下逐帧缩放快。
                bitmap = await createImageBitmap(video, { resizeWidth: outW, resizeHeight: outH, resizeQuality: 'medium' });
                ctx.drawImage(bitmap, 0, 0);
                return;
            } catch (err) {
                // 某些浏览器不支持从 <video> 创建带缩放选项的 ImageBitmap，回退到普通 drawImage。
            } finally {
                if (bitmap) bitmap.close();
            }
        }
        ctx.drawImage(video, 0, 0, outW, outH);
    }

    async function captureGif(options) {
        const { video, startMs, endMs, gifFps, outW, outH, dither, signal, onProgress } = options;
        const clipMs = endMs - startMs;
        const frameCount = estimateFrameCount(clipMs, gifFps);
        const canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
        if (!ctx) throw new Error('无法创建画布，请更换 Chrome 版本后重试。');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';

        const rawFrames = new Array(frameCount);
        const maxTime = Math.max(0, video.duration - 0.001);
        for (let i = 0; i < frameCount; i++) {
            throwIfAborted(signal);
            onProgress(0.03 + 0.68 * (i / frameCount), '正在截取第 ' + (i + 1) + ' / ' + frameCount + ' 帧…');
            const timeSec = clamp((startMs + (clipMs * i) / frameCount) / 1000, 0, maxTime);
            await seekAndPaint(video, timeSec, signal);
            await drawFrameToCanvas(ctx, video, outW, outH);
            let image;
            try {
                image = ctx.getImageData(0, 0, outW, outH);
            } catch (err) {
                if (err && (err.name === 'SecurityError' || /tainted|cross-origin/i.test(String(err.message || '')))) {
                    throw new Error('浏览器不允许读取这个视频的画面（可能受跨域或版权保护限制）。');
                }
                throw new Error('无法读取当前视频画面：' + (err && err.message ? err.message : '未知错误'));
            }
            rawFrames[i] = image.data;
            onProgress(0.03 + 0.68 * ((i + 1) / frameCount), '正在截取第 ' + (i + 1) + ' / ' + frameCount + ' 帧…');
        }

        const pixelCount = outW * outH;
        onProgress(0.72, '正在分析画面颜色…');
        await afterPaint(signal);
        throwIfAborted(signal);
        // 留一个调色板索引给帧间透明色（最多 255 个实际颜色）。
        const palette = buildPalette(rawFrames, pixelCount, 255);

        onProgress(0.8, '正在映射调色板…');
        await afterPaint(signal);
        throwIfAborted(signal);
        const lut = buildLut(palette);
        const indexedFrames = new Array(frameCount);
        for (let i = 0; i < frameCount; i++) {
            if ((i & 7) === 0) throwIfAborted(signal);
            indexedFrames[i] = mapFrame(rawFrames[i], outW, outH, palette, lut, dither);
            rawFrames[i] = null;
        }
        throwIfAborted(signal);

        onProgress(0.88, '正在压缩帧间变化…');
        await afterPaint(signal);
        throwIfAborted(signal);
        const transparentIndex = applyFrameDelta(indexedFrames, pixelCount, palette, FRAME_DELTA_TOLERANCE);

        const delays = buildDelays(clipMs, frameCount);
        onProgress(0.92, '正在编码 GIF…');
        await afterPaint(signal);
        throwIfAborted(signal);
        const bytes = encodeGif(indexedFrames, outW, outH, palette, delays, transparentIndex);
        throwIfAborted(signal);
        let totalCs = 0;
        for (let i = 0; i < delays.length; i++) totalCs += delays[i];
        return { bytes, width: outW, height: outH, frameCount, durationMs: totalCs * 10 };
    }

    function userFacingError(err) {
        const message = err && err.message ? String(err.message) : '未知错误';
        if (err && (err.name === 'SecurityError' || /cross-origin|tainted/i.test(message))) {
            return '浏览器不允许读取这个视频的画面（可能受跨域或版权保护限制）。';
        }
        return '生成失败：' + message;
    }

    function cancelGeneration() {
        const job = state.currentJob;
        if (!job) return;
        refs.cancelBtn.disabled = true;
        refs.cancelBtn.textContent = '正在取消…';
        job.ctrl.abort();
    }

    function editSignature() {
        return [
            state.mode,
            refs.sourceFps.value,
            refs.startInput.value,
            refs.endInput.value,
            refs.offsetInput.value,
            refs.widthSel.value,
            refs.gifFps.value,
            refs.dither.checked ? '1' : '0',
        ].join('|');
    }

    async function previewSingleFrame(which) {
        if (state.generating || state.frameBusy || !state.panelOpen || (which !== 'start' && which !== 'end')) return;
        const mySession = state.session;
        const video = state.video;
        if (!isUsableVideo(video)) {
            setStatus('error', '未找到可用的视频画面，请稍后重试。');
            return;
        }
        const parsed = parseOne(which, video);
        if (!parsed.ok) {
            markInvalid(parsed.field);
            setStatus('error', parsed.error);
            if (parsed.field === 'start' || parsed.field === 'end') {
                (parsed.field === 'start' ? refs.startInput : refs.endInput).focus();
            }
            return;
        }
        clearInvalid();
        const label = which === 'start' ? '开始' : '结束';
        const loadingText = '正在读取' + label + '时间对应的单帧画面…';
        const signature = editSignature();
        const triggerBtn = refs.peekBtns.find((btn) => btn.dataset.preview === which) || null;
        const myFrame = parsed.frame;

        state.frameBusy = true;
        refs.generateBtn.disabled = true;
        refs.peekBtns.forEach((btn) => { btn.disabled = true; });
        setStatus('info', loadingText);
        try {
            if (state.job && state.job.done) await state.job.done;
            if (!state.panelOpen || state.session !== mySession) return;

            const job = { ctrl: new AbortController(), done: null, session: mySession };
            let releaseDone;
            job.done = new Promise((resolve) => { releaseDone = resolve; });
            state.job = job;
            state.currentJob = job;

            let originalTime = 0;
            let wasPlaying = false;
            let pausedByUs = false;
            let stillBlob = null;
            let stillSize = null;
            let failure = null;
            try {
                originalTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
                wasPlaying = !video.paused && !video.ended;
                try {
                    video.pause();
                } catch (err) {
                    throw new Error('无法暂停视频，请先手动暂停后重试。');
                }
                pausedByUs = true;
                await waitForLoadedFrame(video, job.ctrl.signal);
                throwIfAborted(job.ctrl.signal);

                const targetSec = clamp(parsed.ms / 1000, 0, Math.max(0, video.duration - 0.001));
                await seekAndPaint(video, targetSec, job.ctrl.signal);
                const targetWidth = Number(refs.widthSel.value) || 480;
                const size = outputSizeFor(video, targetWidth);
                const canvas = document.createElement('canvas');
                canvas.width = size.width;
                canvas.height = size.height;
                const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
                if (!ctx) throw new Error('无法创建画布，请更换 Chrome 版本后重试。');
                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = 'high';
                ctx.drawImage(video, 0, 0, size.width, size.height);
                const blob = await new Promise((resolve, reject) => {
                    try {
                        canvas.toBlob((result) => {
                            if (result) resolve(result);
                            else reject(new Error('无法导出单帧画面。'));
                        }, 'image/png');
                    } catch (err) {
                        reject(new Error('无法导出单帧画面：' + (err && err.message ? err.message : '未知错误')));
                    }
                });
                if (!blob || !blob.size) throw new Error('无法导出单帧画面。');
                throwIfAborted(job.ctrl.signal);
                stillBlob = blob;
                stillSize = size;
            } catch (err) {
                if (state.session === mySession && state.panelOpen) {
                    if (err && err.name === 'AbortError') {
                        failure = { kind: 'info', text: '已取消单帧预览。' };
                    } else {
                        console.error('[Bili GIF]', err);
                        failure = { kind: 'error', text: userFacingError(err) };
                    }
                }
            } finally {
                if (pausedByUs && video.isConnected) {
                    try { await restoreVideo(video, originalTime, wasPlaying); } catch (err) { /* 忽略恢复异常 */ }
                }
                if (state.job === job) state.job = null;
                if (state.currentJob === job) state.currentJob = null;
                releaseDone();
            }

            if (!state.panelOpen || state.session !== mySession) return;
            const stillValid = !!stillBlob && editSignature() === signature;
            if (stillValid) {
                const timeText = formatClock(parsed.ms);
                const frameText = myFrame != null ? '第 ' + myFrame + ' 帧 · ' : '';
                hideStatus();
                showStill({
                    blob: stillBlob,
                    width: stillSize.width,
                    height: stillSize.height,
                    badge: '单帧预览 · ' + label + ' · ' + frameText + timeText,
                    meta: stillSize.width + '×' + stillSize.height + ' · 单帧 PNG',
                    alt: label + '时间 ' + timeText + ' 的单帧预览',
                });
                revealPreview(mySession);
            } else if (failure) {
                setStatus(failure.kind, failure.text);
            } else if (editSignature() !== signature) {
                hideStatus();
            }
        } catch (outerErr) {
            if (state.session === mySession && state.panelOpen) {
                console.error('[Bili GIF]', outerErr);
                setStatus('error', userFacingError(outerErr));
            }
        } finally {
            if (state.session === mySession && state.panelOpen) {
                state.frameBusy = false;
                refs.generateBtn.disabled = false;
                refs.peekBtns.forEach((btn) => { btn.disabled = false; });
                if (!shadow.activeElement) {
                    try { (triggerBtn || refs.generateBtn).focus({ preventScroll: true }); } catch (err) { /* 忽略 */ }
                }
            }
        }
    }

    async function generate() {
        if (state.generating || state.frameBusy || !state.panelOpen) return;
        const mySession = state.session;
        state.generating = true;
        try {
            // 如果上一次生成（已关闭的面板）还在恢复播放位置，先等它收尾，避免抢同一个 <video>。
            if (state.job && state.job.done) await state.job.done;
            if (!state.panelOpen || state.session !== mySession) return;

            hideStatus();
            // 生成必须针对打开编辑页时选中的那个视频；多视频页面（如 X 信息流）里 pickVideo 可能选中别的视频。
            const video = state.video;
            if (!isUsableVideo(video)) {
                setStatus('error', '未找到可用的视频画面，请等待视频加载后再试。');
                return;
            }
            if (video !== state.video) refreshVideoInfo(video);
            invalidateResult();

            const parsed = parseRange(video);
            if (!parsed.ok) {
                markInvalid(parsed.field);
                setStatus('error', parsed.error);
                refreshSummary();
                return;
            }
            clearInvalid();

            const gifFps = Number(refs.gifFps.value);
            const targetWidth = Number(refs.widthSel.value);
            const dither = !!refs.dither.checked;
            if (!Number.isFinite(gifFps) || gifFps <= 0 || !Number.isFinite(targetWidth) || targetWidth <= 0) {
                setStatus('error', '输出设置无效，请重新选择 GIF 帧率和宽度。');
                return;
            }
            const clipMs = parsed.endMs - parsed.startMs;
            const frameCount = estimateFrameCount(clipMs, gifFps);
            if (frameCount > MAX_GIF_FRAMES) {
                setStatus('error', '片段过长：按 ' + gifFps + ' fps 会生成 ' + frameCount + ' 帧，超过上限 ' + MAX_GIF_FRAMES + ' 帧。请缩短片段或降低 GIF 帧率。');
                refreshSummary();
                return;
            }
            const size = outputSizeFor(video, targetWidth);
            if (frameCount * size.width * size.height > MAX_GIF_PIXELS) {
                setStatus('error', '输出规模过大：' + size.width + '×' + size.height + ' 共 ' + frameCount + ' 帧。请降低输出宽度、GIF 帧率或缩短片段。');
                refreshSummary();
                return;
            }

            const job = { ctrl: new AbortController(), done: null, session: mySession };
            let releaseDone;
            job.done = new Promise((resolve) => { releaseDone = resolve; });
            state.job = job;
            state.currentJob = job;

            let originalTime = 0;
            let wasPlaying = false;
            let pausedByUs = false;
            let completed = null;
            let failure = null;
            try {
                setBusyUI(true);
                showProgress(0, '准备截取…');
                await afterPaint(null);
                if (state.session !== mySession || !state.panelOpen) throw abortError();
                throwIfAborted(job.ctrl.signal);

                originalTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
                wasPlaying = !video.paused && !video.ended;
                try {
                    video.pause();
                } catch (err) {
                    throw new Error('无法暂停视频，请先手动暂停后重试。');
                }
                pausedByUs = true;
                await waitForLoadedFrame(video, job.ctrl.signal);

                const captured = await captureGif({
                    video,
                    startMs: parsed.startMs,
                    endMs: parsed.endMs,
                    gifFps,
                    outW: size.width,
                    outH: size.height,
                    dither,
                    signal: job.ctrl.signal,
                    onProgress: (fraction, text) => {
                        if (state.session === mySession && state.panelOpen) showProgress(fraction, text);
                    },
                });
                throwIfAborted(job.ctrl.signal);
                if (state.session !== mySession || !state.panelOpen) throw abortError();

                const blob = new Blob([captured.bytes], { type: 'image/gif' });
                if (!blob.size) throw new Error('生成的 GIF 为空，请重试。');
                completed = {
                    blob,
                    filename: makeFilename(getVideoTitle(), parsed.startMs, parsed.endMs),
                    width: size.width,
                    height: size.height,
                    frameCount,
                    fps: gifFps,
                    durationMs: captured.durationMs,
                };
            } catch (err) {
                if (state.session === mySession && state.panelOpen) {
                    if ((err && err.name === 'AbortError') || job.ctrl.signal.aborted) {
                        failure = { kind: 'info', text: '已取消生成。' };
                    } else {
                        console.error('[Bili GIF]', err);
                        failure = { kind: 'error', text: userFacingError(err) };
                    }
                }
            } finally {
                if (pausedByUs && video.isConnected) {
                    try { await restoreVideo(video, originalTime, wasPlaying); } catch (err) { /* 忽略恢复异常 */ }
                }
                if (state.job === job) state.job = null;
                if (state.currentJob === job) state.currentJob = null;
                releaseDone();
                if (state.session === mySession && state.panelOpen) {
                    if (completed && job.ctrl.signal.aborted) {
                        completed = null;
                        failure = { kind: 'info', text: '已取消生成。' };
                    }
                    hideProgress();
                    setBusyUI(false);
                    // 生成按钮在忙碌期间被禁用会丢失焦点；结束后把焦点拉回面板，键盘操作和 Esc 才不会落到页面上。
                    if (!shadow.activeElement) {
                        try { refs.generateBtn.focus({ preventScroll: true }); } catch (err) { /* 忽略 */ }
                    }
                    if (completed) {
                        showResult(completed);
                        setStatus('ok', 'GIF 已生成，可在下方预览并下载。');
                        revealPreview(mySession);
                    } else if (failure) {
                        setStatus(failure.kind, failure.text);
                    }
                }
            }
        } catch (outerErr) {
            if (state.session === mySession && state.panelOpen) {
                console.error('[Bili GIF]', outerErr);
                setStatus('error', userFacingError(outerErr));
            }
        } finally {
            if (state.session === mySession && state.panelOpen) state.generating = false;
        }
    }

    /* ---------------------------------------------------------------------
     * 交互绑定
     * ------------------------------------------------------------------- */

    function getFocusable() {
        const nodes = refs.panel.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])');
        return Array.from(nodes).filter((el) => !el.hidden && el.getClientRects().length > 0);
    }

    function handleOverlayKeydown(event) {
        event.stopPropagation();
        if (event.key === 'Escape') {
            event.preventDefault();
            closePanel();
            return;
        }
        if (event.key !== 'Tab') return;
        const focusables = getFocusable();
        if (!focusables.length) {
            event.preventDefault();
            refs.panel.focus();
            return;
        }
        const active = shadow.activeElement;
        const index = focusables.indexOf(active);
        if (event.shiftKey) {
            if (index <= 0) {
                event.preventDefault();
                focusables[focusables.length - 1].focus();
            }
        } else if (index === -1 || index === focusables.length - 1) {
            event.preventDefault();
            focusables[0].focus();
        }
    }

    function handleRangeInput(event) {
        const input = event.currentTarget;
        input.removeAttribute('aria-invalid');
        hideStatus();
        invalidateResult();
        refreshSummary();
    }

    function handleRangeBlur(event) {
        normalizeRangeInput(event.currentTarget);
    }

    function handleRangeKeydown(event) {
        if (event.key === 'Enter' && !event.isComposing) {
            event.preventDefault();
            if (!state.generating && !state.frameBusy) refs.generateBtn.click();
        }
    }

    function handleOffsetInput() {
        refs.offsetInput.removeAttribute('aria-invalid');
        hideStatus();
        refreshOffsetPreview();
    }

    function handleOffsetKeydown(event) {
        if (event.key === 'Enter' && !event.isComposing) {
            event.preventDefault();
            if (!state.generating && !state.frameBusy) applyOffset();
        }
    }

    function handleSettingsChange() {
        hideStatus();
        clearInvalid();
        invalidateResult();
        refreshSummary();
    }

    function init() {
        refs.launcher.addEventListener('click', () => openPanel());
        refs.closeBtn.addEventListener('click', closePanel);
        refs.generateBtn.addEventListener('click', () => { void generate(); });
        refs.cancelBtn.addEventListener('click', cancelGeneration);

        refs.modeBtns.forEach((btn) => {
            btn.addEventListener('click', () => setMode(btn.dataset.mode));
        });
        refs.pickBtns.forEach((btn) => {
            btn.addEventListener('click', () => applyPick(btn.dataset.target, btn.dataset.pick));
        });
        refs.peekBtns.forEach((btn) => {
            btn.addEventListener('click', () => { void previewSingleFrame(btn.dataset.preview); });
        });
        [refs.startInput, refs.endInput].forEach((input) => {
            input.addEventListener('input', handleRangeInput);
            input.addEventListener('blur', handleRangeBlur);
            input.addEventListener('keydown', handleRangeKeydown);
        });
        refs.offsetInput.addEventListener('input', handleOffsetInput);
        refs.offsetInput.addEventListener('keydown', handleOffsetKeydown);
        refs.applyOffsetBtn.addEventListener('click', applyOffset);
        [refs.gifFps, refs.widthSel, refs.sourceFps, refs.dither].forEach((control) => {
            control.addEventListener('change', handleSettingsChange);
        });

        refs.tbRecordStart.addEventListener('click', () => recordPoint('start'));
        refs.tbRecordEnd.addEventListener('click', () => recordPoint('end'));
        refs.tbSpeedBtns.forEach((btn) => {
            btn.addEventListener('click', () => {
                applyPlaybackRate(refs, pickVideo(), Number(btn.dataset.rate));
            });
        });
        refs.tbOpenEditor.addEventListener('click', () => openPanel());

        refs.downloadLink.addEventListener('click', () => {
            if (!state.result) return;
            refs.downloadHint.textContent = '已交给浏览器下载，请留意 Chrome 的下载记录';
        });

        // 阻止页面自己的点击/快捷键处理干扰面板（不阻止链接的原生下载和表单默认行为）。
        refs.overlay.addEventListener('click', (event) => {
            if (event.target === refs.overlay) closePanel();
            event.stopPropagation();
        });
        ['dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'contextmenu', 'touchstart', 'touchend'].forEach((type) => {
            refs.overlay.addEventListener(type, (event) => { event.stopPropagation(); });
        });
        refs.overlay.addEventListener('keydown', handleOverlayKeydown);

        // 播放器下方的记录点工具条：不触发页面自己的点击/键盘处理，但保留按钮默认行为。
        refs.toolbar.addEventListener('click', (event) => { event.stopPropagation(); });
        ['dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'contextmenu', 'touchstart', 'touchend'].forEach((type) => {
            refs.toolbar.addEventListener(type, (event) => { event.stopPropagation(); });
        });
        refs.toolbar.addEventListener('keydown', (event) => { event.stopPropagation(); });
        refs.toolbar.addEventListener('keyup', (event) => { event.stopPropagation(); });

        window.addEventListener('resize', scheduleToolbarSync, { passive: true });
        document.addEventListener('fullscreenchange', scheduleToolbarSync);
        document.addEventListener('webkitfullscreenchange', scheduleToolbarSync);
        document.addEventListener('ratechange', () => {
            if (!IS_GENERIC) scheduleToolbarSync();
        }, true);
        if (window.visualViewport) window.visualViewport.addEventListener('resize', scheduleToolbarSync, { passive: true });

        if (IS_AGEDM_PLAYER) {
            // 跨域播放器 iframe：工具条就是主入口，不再放会盖住播放器控制键的右下角悬浮按钮。
            refs.toolbar.classList.add('is-embed');
            window.addEventListener('message', handleAgedmMetaMessage);
            if (window.parent !== window) {
                try { window.parent.postMessage({ source: 'bili-gif-studio', type: 'agedm-ready' }, '*'); } catch (err) { /* 忽略 */ }
            }
        }
        if (IS_AGEDM_TOP) {
            window.addEventListener('message', (event) => {
                const data = event.data;
                if (!data || data.source !== 'bili-gif-studio' || data.type !== 'agedm-ready') return;
                const iframe = document.getElementById('iframeForVideo');
                if (iframe && event.source === iframe.contentWindow && agedmFrameHost(iframe) === 'm3u8.wuzhoupai.com') postAgedmMeta(iframe);
            });
        }
        if (IS_GENERIC) {
            // 通用站点：不监听/不拦截 contextmenu，原生右键菜单保持原样；视频加载/播放/窗口变化时快速同步每个视频自己的嵌入工具条。
            const refreshGenericBars = () => {
                syncGenericToolbars();
                syncLauncher();
            };
            ['loadedmetadata', 'loadeddata', 'canplay', 'play', 'ratechange'].forEach((type) => {
                document.addEventListener(type, refreshGenericBars, true);
            });
            window.addEventListener('resize', refreshGenericBars, { passive: true });
        }

        syncModeUI();
        updateMarksUI();
        syncPickAvailability(false);
        resetPreviewUI();
        syncGenericToolbars();
        syncLauncher();
        syncToolbar();
        syncAgedmTop();
        window.setInterval(() => {
            syncGenericToolbars();
            syncLauncher();
            syncToolbar();
            syncAgedmTop();
        }, 1000);
    }

    if (globalThis.__BILI_GIF_TEST__) {
        globalThis.__BILI_GIF_TEST_API__ = {
            buildPalette,
            buildLut,
            mapFrame,
            applyFrameDelta,
            buildDelays,
            encodeGif,
            formatClock,
            formatStamp,
            parseTimeText,
            makeFilename,
            estimateFrameCount,
            maxEndFrameFor,
        };
    }

        init();
    }

    if (IS_GENERIC && !globalThis.__BILI_GIF_TEST__) {
        // 通用站点按需启动：只在页面真的出现 <video> 时才构建整套 UI，避免在每个无视频网页/广告 iframe 里白建 DOM、监听器和定时器。
        if (document.querySelector('video')) {
            bootstrap();
        } else {
            const mediaEvents = ['loadedmetadata', 'loadeddata', 'canplay', 'play'];
            const startOnVideo = () => {
                mediaEvents.forEach((type) => document.removeEventListener(type, startOnVideo, true));
                bootstrap();
            };
            mediaEvents.forEach((type) => document.addEventListener(type, startOnVideo, { capture: true, once: true }));
        }
    } else {
        bootstrap();
    }
})();
