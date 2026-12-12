/**
 * PERF.ui-text-canvas-churn — tinted / outlined text draws from glyph sheets
 * pre-tinted once per colour, not through a fresh scratch canvas per label
 * (half of all UI canvas churn in the 2026-10-03 churn probe, and the source
 * of the many small GPU canvases behind BUG.ui-text-blank-iosurface-exhaustion).
 * The test environment has no 2D canvas, so a recording stub stands in.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ACFontRenderer } from '../packages/renderer/src/ui/ACFontRenderer.ts';
import { ACFont, type FontCharDesc } from '../packages/dat-parser/src/file-types/ACFont.ts';

interface Op { op: string; args: unknown[] }
interface FakeCanvas { width: number; height: number; ops: Op[]; getContext(): unknown }

let created: FakeCanvas[] = [];
const saved = (globalThis as { document?: unknown }).document;

function fakeCanvas(): FakeCanvas {
  const c: FakeCanvas = {
    width: 0, height: 0, ops: [],
    getContext() {
      const rec = (op: string) => (...args: unknown[]) => { c.ops.push({ op, args }); };
      return {
        drawImage: rec('drawImage'), fillRect: rec('fillRect'), scale: rec('scale'),
        putImageData: rec('putImageData'), createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        set globalCompositeOperation(v: string) { c.ops.push({ op: 'gco', args: [v] }); },
        set fillStyle(v: string) { c.ops.push({ op: 'fillStyle', args: [v] }); },
      };
    },
  };
  created.push(c);
  return c;
}

function font(withBackground: boolean): ACFont {
  const f = new ACFont();
  f.maxCharHeight = 12;
  f.numHorizontalBorderPixels = 1;
  f.numVerticalBorderPixels = 1;
  const glyph = (ch: string, x: number): FontCharDesc => ({ unicode: ch.charCodeAt(0), offsetX: x, offsetY: 0, width: 6, height: 10, horizontalOffsetBefore: 0, horizontalOffsetAfter: 0, verticalOffsetBefore: 0 });
  f.charDescs = [glyph('A', 0), glyph('B', 8), glyph('C', 16)];
  f.backgroundSurfaceDataId = withBackground ? 1 : 0;
  return f;
}

function renderer(withBackground = false): ACFontRenderer {
  const r = new ACFontRenderer(font(withBackground));
  r.initSpritesheet(32, 16, new Uint8Array(32 * 16 * 4));
  if (withBackground) r.initBackgroundSpritesheet(32, 16, new Uint8Array(32 * 16 * 4));
  created = [];
  return r;
}

beforeEach(() => { (globalThis as { document?: unknown }).document = { createElement: () => fakeCanvas() }; created = []; });
afterEach(() => { (globalThis as { document?: unknown }).document = saved; });

describe('ACFontRenderer tinted text', () => {
  it('repaints a returned label without retaining its outline, truncation or typeface', () => {
    const r = renderer(true);
    const label = r.renderTextToCanvas('AB', '#fff', 2, '#000');
    const removeAttribute = vi.fn();
    Object.assign(label, {
      tagName: 'CANVAS',
      getAttributeNames: () => ['width', 'height', 'style', 'data-ac-full-text', 'data-ac-font'],
      removeAttribute,
    });
    const count = created.length;
    expect(r.renderTextToCanvas('C', '#fff', 1, undefined, label)).toBe(label);
    expect(created).toHaveLength(count);
    expect(removeAttribute.mock.calls.flat()).toEqual(['style', 'data-ac-full-text', 'data-ac-font']);
    const fresh = r.renderTextToCanvas('C', '#fff');
    expect([label.width, label.height]).toEqual([fresh.width, fresh.height]);
    expect(fresh).not.toBe(label);
    const replacement = renderer();
    expect(replacement.renderTextToCanvas('C', '#fff', 1, undefined, label)).not.toBe(label);
  });

  it('allocates a new surface if the returned label lost its drawing context', () => {
    const r = renderer();
    const label = r.renderTextToCanvas('A');
    Object.assign(label, { tagName: 'CANVAS', getContext: () => ({ isContextLost: () => true }) });
    expect(r.renderTextToCanvas('B', undefined, 1, undefined, label)).not.toBe(label);
    expect(created).toHaveLength(2);
  });

  it('keeps chat pixels through the last glyph and knows when a wider line will fit another word', () => {
    const r = renderer();
    // Each letter is 6px, spaces in this test font have no glyph.
    const result = r.renderChatBitmap('AB C AB\nC', 16, '#ffff00')!;
    expect([result.canvas.width, result.canvas.height]).toEqual([12, 48]);
    expect(result.reflowAt).toBe(18);
    expect(r.renderChatBitmap('AB C AB\nC', 18, '#ffff00')?.canvas.height).toBe(36);
    expect(r.renderChatBitmap('AB C', 18, '#ffff00')?.canvas.height).toBe(12);
    expect(r.renderChatBitmap('ABC', 16, '#ffff00')).toBeNull();
    expect(r.renderChatBitmap('A\n\nB', 500, '#ffff00')?.reflowAt).toBe(Infinity);
  });

  it('keeps overhanging pixels and positive trailing advances when reducing a chat bitmap', () => {
    const f = font(false);
    f.charDescs[0].horizontalOffsetAfter = -2;
    f.charDescs[1].horizontalOffsetAfter = 3;
    const r = new ACFontRenderer(f);
    r.initSpritesheet(32, 16, new Uint8Array(32 * 16 * 4));
    expect(r.renderChatBitmap('A', 100, '#fff')?.canvas.width).toBe(6);
    expect(r.renderChatBitmap('B', 100, '#fff')?.canvas.width).toBe(9);
    expect(r.renderChatBitmap('A', 5, '#fff')).toBeNull();
  });

  it('uses one layout for both the canvas dimensions and the outlined text', () => {
    const r = renderer(true);
    const layout = vi.spyOn(r, 'layoutText');
    const c = r.renderTextToCanvas('CAB', '#ff0000', 2, '#000000');
    expect(c.width).toEqual(40);
    expect(layout).toHaveBeenCalledTimes(1);
  });

  it('makes exactly one canvas per label once the colour is cached', () => {
    const r = renderer();
    r.renderTextToCanvas('ABC', '#ff0000');
    expect(created).toHaveLength(2);           // the label + the red sheet (first use)
    created = [];
    for (let i = 0; i < 20; i++) r.renderTextToCanvas(i % 2 ? 'AB' : 'CAB', '#ff0000');
    expect(created).toHaveLength(20);          // labels only
  });

  it("tints the cached sheet the old way: copy, then 'source-in' fill with the colour", () => {
    const r = renderer();
    r.renderTextToCanvas('A', '#00ff00');
    const sheet = created[1];
    expect(sheet.ops.map((o) => o.op)).toEqual(['drawImage', 'gco', 'fillStyle', 'fillRect']);
    expect(sheet.ops[1].args).toEqual(['source-in']);
    expect(sheet.ops[2].args).toEqual(['#00ff00']);
    // The label draws each glyph straight from that sheet at its layout position.
    const label = created[0];
    const draws = label.ops.filter((o) => o.op === 'drawImage');
    expect(draws).toHaveLength(1);
    expect(draws[0].args[0]).toBe(sheet);
    expect(draws[0].args.slice(1, 5)).toEqual([0, 0, 6, 10]);
  });

  it('outlines draw pre-tinted halos (background sheet) or the 8 neighbour glyphs, no scratch canvas', () => {
    const withBg = renderer(true);
    withBg.renderTextToCanvas('AB', '#ffffff', 1, '#000000');
    expect(created).toHaveLength(3);           // label + black halo sheet + white glyph sheet
    created = [];
    withBg.renderTextToCanvas('AB', '#ffffff', 1, '#000000');
    expect(created).toHaveLength(1);
    expect(created[0].ops.filter((o) => o.op === 'drawImage')).toHaveLength(4);   // 2 halos + 2 glyphs

    const noBg = renderer(false);
    noBg.renderTextToCanvas('AB', '#ffffff', 1, '#000000');
    created = [];
    noBg.renderTextToCanvas('AB', '#ffffff', 1, '#000000');
    expect(created).toHaveLength(1);
    expect(created[0].ops.filter((o) => o.op === 'drawImage')).toHaveLength(8 * 2 + 2);
  });

  it('keeps a bounded number of tinted sheets', () => {
    const r = renderer();
    for (let i = 0; i < 200; i++) r.renderTextToCanvas('A', `rgb(${i},0,0)`);
    const sheets = created.filter((c) => c.width === 32);
    expect(sheets.length).toBe(200);           // each new colour tints once…
    created = [];
    r.renderTextToCanvas('A', 'rgb(199,0,0)');  // …a recent one is still cached
    expect(created).toHaveLength(1);
    r.renderTextToCanvas('A', 'rgb(0,0,0)');    // …the oldest was evicted
    expect(created).toHaveLength(3);
  });
});
