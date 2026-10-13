const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function loadImporter({ FileReader, tags }) {
  const filename = path.join(__dirname, '../apps/web/src/lib/mediaImport.ts');
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const context = {
    exports: {}, FileReader, Blob, File, Uint8Array, btoa, console,
    setTimeout, clearTimeout,
    require(name) {
      if (name === 'jsmediatags/dist/jsmediatags.min.js') return tags;
      throw new Error(`Unexpected media import dependency: ${name}`);
    },
  };
  vm.runInNewContext(source, context, { filename });
  return context.exports;
}

function controlledImporter({ throwTags = false } = {}) {
  const reads = [];
  const tagReads = [];
  class FileReader {
    readAsDataURL(file) { reads.push({ file, reader: this }); }
  }
  const api = loadImporter({
    FileReader,
    tags: {
      read(file, callbacks) {
        if (throwTags) throw new Error('Unsupported tag parser');
        tagReads.push({ file, callbacks });
      },
    },
  });
  return {
    api, reads, tagReads,
    finishData(index = 0, dataUrl = 'data:audio/mpeg;base64,AA==') {
      const reader = reads[index].reader;
      reader.result = dataUrl;
      reader.onload?.({ target: reader });
      reader.onloadend?.({ target: reader });
    },
    finishTags(tags, index = 0) { tagReads[index].callbacks.onSuccess({ tags }); },
    failTags(index = 0) { tagReads[index].callbacks.onError({ type: 'tagFormat', info: 'No supported tags' }); },
    failData(index = 0) {
      const reader = reads[index].reader;
      reader.error = new Error('Read failed');
      reader.onerror?.({ target: reader });
    },
  };
}

const audioFile = (name = 'ariana_grande_-_ridiculous.mp3', type = 'audio/mpeg') => new File([new Uint8Array(256)], name, { type });

async function assertPending(promise) {
  let settled = false;
  promise.then(() => { settled = true; }, () => { settled = true; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(settled, false, 'An imported attachment must not become available before both reads finish');
}

for (const first of ['tags', 'data']) {
  test(`embedded metadata survives when ${first} finishes first`, async () => {
    const h = controlledImporter();
    const file = audioFile();
    const resultPromise = h.api.importMediaFile(file);
    const tags = { title: 'Ridiculous', artist: 'Ariana Grande', album: 'Unreleased', year: '2015' };
    if (first === 'tags') h.finishTags(tags);
    else h.finishData();
    await assertPending(resultPromise);
    if (first === 'tags') h.finishData();
    else h.finishTags(tags);
    const result = await resultPromise;
    assert.equal(result.name, file.name, 'Retain the original filename for file storage');
    assert.equal(result.dataUrl, 'data:audio/mpeg;base64,AA==');
    assert.equal(result.audioMetadata.title, 'Ridiculous');
    assert.equal(result.audioMetadata.artist, 'Ariana Grande');
    assert.equal(result.audioMetadata.album, 'Unreleased');
    assert.equal(result.audioMetadata.year, '2015');
  });
}

test('concurrent imports keep each file paired with its own tags', async () => {
  const h = controlledImporter();
  const first = h.api.importMediaFile(audioFile('first.mp3'));
  const second = h.api.importMediaFile(audioFile('second.mp3'));
  h.finishTags({ title: 'Second Song', artist: 'Second Artist' }, 1);
  h.finishData(0, 'data:audio/mpeg;base64,AQ==');
  h.finishTags({ title: 'First Song', artist: 'First Artist' }, 0);
  h.finishData(1, 'data:audio/mpeg;base64,Ag==');
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.audioMetadata.title, 'First Song');
  assert.equal(a.audioMetadata.artist, 'First Artist');
  assert.equal(a.dataUrl, 'data:audio/mpeg;base64,AQ==');
  assert.equal(b.audioMetadata.title, 'Second Song');
  assert.equal(b.audioMetadata.artist, 'Second Artist');
  assert.equal(b.dataUrl, 'data:audio/mpeg;base64,Ag==');
});

test('a malformed embedded cover does not discard valid title and artist', async () => {
  const h = controlledImporter();
  const promise = h.api.importMediaFile(audioFile());
  h.finishData();
  h.finishTags({
    title: 'Ridiculous', artist: 'Ariana Grande',
    picture: { format: 'image/png', data: [999] },
  });
  const result = await promise;
  assert.equal(result.audioMetadata.title, 'Ridiculous');
  assert.equal(result.audioMetadata.artist, 'Ariana Grande');
  assert.equal(result.audioMetadata.image, undefined);
});

test('untagged or unsupported audio still imports after metadata parsing fails', async () => {
  const h = controlledImporter();
  const file = audioFile('recording.mp3');
  const promise = h.api.importMediaFile(file);
  h.finishData();
  h.failTags();
  const result = await promise;
  assert.equal(result.name, 'recording.mp3');
  assert.equal(result.dataUrl, 'data:audio/mpeg;base64,AA==');
  assert.ok(!result.audioMetadata?.artist);
});

test('synchronous parser failures still allow the media file to import', async () => {
  const h = controlledImporter({ throwTags: true });
  const promise = h.api.importMediaFile(audioFile());
  h.finishData();
  const result = await promise;
  assert.equal(result.dataUrl, 'data:audio/mpeg;base64,AA==');
  assert.ok(!result.audioMetadata?.artist);
});

test('failed file reads reject the attachment instead of creating unusable data', async () => {
  const h = controlledImporter();
  const promise = h.api.importMediaFile(audioFile());
  const rejection = assert.rejects(promise);
  h.finishTags({ title: 'Ridiculous', artist: 'Ariana Grande' });
  h.failData();
  await rejection;
});

test('MP3 files without an audio MIME type still read tags while images skip the parser', async () => {
  const h = controlledImporter();
  const audio = audioFile('TRACK.MP3', '');
  assert.equal(h.api.isAudioFile(audio), true);
  const promise = h.api.importMediaFile(audio);
  assert.equal(h.tagReads.length, 1);
  h.finishTags({ title: 'Tagged Song', artist: 'Tagged Artist' });
  h.finishData(0, 'data:application/octet-stream;base64,AA==');
  const importedAudio = await promise;
  assert.equal(importedAudio.audioMetadata.title, 'Tagged Song');
  assert.equal(importedAudio.dataUrl, 'data:audio/mpeg;base64,AA==', 'The saved attachment remains classified as playable audio');

  const image = new File([new Uint8Array(32)], 'photo.png', { type: 'image/png' });
  assert.equal(h.api.isAudioFile(image), false);
  const imagePromise = h.api.importMediaFile(image);
  h.finishData(1, 'data:image/png;base64,AQ==');
  const result = await imagePromise;
  assert.equal(h.tagReads.length, 1, 'Non-audio attachments do not invoke ID3 parsing');
  assert.equal(result.dataUrl, 'data:image/png;base64,AQ==');
  assert.equal(result.audioMetadata, undefined);
});

// Exercise the actual browser bundle against binary ID3 frames, not a mock parser.
class BrowserFileReader {
  readAsArrayBuffer(blob) { this.read(blob, false); }
  readAsDataURL(blob) { this.read(blob, true); }
  read(blob, dataUrl) {
    blob.arrayBuffer().then((buffer) => {
      this.result = dataUrl
        ? `data:${blob.type || 'application/octet-stream'};base64,${Buffer.from(buffer).toString('base64')}`
        : buffer;
      this.onload?.({ target: this });
      this.onloadend?.({ target: this });
    }, (error) => {
      this.error = error;
      this.onerror?.({ target: this });
    });
  }
}

function browserTags() {
  const filename = require.resolve('jsmediatags/dist/jsmediatags.min.js');
  const context = { module: { exports: {} }, exports: {}, Blob, File, FileReader: BrowserFileReader, Uint8Array, setTimeout, clearTimeout, console };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  return context.module.exports;
}

function synchsafe(size) {
  return Buffer.from([(size >>> 21) & 127, (size >>> 14) & 127, (size >>> 7) & 127, size & 127]);
}

function id3Frame(id, payload, version) {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(payload.length);
  return Buffer.concat([Buffer.from(id), version === 4 ? synchsafe(payload.length) : size, Buffer.alloc(2), payload]);
}

function taggedMp3(version) {
  const text = (value) => version === 3
    ? Buffer.concat([Buffer.from([1, 255, 254]), Buffer.from(`${value}\0`, 'utf16le')])
    : Buffer.concat([Buffer.from([3]), Buffer.from(`${value}\0`, 'utf8')]);
  const frames = Buffer.concat([
    id3Frame('TIT2', text('Ridiculous'), version),
    id3Frame('TPE1', text('Ariana Grande'), version),
    id3Frame('TALB', text('Unreleased — Édition'), version),
    id3Frame('APIC', Buffer.concat([
      Buffer.from([0]), Buffer.from('image/png\0'), Buffer.from([3, 0]), Buffer.from([137, 80, 78, 71]),
    ]), version),
  ]);
  return new File([
    Buffer.concat([Buffer.from([73, 68, 51, version, 0, 0]), synchsafe(frames.length), frames, Buffer.alloc(256)]),
  ], 'ariana_grande_-_ridiculous.mp3', { type: 'audio/mpeg' });
}

for (const version of [3, 4]) {
  test(`browser parser imports embedded ID3v2.${version} title, artist, Unicode album, and artwork`, { timeout: 2000 }, async () => {
    const api = loadImporter({ FileReader: BrowserFileReader, tags: browserTags() });
    const result = await api.importMediaFile(taggedMp3(version));
    assert.equal(result.name, 'ariana_grande_-_ridiculous.mp3');
    assert.equal(result.audioMetadata.title, 'Ridiculous');
    assert.equal(result.audioMetadata.artist, 'Ariana Grande');
    assert.equal(result.audioMetadata.album, 'Unreleased — Édition');
    assert.equal(result.audioMetadata.image, 'data:image/png;base64,iVBORw==');
    assert.ok(result.dataUrl.startsWith('data:audio/mpeg;base64,'));
  });
}

function findElement(node, predicate) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const result = findElement(child, predicate);
      if (result) return result;
    }
    return null;
  }
  if (!node || typeof node !== 'object') return null;
  return predicate(node) ? node : findElement(node.props?.children, predicate);
}

test('InputBar blocks saving during an import and submits the completed audio metadata', async () => {
  const hooks = [];
  let hookIndex = 0;
  const calls = [];
  let finishImport;
  const importPromise = new Promise((resolve) => { finishImport = resolve; });
  const react = {
    useState(initial) {
      const state = hooks[hookIndex++] ??= { value: typeof initial === 'function' ? initial() : initial };
      return [state.value, (next) => { state.value = typeof next === 'function' ? next(state.value) : next; }];
    },
    useRef(initial) { return hooks[hookIndex++] ??= { current: initial }; },
    useCallback: (callback) => callback,
    useEffect() {},
  };
  const mocks = {
    react,
    'react/jsx-runtime': {
      jsx: (type, props) => ({ type, props }),
      jsxs: (type, props) => ({ type, props }),
      Fragment: 'fragment',
    },
    clsx: (...args) => args.filter(Boolean).join(' '),
    'motion/react': { motion: { div: 'motion.div', span: 'motion.span' }, AnimatePresence: 'presence' },
    '@bradleyhodges/sfsymbols-react': 'icon',
    '@bradleyhodges/sfsymbols': {},
    '../items/AudioWidget': { AudioPreview: 'audio-preview' },
    '@/lib/mediaImport': { importMediaFile: () => importPromise, isAudioFile: () => true },
  };
  const filename = path.join(__dirname, '../apps/web/src/components/layout/InputBar.tsx');
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
    },
  }).outputText;
  const context = {
    exports: {}, console, crypto,
    // Focus timers do not affect import completion or saving.
    setTimeout() {},
    require(name) {
      assert.ok(name in mocks, `Unexpected InputBar dependency: ${name}`);
      return mocks[name];
    },
  };
  vm.runInNewContext(source, context, { filename });
  const render = () => {
    hookIndex = 0;
    return context.exports.InputBar({ onSubmit: (...args) => calls.push(args) });
  };
  const save = (tree) => findElement(tree, (node) => node.props?.['aria-label'] === 'Save item');
  const textarea = (tree) => findElement(tree, (node) => node.type === 'textarea');
  let tree = render();
  textarea(tree).props.onChange({ target: { value: 'My favorite song' } });
  tree = render();
  assert.equal(save(tree).props.disabled, false);
  const keyEvent = { key: 'Enter', ctrlKey: true, shiftKey: false, preventDefault() {} };
  const fileInput = findElement(tree, (node) => node.type === 'input' && node.props.type === 'file');
  fileInput.props.onChange({ target: { files: [audioFile()], value: 'selected' } });
  // The ref also closes the gap before React renders the disabled button.
  save(tree).props.onClick();
  textarea(tree).props.onKeyDown(keyEvent);
  assert.equal(calls.length, 0);
  tree = render();
  assert.equal(save(tree).props.disabled, true);
  textarea(tree).props.onKeyDown(keyEvent);
  assert.equal(calls.length, 0);

  const metadata = { title: 'Ridiculous', artist: 'Ariana Grande', album: 'Unreleased' };
  finishImport({
    dataUrl: 'data:audio/mpeg;base64,AA==', name: 'ariana_grande_-_ridiculous.mp3', audioMetadata: metadata,
  });
  await importPromise;
  // Let the VM's async import handler finish consuming the fulfilled promise.
  await new Promise(setImmediate);
  tree = render();
  assert.equal(save(tree).props.disabled, false);
  const preview = findElement(tree, (node) => node.type === 'audio-preview');
  assert.equal(preview.props.metadata.title, 'Ridiculous');
  assert.equal(preview.props.metadata.artist, 'Ariana Grande');
  textarea(tree).props.onKeyDown(keyEvent);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'My favorite song');
  assert.equal(calls[0][2], 'audio');
  assert.equal(calls[0][3], 'data:audio/mpeg;base64,AA==');
  assert.equal(calls[0][5], metadata);
  assert.equal(save(render()).props.disabled, true, 'The completed submission clears the draft');
});
