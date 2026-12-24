'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const readJson = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const io = readJson('io-package.json');

// Checks the built widgets, so it needs `npm run build:widgets` first.
assert.ok(
    fs.existsSync(path.join(root, 'widgets', io.common.visWidgets.vis2WidgetsCookidoo.url)),
    'the entry of the widgets must exist - run npm run build:widgets',
);

const vite = fs.readFileSync(path.join(root, 'src-widgets-ts/vite.config.ts'), 'utf8');
for (const component of io.common.visWidgets.vis2WidgetsCookidoo.components) {
    assert.ok(vite.includes(`'./${component}'`), `${component} must be exposed in vite.config.ts`);
}

// The React 18 copies of react/jsx-runtime and react-dom that the widget bundle carries as share
// fallbacks read React's internals the moment they are evaluated. Under vis-2 with React 19 those
// internals are gone, so a fallback that is evaluated before the share scope is asked crashes the
// whole widget set (ioBroker.vis-2#689). A fallback may therefore never be in the static import
// closure of the remote entry or of an exposed widget; a loader chunk that is itself only reached
// through import() may import it statically. A static import of a chunk the check cannot read is
// reported too: whatever that chunk imports would go unchecked.
function eagerFallbacks(chunks, entries) {
    const isFallback = code =>
        code.includes('__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED.ReactCurrentOwner') ||
        (code.includes('createPortal=') && code.includes('.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED='));
    const offenders = [];
    for (const entry of entries) {
        const seen = new Set();
        const stack = [entry];
        while (stack.length) {
            const name = stack.pop();
            if (seen.has(name)) {
                continue;
            }
            seen.add(name);
            if (chunks[name] === undefined) {
                offenders.push(`${entry} -> ${name} (not found)`);
                continue;
            }
            if (isFallback(chunks[name])) {
                offenders.push(`${entry} -> ${name}`);
            }
            for (const match of chunks[name].matchAll(/(?:from|import)\s*"\.\/(?:assets\/)?([^"]+)"/g)) {
                stack.push(match[1]);
            }
        }
    }
    return offenders;
}
const jsxFallback = 'var o=t.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED.ReactCurrentOwner;export{o as jsx};';
const domFallback = 'var c=1;exports.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED=x;exports.createPortal=c;';
assert.deepStrictEqual(
    eagerFallbacks({ 'widget.js': 'import{n as e}from"./jsx.js";', 'jsx.js': jsxFallback }, ['widget.js']),
    ['widget.js -> jsx.js'],
);
// Through a chain of static imports, and from the remote entry, which names its chunks below assets/.
assert.deepStrictEqual(
    eagerFallbacks({ 'entry.js': 'import"./assets/a.js";', 'a.js': 'import"./dom.js";', 'dom.js': domFallback }, [
        'entry.js',
    ]),
    ['entry.js -> dom.js'],
);
// A loader reached through import() may import the fallback statically.
assert.deepStrictEqual(
    eagerFallbacks(
        { 'map.js': 'e(()=>import(`./loader.js`));', 'loader.js': 'import"./dom.js";', 'dom.js': domFallback },
        ['map.js'],
    ),
    [],
);
// Import cycles end and an empty bundle passes; a missing chunk fails.
assert.deepStrictEqual(eagerFallbacks({ 'a.js': 'import"./b.js";', 'b.js': 'import"./a.js";' }, ['a.js']), []);
assert.deepStrictEqual(eagerFallbacks({ 'widget.js': 'import"./gone.js";' }, ['widget.js']), [
    'widget.js -> gone.js (not found)',
]);
assert.deepStrictEqual(eagerFallbacks({ 'widget.js': 'import"./assets/sub/a.js";' }, ['widget.js']), [
    'widget.js -> sub/a.js (not found)',
]);
assert.deepStrictEqual(eagerFallbacks({}, []), []);
const widgetDir = path.join(root, 'widgets', io.common.name);
// vis-2 asks for mf-manifest.json first and skips a set that does not share these modules.
const manifestFile = path.join(widgetDir, 'mf-manifest.json');
assert.ok(fs.existsSync(manifestFile), 'mf-manifest.json must be shipped with the widgets');
const shared = JSON.parse(fs.readFileSync(manifestFile, 'utf8')).shared.map(entry => entry.name);
for (const name of ['react', 'react/jsx-runtime']) {
    assert.ok(shared.includes(name), `${name} must be a shared module in mf-manifest.json`);
}
const builtChunks = Object.fromEntries(
    fs
        .readdirSync(path.join(widgetDir, 'assets'))
        .filter(name => name.endsWith('.js'))
        .map(name => [name, fs.readFileSync(path.join(widgetDir, 'assets', name), 'utf8')]),
);
builtChunks['customWidgets.js'] = fs.readFileSync(path.join(widgetDir, 'customWidgets.js'), 'utf8');
// vis-2 loads ./translations (i18n: "component") before any widget.
const exposed = [...io.common.visWidgets.vis2WidgetsCookidoo.components, 'translations'];
assert.ok(vite.includes(`'./translations'`), 'translations must be exposed in vite.config.ts');
const entries = Object.keys(builtChunks).filter(
    name => name === 'customWidgets.js' || exposed.some(module => name.startsWith(`${module}-`)),
);
assert.strictEqual(
    entries.length,
    exposed.length + 1,
    'a chunk of every exposed module must exist - run npm run build',
);
assert.deepStrictEqual(
    eagerFallbacks(builtChunks, entries),
    [],
    'React 18 share fallbacks must only be loaded through import(), or the widget set crashes on vis-2 with React 19',
);
console.log('widgets-bundle: ok');
