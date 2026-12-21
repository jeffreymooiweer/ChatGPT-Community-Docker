"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const upstream = process.env.UPSTREAM_SOURCE;
if (!upstream) throw new Error("UPSTREAM_SOURCE must point to the Linux wrapper");
const descriptors = require(path.join(upstream, "linux-features/remote-mobile-control/patch.js"));
const descriptor = descriptors.find((p) => p.id === "linux-remote-mobile-reasoning-summary-none");
assert.ok(descriptor && typeof descriptor.apply === "function", "Missing reasoning-summary patch");
const apply = descriptor.apply;
const marker = "codexLinuxRemoteMobileReasoningSummaryNone";
const ownerAnchor = "Reasoning summary turn-start config resolved";

// The signed 26.1209 bundle resolves implicit summaries in the turn-start
// operation; explicit values (including null) do not enter that resolver.
function fixture() {
  return 'async function rsT(e,t){let n=e.observeRequest();try{return await async function({manager:e,conversationId:t,operation:n,capabilities:r,origin:i},h){' +
    'let a=e.getConversation(t),j=a.latestThreadSettings??{},V=a.initialParams??{},e5=a.configRequirements,s={canUseProjectlessWorkspace:!(0,nP.ZJ)(e.getHostId()),canMaterializeHostRoots:!(0,nP.ZJ)(e.getHostId()),preserveWorkspaceSandboxPolicyWithDefault:(0,nP.ZJ)(e.getHostId()),carryProjectlessRuntimeRoots:!(0,nP.ZJ)(e.getHostId()),latestUseAppServerPermissionDefault:!0,reasoningSummaryOverride:!0===e.getDefaultFeatureOverride("concurrent_reasoning_summaries")||"aeon"===n.context?.threadStartKind?"detailed":null},' +
    'e8=h.summary;if(void 0===e8){let{summary:e=V.summary??"none"}=j;e8=null==e5?null:e5.model_reasoning_summary??s.reasoningSummaryOverride??e}' +
    'e.logger.info("Reasoning summary turn-start config resolved",{safe:{summary:e8}});return{summary:e8,options:s}}(t,t.operation.request)}catch(e){throw e}}' +
    'function rsK(e){let d=new Map;return(c,p)=>{let _={manager:e,conversationId:c,operation:p,turnStarts:d,capabilities:{}};return rsT(e,_)}}';
}

const callerInsertion = 'codexLinuxRemoteMobileHost:"local"===e.getHostId()&&"durable"===e.getConversation(c)?.mode,';
const headerInsertion = 'codexLinuxRemoteMobileHost:codexLinuxRemoteMobileHost,';
const resolverInsertion = '/*' + marker + '*/navigator.userAgent.includes("Linux")&&codexLinuxRemoteMobileHost&&void 0===h.summary&&(e8="none");';
const resolver = 'e8=h.summary;if(void 0===e8){let{summary:e=V.summary??"none"}=j;e8=null==e5?null:e5.model_reasoning_summary??s.reasoningSummaryOverride??e}';

function retiredFixture() {
  return fixture().replace(resolver, 'e8=V?.summary??"none";j?.summary!==void 0&&(e8=j.summary),null!=s.reasoningSummaryOverride&&(e8=s.reasoningSummaryOverride),e8=null==e5?null:e5.model_reasoning_summary??e8,void 0!==h.summary&&(e8=h.summary);');
}

function patchQuietly(source) {
  const warn = console.warn;
  const warnings = [];
  try {
    console.warn = (...args) => warnings.push(args.join(" "));
    return { result: apply(source), warnings };
  } finally {
    console.warn = warn;
  }
}

function loadStarter(source, platform) {
  return vm.runInNewContext(source + ";rsK", {
    navigator: { userAgent: platform },
    nP: { ZJ: (host) => host === "local" },
  });
}

test("current resolver and caller patch exactly once and remain idempotent", () => {
  const source = fixture();
  const { result, warnings } = patchQuietly(source);
  assert.notEqual(result, source);
  assert.deepEqual(warnings, []);
  assert.equal(result.split(marker).length - 1, 1);
  assert.deepEqual(patchQuietly(result), { result, warnings: [] });
  assert.doesNotThrow(() => new vm.Script(result));
  // The only edits are the host flag and implicit-summary override;
  // the original security options, explicit requests and config remain intact.
  assert.equal(result.replace(callerInsertion, "").replace(headerInsertion, "")
    .replace(resolverInsertion, ""), source);
});

test("summary override only affects implicit Linux local durable turns", async () => {
  const source = fixture();
  const patched = apply(source);
  assert.notEqual(patched, source);
  for (const platform of ["Linux", "Windows", "Macintosh"]) {
    const original = loadStarter(source, platform);
    const updated = loadStarter(patched, platform);
    for (const host of ["local", "remote-ssh:server", "durable"]) {
      for (const mode of [undefined, "default", "durable"]) {
        for (const summary of [undefined, null, "concise", "detailed", "none"]) {
          for (const aeon of [false, true]) {
            for (const feature of [false, true]) {
              for (const modelConfig of [undefined, {}, { model_reasoning_summary: "model" }]) {
                const conversation = { mode, initialParams: { summary: "auto" },
                  latestThreadSettings: { summary: "concise" }, configRequirements: modelConfig };
                const manager = { getHostId: () => host, getDefaultFeatureOverride: () => feature,
                  getConversation: (id) => { assert.equal(id, "thread"); return conversation; },
                  observeRequest: () => ({}), logger: { info() {} } };
                const operation = { request: { summary }, context: { threadStartKind: aeon ? "aeon" : "regular" } };
                const before = await original(manager)("thread", operation);
                const after = await updated(manager)("thread", operation);
                const expected = platform === "Linux" && host === "local" && mode === "durable" && summary === undefined
                  ? "none" : before.summary;
                assert.equal(after.summary, expected,
                  JSON.stringify({ platform, host, mode, summary, aeon, feature, modelConfig }));
                assert.deepEqual({ ...after.options }, { ...before.options });
              }
            }
          }
        }
      }
    }
  }
});

test("renamed minified identifiers are supported without filename hardcoding", () => {
  const source = fixture().replaceAll("rsT", "startAlias").replaceAll("rsK", "callerAlias")
    .replaceAll("e8", "summaryAlias").replaceAll("e5", "modelAlias")
    .replaceAll("nP", "hostClassifier");
  const { result, warnings } = patchQuietly(source);
  assert.notEqual(result, source);
  assert.deepEqual(warnings, []);
  assert.equal(apply(result), result);
});

test("retired, ambiguous, incomplete and unfamiliar resolver/caller contracts fail closed", () => {
  const source = fixture();
  const patched = apply(source);
  const duplicateCaller = source.slice(source.indexOf("function rsK")).replace("rsK", "duplicate");
  for (const invalid of [
    retiredFixture(),
    source + duplicateCaller,
    source + source,
    patched + source,
    source.replace("turnStarts:d,", ""),
    source.replace("operation:n,capabilities:r,", "operation:n,changedCapabilities:r,"),
    source.replace("e5.model_reasoning_summary??", ""),
    source.replace("if(void 0===e8)", "if(null==e8)"),
    patched.replace(callerInsertion, ""),
    patched.replace(headerInsertion, ""),
    patched.replace(resolverInsertion, ""),
  ]) {
    assert.notEqual(invalid, source);
    const { result, warnings } = patchQuietly(invalid);
    assert.equal(result, invalid);
    assert.ok(warnings.length > 0, "Incomplete or ambiguous pairs must report drift");
  }
});

// Locate the owner by content, not a generated chunk name. The upstream patch
// also searches JavaScript assets beyond app-shared-* in newer official builds.
// Keep the compatibility, uniqueness and idempotence checks mandatory.
function verifyArchiveOwner(archivePath) {
  const fd = fs.openSync(archivePath, "r");
  try {
    const archiveSize = fs.fstatSync(fd).size;
    const prefix = Buffer.alloc(16);
    assert.equal(fs.readSync(fd, prefix, 0, 16, 0), 16, "Truncated ASAR prefix");
    const headerSize = prefix.readUInt32LE(12);
    const dataStart = 8 + prefix.readUInt32LE(4);
    assert.ok(headerSize > 0 && headerSize <= 64 * 1024 * 1024, "Invalid ASAR header size");
    assert.ok(dataStart >= 16 + headerSize && dataStart <= archiveSize, "Invalid ASAR data offset");
    const header = Buffer.alloc(headerSize);
    assert.equal(fs.readSync(fd, header, 0, header.length, 16), header.length, "Truncated ASAR header");
    const files = JSON.parse(header).files?.webview?.files?.assets?.files;
    assert.ok(files && typeof files === "object", "Missing webview/assets in official ASAR");
    const matches = [];
    function* walk(entries, parent = "") {
      for (const [name, entry] of Object.entries(entries)) {
        assert.ok(name && name !== "." && name !== ".." && !/[\\/\0]/.test(name),
          "Invalid ASAR entry name");
        assert.ok(entry && typeof entry === "object", `${parent}${name}: invalid entry`);
        const location = parent + name;
        if (entry.files) yield* walk(entry.files, location + "/");
        else yield [location, entry];
      }
    }
    for (const [name, entry] of walk(files)) {
      if (!name.endsWith(".js")) continue;
      assert.equal(entry.link, undefined, `${name}: expected a regular JavaScript asset`);
      assert.equal(entry.unpacked, undefined, `${name}: expected a packed JavaScript asset`);
      assert.ok(Number.isSafeInteger(entry.size) && entry.size >= 0, `${name}: invalid size`);
      assert.ok(typeof entry.offset === "string" && /^\d+$/.test(entry.offset), `${name}: invalid offset`);
      const offset = Number(entry.offset);
      assert.ok(Number.isSafeInteger(offset) && offset <= archiveSize - dataStart - entry.size,
        `${name}: asset extends beyond the ASAR`);
      const data = Buffer.alloc(entry.size);
      assert.equal(fs.readSync(fd, data, 0, data.length, dataStart + offset), data.length,
        `${name}: truncated JavaScript asset`);
      const source = data.toString("utf8");
      if (!source.includes(ownerAnchor)) continue;
      const { result, warnings } = patchQuietly(source);
      assert.deepEqual(warnings, [], `${name}: upstream patch rejected the summary owner`);
      assert.notEqual(result, source, `${name}: upstream patch made no change`);
      assert.equal(result.split(marker).length - 1, 1, `${name}: expected one summary patch`);
      assert.equal(apply(result), result, `${name}: summary patch must be idempotent`);
      matches.push(name);
    }
    assert.equal(matches.length, 1,
      `Expected exactly one compatible summary owner across JavaScript assets; found ${matches.length}: ${matches.join(", ") || "none"}`);
    return matches[0];
  } finally {
    fs.closeSync(fd);
  }
}

// Small packed-ASAR fixtures exercise the same reader as the official archive.
function withArchive(assets, run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "summary-owner-test-"));
  try {
    const files = {};
    const payloads = [];
    let offset = 0;
    for (const [name, source] of Object.entries(assets)) {
      const data = Buffer.from(source, "utf8");
      const parts = name.split("/");
      let parent = files;
      for (const part of parts.slice(0, -1)) {
        parent[part] ??= { files: {} };
        parent = parent[part].files;
      }
      parent[parts.at(-1)] = { size: data.length, offset: String(offset) };
      payloads.push(data);
      offset += data.length;
    }
    const header = Buffer.from(JSON.stringify({ files: { webview: { files: { assets: { files } } } } }));
    const alignedLength = Math.ceil(header.length / 4) * 4;
    const prefix = Buffer.alloc(16);
    prefix.writeUInt32LE(4, 0);
    prefix.writeUInt32LE(8 + alignedLength, 4);
    prefix.writeUInt32LE(4 + alignedLength, 8);
    prefix.writeUInt32LE(header.length, 12);
    const archive = path.join(directory, "app.asar");
    fs.writeFileSync(archive, Buffer.concat([
      prefix, header, Buffer.alloc(alignedLength - header.length), ...payloads,
    ]));
    return run(archive);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test("ASAR discovery follows the summary owner across renamed JavaScript chunks", () => {
  for (const name of ["app-shared-old.js", "app-primary-new.js", "turn-runtime-renamed.js",
    "182735.5b42af8792.js", "async/182735.5b42af8792.js", "async/nested/turn.runtime.js"]) {
    withArchive({
      "unrelated.js": "console.log('unrelated');",
      "async/source.js.map": fixture(),
      [name]: fixture(),
    }, (archive) => assert.equal(verifyArchiveOwner(archive), name));
  }
});

test("ASAR discovery still rejects missing, duplicate and incompatible owners", () => {
  withArchive({ "unrelated.js": "console.log('unrelated');" }, (archive) => {
    assert.throws(() => verifyArchiveOwner(archive), /found 0: none/);
  });
  withArchive({ "app-shared-old.js": fixture(), "async/turn.runtime.js": fixture() }, (archive) => {
    assert.throws(() => verifyArchiveOwner(archive), /found 2: app-shared-old.js, async\/turn.runtime.js/);
  });
  withArchive({ "turn-runtime-new.js": retiredFixture() }, (archive) => {
    assert.throws(() => verifyArchiveOwner(archive), /upstream patch rejected the summary owner/);
  });
});

// Read-only integration check against a downloaded, checksum-verified official
// archive. Optional locally, but the Dockerfile explicitly runs it before build.
test("official ASAR contains one compatible summary owner", { skip: !process.env.OFFICIAL_ASAR }, (t) => {
  const owner = verifyArchiveOwner(process.env.OFFICIAL_ASAR);
  t.diagnostic(`Validated official reasoning-summary owner: webview/assets/${owner}`);
});
