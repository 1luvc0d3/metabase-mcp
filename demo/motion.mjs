// Motion graphics for the demo video, written as code: each animated card is an HTML page with
// CSS animations, rendered frame by frame in Chromium (Playwright) and encoded with ffmpeg. The
// terminal and browser takes are composited onto an animated stage with a caption band and a
// callout, and the assembler cross-fades between clips.
//
// Rendering is deterministic: every animation on the page is paused and seeked to each frame's
// time before the screenshot, and pages can define window.seek(t) for anything CSS can't do
// (the typed install command). No timers run, so slow machines produce the same frames.

import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { writeEvents } from './audio.mjs';
import { run } from './lib.mjs';

/** DEMO_FORMAT=vertical lays everything out for 9:16 shorts (shorts.mjs sets it). */
export const VERTICAL = process.env.DEMO_FORMAT === 'vertical';
export const W = VERTICAL ? 1080 : 1920;
export const H = VERTICAL ? 1920 : 1080;
export const FPS = 30;

/**
 * Where takes sit on the stage. Terminal takes are recorded at exactly this size (no scaling).
 * Vertical: a tall terminal between a title header and the callout band.
 */
export const BOX = VERTICAL ? { x: 30, y: 360, w: 1020, h: 1240, radius: 22 } : { x: 160, y: 44, w: 1600, h: 900, radius: 16 };

const SANS = `-apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, Roboto, 'Helvetica Neue', Arial, sans-serif`;
const MONO = `ui-monospace, SFMono-Regular, Menlo, Consolas, 'DejaVu Sans Mono', monospace`;
const C = {
  bg: '#0d0d14',
  text: '#f4f4f5',
  dim: '#a1a1aa',
  faint: '#71717a',
  accent: '#a78bfa',
  accent2: '#60a5fa',
  ok: '#4ade80',
};

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The shared backdrop: dark, two slow-drifting colour glows and a faint dot grid. 10s loop. */
const BACKDROP_CSS = `
  * { box-sizing: border-box; }
  html, body { margin: 0; width: ${W}px; height: ${H}px; overflow: hidden; background: ${C.bg};
    color: ${C.text}; font-family: ${SANS}; -webkit-font-smoothing: antialiased; }
  .backdrop { position: absolute; inset: 0; overflow: hidden; }
  .glow { position: absolute; border-radius: 50%; filter: blur(120px); opacity: .55; }
  .g1 { width: 900px; height: 900px; left: -200px; top: -300px; background: #6d28d9;
    animation: drift1 10s ease-in-out infinite; }
  .g2 { width: 800px; height: 800px; right: -250px; bottom: -350px; background: #1d4ed8;
    animation: drift2 10s ease-in-out infinite; }
  .grid { position: absolute; inset: 0; opacity: .22;
    background-image: radial-gradient(#ffffff22 1.2px, transparent 1.2px); background-size: 36px 36px; }
  @keyframes drift1 { 0%,100% { transform: translate(0,0) scale(1); } 50% { transform: translate(260px,140px) scale(1.15); } }
  @keyframes drift2 { 0%,100% { transform: translate(0,0) scale(1.1); } 50% { transform: translate(-240px,-120px) scale(.95); } }
  @keyframes up { from { opacity: 0; transform: translateY(40px); } to { opacity: 1; transform: none; } }
  @keyframes fade { from { opacity: 0; } to { opacity: 1; } }
  @keyframes pop { 0% { opacity: 0; transform: scale(.85); } 70% { opacity: 1; transform: scale(1.04); } 100% { opacity: 1; transform: none; } }
  @keyframes slideIn { from { opacity: 0; transform: translateX(-80px); } to { opacity: 1; transform: none; } }
  @keyframes reveal { from { clip-path: inset(0 0 100% 0); transform: translateY(30px); } to { clip-path: inset(0 0 0 0); transform: none; } }
  @keyframes grow { from { transform: scaleX(0); } to { transform: scaleX(1); } }
  @keyframes blink { 0%,49% { opacity: 1; } 50%,100% { opacity: 0; } }
  .anim { animation-fill-mode: both; }
`;

const page = (body, { css = '', script = '' } = {}) => `<!doctype html><html><head><meta charset="utf-8"><style>${BACKDROP_CSS}${css}</style></head>
<body><div class="backdrop"><div class="glow g1"></div><div class="glow g2"></div><div class="grid"></div></div>${body}
<script>${script}</script></body></html>`;

const anim = (name, delay, dur = 0.6, ease = 'cubic-bezier(.2,.8,.2,1)') =>
  `animation: ${name} ${dur}s ${ease} ${delay}s both;`;

/**
 * Render an HTML page to an MP4, frame by frame. Pauses every animation, then for each frame sets
 * its currentTime (and calls window.seek(t) if the page has one) before taking the screenshot.
 */
export async function renderHtml(browser, html, seconds, out) {
  const p = await browser.newPage({ viewport: { width: W, height: H } });
  try {
    await p.setContent(html, { waitUntil: 'load' });
    await p.evaluate(() => document.fonts.ready);
    const ff = spawn(
      'ffmpeg',
      ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'png', '-i', '-',
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-an', out],
      { stdio: ['pipe', 'ignore', 'inherit'] },
    );
    const done = new Promise((resolve, reject) => {
      ff.on('error', reject);
      ff.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code} rendering ${out}`))));
    });
    const frames = Math.round(seconds * FPS);
    for (let f = 0; f < frames; f++) {
      await p.evaluate((t) => {
        for (const a of document.getAnimations()) {
          a.pause();
          a.currentTime = t * 1000;
        }
        if (typeof window.seek === 'function') window.seek(t);
      }, f / FPS);
      const png = await p.screenshot({ type: 'png' });
      if (!ff.stdin.write(png)) await new Promise((r) => ff.stdin.once('drain', r));
    }
    ff.stdin.end();
    await done;
    return out;
  } finally {
    await p.close();
  }
}

/** Screenshot a static page (transparent where the page has no background). */
async function renderStill(browser, html, out, { width = W, height = H, transparent = true } = {}) {
  const p = await browser.newPage({ viewport: { width, height } });
  try {
    await p.setContent(html, { waitUntil: 'load' });
    await p.evaluate(() => document.fonts.ready);
    await p.screenshot({ path: out, omitBackground: transparent });
    return out;
  } finally {
    await p.close();
  }
}

const overlayPage = (body, css = '') => `<!doctype html><html><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; }
  html, body { margin: 0; width: ${W}px; height: ${H}px; background: transparent; font-family: ${SANS};
    -webkit-font-smoothing: antialiased; }
  .band { position: absolute; left: 0; right: 0; top: ${BOX.y + BOX.h}px; bottom: 0; display: flex;
    align-items: center; justify-content: center; }
  .pill { display: flex; align-items: center; gap: 22px; padding: 16px 30px; border-radius: 999px;
    background: #18182aee; border: 1px solid #ffffff1f; box-shadow: 0 10px 40px #0009; font-size: 30px; color: ${C.text}; }
  ${css}
</style></head><body>${body}</body></html>`;

// ── stage assets (rendered once per build) ────────────────────────────────────────────────

/** 10-second seamless loop of the backdrop, with a soft shadow where the take will sit. */
export function backdropLoop(browser, out) {
  const shadow = `<div style="position:absolute;left:${BOX.x}px;top:${BOX.y}px;width:${BOX.w}px;height:${BOX.h}px;
    border-radius:${BOX.radius}px;box-shadow:0 30px 90px #000c, 0 0 0 1px #ffffff1a, 0 0 60px #7c3aed33"></div>`;
  return renderHtml(browser, page(shadow), 10, out);
}

/** White rounded rectangle on black, the size of the take: the alpha mask for its corners. */
export function boxMask(browser, out) {
  return renderStill(
    browser,
    `<!doctype html><html><body style="margin:0;background:#000"><div style="width:${BOX.w}px;height:${BOX.h}px;
      border-radius:${BOX.radius}px;background:#fff"></div></body></html>`,
    out,
    { width: BOX.w, height: BOX.h, transparent: false },
  );
}

/** Caption band under the take: scene number, title and one line of what it shows. */
export function captionStill(browser, { index, total, title, caption }, out) {
  if (VERTICAL) {
    // Shorts: a title header above the take that stays for the whole clip.
    return renderStill(
      browser,
      overlayPage(
        `<div style="position:absolute;left:50px;right:50px;top:0;height:${BOX.y}px;display:flex;flex-direction:column;
          justify-content:center;gap:16px">
          <div style="font-family:${MONO};font-size:26px;color:${C.accent};letter-spacing:.08em">METABASE-MCP · ${String(index).padStart(2, '0')}/${String(total).padStart(2, '0')}</div>
          <div style="font-size:76px;font-weight:800;letter-spacing:-.02em;line-height:1;color:${C.text}">${esc(title)}</div>
          <div style="font-size:32px;line-height:1.3;color:${C.dim}">${esc(caption)}</div>
        </div>`,
      ),
      out,
    );
  }
  return renderStill(
    browser,
    overlayPage(
      `<div class="band"><div class="pill">
        <span style="font-family:${MONO};font-size:24px;color:${C.accent};letter-spacing:.06em">${String(index).padStart(2, '0')}/${String(total).padStart(2, '0')}</span>
        <span style="font-weight:700">${esc(title)}</span>
        <span style="color:${C.dim}">${esc(caption)}</span>
      </div></div>`,
    ),
    out,
  );
}

/** Callout that replaces the caption once Claude is done: what the server did. */
export function calloutStill(browser, text, out) {
  return renderStill(
    browser,
    overlayPage(
      `<div class="band"><div class="pill" style="border-color:#4ade8066;background:#0f2a1cf2;${VERTICAL ? 'max-width:1000px;border-radius:28px;font-size:34px;line-height:1.3' : ''}">
        <span style="display:inline-flex;width:40px;height:40px;border-radius:50%;background:${C.ok};color:#052e16;
          align-items:center;justify-content:center;font-weight:800;font-size:26px;flex:none">✓</span>
        <span style="font-weight:600">${esc(text)}</span>
      </div></div>`,
    ),
    out,
  );
}

/** Small "fast-forward" chip in the take's window bar, shown while a take plays sped up. */
export function speedBadgeStill(browser, text, out) {
  return renderStill(
    browser,
    overlayPage(
      `<div style="position:absolute;right:${W - BOX.x - BOX.w + 18}px;top:${BOX.y + 8}px;display:flex;align-items:center;gap:10px;
        padding:6px 16px;border-radius:999px;background:#a78bfa;color:#0d0d14;font-weight:800;font-size:22px;
        box-shadow:0 6px 20px #0008">▶▶ ${esc(text)}</div>`,
    ),
    out,
  );
}

/**
 * Put a take (terminal or browser) on the stage: animated backdrop, rounded corners, the caption
 * sliding in at the start and the callout replacing it at `calloutAt` seconds (take time).
 *
 * `fast` = { from, to, rate } plays that stretch of the take sped up, with `badge` showing. It's
 * for the stretch where Claude works and tool output scrolls by; typing the prompt and the answer
 * play in real time. When the callout appears the stage pushes in slightly.
 */
export async function compositeTake({ take, out, backdrop, mask, caption, callout, calloutAt, padColor = '#171717', fast, badge, typing, events = [] }) {
  const D0 = Number(await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', take]));
  const ramp = fast && fast.to - fast.from > 3 ? { rate: 2, ...fast } : null;
  // Take time → output time once the fast stretch is compressed.
  const map = (t) => (!ramp || t <= ramp.from ? t : t < ramp.to ? ramp.from + (t - ramp.from) / ramp.rate : t - (ramp.to - ramp.from) * (1 - 1 / ramp.rate));
  const D = map(D0);
  const T = callout ? Math.max(1.5, Math.min(calloutAt != null ? map(calloutAt) : D - 3, D - 2.5)) : D;
  const inputs = ['-stream_loop', '-1', '-i', backdrop, '-i', take, '-loop', '1', '-i', mask, '-loop', '1', '-i', caption];
  let next = 4;
  const calloutIn = callout ? next++ : null;
  if (callout) inputs.push('-loop', '1', '-i', callout);
  const badgeIn = ramp && badge ? next++ : null;
  if (badgeIn) inputs.push('-loop', '1', '-i', badge);
  // Slide up by 24px while fading in over `d` seconds starting at `st`.
  const slide = (st, d) => `'if(lt(t,${st}),24,if(lt(t,${st + d}),24*(1-(t-${st})/${d}),0))'`;
  const f = (n) => Number(n).toFixed(3);
  const graph = [];
  if (ramp) {
    graph.push(
      `[1:v]split=3[r1][r2][r3]`,
      `[r1]trim=0:${f(ramp.from)},setpts=PTS-STARTPTS[p1]`,
      `[r2]trim=${f(ramp.from)}:${f(ramp.to)},setpts=(PTS-STARTPTS)/${ramp.rate}[p2]`,
      `[r3]trim=${f(ramp.to)},setpts=PTS-STARTPTS[p3]`,
      `[p1][p2][p3]concat=n=3:v=1:a=0[src]`,
    );
  } else {
    graph.push(`[1:v]null[src]`);
  }
  graph.push(
    `[src]scale=${BOX.w}:${BOX.h}:force_original_aspect_ratio=decrease,pad=${BOX.w}:${BOX.h}:(ow-iw)/2:(oh-ih)/2:color=${padColor},fps=${FPS},format=rgba[take]`,
    `[2:v]format=gray,scale=${BOX.w}:${BOX.h}[mask]`,
    `[take][mask]alphamerge[rounded]`,
    `[0:v][rounded]overlay=${BOX.x}:${BOX.y}[s0]`,
    // The vertical header stays; the horizontal caption band hands over to the callout.
    `[3:v]format=rgba,fade=t=in:st=0.3:d=0.5:alpha=1${VERTICAL ? '' : `,fade=t=out:st=${f(T - 0.35)}:d=0.35:alpha=1`}[cap]`,
    `[s0][cap]overlay=0:${slide(0.3, 0.5)}[s1]`,
  );
  let last = '[s1]';
  if (callout) {
    graph.push(
      `[${calloutIn}:v]format=rgba,fade=t=in:st=${f(T)}:d=0.4:alpha=1[co]`,
      `${last}[co]overlay=0:${slide(Number(f(T)), 0.4)}[s2]`,
    );
    last = '[s2]';
  }
  if (badgeIn) {
    const a = map(ramp.from);
    const b = map(ramp.to);
    graph.push(
      `[${badgeIn}:v]format=rgba,fade=t=in:st=${f(a)}:d=0.2:alpha=1,fade=t=out:st=${f(b - 0.2)}:d=0.2:alpha=1[bd]`,
      `${last}[bd]overlay=0:0[s3]`,
    );
    last = '[s3]';
  }
  if (callout) {
    // Push in 3.5% over 0.6s (ease-out) when the callout lands, anchored low so the band stays in frame.
    const z = `if(lt(t,${f(T)}),1,1+0.035*(1-pow(1-min(1,(t-${f(T)})/0.6),3)))`;
    graph.push(`${last}scale=w='2*trunc(${W}*${z}/2)':h='2*trunc(${H}*${z}/2)':eval=frame,crop=${W}:${H}:(in_w-${W})/2:(in_h-${H})*0.75,setsar=1,format=yuv420p[v]`);
  } else {
    graph.push(`${last}format=yuv420p[v]`);
  }
  await run('ffmpeg', [
    '-y', '-loglevel', 'error', ...inputs, '-filter_complex', graph.join(';'), '-map', '[v]',
    '-t', D.toFixed(2), '-r', String(FPS), '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-an', out,
  ]);
  writeEvents(out, [
    ...(typing ? [{ t: map(typing[0]), type: 'typing', until: map(typing[1]) }] : []),
    ...(callout ? [{ t: T, type: 'chime' }] : []),
    ...events.map((e) => ({ ...e, t: map(e.t) })),
  ]);
  return { out, duration: D, calloutAt: T, map };
}

/**
 * Cold open: a quick montage of each scene's payoff (a still from the take, pushing in) with one
 * punchy word, before the intro. shots = [{ image, word, light }].
 */
export function hookCard(browser, shots, out, per = 1.3) {
  const shot = (s, i) => `<div class="shot" style="animation:show ${per}s linear ${i * per}s;">
      <div class="stage" style="animation:push ${per}s cubic-bezier(.2,.7,.3,1) ${i * per}s;">
        <img src="data:image/png;base64,${s.image}" style="width:100%;height:100%;object-fit:contain;background:${s.light ? '#f9fbfc' : '#171717'}">
      </div>
      <div class="shade"></div>
      <div class="word" style="animation:wordIn .45s cubic-bezier(.2,.8,.2,1) ${i * per + 0.12}s both">${esc(s.word)}</div>
    </div>`;
  writeEvents(out, shots.map((_, i) => ({ t: i * per + 0.1, type: 'impact' })));
  return renderHtml(
    browser,
    page(shots.map(shot).join(''), {
      css: `
      .shot { position: absolute; inset: 0; opacity: 0; }
      @keyframes show { from, to { opacity: 1; } }
      .stage { position: absolute; left: ${BOX.x}px; top: ${BOX.y}px; width: ${BOX.w}px; height: ${BOX.h}px;
        border-radius: ${BOX.radius}px; overflow: hidden; box-shadow: 0 30px 90px #000c; transform-origin: 50% 65%; }
      @keyframes push { from { transform: scale(1.04); } to { transform: scale(1.16); } }
      .shade { position: absolute; inset: 0; background: linear-gradient(180deg, transparent 45%, #0d0d14f0 88%); }
      .word { position: absolute; left: ${VERTICAL ? 60 : 120}px; bottom: ${VERTICAL ? 140 : 70}px; font-size: ${VERTICAL ? 170 : 150}px; font-weight: 800; letter-spacing: -.03em;
        line-height: 1; color: #fff; text-shadow: 0 10px 40px #000; }
      @keyframes wordIn { from { opacity: 0; transform: translateY(50px) scale(.96); } to { opacity: 1; transform: none; } }
    `,
    }),
    shots.length * per,
    out,
  );
}

// ── animated cards ────────────────────────────────────────────────────────────────────────

export function introCard(browser, { title, tagline, chips }, out, seconds = 4.5) {
  writeEvents(out, [{ t: 0.05, type: 'pop' }, ...chips.map((_, i) => ({ t: 1.5 + i * 0.18, type: 'pop' }))]);
  const letters = [...title]
    .map((ch, i) => `<span style="display:inline-block;${anim('up', 0.15 + i * 0.035, 0.6)}">${esc(ch)}</span>`)
    .join('');
  const chipsHtml = chips
    .map(
      (c, i) => `<span style="${anim('pop', 1.5 + i * 0.18, 0.5)}display:inline-block;padding:14px 26px;border-radius:999px;
        background:#ffffff10;border:1px solid #ffffff24;font-size:30px;color:${C.text}">${esc(c)}</span>`,
    )
    .join('');
  return renderHtml(
    browser,
    page(`<div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:34px">
      <div style="${anim('pop', 0, 0.6)}width:120px;height:120px;border-radius:30px;display:flex;align-items:center;justify-content:center;
        background:linear-gradient(135deg,${C.accent},${C.accent2});box-shadow:0 20px 60px #7c3aed66;
        font-family:${MONO};font-size:54px;font-weight:800;color:#0d0d14">&gt;_</div>
      <div style="font-size:132px;font-weight:800;letter-spacing:-.03em;line-height:1">${letters}</div>
      <div style="${anim('up', 0.9, 0.7)}font-size:44px;color:${C.dim}">${esc(tagline)}</div>
      <div style="display:flex;gap:18px;margin-top:18px">${chipsHtml}</div>
    </div>`),
    seconds,
    out,
  );
}

export function sceneCard(browser, { index, total, title, caption }, out, seconds = 2.8) {
  const segs = Array.from({ length: total }, (_, i) => {
    const fill =
      i + 1 < index
        ? `<div style="position:absolute;inset:0;background:${C.accent}"></div>`
        : i + 1 === index
          ? `<div style="position:absolute;inset:0;background:${C.accent};transform-origin:left;${anim('grow', 0.3, 1.2, 'ease-out')}"></div>`
          : '';
    return `<div style="position:relative;width:120px;height:6px;border-radius:3px;background:#ffffff1c;overflow:hidden">${fill}</div>`;
  }).join('');
  return renderHtml(
    browser,
    page(`<div style="position:absolute;left:220px;right:200px;top:0;bottom:0;display:flex;align-items:center;gap:80px">
      <div style="${anim('slideIn', 0, 0.7)}font-size:300px;font-weight:800;line-height:1;letter-spacing:-.05em;
        background:linear-gradient(160deg,${C.accent},${C.accent2});-webkit-background-clip:text;color:transparent">${String(index).padStart(2, '0')}</div>
      <div style="display:flex;flex-direction:column;gap:26px">
        <div style="${anim('fade', 0.1, 0.5)}font-size:28px;letter-spacing:.16em;text-transform:uppercase;color:${C.accent}">Feature ${index} of ${total}</div>
        <div style="${anim('reveal', 0.15, 0.7)}font-size:104px;font-weight:800;letter-spacing:-.02em;line-height:1.02">${esc(title)}</div>
        <div style="${anim('up', 0.4, 0.6)}font-size:40px;color:${C.dim};line-height:1.35;max-width:1300px">${esc(caption)}</div>
      </div>
    </div>
    <div style="position:absolute;left:0;right:0;bottom:90px;display:flex;justify-content:center;gap:14px">${segs}</div>`),
    seconds,
    out,
  );
}

/** Terminal-style window whose lines appear one by one, plus a takeaway pill. */
export function logCard(browser, { heading, lines, takeaway }, out, seconds = 6.5) {
  writeEvents(out, [
    ...lines.map((_, i) => ({ t: 0.7 + i * 0.16, type: 'tick' })),
    ...(takeaway ? [{ t: 0.9 + lines.length * 0.16, type: 'chime' }] : []),
  ]);
  const fontSize = VERTICAL ? 21 : 29;
  const row = (l, i) =>
    `<div style="white-space:pre;overflow:hidden;text-overflow:ellipsis;${anim('slideIn', 0.7 + i * 0.16, 0.45)}">${l
      .map(([text, color]) => `<span style="color:${color ?? '#e4e4e7'}">${esc(text)}</span>`)
      .join('')}</div>`;
  return renderHtml(
    browser,
    page(`<div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:44px">
      <div style="${anim('up', 0, 0.6)}width:${W - (VERTICAL ? 50 : 240)}px;background:#14141fee;border:1px solid #ffffff1a;border-radius:18px;
        box-shadow:0 30px 90px #000c;overflow:hidden;font-family:${MONO}">
        <div style="display:flex;gap:10px;padding:18px 22px;background:#ffffff08;border-bottom:1px solid #ffffff12">
          <span style="width:16px;height:16px;border-radius:50%;background:#ff5f57"></span>
          <span style="width:16px;height:16px;border-radius:50%;background:#febc2e"></span>
          <span style="width:16px;height:16px;border-radius:50%;background:#28c840"></span>
        </div>
        <div style="padding:${VERTICAL ? '28px 26px 32px' : '34px 48px 40px'}">
          <div style="${anim('fade', 0.35, 0.4)}font-size:${VERTICAL ? 20 : 26}px;color:${C.accent};margin-bottom:26px;white-space:normal">${esc(heading)}</div>
          <div style="font-size:${fontSize}px;line-height:1.75">${lines.map(row).join('')}</div>
        </div>
      </div>
      ${takeaway ? `<div style="${anim('pop', 0.9 + lines.length * 0.16, 0.5)}${VERTICAL ? 'max-width:1000px;text-align:center;border-radius:28px;' : ''}font-size:34px;color:${C.text};padding:16px 30px;border-radius:999px;background:#0f2a1cf2;border:1px solid #4ade8066">✓ ${esc(takeaway)}</div>` : ''}
    </div>`),
    seconds,
    out,
  );
}

export function outroCard(browser, { command, url, chips }, out, seconds = 6) {
  const typeStart = 0.6;
  const typeEnd = 2.4;
  writeEvents(out, [{ t: typeStart, type: 'typing', until: typeEnd }, ...chips.map((_, i) => ({ t: 2.8 + i * 0.12, type: 'pop' }))]);
  const chipsHtml = chips
    .map(
      (c, i) => `<span style="${anim('pop', 2.8 + i * 0.12, 0.45)}display:inline-block;padding:10px 22px;border-radius:999px;
        background:#ffffff10;border:1px solid #ffffff24;font-size:26px;color:${C.dim}">${esc(c)}</span>`,
    )
    .join('');
  return renderHtml(
    browser,
    page(
      `<div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:40px">
      <div style="${anim('up', 0, 0.6)}font-size:30px;letter-spacing:.16em;text-transform:uppercase;color:${C.accent}">Try it in one line</div>
      <div style="${anim('pop', 0.15, 0.5)}font-family:${MONO};font-size:${VERTICAL ? 34 : 44}px;padding:34px 46px;border-radius:18px;background:#14141fee;
        border:1px solid #ffffff1f;box-shadow:0 30px 90px #000c;${VERTICAL ? 'width:1000px;min-height:220px;word-break:break-all;line-height:1.45' : 'min-width:1500px'}">
        <span style="color:${C.ok}">$ </span><span id="cmd"></span><span style="color:${C.accent};animation:blink 1s step-end infinite">▍</span>
      </div>
      <div style="${anim('up', 2.5, 0.6)}font-size:${VERTICAL ? 42 : 48}px;font-weight:700">${esc(url)}</div>
      <div style="display:flex;flex-wrap:wrap;justify-content:center;gap:14px;max-width:${W - 80}px">${chipsHtml}</div>
    </div>`,
      {
        script: `const full = ${JSON.stringify(command)};
        window.seek = (t) => {
          const k = Math.max(0, Math.min(1, (t - ${typeStart}) / ${typeEnd - typeStart}));
          document.getElementById('cmd').textContent = full.slice(0, Math.round(k * full.length));
        };`,
      },
    ),
    seconds,
    out,
  );
}

// ── assembly ──────────────────────────────────────────────────────────────────────────────

export const duration = async (file) =>
  Number(await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]));

/**
 * Join clips with cross-fades. `clips` is [{ file, transition }] where transition is the xfade
 * type used to enter that clip. Offsets come from each clip's measured duration.
 */
export async function crossfade(clips, out, { fade = 0.5 } = {}) {
  const durs = [];
  for (const c of clips) durs.push(await duration(c.file));
  const inputs = clips.flatMap((c) => ['-i', c.file]);
  const graph = [];
  let prev = '[0:v]';
  let offset = 0;
  for (let i = 1; i < clips.length; i++) {
    offset += durs[i - 1] - fade;
    const label = i === clips.length - 1 ? '[v]' : `[x${i}]`;
    graph.push(`${prev}[${i}:v]xfade=transition=${clips[i].transition ?? 'fade'}:duration=${fade}:offset=${offset.toFixed(3)}${label}`);
    prev = label;
  }
  if (clips.length === 1) graph.push('[0:v]null[v]');
  const starts = durs.map((_, i) => durs.slice(0, i).reduce((a, d) => a + d - fade, 0));
  await run('ffmpeg', [
    '-y', '-loglevel', 'error', ...inputs, '-filter_complex', graph.join(';'), '-map', '[v]',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an', out,
  ]);
  return { duration: await duration(out), starts };
}

export const stagePaths = (workDir) => ({
  backdrop: join(workDir, 'stage-backdrop.mp4'),
  mask: join(workDir, 'stage-mask.png'),
});
