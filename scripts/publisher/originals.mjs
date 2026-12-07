// Authenticated SDK and frozen original members; no application imports.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, realpath, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { authenticateMember, authenticateProduction, stagingArchive, publicBytes, archiveBytes } from './authentication.mjs';
import { pinSigner, unifiedMembers, unifiedRelease, unifiedSigner } from './sdk-signer.mjs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
const hash = (bytes, algorithm = 'sha256') => createHash(algorithm).update(bytes).digest(algorithm === 'sha512' ? 'base64' : 'hex');
const requireValue = (ok, reason) => { if (!ok) throw Error(`Refusing native originals: ${reason}`); };
const equal = (a, b, reason) => requireValue(isDeepStrictEqual(a, b), reason);
const json = async (path) => JSON.parse(await readFile(path, 'utf8'));
const packages = { sdk: '@mdbase-dev/sdk', ui: '@mdbase-dev/ui', protocol: '@mdbase-dev/connect-protocol', i18n: '@mdbase-dev/i18n' };
const registryTarball = (name, version) => `https://registry.npmjs.org/${name}/-/${name.split('/')[1]}-${version}.tgz`;
export const digestNames = ['WRITER_TRUST_ASSET_SHA256'];
export function protectedHashes(env = process.env) {
  const hashes = Object.fromEntries(digestNames.map(name => [name, env[name]]));
  requireValue(Object.values(hashes).every(value => /^[a-f0-9]{64}$/.test(value ?? '')), 'protected WRITER_TRUST_ASSET_SHA256 required');
  return hashes;
}
async function regular(root, name) {
  requireValue(typeof name === 'string' && name.split('/').every(p => /^[\w.@~-]+$/.test(p) && p !== '.' && p !== '..'), 'unsafe input path');
  const path = join(root, name);
  requireValue((await lstat(path)).isFile() && await realpath(path) === path, 'input symlink/nonregular file');
  return readFile(path);
}
export function originalMembers(bytes) {
  if (typeof bytes === 'string') bytes = readFileSync(bytes);
  return JSON.parse(execFileSync('python3', ['-B', fileURLToPath(new URL('./archive-members.py', import.meta.url))], { input: bytes, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
}
function memberBytes(archive, members, path) {
  requireValue(members.some(m => m.path === path), `missing original ${path}`);
  return execFileSync('tar', ['-xOzf', '-', `package/${path}`], { input: archive, maxBuffer: 128 * 1024 * 1024 });
}
export async function installedMembers(root, ignoredPaths = new Set()) {
  const out = [];
  async function walk(directory, prefix = '') {
    for (const name of await readdir(directory)) {
      const path = join(directory, name), rel = prefix + name, stat = await lstat(path);
      // Installer dependency/CLI namespaces are not original package source.
      // Never follow, execute, classify or delete excluded entries. Callers may
      // exclude a namespace ONLY when the archive has no originals beneath it.
      if (ignoredPaths.has(rel)) continue;
      requireValue(!stat.isSymbolicLink(), `installed member symlink ${rel}`);
      if (stat.isDirectory()) await walk(path, rel + '/');
      else {
        requireValue(stat.isFile(), `nonregular installed member ${rel}`);
        const bytes = await readFile(path);
        out.push({ path: rel, bytes: bytes.length, sha256: hash(bytes) });
      }
    }
  }
  await walk(root);
  return out.sort((a,b) => a.path < b.path ? -1 : 1);
}

export async function productionPin(repoRoot) {
  const app=join(repoRoot,'apps/writer'),pkg=await json(join(app,'package.json'));
  const spec=pkg.dependencies['@mdbase-dev/sdk'];
  requireValue(/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(spec??''),'SDK must be an exact npm version');
  const candidates=[];
  for(const name of await readdir(join(repoRoot,'vendor'))) {
    if(!/^sdk-production-[\w.-]+\.json$/.test(name))continue;
    const value=await json(join(repoRoot,'vendor',name));
    if(value.version===spec)candidates.push(value);
  }
  requireValue(candidates.length===1,'one production pin must describe the dependency');
  const pin=candidates[0],bytes=await regular(repoRoot,'vendor/'+pin.artifact);
  requireValue(pin.schema==='tnapp/production-sdk-original/1' && pin.environment==='production' &&
    /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(pin.version) && /^[a-f0-9]{40}$/.test(pin.sourceCommit),'production pin identity');
  requireValue(pin.sha256===hash(bytes) && pin.bytes===bytes.length && pin.sri==='sha512-'+hash(bytes,'sha512'),'committed SDK archive mismatch');
  // The receipt names its signer: legacy originals or the unified publisher's exact version tag.
  const signer=pinSigner(pin);
  requireValue(signer,'production publication identity');
  requireValue(pin.publication.npm==='@mdbase-dev/sdk@'+pin.version && pin.publication.integrity===pin.sri &&
    pin.publication.tarball===`https://registry.npmjs.org/@mdbase-dev/sdk/-/sdk-${pin.version}.tgz` &&
    pin.publication.attestations===`https://registry.npmjs.org/-/npm/v1/attestations/@mdbase-dev%2fsdk@${pin.version}`,'committed npm publication mismatch');
  return {pin,bytes,spec,signer};
}

// The lock's importer and package entry for an exact npm pin of apps/writer.
export function lockedNpm(lock,name,version) {
  const importer=lock.split('\n  apps/writer:\n')[1]?.split(/\n  [^ ]/)[0];
  const frozen=importer?.split(`'${name}':\n        specifier: ${version}\n        version: `)[1]?.split('\n')[0]?.split('(')[0];
  const entry=lock.split(`\n  '${name}@${version}':\n`)[1]?.split(/\n  [^ ]/)[0];
  const integrity=/resolution: \{integrity: (sha512-[A-Za-z0-9+/]+={0,2})\}/.exec(entry??'')?.[1];
  requireValue(frozen===version && integrity,`${name} frozen npm importer/integrity mismatch`);
  return integrity;
}

// A unified SDK takes its protocol from npm at its own version and bundles
// none; it carries the release record of the candidate it was promoted from.
export function assertUnifiedSdk(manifest,pin) {
  requireValue(manifest.dependencies?.[packages.protocol]===pin.version,'unified SDK must depend on the protocol at its own version');
  requireValue(!manifest.bundleDependencies?.length && !manifest.bundledDependencies?.length && !pin.bundledDependencies?.length,'unified SDK must bundle nothing');
  requireValue(unifiedRelease(manifest,pin.version,pin.sourceCommit),'unified SDK release record mismatch');
}

/**
 * Offline SDK intake: the committed receipt and original, the frozen lock and
 * the installed SDK's name, version, environment and trust. For a unified
 * release, every consumed member (protocol, UI, i18n) is pinned and locked at
 * the SDK's version.
 */
export async function sdkIntake(repoRoot) {
  const {pin,bytes,spec,signer}=await productionPin(repoRoot);
  const pkg=await json(join(repoRoot,'apps/writer/package.json'));
  const lock=(await regular(repoRoot,'pnpm-lock.yaml')).toString();
  requireValue(lockedNpm(lock,packages.sdk,spec)===pin.sri,'SDK frozen npm integrity mismatch');
  const archiveManifest=JSON.parse(memberBytes(bytes,originalMembers(bytes),'package.json'));
  requireValue(archiveManifest.name===packages.sdk && archiveManifest.version===pin.version,'SDK archive package identity');
  const installed=await realpath(join(repoRoot,'apps/writer/node_modules',packages.sdk));
  const installedManifest=await json(join(installed,'package.json'));
  requireValue(installedManifest.name===packages.sdk && installedManifest.version===pin.version,'installed SDK name/version');
  const module=memberBytes(bytes,originalMembers(bytes),'dist/application/packaged-trust.js');
  requireValue(hash(module)===pin.packagedTrustModuleSha256 && module.equals(await readFile(join(installed,'dist/application/packaged-trust.js'))),'installed SDK packaged trust differs from the original');
  const release=JSON.parse(/^const metadata = (\{.*\});$/m.exec(module.toString())?.[1]??'null');
  requireValue(release?.environment==='production' && release.cpOrigin===pin.trust.cpOrigin && release.logOrigin===pin.trust.logOrigin && release.assetSha256===pin.trust.sha256,'installed SDK environment/trust');
  const members={};
  if(signer===unifiedSigner) {
    assertUnifiedSdk(archiveManifest,pin);
    for(const name of unifiedMembers) {
      requireValue(pkg.dependencies[name]===pin.version,`${name} must be pinned at the SDK release version`);
      members[name]=lockedNpm(lock,name,pin.version);
    }
  }
  return {pin,signer,members};
}
export async function compareInstalled(repoRoot,archives,{fetchImpl=fetch}={}) {
  for(const [key,archive] of Object.entries(archives)) {
    const bytes=archive.path.startsWith('https:')?await archiveBytes(archive.path,fetchImpl):await regular(repoRoot,archive.path);
    requireValue(hash(bytes)===archive.sha256,'installed comparison archive mismatch');
    let members=originalMembers(bytes);
    const name=packages[key];
    if (archive.patch) {
      requireValue(key==='ui','only UI may have a reviewed patch');
      const patch=await regular(repoRoot,archive.patch.path);
      requireValue(hash(patch)===archive.patch.sha256,'UI patch changed');
      const directory=await mkdtemp(join(tmpdir(),'writer-ui-patch-'));
      try {
        execFileSync('tar',['-xzf','-','--strip-components=1','-C',directory],{input:bytes,stdio:['pipe','pipe','pipe']});
        execFileSync('git',['apply','--whitespace=nowarn','--unidiff-zero','-'],{cwd:directory,input:patch,stdio:['pipe','pipe','pipe']});
        members=await installedMembers(directory);
      } finally {await rm(directory,{recursive:true,force:true});}
    }
    const installedRoot=await realpath(join(repoRoot,'apps/writer/node_modules',name));
    requireValue(!relative(repoRoot,installedRoot).startsWith('..'),'installed package outside checkout');
    const owns=path=>members.some(m=>m.path===path || m.path.startsWith(path+'/'));
    const ignored=!owns('node_modules')?new Set(['node_modules']):!owns('node_modules/.bin')?new Set(['node_modules/.bin']):new Set();
    equal(await installedMembers(installedRoot,ignored),members,name+' ALL installed original members differ');
  }
}
export function assertProtocolArchive(pin, sdkBytes, protocolBytes) {
  const entries=pin.bundledDependencies?.filter(d=>d.name===packages.protocol)??[];
  requireValue(entries.length===1,'one SDK bundled protocol required');
  const dependency=entries[0];
  requireValue(/^package\/vendor\/[\w.-]+\.tgz$/.test(dependency.member),'bundled protocol path');
  const bundled=memberBytes(sdkBytes,originalMembers(sdkBytes),dependency.member.slice(8));
  requireValue(bundled.length===dependency.bytes && hash(bundled)===dependency.sha256,'SDK bundled protocol metadata mismatch');
  requireValue(protocolBytes.equals(bundled),'direct protocol must be byte-identical to authenticated SDK bundled protocol');
}
export async function loadOriginals({target,repoRoot,hashes,installed=false,fetchImpl=fetch,authenticate=authenticateProduction,stage=stagingArchive,authenticateNpmMember=authenticateMember}) {
  requireValue(['staging','production'].includes(target),'unknown target');
  protectedHashes(hashes??{});
  repoRoot=await realpath(repoRoot);
  const {pin,bytes:productionBytes,spec,signer}=await productionPin(repoRoot);
  const unified=signer===unifiedSigner;
  const app=join(repoRoot,'apps/writer'),pkg=await json(join(app,'package.json'));
  const lockBytes=await regular(repoRoot,'pnpm-lock.yaml'),lock=lockBytes.toString();
  const importer=lock.split('\n  apps/writer:\n')[1]?.split(/\n  [^ ]/)[0];
  const archives={},originals={};
  const frozenFile=(name,pin,bytes)=>{
    const path=relative(repoRoot,resolve(app,pin.slice(5)));
    requireValue(importer?.includes(`'${name}':\n        specifier: ${pin}\n`),name+' frozen importer mismatch');
    const entry=lock.split(`\n  '${name}@file:${path}':\n`)[1]?.split(/\n  [^ ]/)[0];
    requireValue(entry?.includes(`    resolution: {integrity: sha512-${hash(bytes,'sha512')}, tarball: file:${path}}\n`),name+' frozen archive integrity mismatch');
    return path;
  };
  requireValue(importer?.includes(`'${packages.sdk}':\n        specifier: ${spec}\n        version: ${spec}\n`),'SDK frozen npm importer mismatch');
  const sdkEntry=lock.split(`\n  '${packages.sdk}@${spec}':\n`)[1]?.split(/\n  [^ ]/)[0];
  requireValue(sdkEntry?.includes(`    resolution: {integrity: ${pin.sri}}\n`),'SDK frozen npm integrity mismatch');
  // A unified release's members come from npm at the SDK's version, signed by the same tag run and source.
  const members={};
  if(unified) {
    assertUnifiedSdk(JSON.parse(memberBytes(productionBytes,originalMembers(productionBytes),'package.json')),pin);
    for(const name of unifiedMembers) {
      requireValue(pkg.dependencies[name]===pin.version,`${name} must be pinned at the SDK release version`);
      members[name]=await authenticateNpmMember(name,pin,lockedNpm(lock,name,pin.version),{fetchImpl});
    }
  }
  const productionPath='vendor/'+pin.artifact;
  const auth=await authenticate(pin,productionBytes,{fetchImpl});
  let sdkBytes=productionBytes,sdkPath=productionPath,authentication=auth;
  if(target==='staging') {
    const result=await stage(pin,{fetchImpl});
    sdkBytes=result.bytes;sdkPath=result.path;authentication=result.authentication;
  }
  const protocolSpec=pkg.dependencies[packages.protocol];
  let protocolPath,protocolBytes;
  if(unified) {
    // The registry bytes the lock and provenance already bound.
    protocolPath=registryTarball(packages.protocol,pin.version);
    protocolBytes=await archiveBytes(protocolPath,fetchImpl);
    equal('sha512-'+hash(protocolBytes,'sha512'),members[packages.protocol].integrity,'protocol registry archive integrity mismatch');
  } else {
    requireValue(/^file:vendor\/[\w.-]+\.tgz$/.test(protocolSpec??''),'protocol must be a committed file pin');
    protocolPath=relative(repoRoot,resolve(app,protocolSpec.slice(5)));
    protocolBytes=await regular(repoRoot,protocolPath);
    assertProtocolArchive(pin,productionBytes,protocolBytes);
    if(target==='staging')assertProtocolArchive(pin,sdkBytes,protocolBytes);
    frozenFile(packages.protocol,protocolSpec,protocolBytes);
  }
  const version=pkg.dependencies[packages.ui];
  requireValue(/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version??''),'UI must be an exact npm version');
  const entry=lock.split(`\n  '${packages.ui}@${version}':\n`)[1]?.split(/\n  [^ ]/)[0];
  const integrity=/resolution: \{integrity: (sha512-[A-Za-z0-9+/]+={0,2})\}/.exec(entry??'')?.[1];
  const frozenUi=importer?.split(`'${packages.ui}':\n        specifier: ${version}\n        version: `)[1]?.split('\n')[0]?.split('(')[0];
  requireValue(integrity && frozenUi===version,'UI frozen version/integrity missing');
  if(unified)requireValue(integrity===members[packages.ui].integrity,'UI frozen integrity differs from its authenticated release');
  const uiPath=`https://registry.npmjs.org/@mdbase-dev/ui/-/ui-${version}.tgz`;
  const response=await fetchImpl(uiPath,{redirect:'error',signal:AbortSignal.timeout(30000)});
  requireValue(response.ok,'UI registry archive unavailable');
  const uiBytes=Buffer.from(await response.arrayBuffer());
  equal('sha512-'+hash(uiBytes,'sha512'),integrity,'UI registry archive integrity mismatch');
  for(const [key,path,bytes] of [['sdk',sdkPath,sdkBytes],['protocol',protocolPath,protocolBytes],['ui',uiPath,uiBytes]]) {
    originals[key]=originalMembers(bytes);
    archives[key]={path,bytes:bytes.length,sha256:hash(bytes),sri:'sha512-'+hash(bytes,'sha512'),members:originals[key].length};
  }
  const patchHash=/^  '@mdbase-dev\/ui@[^']+': ([a-f0-9]{64})$/m.exec(lock.split('\nimporters:')[0])?.[1];
  if(patchHash) {
    const path=`patches/@mdbase-dev__ui@${version}.patch`;
    requireValue(hash(await regular(repoRoot,path))===patchHash && importer.includes(`patch_hash=${patchHash}`),'UI frozen patch mismatch');
    archives.ui.patch={path,sha256:patchHash};
  }
  const member=path=>memberBytes(sdkBytes,originals.sdk,path);
  const manifest=JSON.parse(member('package.json'));
  const publication=(await json(join(repoRoot,'config/sdk-publication.json'))).sdkPublication;
  const trust=publication.environments[target];
  requireValue(manifest.name===trust.package && manifest.version===pin.version,'SDK package/version/target mismatch');
  // Legacy staging originals are private; every unified environment is a public npm package.
  const publicPackage=manifest.private!==true && manifest.publishConfig?.registry==='https://registry.npmjs.org/';
  requireValue(target==='production' || unified ? publicPackage : manifest.private===true && manifest.publishConfig===undefined,'SDK distribution policy mismatch');
  if(unified)requireValue(manifest.dependencies?.[packages.protocol]===pin.version && !manifest.bundleDependencies?.length,'unified SDK target must take the protocol release from npm');
  const ui=JSON.parse(memberBytes(uiBytes,originals.ui,'package.json'));
  requireValue(ui.name===packages.ui && ui.version===version,'UI package identity mismatch');
  const provenance=JSON.parse(member('dist/native/provenance.json'));
  equal(provenance.trust,trust,'SDK provenance trust differs from release components');
  requireValue(provenance.schema==='mdbase-sdk/npm-publication/1' && provenance.environment===target && provenance.commit===pin.sourceCommit,'SDK provenance identity mismatch');
  const module=member('dist/application/packaged-trust.js');
  const literal=/^const metadata = (\{.*\});$/m.exec(module.toString());
  requireValue(literal,'unknown packaged trust literal');
  const release=JSON.parse(literal[1]);
  requireValue(release.schema==='mdbn-app-trust/release/1' && release.environment===target && release.cpOrigin===trust.cpOrigin && release.logOrigin===trust.logOrigin,'packaged SDK target mismatch');
  equal([release.assetSha256,provenance.trust.sha256,hash(await regular(repoRoot,`config/next-trust/${target}.json`))],
    Array(3).fill(hashes.WRITER_TRUST_ASSET_SHA256),'packaged trust hash differs from protected trust hash');
  equal(release.source,{repository:'mdbase-dev/mdbase-connect',commit:trust.sourceCommit,version:trust.sourceVersion},'packaged trust source mismatch');
  if(target==='production') {
    equal(pin.trust,trust,'committed pin trust mismatch');
    equal(pin.packagedTrustModuleSha256,hash(module),'committed packaged trust module mismatch');
    equal(pin.runtime,provenance.runtime,'committed runtime mismatch');
    for(const dependency of pin.bundledDependencies) {
      requireValue(dependency.member.startsWith('package/vendor/'),'bundled dependency path mismatch');
      const bytes=member(dependency.member.slice('package/'.length));
      requireValue(bytes.length===dependency.bytes && hash(bytes)===dependency.sha256,'committed bundled archive mismatch');
    }
  }
  const assetPins=JSON.parse(member('dist/application/asset-pins.json')),nativeAssets={};
  equal(assetPins.runtime,provenance.runtime,'runtime provenance mismatch');
  for(const [name,pin] of [['runtime.wasm',assetPins.runtime],['sqlite3.wasm',assetPins.sqlite],['sqlite3.js',assetPins.sqlite.initializer]]) {
    const bytes=member('dist/native/'+name);
    requireValue(pin.sha256===hash(bytes) && pin.bytes===bytes.length,'native asset integrity mismatch');
    nativeAssets[name]={sha256:hash(bytes),bytes:bytes.length};
  }
  if(installed)await compareInstalled(repoRoot,archives,{fetchImpl});
  return {environment:target,release,nativeAssets,archives,authentication,...(unified?{members:Object.values(members)}:{}),lockSha256:hash(lockBytes),protectedHashes:hashes,
    production:{path:productionPath,sri:pin.sri,version:spec},trustModuleSha256:hash(module),
    appOrigin:target==='staging'?'https://staging.mdbase-writer.pages.dev':'https://writer.mdbase.dev'};
}
