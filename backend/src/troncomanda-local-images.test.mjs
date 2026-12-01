import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source = fs.readFileSync(new URL('./server.mjs', import.meta.url), 'utf8');
function harness(cached=true) {
  const calls=[];
  const context=vm.createContext({
    troncomandaBranch:()=> 'main',dockerEnv:()=>({}),troncomandaImageTagEnv:branch=>({API_IMAGE_TAG:':'+branch}),troncomandaComposeBaseArgs:()=>['compose','-p','troncomanda'],
    run:async(command,args,options)=>{calls.push({command,args,env:options.env});if(args.includes('config'))return {stdout:'nginx:test\nghcr.io/test/api:main\n'};if(!cached)throw Error('missing image');return {stdout:'sha256:test\n'};},
    readInstallerRegistryCredentials:async()=>{calls.push('credentials');return {registry:'ghcr.io'};},dockerRegistryLoginWithCredentials:async()=>calls.push('login'),appendActionLog:()=>{}
  });
  const begin=source.indexOf('async function haveAllTroncomandaImages('),end=source.indexOf('\nfunction publicActionJob(',begin);
  vm.runInContext(source.slice(begin,end),context);return {context,calls};
}
test('install from a complete cache does not read credentials or log into the registry',async()=>{
  const h=harness();assert.equal((await h.context.ensureTroncomandaRegistryLogin(undefined,{allowLocalImages:true,branch:'main'})).localImages,true);
  assert.ok(!h.calls.includes('credentials'));assert.ok(!h.calls.includes('login'));assert.ok(h.calls[0].args.includes('*'));
});
test('explicit update authenticates even when images are cached',async()=>{
  const h=harness();await h.context.ensureTroncomandaRegistryLogin(undefined,{allowLocalImages:false});assert.deepEqual(h.calls,['credentials','login']);
});
test('missing images keep the authenticated online installation path',async()=>{
  const h=harness(false);await h.context.ensureTroncomandaRegistryLogin(undefined,{allowLocalImages:true,branch:'qa'});assert.ok(h.calls.includes('login'));assert.equal(h.calls[0].env.API_IMAGE_TAG,':qa');
});
test('local install command forbids implicit pulls while leaving explicit update unchanged',()=>{
  assert.match(source,/allowLocalImages: action === 'up', branch/);assert.match(source,/step\.args\.push\('--pull', 'never'\)/);
});
