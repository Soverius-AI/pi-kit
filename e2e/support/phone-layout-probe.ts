import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BrowserWindow, NativeImage } from 'electron';
import { bounded } from './instance';

export interface HeldRun {
  asked: Promise<void>;
  release(): void;
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

interface Layout {
  width: number;
  height: number;
  overflow: boolean;
  well: Box;
  prompt: Box;
  tools: Box;
  voice: Box;
  send: Box | null;
  stop: Box | null;
  settings: Box;
  model: Box;
  effort: Box;
  protection: Box;
  delivery: Box | null;
  deliveryValue: Box | null;
  deliveryLabel: string | null;
  modelLabel: string;
  fieldSize: number;
  headerOverflow: string;
}

const measure = `(() => {
  const box=selector=>document.querySelector(selector)?.getBoundingClientRect().toJSON()??null;
  return {width:innerWidth,height:innerHeight,overflow:document.documentElement.scrollWidth>innerWidth,well:box('.pk-well'),
    prompt:box('.pk-well textarea'),tools:box('.pk-tools .btn'),voice:box('[data-testid="voice-button"]'),
    send:box('[data-testid="send"]'),stop:box('[data-testid="stop"]'),settings:box('.pk-composer-settings'),
    model:box('[data-testid="model-chip"]'),effort:box('[data-testid="composer-effort-control"]'),
    protection:box('[data-testid="protection-chip"]'),delivery:box('.pk-toolbar pk-deliver-chip'),
    deliveryValue:box('.pk-toolbar pk-deliver-chip .v'),
    deliveryLabel:document.querySelector('.pk-toolbar pk-deliver-chip .v')?.textContent.trim()??null,
    modelLabel:document.querySelector('[data-testid="model-chip"] .v').textContent,
    fieldSize:parseFloat(getComputedStyle(document.querySelector('textarea')).fontSize),
    headerOverflow:getComputedStyle(document.querySelector('.pk-header')).overflowX};
})()`;
const longModel = 'gpt-6.1-sol-a-very-long-model-name';
const painted = 'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))';

/** Stress the real production UI. One message goes to the probe's fake model, which holds its answer while the running composer is measured. */
export async function assertPhoneLayout(phone: BrowserWindow, run: HeldRun): Promise<void> {
  const page = phone.webContents;
  page.debugger.attach('1.3');
  try {
    await page.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await page.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    await assertTouchLayout(phone, run);
  } finally {
    await page.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: false });
    await page.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: false });
    page.debugger.detach();
  }
}

async function assertTouchLayout(phone: BrowserWindow, run: HeldRun): Promise<void> {
  const page = phone.webContents;
  const artifacts = process.env['PHONE_E2E_ARTIFACT_DIR'];
  if (artifacts) await mkdir(artifacts, { recursive: true });
  const within = async (work: Promise<unknown>, label: string) => {
    try {
      await bounded(work, 15000);
    } catch (error) {
      throw new Error('Timed out: ' + label, { cause: error });
    }
  };
  const reach = (condition: string, label: string) =>
    within(
      page.executeJavaScript(`new Promise(resolve=>{
        const check=()=>{if(!(${condition}))return;observer.disconnect();removeEventListener('resize',check);resolve(true)};
        const observer=new MutationObserver(check);
        observer.observe(document.body,{childList:true,subtree:true,attributes:true,characterData:true});
        addEventListener('resize',check);check()})`),
      label,
    );
  const read = (): Promise<Layout> => page.executeJavaScript(measure);
  const resize = async (width: number, height = 844) => {
    const [currentWidth, currentHeight] = phone.getContentSize();
    if (currentWidth === width && currentHeight === height) return;
    const drawn = new Promise<void>((resolve) => {
      const onPaint = (_event: unknown, _dirty: unknown, image: NativeImage) => {
        if (image.getSize().width !== width || image.getSize().height !== height) return;
        page.off('paint', onPaint);
        resolve();
      };
      page.on('paint', onPaint);
    });
    phone.setContentSize(width, height);
    await reach(`innerWidth===${width} && innerHeight===${height}`, `${width}×${height} viewport`);
    await within(drawn, `a frame painted at ${width}px`);
  };
  const capture = async (name: string) => {
    if (!artifacts) return;
    await page.executeJavaScript(painted);
    await writeFile(join(artifacts, `phone-${name}.png`), (await page.capturePage()).toPNG());
  };
  const focus = (on: boolean) =>
    page.executeJavaScript(
      on ? 'document.querySelector(".pk-well textarea").focus({preventScroll:true})' : 'document.activeElement.blur()',
    );
  const middle = (box: Box) => (box.top + box.bottom) / 2;
  const assertPill = (state: Layout, action: Box, name: string, at: string) => {
    assert.equal(state.overflow, false, `page fits ${at} with an idle composer`);
    assert.equal(state.settings.height, 0, `an idle, empty composer hides its settings at ${at}`);
    assert.ok(
      [state.tools, state.prompt, state.voice].every((box) => Math.abs(middle(box) - middle(action)) <= 4),
      `an idle, empty composer is one row at ${at}`,
    );
    assert.ok(
      state.well.left <= state.tools.left &&
        state.tools.right <= state.prompt.left &&
        state.prompt.right <= state.voice.left &&
        state.voice.right <= action.left &&
        action.right <= state.well.right,
      `the idle row reads tools, prompt, microphone, ${name} inside the well at ${at}`,
    );
    assert.ok(action.height >= 44 && action.width >= 44, `${name} is a large touch target while idle at ${at}`);
  };
  const assertOpen = (layout: Layout, action: Box, name: string, tiles: Record<string, Box>, at: string) => {
    assert.equal(layout.overflow, false, `page fits ${at}`);
    assert.equal(layout.modelLabel, longModel, `the long model name is still shown at ${at}`);
    assert.ok(Math.abs(layout.model.top - layout.effort.top) <= 4, `model and effort share a row at ${at}`);
    assert.ok(layout.settings.top >= action.bottom, `settings never fill random gaps beside ${name} at ${at}`);
    assert.ok(action.right <= layout.width && layout.protection.right <= layout.width, `all controls fit at ${at}`);
    assert.ok(action.height >= 44, `${name} remains a large touch target at ${at}`);
    for (const [tile, box] of Object.entries({ tools: layout.tools, microphone: layout.voice })) {
      assert.ok(Math.abs(box.top - action.top) <= 4, `${tile} sits on the action row at ${at}`);
      assert.ok(box.width >= 44 && box.height >= 44, `${tile} is a 44px tile at ${at}`);
    }
    for (const [tile, box] of Object.entries(tiles)) {
      assert.ok(
        box.left >= layout.well.left && box.right <= layout.well.right,
        `${tile} stays inside the well at ${at}`,
      );
      assert.ok(box.width >= 40 && box.height >= 40, `${tile} is a 40px settings tile at ${at}`);
    }
    assert.ok(layout.fieldSize >= 16, 'focusing the composer does not trigger iOS small-input zoom');
    assert.equal(layout.headerOverflow, 'auto', 'top bar permits horizontal swipes');
  };
  assert.equal(
    await page.executeJavaScript('matchMedia("(max-width: 767px) and (pointer: coarse)").matches'),
    true,
    'the phone rules of the design system apply to the probed window',
  );
  await page.executeJavaScript(`(() => {
    const root=document.documentElement;
    root.style.setProperty('--pk-safe-top','47px');root.style.setProperty('--pk-safe-bottom','34px');
    const drawer=document.querySelector('#t-threads');drawer.checked=true;
    const model=document.querySelector('[data-testid="model-chip"] .v');model.dataset.originalLabel=model.textContent;
    model.textContent=${JSON.stringify(longModel)};
  })()`);
  const drawer = await page.executeJavaScript(`(() => {
    const top=document.querySelector('.pk-side-top').getBoundingClientRect();
    const foot=document.querySelector('.pk-side-foot').getBoundingClientRect();
    return {top:top.top,bottom:foot.bottom,height:innerHeight};
  })()`);
  assert.ok(drawer.top >= 47, 'thread drawer header stays below the top safe area');
  assert.ok(drawer.bottom <= drawer.height - 34, 'thread drawer footer stays above the home indicator');
  await page.executeJavaScript('document.querySelector("#t-threads").checked=false');
  const send = new Map<number, Box>();
  for (const width of [320, 390, 430]) {
    await resize(width);
    const idle = await read();
    await capture(`${width}-idle`);
    assert.ok(idle.send && !idle.stop && !idle.delivery, `no run is active before the probe sends at ${width}px`);
    assertPill(idle, idle.send, 'Send', `${width}px`);
    await focus(true);
    const layout = await read();
    await capture(`${width}-open`);
    assert.ok(layout.send && !layout.stop && !layout.delivery, `no run is active before the probe sends at ${width}px`);
    assertOpen(
      layout,
      layout.send,
      'Send',
      { model: layout.model, effort: layout.effort, protection: layout.protection },
      `${width}px`,
    );
    send.set(width, layout.send);
    await focus(false);
  }
  await page.executeJavaScript(`(() => {
    const prompt=document.querySelector('.pk-well textarea');prompt.focus({preventScroll:true});
    prompt.value='Phone layout probe';prompt.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  await reach(`document.querySelector('[data-testid="send"]:not(:disabled)')`, 'Send accepts the typed message');
  // The same phone window can change shape mid-draft without navigating or reloading.
  for (const [width, height] of [
    [382, 580],
    [951, 585],
    [669, 867],
    [385, 571],
    [594, 368],
    [382, 618],
  ]) {
    await resize(width, height);
    await page.executeJavaScript(painted);
    const layout = await read();
    const at = `${width}×${height}`;
    const draft = await page.executeJavaScript('document.querySelector(".pk-well textarea").value');
    assert.equal(draft, 'Phone layout probe', `draft survives resizing to ${at}`);
    assert.equal(layout.overflow, false, `page fits ${at}`);
    assert.ok(
      layout.fieldSize >= 16 && layout.send && layout.send.width >= 44 && layout.send.height >= 44,
      `touch controls at ${at}`,
    );
    assert.ok(
      layout.send.right <= layout.well.right && layout.well.bottom <= height - 34,
      `composer respects insets at ${at}`,
    );
    if (width === 594) assert.ok(Math.abs(layout.model.top - layout.send.top) <= 4, 'one toolbar row in landscape');
    const sidebar = await page.executeJavaScript(
      'document.querySelector(".pk-threads").getBoundingClientRect().toJSON()',
    );
    if (width === 951)
      assert.ok(sidebar.left >= 0 && sidebar.right <= layout.well.left, 'threads sit beside chat on the open display');
    else assert.ok(layout.well.left < 32, `chat uses the full width at ${at}`);
    await capture(`duo-${width}`);
  }
  await resize(430);
  await page.executeJavaScript('document.querySelector(\'[data-testid="send"]\').click()');
  await within(run.asked, 'the message reaches the model');
  await reach(
    `document.querySelector('[data-testid="stop"]')&&document.querySelector('.pk-toolbar [data-testid="deliver-chip"]')`,
    'Stop and the delivery chip while the model holds its answer',
  );
  await page.executeJavaScript('document.querySelector(\'.pk-toolbar [data-testid="deliver-chip"]\').click()');
  await reach(`document.querySelectorAll('.pk-composer-overlay [role="option"]').length===2`, 'delivery menu');
  await page.executeJavaScript('document.querySelectorAll(\'.pk-composer-overlay [role="option"]\')[1].click()');
  await reach(
    `!document.querySelector('.pk-composer-overlay [role="option"]')&&document.querySelector('.pk-toolbar pk-deliver-chip .v').textContent.trim()==='Follow-up'`,
    'delivery set to Follow-up',
  );
  await focus(false);
  for (const width of [320, 390, 430]) {
    await resize(width);
    const at = `${width}px during a run`;
    const idle = await read();
    await capture(`${width}-running-idle`);
    assert.ok(idle.stop && !idle.send, `Stop replaces Send at ${at}`);
    assertPill(idle, idle.stop, 'Stop', at);
    assert.equal(idle.delivery?.height, 0, `an idle, empty composer hides delivery with its settings at ${at}`);
    await focus(true);
    const layout = await read();
    await capture(`${width}-running`);
    const { stop, delivery, deliveryValue } = layout;
    assert.ok(stop && !layout.send, `Stop replaces Send at ${at}`);
    assert.ok(delivery && deliveryValue, `the delivery chip shows at ${at}`);
    assertOpen(
      layout,
      stop,
      'Stop',
      { model: layout.model, effort: layout.effort, protection: layout.protection, delivery },
      at,
    );
    const sent = send.get(width);
    assert.deepEqual(
      [stop.left, stop.width, stop.height],
      [sent?.left, sent?.width, sent?.height],
      `Stop takes the column and touch size of Send at ${at}`,
    );
    assert.equal(layout.deliveryLabel, 'Follow-up', `delivery names its value at ${at}`);
    assert.ok(deliveryValue.width > 0, `delivery shows its value at ${at}`);
    assert.ok(Math.abs(layout.model.top - delivery.top) <= 4, `delivery stays on the settings row at ${at}`);
    assert.ok(
      delivery.left >= 0 && delivery.top >= 0 && delivery.right <= width && delivery.bottom <= layout.height,
      `delivery stays inside the viewport at ${at}`,
    );
    assert.ok(delivery.top >= stop.bottom, `delivery never overlaps Stop at ${at}`);
    assert.ok(
      layout.effort.right <= delivery.left && layout.protection.right <= delivery.left,
      `delivery never overlaps the effort or protection chip at ${at}`,
    );
    await focus(false);
  }
  run.release();
  await reach(
    `document.querySelector('[data-testid="send"]')&&!document.querySelector('[data-testid="stop"]')&&!document.querySelector('.pk-toolbar pk-deliver-chip')`,
    'Send returns once the model has answered',
  );
  await resize(390);
  const rested = await read();
  await capture('390-after-run');
  assert.ok(rested.send && !rested.stop && !rested.delivery, 'the composer leaves the running state after the answer');
  assertPill(rested, rested.send, 'Send', '390px after the run');
  const header = await page.executeJavaScript(`(() => {
    const header=document.querySelector('.pk-header'), title=header.querySelector('h1');
    const text=title.textContent;title.textContent='A long header with many controls '.repeat(8);
    const truncated=title.scrollWidth>title.clientWidth&&header.scrollWidth<=header.clientWidth&&
      header.querySelector('.pk-header-actions').getBoundingClientRect().right<=innerWidth;
    title.style.maxWidth='none';title.style.flex='none';
    header.scrollLeft=header.scrollWidth;const scrolled=header.scrollLeft>0;
    title.textContent=text;title.style.removeProperty('max-width');title.style.removeProperty('flex');header.scrollLeft=0;
    const model=document.querySelector('[data-testid="model-chip"] .v');model.textContent=model.dataset.originalLabel;
    document.querySelector('.pk-well textarea').focus({preventScroll:true});
    document.querySelector('[data-testid="model-chip"]').click();return {truncated,scrolled};
  })()`);
  assert.equal(header.truncated, true, 'a long thread title truncates and keeps the header actions on screen');
  assert.equal(header.scrolled, true, 'a crowded top bar actually scrolls, rather than clipping');
  await reach(
    `document.querySelector('.pk-model-overlay [data-testid="model-picker"]')&&document.querySelector('.pk-model-overlay [style*="--pk-overlay-height"]')`,
    'model picker overlay placed inside the safe area',
  );
  await within(
    page.executeJavaScript(
      `Promise.all(document.querySelector('.pk-model-overlay [data-testid="model-picker"]').getAnimations().map(animation=>animation.finished)).then(()=>${painted})`,
    ),
    'model picker finished opening',
  );
  const popup = await page.executeJavaScript(`(() => {
    const menu=document.querySelector('.pk-model-overlay [data-testid="model-picker"]');
    if(!menu)return null;const r=menu.getBoundingClientRect();
    return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:innerWidth,height:innerHeight,
      clippedByComposer:!!menu.closest('.pk-well')};
  })()`);
  assert.ok(popup, 'model picker appears as a real overlay');
  assert.equal(popup.clippedByComposer, false, 'model popup is not trapped in the composer');
  assert.ok(popup.left >= 15 && popup.right <= popup.width - 15, 'model popup keeps a usable margin on both sides');
  assert.ok(popup.top >= 0 && popup.bottom <= popup.height, 'model popup fits the phone height');
  await page.executeJavaScript('document.querySelector(".cdk-overlay-backdrop").click()');
  console.log(
    'PASS phone widths 320/390/430 and Duo cover, inner and split views with a live draft, safe drawer header/footer, one-row idle composer, 44px action tiles, 40px settings tiles, a held run with Stop and the delivery chip, idle after the answer, truncated title, scrollable header, unclipped model overlay',
  );
}
