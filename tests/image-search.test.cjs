const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, mocks = {}, globals = {}) {
  const exports = {};
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8').replace('new URL("./imageSearch.worker.ts", import.meta.url)', '"worker.js"'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(source, { exports, console, setTimeout, clearTimeout, ...globals,
    require(name) { if (name in mocks) return mocks[name]; throw new Error(`Unexpected import ${name}`); },
  }, { filename: file });
  return exports;
}
const search = load('apps/web/src/lib/imageSearch.ts');
const vector = (index) => Array.from({ length: 512 }, (_, i) => i === index ? 1 : 0);

test('rejects corrupt/incompatible vectors and normalizes valid embeddings', () => {
  assert.throws(() => search.normalizeEmbedding([1, 2]), /size/);
  assert.throws(() => search.normalizeEmbedding(Array(512).fill(0)), /Invalid/);
  assert.throws(() => search.normalizeEmbedding(Array(512).fill(NaN)), /Invalid/);
  const normalized = search.normalizeEmbedding(Array(512).fill(2));
  assert.ok(Math.abs(Math.hypot(...normalized) - 1) < 1e-6);
  assert.notEqual(search.imageIndexKey('a', 'first.png'), search.imageIndexKey('a', 'second.png'));
  const imageData = 'data:image/png;base64,' + 'A'.repeat(100000);
  assert.ok(search.imageIndexKey('a', imageData).length < 100);
  assert.equal(search.imageIndexKey('a', imageData), search.imageIndexKey('a', imageData));
});

test('groups use their best image and unrelated/corrupt images do not match', () => {
  const scores = search.scoreImages([
    { itemId: 'group', embedding: vector(1) },
    { itemId: 'group', embedding: vector(0) },
    { itemId: 'other', embedding: vector(1) },
    { itemId: 'corrupt', embedding: [1] },
  ], vector(0));
  assert.equal(scores.get('group'), 1);
  assert.equal(scores.size, 1);
});

test('visual search respects filters and places the best exact/OCR matches nearest the input', () => {
  let state = [], i = 0;
  const scores = new Map([['visual', 0.9], ['outside', 0.99]]);
  const texts = new Map([['ocr', 'receipt for a blue bicycle']]);
  const settings = { inputBarPosition: 'bottom' };
  const react = {
    useState(initial) { const index = i++; if (!(index in state)) state[index] = initial; return [state[index], () => {}]; },
    useMemo: (fn) => fn(), useCallback: (fn) => fn, useEffect() {}, useRef: (value) => ({ current: value }),
  };
  const { useItems } = load('apps/web/src/hooks/useItems.ts', {
    react,
    '@/hooks/useImageSearch': { useImageSearch: () => ({ scores, texts, status: { busy: false }, retry() {} }) },
    '@/lib/search': load('apps/web/src/lib/search.ts'),
    '@/lib/settings': { useSettings: () => ({ settings }) },
    '@/lib/utils': {}, '@/lib/electron': {}, '@/lib/media': {}, '@/lib/mediaImport': {}, '@/lib/storage': {},
  });
  useItems();
  const image = (id, content = 'photo', extra = {}) => ({ id, content, tags: [], type: 'image', size: 100, createdAt: new Date('2026-10-17T12:00:00'), pageId: 'one', ...extra });
  state[0] = [image('visual'), image('ocr'), image('exact', 'blue bicycle'), image('outside', 'photo', { pageId: 'two' })];
  state[2] = 'page:one';
  state[3] = 'blue bicycle size:>50b date:2026-10-17';
  i = 0;
  assert.deepEqual(Array.from(useItems().displayItems, (item) => item.id), ['visual', 'exact', 'ocr']);
  settings.inputBarPosition = 'top'; i = 0;
  assert.deepEqual(Array.from(useItems().displayItems, (item) => item.id), ['ocr', 'exact', 'visual']);
  state[3] = 'blue bicycle size:>500b'; i = 0;
  assert.equal(useItems().displayItems.length, 0);
  state[3] = 'blue bicycle'; state[4] = 'missing-tag'; i = 0;
  assert.equal(useItems().displayItems.length, 0);
});

test('worker reuses OCR/model sessions, preserves OCR on model failure, and limits CLIP query length', async () => {
  const replies = [];
  let ocrLoads = 0, visionLoads = 0, textLoads = 0, failVision = false;
  let tokenizerOptions;
  const ocrWorker = { setParameters: async (params) => { assert.equal(params.tessedit_pageseg_mode, 11); }, recognize: async (_blob, _options, output) => {
    assert.equal(output.blocks, true);
    return { data: { confidence: 0, blocks: [{ paragraphs: [{ lines: [
      { confidence: 80, text: ' Useful screenshot text ' }, { confidence: 10, text: 'noise' },
    ] }] }] } };
  } };
  const self = { location: { origin: 'http://localhost:3000' }, postMessage: (value) => replies.push(value) };
  const model = (key) => async () => ({ [key]: { data: vector(0) } });
  load('apps/web/src/lib/imageSearch.worker.ts', {
    './imageSearch': search,
    'tesseract.js': { PSM: { SPARSE_TEXT: 11 }, OEM: { LSTM_ONLY: 1 }, createWorker: async () => { ocrLoads++; return ocrWorker; } },
    '@huggingface/transformers': {
      env: { backends: { onnx: { wasm: {} } } },
      RawImage: { fromBlob: async () => ({}) },
      AutoProcessor: { from_pretrained: async () => async () => ({}) },
      AutoTokenizer: { from_pretrained: async () => async (_q, options) => { tokenizerOptions = options; return {}; } },
      CLIPVisionModelWithProjection: { from_pretrained: async () => { visionLoads++; if (failVision) throw new Error('offline'); return model('image_embeds'); } },
      CLIPTextModelWithProjection: { from_pretrained: async () => { textLoads++; return model('text_embeds'); } },
    },
  }, {
    self, URL, createImageBitmap: async () => ({ width: 4800, height: 2400, close() {} }),
    OffscreenCanvas: class { constructor(w, h) { assert.equal(w, 2400); assert.equal(h, 1200); this.width = w; this.height = h; }
      getContext() { return { fillRect() {}, drawImage() {} }; } async convertToBlob() { return {}; } },
  });
  failVision = true;
  await self.onmessage({ data: { id: 1, kind: 'image', blob: {}, needsEmbedding: true, needsText: true } });
  assert.equal(replies[0].result.text, 'Useful screenshot text');
  assert.match(replies[0].result.error, /Visual search unavailable/);
  failVision = false;
  for (let id = 2; id <= 3; id++) await self.onmessage({ data: { id, kind: 'image', blob: {}, needsEmbedding: true, needsText: true } });
  assert.equal(ocrLoads, 1);
  assert.equal(visionLoads, 2); // failed loads can retry; successful loads are reused
  assert.equal(replies[2].result.embedding.length, 512);
  await self.onmessage({ data: { id: 4, kind: 'query', query: 'blue bicycle' } });
  await self.onmessage({ data: { id: 5, kind: 'query', query: 'red bicycle' } });
  assert.equal(textLoads, 1);
  assert.equal(tokenizerOptions.max_length, 77);
});


test('queries take priority over queued images and a worker crash rejects all pending jobs', async () => {
  const workers = [];
  class FakeWorker {
    sent = [];
    constructor() { workers.push(this); }
    postMessage(message) { this.sent.push(message); }
    terminate() { this.terminated = true; }
    complete(result) { this.onmessage({ data: { id: this.sent.at(-1).id, result } }); }
  }
  const client = load('apps/web/src/lib/imageSearchClient.ts', {}, { Worker: FakeWorker });
  try {
    const first = client.analyzeImage({}, true, true);
    const second = client.analyzeImage({}, true, false);
    const query = client.embedImageQuery('blue bicycle');
    const worker = workers[0];
    assert.equal(worker.sent.length, 1);
    worker.complete({ text: 'first' });
    assert.equal(worker.sent.at(-1).kind, 'query');
    worker.complete({ embedding: vector(0) });
    assert.equal(worker.sent.at(-1).kind, 'image');
    worker.complete({ text: 'second' });
    assert.equal((await first).text, 'first');
    assert.equal((await second).text, 'second');
    assert.equal((await query).embedding.length, 512);
    assert.equal(workers.length, 1);
    const failing = assert.rejects(client.analyzeImage({}, true, true), /could not start/);
    const waiting = assert.rejects(client.embedImageQuery('another query'), /could not start/);
    worker.onerror();
    await Promise.all([failing, waiting]);
    assert.equal(worker.terminated, true);
  } finally { client.stopImageSearch(); }
});
