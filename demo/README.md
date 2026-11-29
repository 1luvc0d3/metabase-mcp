# Demo pipeline

Verifies features through a real Claude Code session and records the demo video from the same
scenarios. macOS first; the scripts are plain Node and should run on Linux too (untested there yet).

| Step | Command | What it does |
|---|---|---|
| Setup | `npm run demo:setup` | Prepares a throwaway Metabase and writes the MCP configs to `demo/.out/` |
| Verify | `npm run demo:verify` | Runs each scenario headlessly with `claude -p` and checks the tool calls and results |
| Shorts | `npm run demo:shorts` | One vertical (9:16) short per scenario in `demo/.out/shorts/`, recorded in a tall terminal (~10 min) |
| Record | `npm run demo:record` | Records a terminal take per scenario (VHS) and Metabase browser shots (Playwright), adds the motion graphics, and cross-fades everything into `demo/.out/metabase-mcp-demo.mp4` |

Scenarios live in [`scenarios.mjs`](scenarios.mjs): a prompt, the server profile, and a `check`
that inspects the tool calls. When you ship a feature worth showing, add a scenario. `verify`
then tests it through the model, and `record` films it.

## Prerequisites

- Docker, Node 22.12+, and Claude Code logged in (`claude`). The pipeline uses your login.
- Recording: `brew install vhs ffmpeg` (VHS brings `ttyd`) and `npx playwright install chromium`.
- Browser shots are 2x stills of each Metabase page (crisp at any size) with a slow camera move;
  a `hover: 'peak'` shot also hovers the highest point of a line chart so its tooltip shows.

## Run it

```bash
docker run -d --name metabase-mcp-demo -p 127.0.0.1:3100:3000 metabase/metabase:latest
npm run build
METABASE_URL=http://localhost:3100 npm run demo:setup   # waits for Metabase to boot
npm run demo:verify                                     # Haiku, about $0.01
npm run demo:verify -- --model sonnet                   # the model you'll record with
npm run demo:record                                     # ~6 min; Sonnet by default
docker rm -f metabase-mcp-demo
```

Useful flags:

- `--only workflow,guardrails` (verify and record): run a subset. Re-recording one scene
  replaces its clip, then the video is re-assembled from all clips.
- `--assemble` (record): rebuild the video from existing clips without re-recording.
- `--rebuild` (record): re-cut the raw takes already in `demo/.out/work/` and redo every card,
  caption and composite, without running Claude. Use it to iterate on the look. `--restage`
  also re-renders the shared backdrop.
- `--model <alias>` (both).
- `SERVER_ENTRY=/path/to/dist/index.js npm run demo:setup`: point the configs at another build,
  such as an unmerged branch.

## How the takes stay clean

- Claude runs from an empty folder (`/tmp/metabase-mcp-demo`) with `--strict-mcp-config`,
  `--setting-sources ''` and `--tools ''`. Only the demo MCP server's tools exist, and your hooks,
  plugins, permissions and CLAUDE.md files are not loaded.
- The server's tools are pre-approved (`--allowedTools mcp__metabase`), so no permission prompt
  interrupts a take. `--verbose` expands each tool call so the SQL is on screen.
- Claude Code's startup banner stays visible. It shows the Claude Code version, the model, your
  plan name and the stage folder.
- The first time, the recorder accepts Claude Code's folder-trust prompt for the stage folder
  off camera.

## Motion graphics

[`motion.mjs`](motion.mjs) draws the graphics as code: each animated card (intro, scene cards,
audit-log card, outro) is an HTML page with CSS animations, rendered frame by frame in Chromium
and piped to ffmpeg. Every animation is paused and seeked to each frame's time before the
screenshot, so the output doesn't depend on machine speed. Takes are recorded at the size of the
stage box (1600×900) and composited onto an animated backdrop with rounded corners, a caption band
under the take, and a callout that replaces the caption once Claude is done (the `done` time comes
from the idle-tail trim). The assembler cross-fades between clips: scene cards slide in, takes
dissolve.

To keep the pace up:
- **Cold open.** Before the intro, a quick montage of the payoffs: scenarios with a `hook` word
  contribute a shot (the terminal at its "done" frame, or the browser shot) that pushes in under
  the word.
- **Fast-forward.** The stretch where Claude works and tool output scrolls by plays at 2× with a
  "2× speed" chip in the window bar. Typing the prompt and the answer play in real time.
- **Push-in.** When the callout lands, the stage zooms in 3.5% to mark the moment.

## Sound

[`audio.mjs`](audio.mjs) synthesizes the soundtrack in code, so there's no licensed music: a calm
A minor pad with bass and a plucked arpeggio, a soft kick and hats from the intro on, and effects
on cue (a whoosh on slide transitions, a low impact under each cold-open word, a chime when a
callout lands, pops, log ticks and keyboard clicks while a prompt types). Each clip writes its
cues to `<clip>.events.json`; the assembler shifts them to where the clip lands in the cut,
renders the WAV, and muxes it at -16 LUFS. Noise is seeded, so a rebuild sounds the same.

## Shorts

`npm run demo:shorts` runs the same pipeline with `DEMO_FORMAT=vertical`: 1080×1920, a title
header above a tall terminal (recorded at 1020×1240 with a smaller font, so Claude Code wraps to
the width instead of being cropped), the callout below, and per scene: the hook shot with its word,
the take, the browser or log card, and the install outro. Takes and clips live in
`demo/.out/vertical/`, outputs in `demo/.out/shorts/`. `--only` and `--rebuild` work as for
`record`.

Callouts state what the server does (config facts), never what a particular take showed, because
`record` doesn't check the take. Run `verify` with the same model first.

## Things to know

- Every take is a live model run. Watch the video before publishing and re-take
  (`--only <id>`) any scene that went sideways. `verify` with the same model first makes that rare.
- VHS 0.12 can't wait for text once the output scrolls. Each take therefore runs for
  `maxSeconds` (default 90), and the recorder trims the idle tail by detecting when the screen
  stopped changing. If a scene prints "Claude may still have been working", raise its `maxSeconds`.
- Scenarios that create objects (the workflow scene) delete them first, so re-runs don't show
  duplicates. Use a fresh container for the take you publish anyway.
- The `shared` scene runs the server over HTTP, the way a team runs it. Profiles in
  `HTTP_PROFILES` (`lib.mjs`) get a bearer token per person from setup, and verify and record
  start the server on its port (3101) for that scene only, with an empty audit log, so the log card
  after the take shows just that run. Binding the port needs a shell that allows local listening.
- `demo/.out/` is gitignored. It holds the throwaway instance's API key and admin session (files
  are `0600`), so point the pipeline only at a disposable Metabase.
