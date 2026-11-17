import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// The preload whitelists IPC channels; anything the UI uses but the preload blocks crashes the renderer.
const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const list = (src, name) => JSON.parse(src.match(new RegExp(`const ${name} = (\\[[^\\]]*\\])`))[1].replace(/'/g, '"'));

test('every channel the UI calls or listens to is whitelisted in the preload', () => {
  const preload = read('electron/preload.cjs');
  const calls = list(preload, 'CALLS');
  const events = list(preload, 'EVENTS');
  const ui = ['ui/App.tsx', 'ui/api.ts', ...fs.readdirSync(new URL('../ui/components', import.meta.url)).map((f) => `ui/components/${f}`)].map(read).join('\n');
  const used = (re) => [...ui.matchAll(re)].map((m) => m[1]);
  for (const ch of used(/call(?:<[^>]*>)?\('([\w:]+)'/g)) assert.ok(calls.includes(ch), `call '${ch}' missing from preload CALLS`);
  for (const ch of used(/\bon\('([\w:-]+)'/g)) assert.ok(events.includes(ch), `event '${ch}' missing from preload EVENTS`);
  const main = read('electron/main.mjs');
  for (const ch of calls) assert.ok(main.includes(`'${ch}':`) || new RegExp(`^\\s+${ch}:`, 'm').test(main), `preload allows '${ch}' but main has no handler`);
});
