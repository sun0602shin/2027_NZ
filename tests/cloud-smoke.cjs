const vm=require('vm'), fs=require('fs'),assert=require('assert');
const path=require('path');process.chdir(path.join(__dirname,'..'));
const html=fs.readFileSync('index.html','utf8');
function getInline(s){return [...s.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map(m=>m[1]).filter(t=>t.trim()).join('\n')}
function extractSeed(s){return s.match(/const seed=(\[.*?\]);const defaultCats=/s)?.[1]}
const seed=JSON.parse(extractSeed(html));assert.equal(seed.length,132);console.log('Seed records',seed.length);
const storage=new Map();const localStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,String(v)),removeItem:k=>storage.delete(k)};
const elements=new Map();
const element=()=>({textContent:'',innerHTML:'',value:'',style:{},classList:{add(){},remove(){},toggle(){},contains:()=>false},addEventListener(){},querySelector(){return element()},querySelectorAll(){return []},closest(){return null},setAttribute(){},scrollIntoView(){},appendChild(){},remove(){},getBoundingClientRect(){return {top:0,bottom:0}}});
const document={getElementById:k=>{if(!elements.has(k))elements.set(k,element());return elements.get(k)},querySelectorAll:()=>[],querySelector:()=>element(),createElement:element,addEventListener(){},body:element(),head:element(),activeElement:null};
const ctx={console,document,localStorage,location:{href:'https://example.com/2027_NZ/',origin:'https://example.com',pathname:'/2027_NZ/',protocol:'https:'},navigator:{onLine:false},setTimeout:()=>0,clearTimeout(){},URL,Blob,TextEncoder,crypto:require('crypto').webcrypto,alert(){},confirm:()=>true,addEventListener(){},IntersectionObserver:function(){this.observe=()=>{}},window:null};ctx.window=ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync('cloud-bridge.js','utf8'),ctx);
vm.runInContext(getInline(html),ctx);
const data=vm.runInContext('LRBridge.capture()',ctx);
assert(data.activities.length>100);const original=JSON.stringify(data);
const source=fs.readFileSync('cloud.js','utf8').replace('window.LRCloud={changed,canMutate};','window.LRCloud={changed,canMutate,encode,decode};');
vm.runInContext(source,ctx);
const roundtrip=vm.runInContext('JSON.stringify(LRCloud.decode(LRCloud.encode(LRBridge.capture())))',ctx);
assert.equal(roundtrip,original);
vm.runInContext("window.testLocal=LRBridge.capture();const testShared=LRBridge.capture();testShared.activities[0].name='cloud-test';LRBridge.apply(testShared,true)",ctx);
assert.equal(vm.runInContext('LRBridge.capture().activities[0].name',ctx),'cloud-test');
assert.notEqual(vm.runInContext('LRBridge.localData().activities[0].name',ctx),'cloud-test');
vm.runInContext('LRBridge.apply(testLocal,false)',ctx);
assert.equal(vm.runInContext('JSON.stringify(LRBridge.capture())',ctx),original);
console.log('PASS: seed and snapshot exact round-trip, isolation, local restore, '+ data.activities.length+' activities, '+ data.bookings.length+' bookings, '+ data.activities.filter(a=>a.type==='travel').length+' travel cards');
