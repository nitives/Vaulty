const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function harness() {
  const exports = {}, calls = [];
  let userId = 'owner';
  const source = ts.transpileModule(fs.readFileSync('apps/web/src/lib/shortcuts.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const imports = {
    '@/lib/auth': { getActiveSession: async () => ({ user: { id: userId }, accessToken: 'session-jwt' }) },
    '@/lib/billing': { isBillingEntitlementActive: (entitlement) => entitlement?.status === 'active' && (!entitlement.active_until || Date.parse(entitlement.active_until) > Date.now()) },
    '@/lib/supabase': { supabaseConfig: { url: 'https://vaulty.test', isConfigured: true }, getSupabaseHeaders: (jwt) => ({ Authorization: `Bearer ${jwt}` }) },
  };
  vm.runInNewContext(source, { exports, require: (name) => imports[name], fetch: async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ enabled: true, credential: null, captureUrl: 'https://vaulty.test/functions/v1/shortcut-capture', maxImageBytes: 10485760 }) };
  } });
  return { api: exports, calls, changeUser: () => { userId = 'other'; } };
}

test('Shortcut setup is limited to active monthly and yearly subscriptions', () => {
  const h = harness();
  for (const plan of ['sync_monthly', 'sync_yearly']) assert.equal(h.api.hasShortcutSubscription({ sync: { plan, status: 'active' }, supporter: null }), true);
  for (const sync of [null, { plan: 'supporter', status: 'active' }, { plan: 'sync_monthly', status: 'canceled' }, { plan: 'sync_yearly', status: 'active', active_until: '2020-01-01' }]) {
    assert.equal(h.api.hasShortcutSubscription({ sync, supporter: { status: 'active' } }), false);
  }
});

test('key management sends the signed-in JWT, never a client-selected user identity', async () => {
  const h = harness();
  await h.api.manageShortcut('create', 'owner');
  assert.equal(h.calls[0].options.headers.Authorization, 'Bearer session-jwt');
  assert.deepEqual(JSON.parse(h.calls[0].options.body), { action: 'create' });
  h.changeUser();
  await assert.rejects(h.api.manageShortcut('rotate', 'owner'), /account changed/);
  assert.equal(h.calls.length, 1);
});

test('the distributable workflow prompts for a private key and accepts photos, links, text and files', () => {
  const workflow = JSON.parse(fs.readFileSync('apps/web/public/shortcuts/Save-to-Vaulty.workflow.json', 'utf8'));
  assert.deepEqual(workflow.WFWorkflowTypes, ['ActionExtension']);
  for (const type of ['WFImageContentItem', 'WFURLContentItem', 'WFSafariWebPageContentItem',
    'WFStringContentItem', 'WFRichTextContentItem', 'WFGenericFileContentItem', 'WFAVAssetContentItem']) {
    assert.ok(workflow.WFWorkflowInputContentItemClasses.includes(type), `Missing share input: ${type}`);
  }
  assert.equal(workflow.WFWorkflowImportQuestions.length, 2);
  assert.equal(/vlt_sc_[a-f0-9]{64}/.test(JSON.stringify(workflow)), false);
  const actions = workflow.WFWorkflowActions;
  assert.equal(actions.some((action) => action.WFWorkflowActionIdentifier.endsWith('choosefrommenu')), false);
  const firstInput = actions.find((action) => action.WFWorkflowActionIdentifier.endsWith('getitemfromlist'));
  assert.equal(firstInput.WFWorkflowActionParameters.WFInput.Value.Type, 'ExtensionInput');
  assert.equal(firstInput.WFWorkflowActionParameters.WFItemSpecifier, 'First Item');
  const type = actions.find((action) => action.WFWorkflowActionIdentifier.endsWith('getitemtype'));
  assert.equal(type.WFWorkflowActionParameters.WFInput.Value.OutputUUID, firstInput.WFWorkflowActionParameters.UUID);
  const condition = actions.find((action) => action.WFWorkflowActionIdentifier.endsWith('conditional'));
  const predicates = condition.WFWorkflowActionParameters.WFConditions.Value;
  assert.equal(predicates.WFActionParameterFilterPrefix, 0);
  assert.deepEqual(predicates.WFActionParameterFilterTemplates.map((predicate) => predicate.WFConditionalActionString), ['Image', 'Photo Media', 'Photos App Media']);
  assert.ok(predicates.WFActionParameterFilterTemplates.every((predicate) =>
    predicate.WFInput.Variable.Value.OutputUUID === type.WFWorkflowActionParameters.UUID));
  assert.equal(workflow.WFWorkflowActions.find((action) => action.WFWorkflowActionIdentifier === 'is.workflow.actions.image.convert').WFWorkflowActionParameters.WFImageFormat, 'JPEG');
  assert.equal(fs.readFileSync('apps/web/public/shortcuts/Save-to-Vaulty.shortcut').subarray(0, 4).toString(), 'AEA1');
});

// Run the generated action graph with native content types and network actions
// stubbed. This checks its actual branches, variable references and HTTP bodies.
function runGeneratedWorkflow(kind, input) {
  const workflow = JSON.parse(fs.readFileSync('apps/web/public/shortcuts/Save-to-Vaulty.workflow.json', 'utf8'));
  workflow.WFWorkflowImportQuestions.forEach((question, index) => {
    workflow.WFWorkflowActions[question.ActionIndex].WFWorkflowActionParameters[question.ParameterKey] =
      ['https://vaulty.test/capture', 'private-test-key'][index];
  });
  const outputs = new Map(), variables = new Map(), branches = [], requests = [];
  let active = true, shown;
  const nativeText = (value) => {
    if (Array.isArray(value)) return value.map(nativeText).join('\n');
    if (value && typeof value === 'object' && typeof value.url === 'string') return value.url;
    return String(value);
  };
  const resolve = (token) => {
    if (token === undefined || typeof token !== 'object' || token === null) return token;
    if (token.WFSerializationType === 'WFTextTokenAttachment') return resolve(token.Value);
    if (token.WFSerializationType === 'WFTextTokenString') {
      let value = token.Value.string;
      const attachments = Object.entries(token.Value.attachmentsByRange)
        .map(([range, attachment]) => [Number(range.match(/^\{(\d+), 1\}$/)?.[1]), attachment])
        .sort(([left], [right]) => right - left);
      for (const [position, attachment] of attachments) {
        assert.ok(Number.isInteger(position));
        assert.equal(value[position], '\ufffc');
        value = value.slice(0, position) + nativeText(resolve(attachment)) + value.slice(position + 1);
      }
      return value;
    }
    if (token.WFSerializationType === 'WFDictionaryFieldValue') {
      return Object.fromEntries(token.Value.WFDictionaryFieldValueItems.map((item) => {
        assert.equal(item.WFItemType, 0);
        return [resolve(item.WFKey), resolve(item.WFValue)];
      }));
    }
    if (token.Type === 'ExtensionInput') return input;
    if (token.Type === 'ActionOutput') {
      assert.ok(outputs.has(token.OutputUUID), `Unresolved action: ${token.OutputUUID}`);
      return outputs.get(token.OutputUUID);
    }
    if (token.Type === 'Variable') {
      if (token.Variable) return resolve(token.Variable);
      assert.ok(variables.has(token.VariableName), `Unresolved variable: ${token.VariableName}`);
      return variables.get(token.VariableName);
    }
    throw new Error(`Unsupported generated token: ${JSON.stringify(token)}`);
  };
  for (const action of workflow.WFWorkflowActions) {
    const name = action.WFWorkflowActionIdentifier.replace('is.workflow.actions.', '');
    const p = action.WFWorkflowActionParameters;
    if (name === 'conditional') {
      if (p.WFControlFlowMode === 0) {
        const predicates = p.WFConditions.Value;
        assert.equal(predicates.WFActionParameterFilterPrefix, 0);
        const matched = predicates.WFActionParameterFilterTemplates.some((predicate) => {
          assert.equal(predicate.WFCondition, 4);
          return resolve(predicate.WFInput) === predicate.WFConditionalActionString;
        });
        branches.push({ group: p.GroupingIdentifier, parent: active, matched });
        active = active && matched;
      } else {
        const branch = branches.at(-1);
        assert.equal(branch?.group, p.GroupingIdentifier);
        if (p.WFControlFlowMode === 1) active = branch.parent && !branch.matched;
        else {
          assert.equal(p.WFControlFlowMode, 2);
          active = branches.pop().parent;
        }
      }
      continue;
    }
    if (!active) continue;
    let output;
    switch (name) {
      case 'gettext': output = resolve(p.WFTextActionText); break;
      case 'setvariable': variables.set(p.WFVariableName, output = resolve(p.WFInput)); break;
      case 'getitemtype': {
        const selected = resolve(p.WFInput);
        // Native Get Type returns one type per item in a shared collection.
        // Tagged fixtures exercise that behavior without supplying a type.
        output = kind ?? (Array.isArray(selected)
          ? selected.map((item) => item.nativeType)
          : selected.nativeType);
        break;
      }
      case 'image.convert': output = { source: resolve(p.WFInput), format: p.WFImageFormat }; break;
      case 'detect.link': {
        const source = resolve(p.WFInput);
        output = source.detectedURLs ?? source.url;
        break;
      }
      case 'properties.safariwebpage':
        assert.equal(p.WFContentItemPropertyName, 'Page URL');
        output = { url: resolve(p.WFInput).pageURL };
        break;
      case 'getitemfromlist': {
        assert.equal(p.WFItemSpecifier, 'First Item');
        const list = resolve(p.WFInput);
        output = Array.isArray(list) ? list[0] : list;
        break;
      }
      case 'getitemname': output = resolve(p.WFInput).name; break;
      case 'urlencode': assert.equal(p.WFEncodeMode, 'Encode'); output = encodeURIComponent(resolve(p.WFInput)); break;
      case 'downloadurl':
        assert.ok(['File', 'JSON'].includes(p.WFHTTPBodyType));
        requests.push({ url: resolve(p.WFURL), method: p.WFHTTPMethod, headers: resolve(p.WFHTTPHeaders),
          body: resolve(p.WFHTTPBodyType === 'File' ? p.WFRequestVariable : p.WFJSONValues) });
        output = { message: 'Saved to Vaulty' };
        break;
      case 'getvalueforkey': output = resolve(p.WFInput)[p.WFDictionaryKey]; break;
      case 'showresult': shown = resolve(p.Text); break;
      default: throw new Error(`Unsupported generated action: ${name}`);
    }
    outputs.set(p.UUID, output);
  }
  assert.equal(branches.length, 0);
  assert.equal(shown, 'Saved to Vaulty');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].headers.Authorization, 'Bearer private-test-key');
  return requests[0];
}

test('generated workflow keeps prose containing links intact as text', () => {
  const prose = '  Notes 🎵\nKeep https://example.com/?a=1&b=2 inside this sentence.\n';
  for (const type of ['Text', 'Rich Text']) {
    const request = runGeneratedWorkflow(type, prose);
    assert.equal(request.url, 'https://vaulty.test/capture');
    assert.deepEqual(request.body, { text: prose });
  }
});

test('generated workflow sends original MP3 files and safely encodes their filenames', () => {
  const file = { name: '曲 🎵 &/? Song.mp3', bytes: Buffer.from([0x49, 0x44, 0x33, 0xff, 0xfb]) };
  for (const type of ['File', 'Media']) {
    const request = runGeneratedWorkflow(type, file);
    const address = new URL(request.url);
    assert.equal(address.origin + address.pathname, 'https://vaulty.test/capture');
    assert.equal(address.searchParams.get('filename'), file.name);
    assert.deepEqual([...address.searchParams.keys()], ['filename']);
    assert.equal(request.headers['Content-Type'], 'application/octet-stream');
    assert.equal(request.body, file);
  }
});

test('generated workflow distinguishes photos containing URLs from native shared links', () => {
  const photo = { url: 'https://example.com/text-visible-in-photo', bytes: Buffer.from([0xff, 0xd8, 0xff]) };
  for (const type of ['Image', 'Photo Media', 'Photos App Media']) {
    const request = runGeneratedWorkflow(type, photo);
    assert.equal(request.url, 'https://vaulty.test/capture');
    assert.equal(request.headers['Content-Type'], 'image/jpeg');
    assert.equal(request.body.source, photo);
    assert.equal(request.body.format, 'JPEG');
  }
  const request = runGeneratedWorkflow('URL', { url: 'https://example.com/shared?a=1&b=2' });
  assert.equal(request.url, 'https://vaulty.test/capture');
  assert.deepEqual(request.body, { url: 'https://example.com/shared?a=1&b=2' });
});

test('generated workflow shares the canonical Safari page URL instead of links in its contents', () => {
  const pageURL = 'https://www.dazeddigital.com/life-culture/article/70859/1/gta-6-grand-theft-auto-vi-rockstar-exclusive-deep-dive-game-unparalleled-world';
  const page = {
    pageURL,
    title: 'GTA 6: an exclusive deep dive',
    html: '<html><a href="https://example.com/navigation">Navigation</a><a href="https://example.com/article">Related story</a></html>',
    detectedURLs: ['https://example.com/navigation', 'https://example.com/article'],
  };
  const request = runGeneratedWorkflow('Safari Web Page', page);
  assert.equal(request.url, 'https://vaulty.test/capture');
  assert.deepEqual(request.body, { url: pageURL });
});

test('generated workflow serializes only the first shared native URL as a string', () => {
  const first = 'https://example.com/shared?a=1&b=2';
  const request = runGeneratedWorkflow('URL', [{ url: first }, { url: 'https://example.com/other' }]);
  assert.deepEqual(request.body, { url: first });
  assert.equal(typeof request.body.url, 'string');
});

test('generated workflow classifies the selected item from Safari multi-representation input', () => {
  const url = 'https://www.dazeddigital.com/life-culture/article/70859/1/gta-6-grand-theft-auto-vi-rockstar-exclusive-deep-dive-game-unparalleled-world';
  const safariShare = [
    { nativeType: 'URL', url },
    { nativeType: 'PDF', name: 'Article.pdf', bytes: Buffer.from('%PDF-1.7') },
    { nativeType: 'Safari Web Page', pageURL: url,
      detectedURLs: ['https://example.com/navigation', 'https://example.com/related'] },
  ];
  const request = runGeneratedWorkflow(undefined, safariShare);
  assert.equal(request.url, 'https://vaulty.test/capture');
  assert.deepEqual(request.body, { url });
  assert.equal(request.headers['Content-Type'], undefined);
});

function settingsHarness(entitlements) {
  const values = []; let index = 0; const effects = [], calls = [];
  const jsx = (type, props) => ({ type, props });
  const Button = () => null;
  const react = {
    useState(initial) { const slot = index++; if (!(slot in values)) values[slot] = initial; return [values[slot], (next) => { values[slot] = next; }]; },
    useRef(initial) { const slot = index++; if (!(slot in values)) values[slot] = { current: initial }; return values[slot]; },
    useCallback: (fn) => fn, useEffect: (fn) => effects.push(fn),
  };
  const api = harness().api;
  const subscribed = api.hasShortcutSubscription(entitlements);
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('apps/web/src/components/settings/IPhoneShortcutSettings.tsx', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, require: (name) => ({
    react, 'react/jsx-runtime': { jsx, jsxs: jsx }, '../ui/Button': { Button },
    '@/lib/shortcuts': { hasShortcutSubscription: api.hasShortcutSubscription,
      manageShortcut: async (action) => { calls.push(action); return {
        enabled: subscribed, credential: { createdAt: new Date().toISOString(), lastUsedAt: null },
        captureUrl: 'https://vaulty.test/functions/v1/shortcut-capture', maxImageBytes: 10485760,
      }; } },
  })[name] });
  const render = () => { index = 0; return exports.IPhoneShortcutSettings({ userId: 'owner', entitlements, billingLoading: false, accountConflict: false }); };
  const find = (node, label) => {
    if (!node || typeof node !== 'object') return null;
    if (node.type === Button && node.props.children === label) return node;
    for (const child of [].concat(node.props?.children ?? [])) {
      const found = find(child, label); if (found) return found;
    }
    return null;
  };
  return { render, calls, find, mount() { render(); effects[0](); } };
}

test('paid setup offers key replacement while expired accounts can still disconnect', async () => {
  for (const active of [true, false]) {
    const h = settingsHarness({ sync: { plan: 'sync_monthly', status: active ? 'active' : 'canceled' }, supporter: null });
    h.mount(); await new Promise(setImmediate);
    const tree = h.render();
    assert.equal(Boolean(h.find(tree, 'Replace shortcut key').props.disabled), !active);
    assert.equal(Boolean(h.find(tree, 'Disconnect shortcut').props.disabled), false);
  }
});
