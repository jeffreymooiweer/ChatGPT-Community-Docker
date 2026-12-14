"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const upstream = process.env.UPSTREAM_SOURCE;
if (!upstream) throw new Error("UPSTREAM_SOURCE must point to the Linux wrapper");
const patches = require(path.join(upstream, "linux-features/remote-mobile-control/patch.js"));
const { patchBreaksJavaScriptSyntax } = require(path.join(upstream, "scripts/patches/lib/javascript-syntax.js"));
const loadGate = patches.find((entry) => entry.id === "linux-remote-control-load-gate");
const copy = patches.find((entry) => entry.id === "linux-remote-control-copy");
const settings = patches.find((entry) => entry.id === "linux-remote-control-settings-ux");
assert.ok(loadGate && copy && settings);

function captureWarnings(run) {
  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));
  try { return { value: run(), warnings }; }
  finally { console.warn = original; }
}

function factory(id, body, expression) {
  if (expression === "function") return `${id}:function(e,t,n){${body}}`;
  return expression ? `${id}:(function(e,t,n){${body}})` : `${id}(e,t,n){${body}}`;
}

function chunk(modules) {
  return `export const __rspack_esm_ids=[123];export const __webpack_modules__={${modules.join(",")}};`;
}

function loadChunk(source, imports, userAgent) {
  const sandbox = userAgent == null ? {} : { navigator: { userAgent } };
  vm.runInNewContext(source.replace(/export const /g, "var "), sandbox);
  const cache = new Map();
  const load = (id) => {
    if (Object.hasOwn(imports, id)) return imports[id];
    if (cache.has(id)) return cache.get(id);
    assert.ok(Object.hasOwn(sandbox.__webpack_modules__, id), `Unexpected module ${id}`);
    const exports = {};
    cache.set(id, exports);
    sandbox.__webpack_modules__[id]({}, exports, load);
    return exports;
  };
  load.d = (target, getters, values = {}) => {
    for (const [key, get] of Object.entries(getters)) Object.defineProperty(target, key, { get });
    Object.assign(target, values);
  };
  return load;
}

// Current signed bundles use the shared configuration resolver and tab
// selector. Exercise their actual owner shapes, not retired separate gates.
function loaderFixture(expression = false) {
  return chunk([factory("Loader", [
    'var s=n("statsig");let d="unrelated-hook";',
    'function state(n,get,r){let i=get(s.JW,"4114442250");return!function(e,t){if(!0===e?.["features.remote_connections"])return!0;let n=e?.features;return null==n||"object"!=typeof n||Array.isArray(n)?t:Object.getOwnPropertyDescriptor(n,"remote_connections")?.value===!0||t}(n?.config,i)?r?"loading":"disabled":"enabled"}',
    'n.d(t,{},{gi:state,i2:d,mC:function(){return(0,s.Zj)(d)}})',
  ].join(""), expression)]);
}

function settingsFixture(expression = false) {
  return chunk([factory("Catalog", [
    'var u=n("gateIds"),d=n("state"),r=n("page"),c=n("sidebar"),m=n("visibility");',
    'function Uo(e,{get:t}){let n="enabled"===t(u.gi),s=n&&(0,m.Z)({remoteControlConnectionsState:t(d.h9),slingshotEnabled:t(r.JW,u.i2)}),o="page"===e?r.JW:c.P,a=[];return s&&a.push("control-this-mac"),(s||0)&&!t(o,u.K0)&&a.push("access-other-devices"),n&&a.push("ssh"),a}',
    'function panel(tab,authorized){return tab==="access-other-devices"?(authorized?"devices":"authorize"):null}',
    'n.d(t,{},{read:Uo,panel})',
  ].join(""), expression)]);
}

test("loader copies use the configuration owner and keep unrelated hooks unchanged", () => {
  for (const expression of [false, true, "function"]) {
    const source = loaderFixture(expression);
    assert.ok(loadGate.assetNeedles.every((needle) => source.includes(needle)));
    const { value: patched, warnings } = captureWarnings(() => loadGate.apply(source));
    assert.notEqual(patched, source);
    assert.deepEqual(warnings, []);
    assert.equal(patchBreaksJavaScriptSyntax(source, patched), false);
    assert.deepEqual(captureWarnings(() => loadGate.apply(patched)), { value: patched, warnings: [] });
    for (const userAgent of [undefined, "X11; Linux x86_64", "Macintosh", "Windows"]) {
      for (const enabled of [false, true]) {
        const calls = [];
        const module = loadChunk(patched, { statsig: { JW: "rollout", Zj: (id) => { calls.push(id); return enabled; } } }, userAgent)("Loader");
        const linux = userAgent?.includes("Linux") ?? false;
        assert.equal(module.mC(), enabled, "unrelated Statsig hook must remain unchanged");
        assert.equal(module.i2, "unrelated-hook");
        assert.deepEqual(calls, ["unrelated-hook"]);
        for (const loading of [false, true]) {
          const get = (atom, gate) => {
            assert.equal(atom, "rollout");
            assert.equal(gate, "4114442250");
            return enabled;
          };
          assert.equal(module.gi(undefined, get, loading), linux || enabled ? "enabled" : loading ? "loading" : "disabled");
        }
      }
    }
  }
});

test("configuration fallback preserves non-Linux feature flags and loading state", () => {
  const source = loaderFixture();
  const patched = loadGate.apply(source);
  for (const userAgent of [undefined, "Linux", "Macintosh", "Windows"]) {
    const imports = { statsig: { JW: "rollout", Zj: () => false } };
    const original = loadChunk(source, imports, userAgent)("Loader");
    const updated = loadChunk(patched, imports, userAgent)("Loader");
    for (const config of [undefined, {}, { "features.remote_connections": true }, { features: { remote_connections: true } }, { features: { remote_connections: false } }, { features: [] }]) {
      for (const fallback of [false, true]) for (const loading of [false, true]) {
        const input = { config };
        const get = () => fallback;
        assert.equal(updated.gi(input, get, loading), userAgent === "Linux" ? "enabled" : original.gi(input, get, loading));
      }
    }
  }
});

test("loader rejects unrelated, duplicate, malformed and partially patched owners", () => {
  const source = loaderFixture(true);
  const patched = loadGate.apply(source);
  assert.notEqual(patched, source);
  for (const candidate of [
    source + source,
    'function legacyGate(){return(0,old.Zj)("1042620455")}',
    source.replace('"4114442250"', '"another-gate"'),
    source.replace('"features.remote_connections"', '"unrelated-feature"'),
    source.replace('}(n?.config,i)', '}(n?.config,foreign)'),
    source.replace('?"loading":"disabled":"enabled"', '?"loading":"disabled":"unavailable"'),
    source + '/*codexLinuxRemoteControlLoadGateEnabled*/',
    patched.replace('if(typeof navigator!="undefined"&&navigator.userAgent.includes("Linux"))return!0;', ''),
    patched.replace('navigator.userAgent.includes("Linux")', 'navigator.userAgent.includes("Windows")'),
  ]) {
    assert.notEqual(candidate, source);
    const { value, warnings } = captureWarnings(() => loadGate.apply(candidate));
    assert.equal(value, candidate);
    assert.match(warnings.join("\n"), /unique remote-control loader rollout gate/);
  }
});

test("shared page and sidebar selector retains account restrictions and non-Linux hide gates", () => {
  for (const expression of [false, true, "function"]) {
    const source = settingsFixture(expression);
    assert.ok(settings.assetNeedles.every((needle) => source.includes(needle)));
    const { value: patched, warnings } = captureWarnings(() => settings.apply(source));
    assert.notEqual(patched, source);
    assert.deepEqual(warnings, []);
    assert.equal(patchBreaksJavaScriptSyntax(source, patched), false);
    assert.deepEqual(captureWarnings(() => settings.apply(patched)), { value: patched, warnings: [] });
    assert.equal(patched.split("codexLinuxRemoteControlOutboundTabGate").length - 1, 1);
    // The upstream selector is now shared. Only its hide predicate changes;
    // authorization and unrelated SSH settings must remain byte-identical.
    assert.equal(patched.replace('(/*codexLinuxRemoteControlOutboundTabGate*/(typeof navigator!="undefined"&&navigator.userAgent.includes("Linux"))||!t(o,u.K0))', '!t(o,u.K0)'), source);
    for (const userAgent of [undefined, "Linux", "Macintosh", "Windows"]) {
      for (const enabled of ["enabled", "disabled", "loading"]) {
        for (const hidden of [false, true]) for (const slingshot of [false, true]) {
          for (const available of [false, true]) for (const accessRequired of [false, true]) {
            const state = { available, accessRequired };
            const imports = {
              gateIds: { gi: "enabled", i2: "slingshot", K0: "hide" },
              state: { h9: "state" }, page: { JW: "page" }, sidebar: { P: "sidebar" },
              visibility: { Z: ({ remoteControlConnectionsState: value, slingshotEnabled }) =>
                slingshotEnabled && (value?.available ?? true) && value?.accessRequired !== true },
            };
            const { read, panel } = loadChunk(patched, imports, userAgent)("Catalog");
            for (const owner of ["page", "sidebar"]) {
              const actual = read(owner, { get: (atom, gate) => {
                if (gate === "hide") { assert.equal(atom, owner); return hidden; }
                if (gate === "slingshot") return slingshot;
                return atom === "state" ? state : enabled;
              } });
              const allowed = enabled === "enabled" && available && !accessRequired && slingshot;
              const outbound = userAgent === "Linux" || !hidden;
              assert.equal(actual.includes("control-this-mac"), allowed);
              assert.equal(actual.includes("access-other-devices"), allowed && outbound);
              assert.equal(actual.includes("ssh"), enabled === "enabled");
              for (const authorized of [false, true]) {
                assert.equal(panel("access-other-devices", authorized), authorized ? "devices" : "authorize");
                assert.equal(panel("ssh", authorized), null);
              }
            }
          }
        }
      }
    }
  }
});

test("shared selector rejects missing, foreign, duplicate, and partially patched contracts", () => {
  const source = settingsFixture(true);
  const patched = settings.apply(source);
  assert.notEqual(patched, source);
  for (const candidate of [
    source + source,
    source.replace('!t(o,u.K0)', 't(o,u.K0)'),
    source.replace('remoteControlConnectionsState:', 'foreignState:'),
    source.replace('!t(o,u.K0)', '!t(o,foreign.K0)'),
    source.replace('(s||0)&&!t(o,u.K0)', '!t(o,u.K0)'),
    source.replace('s&&a.push("control-this-mac")', 'a.push("control-this-mac")'),
    source + '/*codexLinuxRemoteControlOutboundTabGate*/',
    patched.replace('/*codexLinuxRemoteControlOutboundTabGate*/', ''),
    patched.replace('navigator.userAgent.includes("Linux")', 'navigator.userAgent.includes("Windows")'),
  ]) {
    assert.notEqual(candidate, source);
    const { value, warnings } = captureWarnings(() => settings.apply(candidate));
    assert.equal(value, candidate);
    assert.match(warnings.join("\n"), /unique remote-control outbound tab gate/);
  }
});

test("copy discovery accepts stripped descriptions and changes only remote feature messages", () => {
  const unrelated = 'let meetings={id:"meetings.profile.oldSoundHint",defaultMessage:"Play a sound on this Mac"};let other="this Mac";';
  const source = [
    unrelated,
    'let mobile={id:"codexMobile.setupDialog.initial.heading.desktop",defaultMessage:"Connect a device to this Mac"};',
    'let settings={id:"settings.remoteConnections.tabs.controlThisMac",defaultMessage:"Control this Mac"};',
    'let security={accessRequired:true,authRequired:true,clientAuthorized:false};',
  ].join("");
  assert.ok(copy.assetNeedles.every((needle) => source.includes(needle)));
  const { value: patched, warnings } = captureWarnings(() => copy.apply(source));
  assert.notEqual(patched, source);
  assert.deepEqual(warnings, []);
  assert.ok(patched.includes(unrelated));
  assert.ok(patched.includes('defaultMessage:"Connect a device to this Linux desktop"'));
  assert.ok(patched.includes('defaultMessage:"Control this Linux desktop"'));
  assert.ok(patched.includes('let security={accessRequired:true,authRequired:true,clientAuthorized:false};'));
  assert.deepEqual(captureWarnings(() => copy.apply(patched)), { value: patched, warnings: [] });
});

function officialScripts(archive) {
  const fd = fs.openSync(archive, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const prefix = Buffer.alloc(16);
    assert.equal(fs.readSync(fd, prefix, 0, 16, 0), 16, "Truncated ASAR prefix");
    const headerSize = prefix.readUInt32LE(12);
    const dataStart = 8 + prefix.readUInt32LE(4);
    assert.ok(headerSize > 0 && headerSize <= 64 * 1024 * 1024);
    assert.ok(dataStart >= 16 + headerSize && dataStart <= size);
    const header = Buffer.alloc(headerSize);
    assert.equal(fs.readSync(fd, header, 0, headerSize, 16), headerSize);
    const files = JSON.parse(header).files?.webview?.files?.assets?.files;
    assert.ok(files);
    const scripts = [];
    const walk = (entries, parent = "") => {
      for (const [name, entry] of Object.entries(entries)) {
        assert.ok(name && name !== "." && name !== ".." && !/[\\/\0]/.test(name));
        const location = parent + name;
        if (entry.files) { walk(entry.files, location + "/"); continue; }
        if (!location.endsWith(".js")) continue;
        assert.equal(entry.link, undefined);
        assert.equal(entry.unpacked, undefined);
        assert.ok(Number.isSafeInteger(entry.size) && entry.size >= 0);
        assert.ok(typeof entry.offset === "string" && /^\d+$/.test(entry.offset));
        const offset = Number(entry.offset);
        assert.ok(Number.isSafeInteger(offset) && offset <= size - dataStart - entry.size);
        const bytes = Buffer.alloc(entry.size);
        assert.equal(fs.readSync(fd, bytes, 0, bytes.length, dataStart + offset), bytes.length);
        scripts.push({ name: location, source: bytes.toString("utf8") });
      }
    };
    walk(files);
    return scripts;
  } finally { fs.closeSync(fd); }
}

test("verified official ASAR patches every current loader, copy and settings owner", {
  skip: !process.env.OFFICIAL_ASAR,
}, (t) => {
  const scripts = officialScripts(process.env.OFFICIAL_ASAR);
  for (const descriptor of [loadGate, copy, settings]) {
    const owners = scripts.filter(({ source }) => descriptor.assetNeedles.every((needle) => source.includes(needle)));
    assert.ok(owners.length > 0, `${descriptor.id}: no official owners`);
    for (const { name, source } of owners) {
      if (descriptor === copy) assert.match(source, /id:"(?:settings\.remote(?:Control)?Connections|codexMobile\.setup(?:Dialog|Page))\./);
      const { value: patched, warnings } = captureWarnings(() => descriptor.apply(source));
      assert.notEqual(patched, source, `${name}: ${descriptor.id} made no change`);
      assert.deepEqual(warnings, [], `${name}: ${descriptor.id} rejected the current owner`);
      assert.equal(patchBreaksJavaScriptSyntax(source, patched), false, `${name}: invalid patched JavaScript`);
      assert.deepEqual(captureWarnings(() => descriptor.apply(patched)), { value: patched, warnings: [] }, `${name}: not idempotent`);
    }
    t.diagnostic(`${descriptor.id}: ${owners.length} official owner copies passed`);
  }
});
