/**
 * Time 36,000 scripted HUD updates using the real UI, a synthetic glyph sheet
 * and local player data. No DAT files, server or credentials are needed.
 *
 * node tools/bench-ui.mjs [path to a baseline checkout with dependencies]
 * Set CHROMIUM_PATH to use an installed Chromium instead of Playwright's.
 * The timing covers synchronous UI work, excluding output checks, browser
 * presentation and the 3D scene. It cannot be interpreted as game FPS.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';

async function measure(browser, root) {
  const bundle = await build({
    absWorkingDir: root, bundle: true, format: 'esm', target: 'es2022', write: false,
    tsconfig: 'tsconfig.json',
    stdin: {
      resolveDir: root,
      contents: `
        export { GameUI } from './packages/renderer/src/ui/GameUI.ts';
        export { LayoutRenderer } from './packages/renderer/src/ui/LayoutRenderer.ts';
        export { ACFontRenderer } from './packages/renderer/src/ui/ACFontRenderer.ts';
        export { PlayerState } from './packages/renderer/src/player/PlayerState.ts';
        export { StatModType, PropertyInt } from './packages/shared/src/index.ts';
      `,
    },
  });
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 } });
  try {
    const errors = [];
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    // Fulfil every request in memory, including the page itself.
    const origin = 'http://127.0.0.1:4312';
    await page.route('**/*', route => route.request().url() === origin + '/app.js'
      ? route.fulfill({ contentType: 'application/javascript', body: bundle.outputFiles[0].text })
      : route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><style>html,body{margin:0;overflow:hidden;background:#282828}#ui{width:1024px;height:768px;position:absolute}</style><div id="ui"></div>',
      }));
    await page.goto(origin);
    const result = await page.evaluate(exerciseHUD);
    assert.deepEqual(errors, []);
    const digest = createHash('sha256').update(JSON.stringify(result.samples)).digest('hex');
    console.log(root, { ...result.times, checks: result.samples.length, digest });
    return result;
  } finally {
    await context.close();
  }
}

async function exerciseHUD() {
  const { GameUI, LayoutRenderer, ACFontRenderer, PlayerState, StatModType: S, PropertyInt: P } = await import('/app.js');
  const state = new PlayerState();
  const skills = new Map();
  for (let i = 1; i <= 54; i++) {
    skills.set(i, {
      name: 'Skill ' + (i * 7 % 54), minLevel: i % 2 + 1,
      formula: { w: i % 13, x: 1, y: 1, z: 3 + i % 2, attr1: i % 6 + 1, attr2: (i + 3) % 6 + 1 },
    });
    if (i % 4) state.skills.setSkill(i, 1 + i % 3, i, 5, i * 1000);
    state.serverIntProps.set(i, i * 9);
  }
  const entry = (i, time = 0) => ({
    spellId: i + 2000, layer: 1, spellCategory: i % 45, powerLevel: 100 + (i + time) % 25,
    startTime: -100 + i + time, duration: 1200, casterGuid: 5,
    statModType: [S.Attribute, S.SecondAtt, S.Skill, S.Skill, S.Float, S.Skill][i % 6]
      | (i % 10 ? S.SingleStat : S.MultipleStat) | (i % 5 ? S.Additive : S.Multiplicative)
      | (i % 3 ? 0 : S.Beneficial),
    statModKey: i % 10 ? 1 + (i * 5 + time) % [6, 6, 54, 54, 3, 54][i % 6] : 0,
    statModValue: Math.fround(i % 5 ? (i + 7) % 18 - 3 : 0.951),
  });
  state.enchantments.loadRegistry(Array.from({ length: 60 }, (_, i) => entry(i)));
  const ui = new GameUI(document.getElementById('ui'));
  ui.showGame();
  const bars = ['health', 'stamina', 'mana'].map((name, i) => {
    const fill = document.createElement('div'), text = document.createElement('div');
    document.body.append(fill, text);
    text.dataset.elementId = '10000' + i;
    ui[name + 'FillEl'] = fill;
    ui[name + 'TextEl'] = text;
    return text;
  });
  // Uneven glyph sizes and offsets exercise the bitmap and wrapping paths.
  ui.fontRenderer = new ACFontRenderer({
    charDescs: Array.from({ length: 95 }, (_, i) => ({
      unicode: i + 32, offsetX: 2 + i % 16 * 12, offsetY: 2 + Math.floor(i / 16) * 14,
      width: 3 + i % 6, height: 7 + i % 4, horizontalOffsetBefore: i % 3 - 1,
      horizontalOffsetAfter: i % 2, verticalOffsetBefore: i % 4,
    })),
    backgroundSurfaceDataId: 1, numHorizontalBorderPixels: 1, numVerticalBorderPixels: 1, maxCharHeight: 14,
  });
  const sheet = new Uint8Array(192 * 96 * 4).fill(255);
  for (let i = 0; i < sheet.length; i += 4) sheet[i + 3] = ((i / 4 * 13) ^ (i / 7)) % 255;
  ui.fontRenderer.initSpritesheet(192, 96, sheet);
  ui.fontRenderer.initBackgroundSpritesheet(192, 96, sheet);
  const layout = new LayoutRenderer({}, {}, ui.fontRenderer);
  const desc = { properties: new Map(), states: new Map() };
  const byId = new Map(bars.map(el => [parseInt(el.dataset.elementId, 16), el]));
  for (const bar of bars) bar.style.cssText = 'position:relative;width:130px;height:18px';
  ui.vitalsHandle = { setText(id, text) { layout.renderTextInto(byId.get(id), text, '#ffffef', desc, 0); } };
  const costs = Array.from({ length: 270 }, (_, i) => BigInt(i * 1800));
  ui.skillTable = { skills };
  const hud = ui.hud;
  const dots = Array.from({ length: 120 }, (_, i) => ({
    name: 'Blip ' + i, guid: i + 1, dx: (i % 15 - 7) * 5 + 0.22, dz: (Math.floor(i / 15) % 15 - 7) * 5 + 0.71,
    dy: i % 10 - 3, shape: i % 6 + 1,
    color: ['#ff0000', '#00ff00', '#ffb110', '#ffffff', '#3821ff', '#ff8899', '#ff00ee'][i % 7],
  }));
  const radar = document.getElementById('radar-canvas');
  const maps = [24, 55, 120, 55].map(n => dots.slice(0, n));
  const chat = document.createElement('div');
  chat.style.cssText = 'position:absolute;width:430px;height:160px;overflow:auto;padding:0px 5px;scrollbar-width:none';
  document.body.appendChild(chat);
  ui.chatMessages = chat;
  ui.optionsSettings.displayTimestamps = false;
  state.vitals.initToMax(state.attributes);

  let target = null, motion = 0;
  function update(i) {
    const batch = Math.floor(i / 60);
    hud.radarDots = maps[batch % maps.length];
    hud.isIndoors = batch % 8 === 3;
    hud.showDebug = batch % 20 === 4;
    if (i % 300 === 0) {
      const id = batch % 15 + 1;
      target = batch % 30 === 0 ? null : {
        id, name: 'Player ' + id, healthReceived: true, healthFraction: 1, type: 'creature', stackSize: 0,
      };
      hud.target = target;
      hud.selectedTargetGuid = target?.id ?? 0;
    }
    if (target && batch % 40 === 11 && i % 5 === 0) target.stackSize = 2 + i % 8;
    if (target && i % 10 === 0) {
      target.healthFraction = i % 300 / 300;
      target.manaFraction = i % 110 / 110;
    }
    if (i % 60 === 1) ui.addSystemMessage('Marker ' + i + ' reached.');
    if (i % 60 === 31) ui.addSystemMessage('Another member arrived at the meeting place. ' + i);
    if (i % 15 === 3) {
      state.vitals.setCurrent(1 + batch % 3, i % 8, state.attributes);
      hud.updateVitals(state);
    }
    if (i % 240 === 0) {
      state.serverIntProps.set(P.GearMaxHealth, i % 7);
      state.serverIntProps.set(P.Enlightenment, i % 19);
      state.skills.setSkill(1 + batch % 54, 2, batch % 30, 5, i * 70);
      state.attributes.setRaises(1 + batch % 6, batch % 4);
      state.xp.setXp(BigInt(i * 37), BigInt(i % 1800));
    }
    if (i % 420 === 0) state.enchantments.upsertRegistryEntry(entry(batch % 60, batch));
    if (batch % 4) motion++;
    if (i % 2 === 0) hud.radarDots[i % hud.radarDots.length].dx = i % 53 - 27;
    hud.updateProgress(state);
    hud.updateCompass(motion * 0.031);
    hud.updatePosition(32560 + motion * 0.07, 4, 24821);
    hud.updateFPS(66);
    ui.syncFromPlayerState(state, costs);
    ui.setPlayerMapCell(Math.floor(hud.position.x / 24), Math.floor(hud.position.z / 24), !hud.isIndoors);
    ui.updateHUD();
  }

  function pixels(canvas, width = canvas.width) {
    let hash = 5381;
    for (const byte of canvas.getContext('2d').getImageData(0, 0, width, canvas.height).data) {
      hash = (Math.imul(33, hash) ^ byte) >>> 0;
    }
    return [width, canvas.height, hash];
  }
  const samples = [], durations = [];
  for (let batch = 0; batch < 600; batch++) {
    const start = performance.now();
    for (let j = 0; j < 60; j++) update(batch * 60 + j);
    durations.push((performance.now() - start) * 1000 / 60);
    // The readbacks are deliberately outside the timed section. Pad short
    // chat bitmaps to the display width when comparing transparent margins.
    const line = chat.lastElementChild.lastElementChild;
    const name = ui.targetNameHost.querySelector('canvas');
    const content = JSON.stringify([ui.charInfo, ui.radarBlipHits, hud.acCoordinates,
      ui.lastCoordText, ui.coordCanvas.style.display, ui.targetPanel.outerHTML, ui.getToolbarSplitState(),
      bars.map(el => [el.outerHTML, pixels(el.querySelector('canvas'))]),
    ], (_, value) => typeof value === 'bigint' ? value.toString() : value);
    let hash = 5381;
    for (let i = 0; i < content.length; i++) hash = (Math.imul(33, hash) ^ content.charCodeAt(i)) >>> 0;
    samples.push([hash, pixels(radar), pixels(ui.coordCanvas), name && pixels(name), pixels(line, parseInt(line.style.width)),
      chat.scrollTop, chat.scrollHeight, chat.childElementCount, chat.firstElementChild.dataset.chatText]);
  }
  durations.sort((a, b) => a - b);
  return {
    samples,
    times: {
      meanUsPerUpdate: durations.reduce((sum, x) => sum + x, 0) / durations.length,
      p95BatchUsPerUpdate: durations[Math.floor(durations.length * 0.95)],
    },
  };
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
try {
  const before = process.argv[2] && await measure(browser, resolve(process.argv[2]));
  const after = await measure(browser, process.cwd());
  if (before) {
    assert.equal(after.samples.length, before.samples.length);
    after.samples.forEach((sample, i) => assert.deepEqual(sample, before.samples[i], 'HUD mismatch in batch ' + i));
    const savings = 100 * (1 - after.times.meanUsPerUpdate / before.times.meanUsPerUpdate);
    console.log(`All ${after.samples.length} samples matched. UI time reduction: ${savings.toFixed(1)}%.`);
  }
} finally {
  await browser.close();
}
