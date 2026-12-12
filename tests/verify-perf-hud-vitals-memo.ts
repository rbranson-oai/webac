/**
 * PERF.hud-vitals-per-frame (2026-11-15) — GameUI.updateHUD runs every frame
 * and updateVitalBarDAT formatted three toLocaleString pairs and wrote three
 * inline clip-path styles each time (~2 % of a 10x-throttled frame in the
 * Holtburg academy). It now writes the clip and formats / paints the text only
 * when they change. Pins: the same output as before for every change, no
 * writes while nothing changes, and a reset cache (a rebuilt HUD) repaints.
 *
 * Drives the real GameUI under happy-dom (tests/_harness/dom.ts).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { loadDomWindow, installDomGlobals, restoreDomGlobals } from './_harness/dom.js';
import {
  RadarBlipShape, RADAR_PLAYER_MARKER_CSS, blipPixels, selectedPixels, playerMarkerPixels,
  paintRadarDisc, scaleBlipColor, type RadarHit,
} from '../packages/renderer/src/ui/RadarBlips.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const domWindow: any = await loadDomWindow({ innerWidth: 1024, innerHeight: 768 });
const DOM_GLOBALS = ['window', 'document', 'localStorage', 'HTMLElement', 'Node', 'Event', 'MouseEvent'] as const;

describe('the HUD repaints only what changed', () => {
  const saved: Partial<Record<(typeof DOM_GLOBALS)[number], unknown>> = {};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let ui: any;

  beforeAll(async () => {
    installDomGlobals(domWindow, DOM_GLOBALS, saved);
    const mod = await import('../packages/renderer/src/ui/GameUI.js');
    const container = domWindow.document.createElement('div');
    domWindow.document.body.appendChild(container);
    ui = new mod.GameUI(container);
  });
  afterAll(() => restoreDomGlobals(DOM_GLOBALS, saved));

  it('keeps radar hits current without repainting identical pixels, even with mutable dots', () => {
    let clears = 0;
    const pixels: [number, number, string][] = [];
    const ctx = {
      fillStyle: '',
      clearRect() { clears++; pixels.length = 0; },
      fillRect(x: number, y: number) { pixels.push([x, y, this.fillStyle]); },
    };
    const mount = () => {
      const canvas = domWindow.document.createElement('canvas');
      canvas.id = 'radar-canvas';
      canvas.width = canvas.height = 120;
      canvas.getContext = () => ctx;
      domWindow.document.body.appendChild(canvas);
      return canvas;
    };
    const canvas = mount();
    const dot = { guid: 1, name: 'A', dx: 15, dz: 0, dy: 0, shape: RadarBlipShape.Default, color: '#ff0000' };
    Object.assign(ui.hud, { radarDots: [dot], selectedTargetGuid: 0, isIndoors: false, headingDegrees: 0 });
    ui.drawRadar();
    const marker = playerMarkerPixels(60, 60).map(([x, y]) => [x, y, RADAR_PLAYER_MARKER_CSS]);
    expect(pixels).toEqual([...blipPixels(dot.shape, 70, 60).map(([x, y]) => [x, y, dot.color]), ...marker]);
    dot.guid = 2; dot.name = 'B'; dot.dx += 0.1;
    for (let i = 0; i < 50; i++) ui.drawRadar();
    expect(clears).toBe(1);
    expect(ui.radarObjectUnderMouse(70, 60)).toBe(2);
    expect(ui.radarBlipHits[0].name).toBe('B');

    dot.shape = RadarBlipShape.Threat;
    ui.drawRadar();
    dot.dy = 6;
    ui.drawRadar();
    ui.hud.selectedTargetGuid = 2;
    ui.drawRadar();
    expect(clears).toBe(4);
    expect(pixels).toEqual([
      ...[...blipPixels(dot.shape, 70, 60), ...selectedPixels(70, 60)].map(([x, y]) => [x, y, '#a60000']),
      ...marker,
    ]);
    ui.hud.radarDots.push({ ...dot, guid: 3, color: '#00ff00' });
    ui.drawRadar();
    ui.hud.radarDots.reverse();
    ui.drawRadar();
    expect(clears).toBe(6);
    expect(pixels[0][2]).toBe('#00a600');
    ui.hud.isIndoors = true;
    ui.drawRadar();
    expect(pixels[0][0]).toBe(90);
    ui.hud.radarDots.length = 0;
    ui.drawRadar();
    ui.drawRadar();
    expect(clears).toBe(8);
    expect(pixels).toEqual(marker);
    expect(ui.radarObjectUnderMouse(90, 60)).toBe(0);
    canvas.remove();
    const replacement = mount();
    ui.drawRadar();
    expect(clears).toBe(9);
    replacement.remove();
  });

  it('paints a busy radar in one upload with the same ordered pixels and no trails', () => {
    let creates = 0;
    let writes = 0;
    let painted: Uint8ClampedArray | undefined;
    const ctx = {
      createImageData(width: number, height: number) {
        creates++;
        return { width, height, data: new Uint8ClampedArray(width * height * 4) };
      },
      putImageData(image: ImageData, x: number, y: number) {
        expect([x, y]).toEqual([0, 0]);
        writes++;
        painted = image.data;
      },
    } as unknown as CanvasRenderingContext2D;
    const dots: RadarHit[] = Array.from({ length: 48 }, (_, i) => ({
      guid: i + 1, name: String(i), shape: 1 + i % 6, selected: i % 9 === 0,
      x: 20 + (i % 7) * 8, y: 20 + (i % 10) * 8, color: i % 3 ? '#80b2F9' : '#f10055', brightness: i % 2 ? 1 : 0.65,
    }));
    dots[1].x = dots[0].x;
    dots[1].y = dots[0].y;
    for (const size of [120, 120, 150]) {
      const expected = new Uint8ClampedArray(size * size * 4);
      function draw(pixels: readonly (readonly [number, number])[], css: string) {
        const color = parseInt(css.slice(1), 16);
        for (const [x, y] of pixels) expected.set([color >> 16, (color >> 8) & 255, color & 255, 255], (y * size + x) * 4);
      }
      for (const d of dots) {
        const css = scaleBlipColor(d.color, d.brightness);
        draw(blipPixels(d.shape, d.x, d.y), css);
        if (d.selected) draw(selectedPixels(d.x, d.y), css);
      }
      draw(playerMarkerPixels(60, 60), RADAR_PLAYER_MARKER_CSS);
      paintRadarDisc(ctx, size, 60, 60, dots);
      expect(painted?.length).toBe(expected.length);
      expect(expected.findIndex((v, i) => v !== painted?.[i])).toBe(-1);
      dots.reverse();
      dots.splice(0, 10);
    }
    expect([creates, writes]).toEqual([2, 3]);
  });

  it('redraws persistent text on content, font readiness, sheet recovery and context changes only', () => {
    const canvas = domWindow.document.createElement('canvas');
    const lines: string[] = [];
    const ctx = { clearRect() {}, fillText(text: string) { lines.push(text); } };
    canvas.getContext = () => ctx;
    const draw = (value: string) => ui.renderACTextToCanvas(canvas, value, '#ffffff');
    const original = ui.fontRenderer;
    try {
      const heals: Array<() => void> = [];
      ui.fontRenderer = {
        isReady: false,
        renderToCanvas(_ctx: unknown, text: string) { lines.push('ready ' + text); },
        onHeal(cb: () => void) { heals.push(cb); },
      };
      ui.watchFontHeal(ui.fontRenderer);
      ui.watchFontHeal(ui.fontRenderer);
      expect(heals).toHaveLength(1);
      for (let frame = 0; frame < 30; frame++) draw('FPS: 60');
      draw('FPS: 61');
      ui.fontRenderer.isReady = true;
      draw('FPS: 61');
      draw('FPS: 61');
      heals[0]();
      draw('FPS: 61');
      draw('FPS: 61');
      canvas.dispatchEvent(new domWindow.Event('contextrestored'));
      draw('FPS: 61');
      expect(lines).toEqual(['FPS: 60', 'FPS: 61', 'ready FPS: 61', 'ready FPS: 61', 'ready FPS: 61']);
    } finally {
      ui.fontRenderer = original;
    }
  });

  function rig() {
    const fill = domWindow.document.createElement('div');
    const text = domWindow.document.createElement('div');
    text.dataset.elementId = '10000376';
    let clipWrites = 0;
    let clip = '';
    Object.defineProperty(fill.style, 'clipPath', { configurable: true, get: () => clip, set: (v: string) => { clip = v; clipWrites++; } });
    const painted: string[] = [];
    ui.vitalsHandle = { setText: (_id: number, t: string) => { painted.push(t); } };
    return { fill, text, painted, clipWrites: () => clipWrites, clip: () => clip };
  }

  it('paints the retail text and clip once, then nothing while the vital holds', () => {
    const r = rig();
    const s = { current: 1234.7, max: 2000, fraction: 1234.7 / 2000, regenRate: 0 };
    let last = '';
    last = ui.updateVitalBarDAT(r.fill, r.text, s, last);
    expect(last).toBe(`${(1234).toLocaleString()}/${(2000).toLocaleString()}`);
    expect(r.painted).toEqual([last]);
    expect(r.clip()).toBe(`inset(0 ${((1 - s.fraction) * 100).toFixed(1)}% 0 0)`);
    expect(r.clipWrites()).toBe(1);
    for (let i = 0; i < 100; i++) last = ui.updateVitalBarDAT(r.fill, r.text, s, last);
    expect(r.painted.length).toBe(1);
    expect(r.clipWrites()).toBe(1);
  });

  it('a change repaints exactly what changed; a reset cache repaints the same text', () => {
    const r = rig();
    const s = { current: 50, max: 100, fraction: 0.5, regenRate: 0 };
    let last = ui.updateVitalBarDAT(r.fill, r.text, s, '');
    // Sub-point regen: the floored text and the 0.1 % clip step stay put.
    s.current = 50.4; s.fraction = 0.5004;
    last = ui.updateVitalBarDAT(r.fill, r.text, s, last);
    expect(r.painted).toEqual(['50/100']);
    expect(r.clipWrites()).toBe(1);
    // A real change: both move.
    s.current = 61; s.fraction = 0.61;
    last = ui.updateVitalBarDAT(r.fill, r.text, s, last);
    expect(r.painted).toEqual(['50/100', '61/100']);
    expect(r.clip()).toBe('inset(0 39.0% 0 0)');
    expect(r.clipWrites()).toBe(2);
    // renderHUD resets lastText to '' (fresh canvases): the same values paint again.
    last = ui.updateVitalBarDAT(r.fill, r.text, s, '');
    expect(last).toBe('61/100');
    expect(r.painted).toEqual(['50/100', '61/100', '61/100']);
    // A new fill element (a rebuilt HUD) takes its clip at once.
    const r2 = rig();
    ui.updateVitalBarDAT(r2.fill, r2.text, s, '');
    expect(r2.clip()).toBe('inset(0 39.0% 0 0)');
  });
});
