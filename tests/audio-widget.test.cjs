const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function find(node, predicate) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const match = find(child, predicate);
      if (match) return match;
    }
    return null;
  }
  if (!node || typeof node !== 'object') return null;
  if (predicate(node)) return node;
  return find(node.props?.children, predicate);
}

function audioHarness() {
  let now = 0;
  let nextTimer = 0;
  let hookIndex = 0;
  let dirty = true;
  let mounted = true;
  let tree;
  let playResult = Promise.resolve();
  const hooks = [];
  const effects = [];
  const timers = new Map();
  const calls = { play: 0, pause: 0 };
  const pointerCapture = new Set();
  const slider = {
    setPointerCapture(id) { pointerCapture.add(id); },
    releasePointerCapture(id) { pointerCapture.delete(id); },
    hasPointerCapture(id) { return pointerCapture.has(id); },
    getBoundingClientRect: () => ({ left: 0, width: 256 }),
  };
  const audio = {
    currentTime: 0, duration: NaN, readyState: 0, paused: true, ended: false,
    play() { calls.play += 1; return playResult; },
    pause() { calls.pause += 1; },
  };
  let props = {
    item: { id: 'audio-a', content: '', metadata: { title: 'Keep the Family Close', artist: 'Drake', album: 'Views' } },
    audioUrl: 'vaulty://audio-a.mp3',
  };
  const dependenciesMatch = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
  const react = {
    useState(initial) {
      const index = hookIndex++;
      const state = hooks[index] ??= { value: typeof initial === 'function' ? initial() : initial };
      return [state.value, (next) => {
        assert.ok(mounted, 'No state update may run after unmount');
        const value = typeof next === 'function' ? next(state.value) : next;
        if (!Object.is(value, state.value)) { state.value = value; dirty = true; }
      }];
    },
    useRef(initial) { const index = hookIndex++; return hooks[index] ??= { current: initial }; },
    useEffect(callback, dependencies) {
      const index = hookIndex++;
      const previous = hooks[index];
      if (previous && dependenciesMatch(previous.dependencies, dependencies)) return;
      effects.push(() => {
        previous?.cleanup?.();
        hooks[index] = { dependencies, cleanup: callback() };
      });
    },
    useCallback(callback, dependencies) {
      const index = hookIndex++;
      if (hooks[index] && dependenciesMatch(hooks[index].dependencies, dependencies)) return hooks[index].value;
      hooks[index] = { dependencies, value: callback };
      return callback;
    },
    useMemo(callback, dependencies) {
      const index = hookIndex++;
      if (hooks[index] && dependenciesMatch(hooks[index].dependencies, dependencies)) return hooks[index].value;
      hooks[index] = { dependencies, value: callback() };
      return hooks[index].value;
    },
  };
  function setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, { callback, at: now + delay }); return id; }
  function clearTimeout(id) { timers.delete(id); }
  const mocks = {
    react,
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    clsx: { default: (...args) => args.flatMap((arg) => typeof arg === 'object' ? Object.keys(arg || {}).filter((key) => arg[key]) : arg).filter(Boolean).join(' ') },
    '@bradleyhodges/sfsymbols-react': { default: 'icon' },
    '@bradleyhodges/sfsymbols': {},
    'color-thief-react': { useColor: () => ({ data: null }) },
    '@/lib/settings': { useSettings: () => ({ settings: {} }) },
    '@/hooks/useResolvedMediaUrl': { useResolvedMediaUrl: (url) => url },
  };
  const filename = path.join(__dirname, '../apps/web/src/components/items/AudioWidget.tsx');
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(source, {
    exports, console,
    setTimeout, clearTimeout,
    window: { setTimeout, clearTimeout },
    document: { documentElement: { classList: { contains: () => true } } },
    require(name) {
      if (name.endsWith('.module.css')) return { default: new Proxy({}, { get: (_, key) => key }) };
      if (name in mocks) return mocks[name];
      throw new Error(`Unexpected import: ${name}`);
    },
  }, { filename });
  function render() {
    let count = 0;
    while (dirty) {
      assert.ok(count++ < 10, 'Component effects must settle without a render loop');
      dirty = false;
      hookIndex = 0;
      tree = exports.AudioWidget(props);
      const audioNode = find(tree, (node) => node.type === 'audio');
      const input = find(tree, (node) => node.type === 'input' && node.props.type === 'range');
      if (audioNode.props.ref) audioNode.props.ref.current = audio;
      if (input?.props.ref) input.props.ref.current = slider;
      for (const effect of effects.splice(0)) effect();
    }
    return tree;
  }
  function node(predicate) { const match = find(render(), predicate); assert.ok(match, 'Expected element is rendered'); return match; }
  const h = {
    audio, calls, timers, pointerCapture,
    get tree() { return render(); },
    get range() { return node((node) => node.type === 'input' && node.props.type === 'range'); },
    get button() { return node((node) => node.type === 'button' && /play|pause/i.test(node.props['aria-label'])); },
    get seekArea() { return node((node) => node.props?.onPointerEnter && node.props?.onPointerLeave); },
    get expanded() { return render().props['data-expanded'] === true; },
    event(extra = {}) { return { stopPropagation() {}, preventDefault() {}, pointerId: 1, pointerType: 'mouse', currentTarget: slider, ...extra }; },
    media(name, values = {}) {
      Object.assign(audio, values);
      const mediaNode = node((node) => node.type === 'audio');
      assert.equal(typeof mediaNode.props[name], 'function', `Audio owns ${name}`);
      mediaNode.props[name]({ currentTarget: audio });
      render();
    },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        const due = [...timers].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [id, timer] = due;
        now = timer.at; timers.delete(id); timer.callback(); render();
      }
      now = target;
    },
    changeSource(url = 'vaulty://audio-b.mp3') { props = { ...props, audioUrl: url }; dirty = true; render(); },
    setPlayResult(result) { playResult = result; },
    unmount() { for (const hook of hooks) hook?.cleanup?.(); mounted = false; },
  };
  render();
  return h;
}

function loadMetadata(h, duration = 340) {
  h.media('onLoadedMetadata', { duration, readyState: 1 });
}

test('seek expansion waits 200 ms and leaving before the delay cancels it', () => {
  const h = audioHarness();
  loadMetadata(h);
  h.seekArea.props.onPointerEnter(h.event());
  h.advance(199);
  assert.equal(h.expanded, false);
  h.advance(1);
  assert.equal(h.expanded, true);
  h.seekArea.props.onPointerLeave(h.event());
  assert.equal(h.expanded, false);
  h.seekArea.props.onPointerEnter(h.event());
  h.advance(100);
  h.seekArea.props.onPointerLeave(h.event());
  h.advance(500);
  assert.equal(h.expanded, false);
  assert.equal(h.timers.size, 0);
  h.unmount();
});

test('keyboard focus expands seeking immediately and blur restores the track', () => {
  const h = audioHarness();
  loadMetadata(h);
  h.range.props.onFocus(h.event());
  assert.equal(h.expanded, true);
  assert.equal(h.timers.size, 0);
  h.range.props.onBlur(h.event());
  assert.equal(h.expanded, false);
  h.unmount();
});

test('a pointer drag stays expanded outside the seek area until release or cancellation', () => {
  const h = audioHarness();
  loadMetadata(h);
  h.seekArea.props.onPointerEnter(h.event());
  h.advance(500);
  h.range.props.onPointerDown(h.event());
  h.seekArea.props.onPointerLeave(h.event());
  assert.equal(h.expanded, true);
  h.range.props.onPointerUp(h.event());
  // Browsers implicitly release pointer capture on pointerup/cancel.
  h.pointerCapture.delete(1);
  assert.equal(h.expanded, false);
  h.range.props.onPointerDown(h.event());
  assert.equal(h.expanded, true);
  h.range.props.onLostPointerCapture(h.event());
  h.pointerCapture.delete(1);
  assert.equal(h.expanded, false);
  assert.equal(h.pointerCapture.size, 0);
  h.range.props.onPointerDown(h.event({ pointerType: 'touch' }));
  assert.equal(h.expanded, true);
  h.range.props.onPointerCancel(h.event({ pointerType: 'touch' }));
  h.pointerCapture.delete(1);
  assert.equal(h.expanded, false);
  h.unmount();
});

test('seeking writes bounded media time and invalid durations cannot be scrubbed', () => {
  const h = audioHarness();
  const seek = (value) => h.range.props.onChange(h.event({ target: { value: String(value) } }));
  assert.equal(h.range.props.disabled, true);
  loadMetadata(h, 200);
  assert.equal(h.range.props.disabled, false);
  seek(50);
  assert.equal(h.audio.currentTime, 50);
  assert.equal(h.calls.play, 0, 'Scrubbing paused audio must not start playback');
  seek(250);
  assert.equal(h.audio.currentTime, 200);
  seek(-50);
  assert.equal(h.audio.currentTime, 0);
  seek('bad');
  assert.equal(h.audio.currentTime, 0);
  h.media('onDurationChange', { duration: Infinity });
  assert.equal(h.range.props.disabled, true);
  seek(50);
  assert.equal(h.audio.currentTime, 0);
  h.unmount();
});

test('media timing updates elapsed/remaining labels and dragging keeps the chosen time', () => {
  const h = audioHarness();
  loadMetadata(h, 340);
  h.media('onTimeUpdate', { currentTime: 12 });
  assert.equal(h.range.props['aria-valuetext'], '0:12 of 5:40');
  const labels = find(h.tree, (node) => node.props?.className === 'timeLabels');
  assert.equal(labels.props.children[0].props.children, '0:12');
  assert.equal([].concat(labels.props.children[1].props.children).join(''), '–5:28');
  h.range.props.onPointerDown(h.event());
  h.range.props.onChange(h.event({ target: { value: '80' } }));
  h.media('onTimeUpdate', { currentTime: 12 });
  assert.equal(Number(h.range.props.value), 80, 'A delayed media update must not overwrite an active scrub');
  h.range.props.onPointerUp(h.event());
  h.media('onTimeUpdate', { currentTime: 81 });
  assert.equal(Number(h.range.props.value), 81);
  h.media('onEmptied', { currentTime: 0, duration: NaN, readyState: 0 });
  assert.equal(h.range.props.disabled, true);
  assert.equal(Number(h.range.props.value), 0);
  h.unmount();
});

test('media playback events control the button and rejected play stays paused', async () => {
  const h = audioHarness();
  loadMetadata(h);
  h.button.props.onClick(h.event());
  assert.equal(h.calls.play, 1);
  assert.match(h.button.props['aria-label'], /play/i);
  h.media('onPlay', { paused: false });
  assert.match(h.button.props['aria-label'], /pause/i);
  h.button.props.onClick(h.event());
  assert.equal(h.calls.pause, 1);
  h.media('onPause', { paused: true });
  assert.match(h.button.props['aria-label'], /play/i);
  const rejection = Promise.reject(new Error('Playback not allowed'));
  h.setPlayResult(rejection);
  await h.button.props.onClick(h.event());
  await Promise.resolve();
  assert.match(h.button.props['aria-label'], /play/i);
  assert.ok(find(h.tree, (node) => node.props?.role === 'status'));
  h.unmount();
});

test('track end, source replacement, and errors clear stale playback and seek state', () => {
  const h = audioHarness();
  loadMetadata(h, 120);
  h.media('onPlay', { paused: false });
  h.media('onTimeUpdate', { currentTime: 60 });
  assert.equal(Number(h.range.props.value), 60);
  h.media('onEnded', { paused: true, ended: true });
  assert.equal(Number(h.range.props.value), 0);
  assert.match(h.button.props['aria-label'], /play/i);
  h.seekArea.props.onPointerEnter(h.event());
  h.changeSource();
  h.media('onLoadStart', { currentTime: 0, duration: NaN, readyState: 0, paused: true, ended: false });
  assert.equal(h.timers.size, 0);
  assert.equal(h.expanded, false);
  assert.equal(Number(h.range.props.value), 0);
  assert.equal(h.range.props.disabled, true);
  loadMetadata(h, 90);
  h.media('onPlay', { paused: false });
  h.media('onTimeUpdate', { currentTime: 30 });
  h.media('onError');
  assert.equal(Number(h.range.props.value), 0);
  assert.equal(h.range.props.disabled, true);
  assert.match(h.button.props['aria-label'], /play/i);
  h.unmount();
});

test('unmount cancels a pending hover timer', () => {
  const h = audioHarness();
  loadMetadata(h);
  h.seekArea.props.onPointerEnter(h.event());
  assert.equal(h.timers.size, 1);
  h.unmount();
  assert.equal(h.timers.size, 0);
  h.advance(1000);
});
