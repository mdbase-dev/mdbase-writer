import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { productionPin, sdkIntake } from '../scripts/publisher/originals.mjs';

const root=resolve('.');
const read=path=>readFile(resolve(root,path));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const metadata=bytes=>JSON.parse(/^const metadata = (\{.*\});$/m.exec(bytes.toString())[1]);
const member=(archive,path)=>execFileSync('tar',['-xOf',resolve(root,'vendor',archive),`package/dist/${path}`],{maxBuffer:8_000_000});

test('the installed SDK has the receipt\'s name, environment, trust and locked integrity, and every unified member its version',async()=>{
 // Either signer, chosen by the committed receipt; a unified release also pins
 // its protocol, UI and i18n at the SDK version in the manifest and lock.
 const {pin,signer,members}=await sdkIntake(root);
 assert.ok(['publish-sdk-npm.yml','publish-npm.yml'].includes(signer));
 assert.deepEqual(Object.keys(members),signer==='publish-npm.yml'?['@mdbase-dev/connect-protocol','@mdbase-dev/ui','@mdbase-dev/i18n']:[]);
 assert.equal(JSON.parse(await read('apps/writer/node_modules/@mdbase-dev/sdk/package.json')).version,pin.version);
});

test('production npm archive and installed SDK match the authenticated release',async()=>{
 const {pin}=await productionPin(root);
 const provenance=JSON.parse(member(pin.artifact,'native/provenance.json'));
 assert.equal(pin.sourceCommit,provenance.commit);
 assert.equal(hash(await read(`vendor/${pin.artifact}`)),pin.sha256);
 const pkg=JSON.parse(await read('apps/writer/package.json'));
 const target=process.env.VITE_MDBASE_ENV==='staging'?'staging':'production';
 const archive=pin.artifact;
 assert.equal(pkg.dependencies['@mdbase-dev/sdk'],pin.version);
 const original=member(pin.artifact,'application/packaged-trust.js');
 assert.equal(hash(original),pin.packagedTrustModuleSha256);
 assert.deepEqual(await read('apps/writer/node_modules/@mdbase-dev/sdk/dist/application/packaged-trust.js'),member(archive,'application/packaged-trust.js'));
 const release=metadata(original);
 assert.equal(release.environment,'production');
 assert.equal(release.cpOrigin,'https://connect.mdbase.dev');
 assert.equal(release.logOrigin,'https://log.mdbase.dev');
 assert.equal(release.assetSha256,pin.trust.sha256);
 const sdk=path=>'apps/writer/node_modules/@mdbase-dev/sdk/dist/'+path;
 const {appReleaseTrust}=await import(pathToFileURL(resolve(root,sdk('application/packaged-trust.js'))));
 const {selectAppEnvironment}=await import(pathToFileURL(resolve(root,sdk('app-host/app-environment.js'))));
 const selectedRelease=appReleaseTrust();
 const input={environment:target,appOrigin:target==='staging'?'https://staging.mdbase-writer.pages.dev':'https://writer.mdbase.dev',release:selectedRelease};
 assert.equal(selectAppEnvironment(input).cpOrigin,selectedRelease.cpOrigin);
 assert.throws(()=>selectAppEnvironment({...input,environment:target==='staging'?'production':'staging'}));
});
