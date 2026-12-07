// Unified npm publisher intake: fixtures and transport doubles only, no network.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { authenticateMember, authenticateProduction, stagingArchive } from './authentication.mjs';
import { prepareInstall } from './install-inputs.mjs';
import { assertUnifiedSdk, loadOriginals, lockedNpm, productionPin, sdkIntake } from './originals.mjs';
import { provenanceSource } from './sdk-provenance.mjs';
import { legacySigner, pinSigner, repository, signerRefs, unifiedMembers, unifiedRelease, unifiedSigner } from './sdk-signer.mjs';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const hashes = { WRITER_TRUST_ASSET_SHA256: '7912e40838213e60b65848350d319a48019021317b112e3326429b250f0133d7' };
const sha = (bytes, algorithm = 'sha256') => createHash(algorithm).update(bytes).digest(algorithm === 'sha512' ? 'base64' : 'hex');
const sri = bytes => 'sha512-' + sha(bytes, 'sha512');
const commit = 'c'.repeat(40), version = '0.9.15', tag = `refs/tags/v${version}`;
const release = (overrides = {}) => ({ commit, candidate: `${version}-rc.2`, ...overrides });
const unifiedPin = (overrides = {}) => ({ version, sourceCommit: commit, sri: 'sha512-sdk',
  publication: { repository, workflow: `.github/workflows/${unifiedSigner}`, ref: tag, ...overrides } });
const identity = (workflow, ref) => `https://github.com/${repository}/.github/workflows/${workflow}@${ref}`;

describe('signer selection', () => {
  it('accepts the legacy signer from main or its tag and the unified signer only from the exact stable tag', () => {
    assert.equal(pinSigner({ version: '0.9.12', publication: { repository, workflow: `.github/workflows/${legacySigner}`, ref: 'refs/tags/v0.9.12' } }), legacySigner);
    assert.equal(pinSigner({ version: '0.9.12', publication: { repository, workflow: `.github/workflows/${legacySigner}`, ref: 'refs/heads/main' } }), legacySigner);
    assert.equal(pinSigner(unifiedPin()), unifiedSigner);
    for (const publication of [{ ref: 'refs/heads/main' }, { ref: `refs/tags/v${version}-rc.2` }, { ref: `refs/tags/sdk-v${version}` },
      { ref: 'refs/tags/v0.9.16' }, { workflow: '.github/workflows/release.yml' }, { repository: 'other/connect' }]) {
      assert.equal(pinSigner(unifiedPin(publication)), undefined, JSON.stringify(publication));
    }
    // A unified signer never signs a prerelease version.
    assert.deepEqual(signerRefs(unifiedSigner, '0.9.15-rc.2'), []);
    assert.equal(pinSigner({ ...unifiedPin({ ref: 'refs/tags/v0.9.15-rc.2' }), version: '0.9.15-rc.2' }), undefined);
  });
  it('requires the release record of the stable\'s own candidate and source', () => {
    assert.ok(unifiedRelease({ mdbaseRelease: release() }, version, commit));
    for (const record of [undefined, release({ commit: 'd'.repeat(40) }), release({ candidate: '0.9.16-rc.1' }),
      release({ candidate: `${version}-rc.0` }), release({ candidate: version }), release({ candidate: undefined })]) {
      assert.ok(!unifiedRelease({ mdbaseRelease: record }, version, commit), JSON.stringify(record));
    }
    assert.ok(!unifiedRelease({ mdbaseRelease: release({ candidate: '0.9.15-rc.2-rc.2' }) }, '0.9.15-rc.2', commit));
  });
  it('binds npm provenance to the signer\'s refs', () => {
    const integrity = sri(Buffer.from('x'));
    const bundle = (workflow, ref) => ({ dsseEnvelope: { payload: Buffer.from(JSON.stringify({ predicateType: 'https://slsa.dev/provenance/v1',
      subject: [{ name: `pkg:npm/%40mdbase-dev/sdk@${version}`, digest: { sha512: Buffer.from(integrity.slice(7), 'base64').toString('hex') } }],
      predicate: { buildDefinition: { externalParameters: { workflow: { repository: `https://github.com/${repository}`, path: `.github/workflows/${workflow}`, ref } },
        resolvedDependencies: [{ uri: `git+https://github.com/${repository}@${ref}`, digest: { gitCommit: commit } }] } } })).toString('base64') } });
    const baseline = workflow => ({ version, entry: { dist: { integrity } }, workflow });
    assert.deepEqual(provenanceSource(bundle(unifiedSigner, tag), baseline(unifiedSigner), '@mdbase-dev/sdk'), { commit, identity: identity(unifiedSigner, tag) });
    assert.throws(() => provenanceSource(bundle(unifiedSigner, 'refs/heads/main'), baseline(unifiedSigner), '@mdbase-dev/sdk'));
    assert.throws(() => provenanceSource(bundle(legacySigner, tag), baseline(unifiedSigner), '@mdbase-dev/sdk'));
    assert.equal(provenanceSource(bundle(legacySigner, 'refs/heads/main'), baseline(legacySigner), '@mdbase-dev/sdk').commit, commit);
  });
});

describe('unified npm authentication', () => {
  const bytes = Buffer.from('unified sdk');
  const pin = unifiedPin();
  pin.sri = sri(bytes);
  const entry = (name, overrides = {}) => ({ name, version, dist: { integrity: name === '@mdbase-dev/sdk' ? pin.sri : `sha512-${name}` }, mdbaseRelease: release(), ...overrides });
  const fetchFor = entries => async url => {
    const name = Object.keys(entries).find(name => url === `https://registry.npmjs.org/${name}/${version}`);
    assert.ok(name, `unexpected read ${url}`);
    return Response.json(entries[name]);
  };
  const prove = (source = commit, workflow = unifiedSigner, ref = tag) => async (_name, baseline) => {
    assert.equal(baseline.workflow, unifiedSigner);
    return { commit: source, identity: identity(workflow, ref) };
  };

  it('accepts a unified stable SDK signed at its exact tag with its own release record', async () => {
    const sdk = entry('@mdbase-dev/sdk');
    assert.deepEqual(await authenticateProduction(pin, bytes, { fetchImpl: fetchFor({ '@mdbase-dev/sdk': sdk }), prove: prove() }),
      { kind: 'npm-provenance', version, source: commit, signer: unifiedSigner });
    for (const [label, changed, proof] of [
      ['no release record', { mdbaseRelease: undefined }, prove()],
      ['foreign release record', { mdbaseRelease: release({ commit: 'd'.repeat(40) }) }, prove()],
      ['another source', {}, prove('d'.repeat(40))],
      ['legacy-signed package', {}, prove(commit, legacySigner)],
      ['main ref', {}, prove(commit, unifiedSigner, 'refs/heads/main')],
    ]) {
      await assert.rejects(authenticateProduction(pin, bytes, { fetchImpl: fetchFor({ '@mdbase-dev/sdk': { ...sdk, ...changed } }), prove: proof }),
        /SDK authentication refusal/, label);
    }
    await assert.rejects(authenticateProduction(unifiedPin({ ref: 'refs/heads/main' }), bytes, { fetchImpl: fetchFor({ '@mdbase-dev/sdk': sdk }), prove: prove() }),
      /production publication identity/);
  });

  it('authenticates each member from the same tag run, source and locked integrity', async () => {
    for (const name of unifiedMembers) {
      const fetchImpl = fetchFor({ [name]: entry(name) });
      assert.deepEqual(await authenticateMember(name, pin, `sha512-${name}`, { fetchImpl, prove: prove() }),
        { kind: 'npm-provenance', name, version, source: commit, integrity: `sha512-${name}` });
      await assert.rejects(authenticateMember(name, pin, 'sha512-other', { fetchImpl, prove: prove() }), /integrity mismatch/);
      await assert.rejects(authenticateMember(name, pin, `sha512-${name}`, { fetchImpl, prove: prove('d'.repeat(40)) }), /provenance source mismatch/);
      await assert.rejects(authenticateMember(name, pin, `sha512-${name}`, { fetchImpl, prove: prove(commit, legacySigner) }), /provenance source mismatch/);
      await assert.rejects(authenticateMember(name, pin, `sha512-${name}`, { fetchImpl: fetchFor({ [name]: entry(name, { mdbaseRelease: release({ commit: 'd'.repeat(40) }) }) }), prove: prove() }),
        /release record mismatch/);
      await assert.rejects(authenticateMember(name, pin, `sha512-${name}`, { fetchImpl: fetchFor({ [name]: entry(name, { version: '0.9.14' }) }), prove: prove() }),
        /version\/integrity mismatch/);
    }
    // A legacy SDK has no npm members.
    const legacy = { ...pin, publication: { ...pin.publication, workflow: `.github/workflows/${legacySigner}` } };
    await assert.rejects(authenticateMember(unifiedMembers[0], legacy, 'sha512-x', { fetchImpl: fetchFor({}), prove: prove() }), /only a unified SDK release/);
  });

  it('verifies the staging original against the unified workflow, exact tag and source', async () => {
    const staging = Buffer.from('staging'), proof = Buffer.from('{}'), releaseTag = `sdk-v${version}`;
    const prefix = `https://github.com/${repository}/releases/download/${releaseTag}/`;
    const githubRelease = { tag_name: releaseTag, prerelease: false, draft: false, assets: [
      { name: 'sdk-staging.tgz', digest: 'sha256:' + sha(staging), browser_download_url: prefix + 'sdk-staging.tgz' },
      { name: 'sdk-staging.tgz.sigstore.json', digest: 'sha256:' + sha(proof), browser_download_url: prefix + 'sdk-staging.tgz.sigstore.json' }] };
    const fetchImpl = async url => url.includes('api.github.com') ? Response.json(githubRelease) : new Response(url.endsWith('.json') ? proof : staging);
    const calls = [];
    await stagingArchive(pin, { token: '', fetchImpl, run: (command, args) => { calls.push(args); } });
    const args = calls[0];
    assert.equal(args[args.indexOf('--signer-workflow') + 1], `${repository}/.github/workflows/${unifiedSigner}`);
    assert.equal(args[args.indexOf('--source-ref') + 1], tag);
    assert.equal(args[args.indexOf('--source-digest') + 1], commit);
    await assert.rejects(stagingArchive(unifiedPin({ ref: 'refs/heads/main' }), { token: '', fetchImpl, run: () => assert.fail('must not verify') }),
      /production publication identity/);
  });
});

// A unified original derived from the committed legacy one: same trust,
// runtime and source, but the protocol comes from npm at the SDK's version.
async function unifiedFixture() {
  const root = await mkdtemp(join(tmpdir(), 'writer-unified-')), app = join(root, 'apps/writer');
  await mkdir(join(root, 'vendor'), { recursive: true });
  await cp(join(repoRoot, 'config'), join(root, 'config'), { recursive: true });
  const legacy = await productionPin(repoRoot);
  const v = legacy.pin.version, source = legacy.pin.sourceCommit;
  const unpack = join(root, 'unpack');
  await mkdir(unpack);
  execFileSync('tar', ['-xzf', '-', '-C', unpack], { input: legacy.bytes, maxBuffer: 64 * 1024 * 1024 });
  const manifestPath = join(unpack, 'package/package.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.dependencies['@mdbase-dev/connect-protocol'] = v;
  delete manifest.bundleDependencies;
  manifest.mdbaseRelease = { commit: source, candidate: `${v}-rc.1` };
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  await rm(join(unpack, 'package/vendor'), { recursive: true, force: true });
  const bytes = execFileSync('tar', ['-czf', '-', '-C', unpack, 'package'], { maxBuffer: 64 * 1024 * 1024 });
  const pin = { ...legacy.pin, bytes: bytes.length, sha256: sha(bytes), sri: sri(bytes), bundledDependencies: [],
    publication: { ...legacy.pin.publication, workflow: `.github/workflows/${unifiedSigner}`, ref: `refs/tags/v${v}`, integrity: sri(bytes) } };
  await writeFile(join(root, 'vendor', pin.artifact), bytes);
  await writeFile(join(root, 'vendor', `sdk-production-${v}.json`), JSON.stringify(pin, null, 2));
  // npm members at the SDK's version.
  const pack = async (name, files) => {
    const directory = join(root, 'pack', name, 'package');
    await mkdir(directory, { recursive: true });
    for (const [path, value] of Object.entries({ 'package.json': JSON.stringify({ name, version: v }), ...files })) await writeFile(join(directory, path), value);
    return execFileSync('tar', ['-czf', '-', '-C', join(directory, '..'), 'package']);
  };
  const archives = { '@mdbase-dev/sdk': bytes, '@mdbase-dev/connect-protocol': await pack('@mdbase-dev/connect-protocol', { 'index.js': 'export const protocol=1;' }),
    '@mdbase-dev/ui': await pack('@mdbase-dev/ui', { 'index.js': 'export const ui=1;' }), '@mdbase-dev/i18n': await pack('@mdbase-dev/i18n', { 'index.js': 'export const i18n=1;' }) };
  const pkg = JSON.parse(await readFile(join(repoRoot, 'apps/writer/package.json'), 'utf8'));
  for (const name of Object.keys(archives)) pkg.dependencies[name] = v;
  await mkdir(app, { recursive: true });
  await writeFile(join(app, 'package.json'), JSON.stringify(pkg, null, 2));
  const importer = Object.keys(archives).sort().map(name => `      '${name}':\n        specifier: ${v}\n        version: ${v}${name === '@mdbase-dev/ui' ? `(@mdbase-dev/sdk@${v})` : ''}\n`).join('');
  const lock = `lockfileVersion: '9.0'\n\nimporters:\n\n  apps/writer:\n    dependencies:\n${importer}\npackages:\n\n` +
    Object.entries(archives).map(([name, archive]) => `  '${name}@${v}':\n    resolution: {integrity: ${sri(archive)}}\n`).join('\n');
  await writeFile(join(root, 'pnpm-lock.yaml'), lock);
  for (const [name, archive] of Object.entries(archives)) {
    const installed = join(app, 'node_modules', name);
    await mkdir(installed, { recursive: true });
    execFileSync('tar', ['-xzf', '-', '--strip-components=1', '-C', installed], { input: archive, maxBuffer: 64 * 1024 * 1024 });
  }
  const fetchImpl = async url => {
    const name = Object.keys(archives).find(name => url === `https://registry.npmjs.org/${name}/-/${name.split('/')[1]}-${v}.tgz`);
    assert.ok(name, `unexpected read ${url}`);
    return new Response(archives[name]);
  };
  const authenticated = [];
  const member = async (name, memberPin, integrity) => {
    assert.equal(memberPin.publication.workflow, `.github/workflows/${unifiedSigner}`);
    if (integrity !== sri(archives[name])) throw Error(`SDK authentication refusal: ${name} npm version/integrity mismatch`);
    authenticated.push(name);
    return { kind: 'test-double', name, version: memberPin.version, source: memberPin.sourceCommit, integrity };
  };
  const options = { target: 'production', repoRoot: root, hashes, fetchImpl, authenticateNpmMember: member, authenticate: async () => ({ kind: 'test-double', source }) };
  return { root, app, v, pin, archives, options, authenticated };
}

describe('unified originals', () => {
  it('binds the unified SDK and every member at one version, and compares every installed member', async () => {
    const f = await unifiedFixture();
    try {
      const plan = await loadOriginals({ ...f.options, installed: true });
      assert.deepEqual(f.authenticated, unifiedMembers);
      assert.deepEqual(plan.members.map(member => member.name), unifiedMembers);
      assert.equal(plan.archives.protocol.path, `https://registry.npmjs.org/@mdbase-dev/connect-protocol/-/connect-protocol-${f.v}.tgz`);
      assert.equal(plan.archives.protocol.sri, sri(f.archives['@mdbase-dev/connect-protocol']));
      const intake = await sdkIntake(f.root);
      assert.equal(intake.signer, unifiedSigner);
      assert.deepEqual(Object.keys(intake.members), unifiedMembers);
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });

  it('refuses a member at another version, a moved lock integrity and a protocol that differs from its release', async () => {
    const f = await unifiedFixture();
    try {
      const manifestPath = join(f.app, 'package.json'), lockPath = join(f.root, 'pnpm-lock.yaml');
      const manifest = await readFile(manifestPath, 'utf8'), lock = await readFile(lockPath, 'utf8');
      for (const name of ['@mdbase-dev/i18n', '@mdbase-dev/ui', '@mdbase-dev/connect-protocol']) {
        const pkg = JSON.parse(manifest);
        pkg.dependencies[name] = '0.9.9';
        await writeFile(manifestPath, JSON.stringify(pkg));
        await assert.rejects(loadOriginals(f.options), new RegExp(`${name} must be pinned at the SDK release version`));
        await assert.rejects(sdkIntake(f.root), /must be pinned at the SDK release version/);
      }
      await writeFile(manifestPath, manifest);
      await writeFile(lockPath, lock.replace(sri(f.archives['@mdbase-dev/i18n']), 'sha512-moved'));
      await assert.rejects(loadOriginals(f.options), /integrity/);
      await writeFile(lockPath, lock);
      await assert.rejects(loadOriginals({ ...f.options, fetchImpl: async () => new Response('other protocol') }), /protocol registry archive integrity mismatch/);
      // A unified receipt over a legacy-shaped archive (bundled protocol, no release record) is refused.
      // Legacy-shaped, independent of whichever original Writer has committed.
      const protocol = '@mdbase-dev/connect-protocol';
      const legacyManifest = { dependencies: { [protocol]: 'file:vendor/mdbase-dev-connect-protocol-0.1.0-beta.152-9b36f55c7774.tgz' }, bundleDependencies: [protocol] };
      assert.throws(() => assertUnifiedSdk(legacyManifest, f.pin), /protocol at its own version/);
      assert.throws(() => assertUnifiedSdk({ dependencies: { [protocol]: f.v }, bundleDependencies: [protocol] }, f.pin), /bundle nothing/);
      assert.throws(() => assertUnifiedSdk({ dependencies: { [protocol]: f.v } }, { ...f.pin, bundledDependencies: [protocol] }), /bundle nothing/);
      assert.throws(() => assertUnifiedSdk({ dependencies: { '@mdbase-dev/connect-protocol': f.v } }, f.pin), /release record/);
      assert.throws(() => lockedNpm(lock, '@mdbase-dev/i18n', '0.9.9'), /frozen npm importer\/integrity mismatch/);
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });

  it('derives the staging install by changing only the SDK; the npm members stay at the release version', async () => {
    const f = await unifiedFixture();
    try {
      const plan = { target: 'staging', sdkTrust: await loadOriginals(f.options) };
      const before = await readFile(join(f.root, 'pnpm-lock.yaml'), 'utf8');
      const bytes = Buffer.from('authenticated unified staging archive');
      plan.sdkTrust.archives.sdk = { path: 'https://example.invalid/sdk-staging.tgz', sha256: sha(bytes), sri: 'sha512-staging' };
      await prepareInstall(plan, f.root, async () => new Response(bytes));
      const pkg = JSON.parse(await readFile(join(f.app, 'package.json'), 'utf8'));
      assert.equal(pkg.dependencies['@mdbase-dev/sdk'], 'file:../../vendor/sdk-staging.tgz');
      for (const name of unifiedMembers) assert.equal(pkg.dependencies[name], f.v);
      const after = await readFile(join(f.root, 'pnpm-lock.yaml'), 'utf8');
      assert.ok(after.includes(`resolution: {integrity: sha512-staging, tarball: file:vendor/sdk-staging.tgz}\n    name: '@mdbase-dev/sdk-staging'`));
      for (const name of unifiedMembers) {
        assert.ok(after.includes(`  '${name}@${f.v}':\n    resolution: {integrity: ${sri(f.archives[name])}}`), name);
        assert.ok(before.includes(`  '${name}@${f.v}':\n    resolution: {integrity: ${sri(f.archives[name])}}`), name);
      }
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });

  it('refuses a unified receipt from main, an RC tag or another workflow', async () => {
    const f = await unifiedFixture();
    try {
      const path = join(f.root, 'vendor', `sdk-production-${f.v}.json`);
      for (const publication of [{ ref: 'refs/heads/main' }, { ref: `refs/tags/v${f.v}-rc.1` }, { ref: `refs/tags/sdk-v${f.v}` }, { workflow: '.github/workflows/release.yml' }]) {
        await writeFile(path, JSON.stringify({ ...f.pin, publication: { ...f.pin.publication, ...publication } }));
        await assert.rejects(productionPin(f.root), /production publication identity/, JSON.stringify(publication));
      }
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });
});

it('the committed production pin passes the offline intake with the members its signer requires', async () => {
  const { pin } = await productionPin(repoRoot);
  const intake = await sdkIntake(repoRoot);
  assert.equal(intake.signer, pinSigner(pin));
  assert.deepEqual(Object.keys(intake.members), intake.signer === unifiedSigner ? unifiedMembers : []);
});
