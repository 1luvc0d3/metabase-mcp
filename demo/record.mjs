#!/usr/bin/env node
// Records the demo video: one terminal take per scenario (VHS driving a real, interactive
// Claude Code session), a browser take of Metabase where a scenario asks for one (Playwright),
// title cards, and a final MP4 assembled with ffmpeg.
//
//   npm run demo:verify -- --model sonnet     # make sure the scenes work with this model first
//   npm run demo:record                       # Sonnet by default
//   npm run demo:record -- --only workflow    # re-take one scene, then re-assemble
//   npm run demo:record -- --assemble         # only rebuild the final video from existing clips
//   npm run demo:record -- --retrim           # re-cut the existing raw takes, then re-assemble
//
// Needs vhs (with ttyd) and ffmpeg on PATH, and Playwright's Chromium (`npx playwright install
// chromium`). Uses your Claude Code login. The terminal shows only the demo MCP server: Claude
// runs from an empty stage folder with --setting-sources '' and --strict-mcp-config. Claude Code's
// startup banner stays on screen (version, model, plan name, stage path).
//
// Output: demo/.out/clips/*.mp4 and demo/.out/metabase-mcp-demo.mp4. Every take is a live model
// run, so watch the result before publishing and re-take any scene that went sideways.

import { chmodSync, existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { scenarios } from './scenarios.mjs';
import { claudeArgs, ensureDir, loadState, outDir, parseArgs, run, stageDir, withProfileServer, writePrivate } from './lib.mjs';
import { readEvents, soundtrack } from './audio.mjs';
import {
  BOX, FPS, H, VERTICAL, W, backdropLoop, boxMask, calloutStill, captionStill, compositeTake, crossfade, hookCard, introCard,
  logCard as motionLogCard, outroCard, sceneCard, speedBadgeStill, stagePaths,
} from './motion.mjs';

const opts = parseArgs(process.argv.slice(2));
const model = opts.model || process.env.DEMO_RECORD_MODEL || 'sonnet';
const only = opts.only ? String(opts.only).split(',') : null;
// Shorts (DEMO_FORMAT=vertical, see shorts.mjs) keep their own takes and clips.
const formatDir = VERTICAL ? join(outDir, 'vertical') : outDir;
const clipsDir = ensureDir(join(formatDir, 'clips'));
const workDir = ensureDir(join(formatDir, 'work'));
const binDir = ensureDir(join(outDir, 'bin'));

const INTRO = {
  title: 'metabase-mcp',
  tagline: 'Ask Metabase questions in Claude, with guardrails',
  chips: ['SQL guardrails', 'Per-tool gating', 'Column redaction', 'Shared server + audit log'],
};
const OUTRO = {
  command: 'claude mcp add metabase -- npx -y @ai-1luvc0d3/metabase-mcp',
  url: 'github.com/1luvc0d3/metabase-mcp',
  chips: ['Claude Code', 'Claude Desktop', 'Docker', 'npm'],
};

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** Launcher a tape can call: clean environment, empty stage folder, isolated Claude flags. */
function writeLauncher(profile) {
  const path = join(binDir, `claude-${profile}.sh`);
  // --verbose expands each tool call, so the SQL and the server's response are on screen.
  const args = [...claudeArgs(profile, model), '--permission-mode', 'default', '--verbose'];
  writePrivate(
    path,
    [
      '#!/usr/bin/env bash',
      '# Drop markers inherited from a parent Claude Code session (they add warnings to the footer).',
      "for v in $(compgen -e | grep -E '^(CLAUDECODE|CLAUDE_CODE_)'); do unset \"$v\"; done",
      `cd ${shq(stageDir)} || exit 1`,
      `exec claude ${args.map(shq).join(' ')}`,
      '',
    ].join('\n'),
  );
  chmodSync(path, 0o700); // writePrivate sets 0600; the launcher must be executable
  return path;
}

/** Claude Code asks once per folder whether to trust it. Accept it off camera if needed. */
async function ensureTrusted(launcher) {
  const configPath = join(homedir(), '.claude.json');
  const key = realpathSync(ensureDir(stageDir));
  const trusted = () => {
    try {
      return JSON.parse(readFileSync(configPath, 'utf8')).projects?.[key]?.hasTrustDialogAccepted === true;
    } catch {
      return false;
    }
  };
  if (trusted()) return;
  console.log(`Accepting the folder-trust prompt for ${key} (one time)…`);
  const tape = join(workDir, 'trust.tape');
  writeFileSync(
    tape,
    [
      `Output "${join(workDir, 'trust.gif')}"`,
      'Set Shell "bash"',
      `Type "${launcher}"`,
      'Enter',
      'Wait+Screen@60s /trust this folder/',
      'Sleep 1s',
      'Down',
      'Sleep 500ms',
      'Enter',
      'Sleep 8s',
      'Ctrl+C',
      'Sleep 500ms',
      'Ctrl+C',
      'Sleep 1s',
      '',
    ].join('\n'),
  );
  await run('vhs', [tape], { stdio: ['ignore', 'ignore', 'inherit'] });
  if (!trusted()) throw new Error(`Could not accept the trust prompt for ${key}; run the launcher once by hand: ${launcher}`);
}

/** VHS tape for one scenario. The prompt is typed on camera; startup and teardown are hidden. */
function tapeFor(scenario, launcher, clip) {
  if (scenario.prompt.includes('`')) throw new Error(`${scenario.id}: prompts can't contain backticks`);
  return [
    `Output "${clip}"`,
    'Set Shell "bash"',
    // Recorded at exactly the stage box size, so compositing never scales the text.
    `Set Width ${BOX.w}`,
    `Set Height ${BOX.h}`,
    `Set FontSize ${VERTICAL ? 22 : 26}`,
    'Set Padding 32',
    'Set WindowBar Colorful',
    'Set TypingSpeed 35ms',
    'Set CursorBlink false',
    `Set Framerate ${FPS}`,
    'Hide',
    // `clear` wipes the typed command line (it holds the launcher's absolute path) before
    // Claude Code draws its first frame.
    `Type "clear; exec ${launcher}"`,
    'Enter',
    // Idle prompt footer: Claude Code is ready for input.
    'Wait+Screen@90s /for shortcuts/',
    'Sleep 1s',
    'Show',
    'Sleep 1s',
    `Type \`${scenario.prompt}\``,
    'Sleep 1s',
    'Enter',
    // VHS 0.12's Wait can't see text once the output scrolls, so give Claude a fixed window and
    // trim the idle tail afterwards (trimIdleTail). Raise a scenario's maxSeconds if it's slow.
    `Sleep ${scenario.maxSeconds ?? 90}s`,
    'Hide',
    'Ctrl+C',
    'Sleep 300ms',
    'Ctrl+C',
    'Sleep 1s',
    '',
  ].join('\n');
}

async function recordTerminal(scenario) {
  const launcher = writeLauncher(scenario.profile);
  await ensureTrusted(launcher);
  const state = loadState();
  if (scenario.before) await scenario.before(state);
  const raw = join(workDir, `${scenario.id}-raw.mp4`);
  const tape = join(workDir, `${scenario.id}.tape`);
  writeFileSync(tape, tapeFor(scenario, launcher, raw));
  console.log(`● ${scenario.id}: recording terminal take with ${model} (up to ${scenario.maxSeconds ?? 90}s)…`);
  await withProfileServer(state, scenario.profile, () => run('vhs', [tape], { stdio: ['ignore', 'ignore', 'pipe'] }));
  return trimIdleTail(raw, scenario);
}

const takePath = (scenario) => join(workDir, `${scenario.id}-take.mp4`);
const takeMetaPath = (scenario) => join(workDir, `${scenario.id}-take.json`);
const browserTakePath = (scenario) => join(workDir, `${scenario.id}-browser.mp4`);

/**
 * Cut the take shortly after Claude finished: find the last frame that visibly differs from the
 * one before it (mpdecimate drops near-duplicates; the thresholds ignore compression noise) and
 * keep 4 seconds after it. While Claude works the spinner keeps changing the screen, so the last
 * change is the "done" line.
 */
async function trimIdleTail(raw, scenario) {
  const clip = takePath(scenario);
  const log = await run(
    'ffmpeg',
    ['-hide_banner', '-i', raw, '-vf', 'mpdecimate=hi=64*40:lo=64*20:frac=0.0002,showinfo', '-an', '-f', 'null', '-'],
    { stdio: ['ignore', 'ignore', 'pipe'], mergeStderr: true },
  );
  const changes = [...log.matchAll(/pts_time:([0-9.]+)/g)].map((m) => Number(m[1]));
  const duration = Number(await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', raw]));
  // Claude Code later draws a suggested next prompt in grey: a lone change well after the answer.
  // So "done" is the first change followed by a quiet gap, not the last change overall. While
  // Claude works, the spinner changes the screen every few hundred milliseconds, so it never
  // leaves a gap this long.
  const QUIET = 4;
  const doneIdx = changes.findIndex((t, i) => i + 1 < changes.length && changes[i + 1] - t > QUIET);
  const lastChange = doneIdx >= 0 ? changes[doneIdx] : changes.length ? changes[changes.length - 1] : duration;
  if (lastChange > duration - 5) {
    console.warn(`  ${scenario.id}: Claude may still have been working when the take ended; raise maxSeconds in scenarios.mjs`);
  }
  // Hold long enough after "done" for the callout to be read.
  const keep = Math.min(duration, lastChange + 4.5);
  await run('ffmpeg', ['-y', '-loglevel', 'error', '-i', raw, '-t', keep.toFixed(2), '-r', String(FPS), '-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', 'yuv420p', '-an', clip]);
  writeFileSync(takeMetaPath(scenario), JSON.stringify({ done: lastChange, keep }));
  console.log(`  ${scenario.id}: ${keep.toFixed(0)}s kept of ${duration.toFixed(0)}s`);
  return clip;
}

async function launchBrowser() {
  const { chromium } = await import('playwright');
  return chromium.launch();
}

/**
 * Film Metabase pages, logged in with the demo admin session. scenario.browserShot(state) returns
 * a list of shots: { path, seconds, focus?, zoom?, hover? }. Each page is captured as a still at
 * 2x pixel density (crisp when scaled into the stage box) and animated with a slow camera move:
 * `focus` (a CSS selector) pushes in to `zoom` on that element, `hover` ('peak', or { x, y } as
 * fractions of the page) adds a second still with the mouse there, so the chart's tooltip pops up.
 */
/**
 * The highest data point on a Metabase line chart, in page coordinates: the series dots are small
 * round SVG paths below the page header. Hovering a dot shows its tooltip.
 */
async function chartPeak(page) {
  const peak = await page.evaluate((minY) => {
    const dots = [...document.querySelectorAll('svg path')]
      .map((e) => e.getBoundingClientRect())
      .filter((r) => r.width > 4 && r.width < 14 && Math.abs(r.width - r.height) < 1 && r.y > minY);
    dots.sort((a, b) => a.y - b.y);
    return dots[0] && { x: dots[0].x + dots[0].width / 2, y: dots[0].y + dots[0].height / 2 };
  }, BOX.h * 0.2);
  return peak ?? { x: BOX.w * 0.7, y: BOX.h * 0.3 };
}

async function recordBrowser(scenario, browser) {
  const state = loadState();
  const shots = await scenario.browserShot(state);
  if (!shots?.length) {
    console.warn(`  ${scenario.id}: nothing to show in the browser, skipping`);
    return null;
  }
  console.log(`● ${scenario.id}: filming Metabase ${shots.map((s) => s.path).join(', ')}…`);
  const context = await browser.newContext({ viewport: { width: BOX.w, height: BOX.h }, deviceScaleFactor: 2 });
  const { hostname } = new URL(state.metabaseUrl);
  await context.addCookies([{ name: 'metabase.SESSION', value: state.session, domain: hostname, path: '/', httpOnly: true }]);
  const page = await context.newPage();
  const segments = [];
  try {
    for (const [i, shot] of shots.entries()) {
      await page.goto(`${state.metabaseUrl}${shot.path}`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(3000); // let the chart draw
      await page.keyboard.press('Escape'); // dismiss first-visit tips
      await page.mouse.move(BOX.w - 5, BOX.h - 5);
      await page.waitForTimeout(600);
      const png = join(workDir, `${scenario.id}-shot${i}.png`);
      await page.screenshot({ path: png });
      let center = { x: 0.5, y: 0.5 };
      if (shot.focus) {
        const box = await page.locator(shot.focus).first().boundingBox().catch(() => null);
        if (box) center = { x: (box.x + box.width / 2) / BOX.w, y: (box.y + box.height / 2) / BOX.h };
      }
      const zoom = shot.zoom ?? 1.05;
      if (shot.hover) {
        // Half the time without the tooltip, then the mouse lands on a point and it appears.
        const half = (shot.seconds ?? 5) / 2;
        segments.push({ png, seconds: half, z0: 1, z1: 1 + (zoom - 1) / 2, center });
        const target = shot.hover === 'peak' ? await chartPeak(page) : { x: shot.hover.x * BOX.w, y: shot.hover.y * BOX.h };
        await page.mouse.move(BOX.w / 2, BOX.h / 2);
        await page.mouse.move(target.x, target.y, { steps: 10 });
        await page.waitForTimeout(800);
        const hovered = join(workDir, `${scenario.id}-shot${i}-hover.png`);
        await page.screenshot({ path: hovered });
        segments.push({ png: hovered, seconds: half, z0: 1 + (zoom - 1) / 2, z1: zoom, center, hover: true });
      } else {
        segments.push({ png, seconds: shot.seconds ?? 3, z0: 1, z1: zoom, center });
      }
    }
  } finally {
    await context.close();
  }
  // Each still becomes a clip with an eased push-in, then the clips cross-fade.
  const parts = [];
  for (const [i, seg] of segments.entries()) {
    const part = join(workDir, `${scenario.id}-browser-part${i}.mp4`);
    const n = Math.round(seg.seconds * FPS);
    const z = `(${seg.z0}+(${seg.z1 - seg.z0})*(1-pow(1-on/${n},2)))`;
    const x = `max(0,min(iw-iw/${z},iw*${seg.center.x.toFixed(4)}-iw/${z}/2))`;
    const y = `max(0,min(ih-ih/${z},ih*${seg.center.y.toFixed(4)}-ih/${z}/2))`;
    await run('ffmpeg', [
      '-y', '-loglevel', 'error', '-loop', '1', '-framerate', String(FPS), '-t', seg.seconds.toFixed(2), '-i', seg.png,
      '-vf', `zoompan=z='${z}':x='${x}':y='${y}':d=1:s=${BOX.w}x${BOX.h}:fps=${FPS},format=yuv420p`,
      '-frames:v', String(n), '-c:v', 'libx264', '-crf', '14', '-an', part,
    ]);
    parts.push({ file: part, transition: 'fade' });
  }
  const clip = browserTakePath(scenario);
  const { starts } = await crossfade(parts, clip, { fade: 0.35 });
  // A pop when the tooltip appears (mid cross-fade into the hovered still).
  const events = segments.flatMap((seg, i) => (seg.hover ? [{ t: starts[i] + 0.2, type: 'pop' }] : []));
  writeFileSync(`${clip}.json`, JSON.stringify({ events }));
  return clip;
}

const numbered = scenarios.map((s, i) => ({ ...s, index: i + 1, order: String((i + 1) * 10).padStart(2, '0') }));
const total = numbered.length;

/** Assets every take shares: the animated backdrop and the rounded-corner mask. */
async function stage(browser) {
  const paths = stagePaths(workDir);
  if (!existsSync(paths.backdrop) || opts.restage) await backdropLoop(browser, paths.backdrop);
  if (!existsSync(paths.mask) || opts.restage) await boxMask(browser, paths.mask);
  paths.badge = await speedBadgeStill(browser, '2× speed', join(workDir, 'stage-badge.png'));
  return paths;
}

/**
 * When the prompt has been typed and sent, in take time. The tape shows the prompt line 1s after
 * the take starts, types at 35ms a character, waits 1s and presses Enter.
 */
const enterAt = (s) => 1 + s.prompt.length * 0.035 + 1;

/** Composite a scenario's takes (terminal, then browser) onto the stage, with caption and callout. */
async function composeScenario(s, browser, paths) {
  const caption = await captionStill(browser, { index: s.index, total, title: s.title, caption: s.caption }, join(workDir, `${s.id}-caption.png`));
  if (existsSync(takePath(s))) {
    const meta = existsSync(takeMetaPath(s)) ? JSON.parse(readFileSync(takeMetaPath(s), 'utf8')) : {};
    const callout = s.callout && (await calloutStill(browser, s.callout, join(workDir, `${s.id}-callout.png`)));
    // Fast-forward while Claude works and tool output scrolls by; the prompt and the answer play
    // in real time.
    const fast = meta.done != null ? { from: enterAt(s) + 1.5, to: meta.done - 1 } : undefined;
    await compositeTake({
      take: takePath(s), out: join(clipsDir, `${s.order}-${s.id}-1term.mp4`), ...paths, caption, callout,
      calloutAt: meta.done != null ? meta.done + 0.6 : undefined, fast, badge: paths.badge,
      typing: [1, enterAt(s) - 1],
    });
  }
  if (s.browserShot && existsSync(browserTakePath(s))) {
    const callout = s.browserCallout && (await calloutStill(browser, s.browserCallout, join(workDir, `${s.id}-browser-callout.png`)));
    const shotMeta = existsSync(`${browserTakePath(s)}.json`) ? JSON.parse(readFileSync(`${browserTakePath(s)}.json`, 'utf8')) : {};
    await compositeTake({
      take: browserTakePath(s), out: join(clipsDir, `${s.order}-${s.id}-2browser.mp4`), ...paths, caption, callout,
      calloutAt: 2.5, padColor: '#ffffff', events: shotMeta.events ?? [],
    });
  }
}

/** A still from a take as base64 PNG: the terminal at its "done" moment, or a browser take's last frame. */
async function payoffFrame(s, kind) {
  const png = join(workDir, `${s.id}-hook-${kind}.png`);
  if (kind === 'browser') {
    if (!existsSync(browserTakePath(s))) return null;
    await run('ffmpeg', ['-y', '-loglevel', 'error', '-sseof', '-0.5', '-i', browserTakePath(s), '-frames:v', '1', png]);
  } else {
    if (!existsSync(takePath(s)) || !existsSync(takeMetaPath(s))) return null;
    const { done } = JSON.parse(readFileSync(takeMetaPath(s), 'utf8'));
    await run('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(done + 0.3), '-i', takePath(s), '-frames:v', '1', png]);
  }
  return readFileSync(png).toString('base64');
}

/** Cold open from the scenarios that declare a `hook` word, in the order they declare `hookOrder`. */
async function hook(browser) {
  const shots = [];
  for (const s of [...numbered].filter((x) => x.hook && x.hookOrder != null).sort((a, b) => (a.hookOrder ?? 99) - (b.hookOrder ?? 99))) {
    const kind = s.hookFrom ?? 'terminal';
    const image = await payoffFrame(s, kind);
    if (image) shots.push({ image, word: s.hook, light: kind === 'browser' });
  }
  if (shots.length === 0) return null;
  return hookCard(browser, shots, join(clipsDir, '00-0hook.mp4'));
}

/** The audit-log style card after a take (scenario.logShot), with its lines animating in. */
async function logCard(s, browser) {
  const shot = await s.logShot(loadState());
  if (!shot?.lines?.length) {
    console.warn(`  ${s.id}: no log lines to show, skipping`);
    return null;
  }
  return motionLogCard(browser, shot, join(clipsDir, `${s.order}-${s.id}-3log.mp4`), shot.seconds ?? 6.5);
}

/**
 * Cross-fade clips into `out` and lay the soundtrack under it: each clip's sound events shifted to
 * where the clip lands, plus a whoosh on every slide transition.
 */
async function cut(clips, out, { drumsFrom = 0 } = {}) {
  const silent = join(workDir, 'silent.mp4');
  const { duration, starts } = await crossfade(clips, silent);
  const events = clips.flatMap((c, i) => [
    ...readEvents(c.file).map((e) => ({ ...e, t: e.t + starts[i], until: e.until != null ? e.until + starts[i] : undefined })),
    ...(i > 0 && c.transition !== 'fade' ? [{ t: starts[i] - 0.1, type: 'whoosh' }] : []),
  ]);
  await soundtrack({
    video: silent, out, duration, events, wav: join(workDir, 'soundtrack.wav'),
    drumsAt: drumsFrom < clips.length ? starts[drumsFrom] : 0,
  });
  return duration;
}

/** Join every clip in name order, cross-fading between them, with music and sound effects. */
async function assemble() {
  const files = readdirSync(clipsDir).filter((f) => f.endsWith('.mp4')).sort();
  if (files.length === 0) throw new Error('No clips to assemble');
  const out = join(outDir, 'metabase-mcp-demo.mp4');
  const clips = files.map((f) => ({
    file: join(clipsDir, f),
    // A new scene's card slides in; inside a scene, takes dissolve into each other.
    transition: /-0card\.mp4$|^99-/.test(f) ? 'smoothleft' : f === '00-intro.mp4' ? 'fadewhite' : 'fade',
  }));
  // The beat drops when the intro starts, after the cold open.
  const secs = await cut(clips, out, { drumsFrom: Math.max(0, files.indexOf('00-intro.mp4')) });
  console.log(`\n✔ ${out}  (${clips.length} clips, ${secs.toFixed(0)}s)`);
  return out;
}

/**
 * Shorts: one 9:16 video per scenario. Hook shot with its word, the take (header above, callout
 * below), the browser or log card if the scene has one, then the install outro.
 */
async function shorts(browser, paths) {
  const shortsDir = ensureDir(join(outDir, 'shorts'));
  const outro = join(clipsDir, 'outro.mp4');
  if (!only || !existsSync(outro)) await outroCard(browser, OUTRO, outro, 4.5);
  for (const s of numbered.filter((x) => !only || only.includes(x.id))) {
    const raw = join(workDir, `${s.id}-raw.mp4`);
    if (opts.rebuild || opts.retrim) {
      if (existsSync(raw)) await trimIdleTail(raw, s);
    } else if (!opts['skip-terminal']) {
      await recordTerminal(s);
    }
    if (s.browserShot && !opts['skip-browser']) await recordBrowser(s, browser);
    await composeScenario(s, browser, paths);
    if (s.logShot) await logCard(s, browser);
    if (s.hook) {
      const kind = s.hookFrom ?? 'terminal';
      const image = await payoffFrame(s, kind);
      if (image) await hookCard(browser, [{ image, word: s.hook, light: kind === 'browser' }], join(clipsDir, `${s.order}-${s.id}-0hook.mp4`), 1.4);
    }
    const files = readdirSync(clipsDir).filter((f) => f.startsWith(`${s.order}-${s.id}-`) && f.endsWith('.mp4')).sort();
    const clips = [...files.map((f) => ({ file: join(clipsDir, f), transition: 'fade' })), { file: outro, transition: 'smoothup' }];
    const out = join(shortsDir, `${s.order}-${s.id}.mp4`);
    const secs = await cut(clips, out, { drumsFrom: s.hook ? 1 : 0 });
    console.log(`✔ ${out}  (${secs.toFixed(0)}s)`);
  }
}

async function main() {
  for (const tool of ['vhs', 'ttyd', 'ffmpeg', 'ffprobe']) {
    // The name goes in as a positional argument, never into the shell string.
    await run('sh', ['-c', 'command -v "$1"', 'sh', tool]).catch(() => {
      throw new Error(`${tool} not found on PATH (macOS: brew install vhs ffmpeg)`);
    });
  }
  loadState();
  // --rebuild (alias --retrim): re-cut the existing raw takes and redo all graphics, no recording.
  const rebuild = opts.rebuild || opts.retrim;

  if (!opts.assemble) {
    const browser = await launchBrowser();
    try {
      const paths = await stage(browser);
      if (VERTICAL) {
        await shorts(browser, paths);
        return;
      }
      if (!only) {
        console.log('● intro and outro cards…');
        await introCard(browser, INTRO, join(clipsDir, '00-intro.mp4'), 4);
        await outroCard(browser, OUTRO, join(clipsDir, '99-outro.mp4'));
      }
      for (const s of numbered.filter((x) => !only || only.includes(x.id))) {
        await sceneCard(browser, { ...s, total }, join(clipsDir, `${s.order}-${s.id}-0card.mp4`), s.cardSeconds ?? 2.8);
        const raw = join(workDir, `${s.id}-raw.mp4`);
        if (rebuild) {
          if (existsSync(raw)) await trimIdleTail(raw, s);
        } else if (!opts['skip-terminal']) {
          await recordTerminal(s);
        }
        if (s.browserShot && !opts['skip-browser']) await recordBrowser(s, browser);
        await composeScenario(s, browser, paths);
        if (s.logShot) await logCard(s, browser);
      }
      if (!only) {
        console.log('● cold open…');
        await hook(browser);
      }
    } finally {
      await browser.close();
    }
  }
  await assemble();
  if (!existsSync(join(outDir, 'verify-report.md'))) {
    console.warn('No verify report found: run `npm run demo:verify` so you know each scene works before publishing.');
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
