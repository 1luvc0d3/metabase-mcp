#!/usr/bin/env node
// Vertical (9:16) shorts, one per scenario, for YouTube Shorts, Reels, TikTok and LinkedIn.
// Same pipeline and flags as record.mjs, laid out for a phone: the takes are recorded again in a
// tall terminal so the text stays readable, not cropped from the 16:9 takes.
//
//   npm run demo:shorts                      # record and cut all shorts (~10 min, Sonnet)
//   npm run demo:shorts -- --only redaction  # one short
//   npm run demo:shorts -- --rebuild         # redo graphics and audio from the existing takes
//
// Output: demo/.out/shorts/<order>-<id>.mp4
process.env.DEMO_FORMAT = 'vertical';
await import('./record.mjs');
