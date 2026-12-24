import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures/extension';
import { skipOnboarding, startRecording, stopRecording } from './fixtures/panel';

// Contrast and focus, measured from the colours the real panel resolves to, in both OS colour schemes.

type Rgba = [number, number, number, number];

const over = (top: Rgba, under: Rgba): Rgba => [0, 1, 2].map(i => top[i] * top[3] + under[i] * (1 - top[3])).concat(1) as Rgba;
const luminance = (colour: Rgba) => {
  const [r, g, b] = colour.slice(0, 3).map(channel => { const v = channel / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: Rgba, b: Rgba) => { const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (high + 0.05) / (low + 0.05); };

/** Any CSS colour (rgb, color(), color-mix result) as sRGB bytes with alpha from 0 to 1. */
function rgba(panel: Page, colour: string): Promise<Rgba> {
  return panel.evaluate(value => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    context.fillStyle = value;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255] as [number, number, number, number];
  }, colour);
}

const style = (locator: Locator, property: string, pseudo?: string) =>
  locator.evaluate((element, [name, of]) => getComputedStyle(element, of).getPropertyValue(name!), [property, pseudo] as const);

/** The colour painted behind an element: the backgrounds of its ancestors, composited. */
async function surfaceBehind(panel: Page, locator: Locator) {
  const layers = await locator.evaluate(element => {
    const list: string[] = [];
    for (let node = element.parentElement; node; node = node.parentElement) list.push(getComputedStyle(node).backgroundColor);
    return list;
  });
  // The canvas under everything is painted with the root background.
  let result: Rgba = [255, 255, 255, 1];
  for (const layer of layers.reverse()) result = over(await rgba(panel, layer), result);
  return result;
}

/** Moves focus with the keyboard only, so :focus-visible applies the way it does for a keyboard user. */
async function tabTo(panel: Page, locator: Locator) {
  await expect(locator).toBeVisible();
  for (let presses = 0; presses < 80; presses++) {
    await panel.keyboard.press('Tab');
    if (await locator.evaluate(element => element === document.activeElement)) return;
  }
  throw new Error('Tab never reached the control.');
}

async function expectFocusOutline(panel: Page, locator: Locator, what: string) {
  await tabTo(panel, locator);
  expect.soft(await style(locator, 'outline-style'), `${what}: outline style`).toBe('solid');
  expect.soft(parseFloat(await style(locator, 'outline-width')), `${what}: outline width`).toBeGreaterThanOrEqual(2);
  const behind = await surfaceBehind(panel, locator);
  const outline = over(await rgba(panel, await style(locator, 'outline-color')), behind);
  expect.soft(contrast(outline, behind), `${what}: outline against the surface behind it`).toBeGreaterThanOrEqual(3);
}

async function knobContrast(panel: Page, control: Locator) {
  const track = over(await rgba(panel, await style(control, 'background-color')), await surfaceBehind(panel, control));
  return contrast(over(await rgba(panel, await style(control, 'background-color', '::after')), track), track);
}

/** ::placeholder lives in the input's user-agent shadow tree, which only the DevTools protocol can reach. */
async function placeholderContrast(panel: Page, testId: string) {
  type Node = { nodeId: number; attributes?: string[]; children?: Node[]; shadowRoots?: Node[] };
  const cdp = await panel.context().newCDPSession(panel);
  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true }) as { root: Node };
  const attribute = (node: Node, name: string) => { const at = node.attributes?.indexOf(name) ?? -1; return at >= 0 && at % 2 === 0 ? node.attributes![at + 1] : undefined; };
  const find = (node: Node, test: (node: Node) => boolean): Node | undefined => {
    if (test(node)) return node;
    for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) { const found = find(child, test); if (found) return found; }
    return undefined;
  };
  const field = find(root, node => attribute(node, 'data-testid') === testId)!;
  const placeholder = find(field, node => /placeholder/.test(attribute(node, 'pseudo') ?? attribute(node, 'id') ?? ''))!;
  const { computedStyle } = await cdp.send('CSS.getComputedStyleForNode', { nodeId: placeholder.nodeId });
  await cdp.detach();
  const value = (name: string) => computedStyle.find(entry => entry.name === name)!.value;
  const locator = panel.getByTestId(testId);
  const background = over(await rgba(panel, await style(locator, 'background-color')), await surfaceBehind(panel, locator));
  const [r, g, b, a] = await rgba(panel, value('color'));
  return contrast(over([r, g, b, a * Number(value('opacity'))], background), background);
}

for (const scheme of ['light', 'dark'] as const) {
  test(`${scheme}: focus outlines, the Stop button, the switch, and placeholders meet contrast`, async ({ panel }) => {
    // Reduced motion turns transitions off, so every computed colour is the final one.
    await panel.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await skipOnboarding(panel);
    const toggle = panel.getByTestId('record-values');
    expect.soft(await knobContrast(panel, toggle), 'switch knob, off').toBeGreaterThanOrEqual(3);
    const track = await rgba(panel, await style(toggle, 'background-color'));
    expect.soft(contrast(track, await surfaceBehind(panel, toggle)), 'switch track, off').toBeGreaterThanOrEqual(3);
    await expectFocusOutline(panel, toggle, 'switch');
    await panel.keyboard.press('Space');
    await expect(toggle).toBeChecked();
    expect.soft(await knobContrast(panel, toggle), 'switch knob, checked').toBeGreaterThanOrEqual(3);
    await expectFocusOutline(panel, panel.getByTestId('start'), 'button');

    await startRecording(panel);
    const stop = panel.getByTestId('stop');
    const fill = await rgba(panel, await style(stop, 'background-color'));
    expect.soft(await rgba(panel, await style(stop, 'color')), 'Stop label colour').toEqual([255, 255, 255, 1]);
    expect.soft(contrast([255, 255, 255, 1], fill), 'white on the Stop fill').toBeGreaterThanOrEqual(4.5);
    await expectFocusOutline(panel, stop, 'Stop button');

    await stopRecording(panel);
    expect.soft(await placeholderContrast(panel, 'title'), 'title placeholder').toBeGreaterThanOrEqual(4.5);
    expect.soft(await placeholderContrast(panel, 'expected'), 'textarea placeholder').toBeGreaterThanOrEqual(4.5);
    const title = panel.getByTestId('title');
    const border = await rgba(panel, await style(title, 'border-top-color'));
    expect.soft(contrast(border, await surfaceBehind(panel, title)), 'input border').toBeGreaterThanOrEqual(3);
    await expectFocusOutline(panel, title, 'text input');
    await expectFocusOutline(panel, panel.getByTestId('expected'), 'textarea');
    await expectFocusOutline(panel, panel.getByTestId('step').first().getByRole('checkbox'), 'checkbox');
  });
}

test('forced-colours mode keeps the focus outline and the switch knob', async ({ panel }) => {
  await panel.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await skipOnboarding(panel);
  const toggle = panel.getByTestId('record-values');
  await tabTo(panel, toggle);
  expect(await style(toggle, 'outline-style')).toBe('solid');
  expect(parseFloat(await style(toggle, 'outline-width'))).toBeGreaterThanOrEqual(2);
  expect(await knobContrast(panel, toggle), 'switch knob, off').toBeGreaterThanOrEqual(3);
  await panel.keyboard.press('Space');
  await expect(toggle).toBeChecked();
  expect(await knobContrast(panel, toggle), 'switch knob, checked').toBeGreaterThanOrEqual(3);
});

test('excluded evidence stays readable and says it is not included', async ({ panel, site }) => {
  await skipOnboarding(panel);
  await startRecording(panel);
  await site.getByRole('button', { name: 'Log problem' }).click();
  await expect(panel.getByTestId('live-counts')).toContainText('1 console errors');
  await stopRecording(panel);
  const item = panel.getByTestId('evidence-item').first();
  await expect(item.getByText('Not included')).toHaveCount(0);
  await item.getByTestId('include-evidence').uncheck();
  await expect(item.getByText('Not included', { exact: true })).toBeVisible();
  expect(await style(item, 'opacity')).toBe('1');
  expect(await style(item, 'border-top-style')).toBe('dashed');
});
