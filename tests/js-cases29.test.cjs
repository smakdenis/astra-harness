'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {checkCases}=require('../package/project/.opencode/plugins/astra-auto/js-cases.ts')
const one=(body,expected=0,args=[[3,1,2]])=>checkCases('function calc(a){'+body+'}','calc',['a'],[{args,expected}])

test('counting disjoint spans: grouping equal coordinates, typed arrays, negative and tied endpoints',()=>{
  const text='function delta(n, spans){'+
    'const events=[]; for(const [id,x,y] of spans){events.push([x,id,1], [y,id,-1]);}'+
    'events.sort((a,b)=>a[0]-b[0]); const use=new Int32Array(n); let max=0, total=0;'+
    'for(let i=0; i<events.length;){ const x=events[i][0]; do {'+
    'const [,id,d]=events[i++]; use[id]+=d; total+=d;'+
    '}while(i<events.length && events[i][0]===x);'+
    'if(total===0) continue; max=Math.max(max,total); } return max;}'
  const cases=[
    {args:[3,[]],expected:0},
    {args:[2,[[1,1,5],[0,-3,1]]],expected:1},
    {args:[2,[[1,3,7],[0,1,8],[0,-1,6]]],expected:3}]
  assert.equal(checkCases(text,'delta',['n','spans'],cases),true)
  assert.equal(checkCases(text.replace('total+=d','total-=d'),'delta',['n','spans'],cases),false)
  assert.equal(checkCases(text,'delta',['n','other'],cases),undefined)
  assert.equal(checkCases(text,'other',['n','spans'],cases),undefined)
  assert.equal(checkCases(text,'delta',['n','spans'],[]),undefined)
})

test('ordered numeric operations, bound references, comparisons, skip, break and return',()=>{
  assert.equal(one('let p=0; const b=new Array(a.length); while(p<a.length) b[p++]=a[p-1]*2; b.sort((x,y)=>x-y); return b;',[2,4,6]),true)
  assert.equal(one('const b=[]; for(const x of a) b.push(x); let i=0; b[i++] += ++i; return [i,b];',[2,[5,1,2]]),true)
  assert.equal(one('let sum=0; for(let i=0; i<a.length; ++i){if(a[i]<2) continue; if(i>1)break; sum+=a[i];}return sum;',3),true)
  assert.equal(one('let x=2; if(false && a[99])return 0;else return [4+3*x,1e2,1.5,!false,x>1?null:4];',[10,100,1.5,true,null]),true)
  assert.equal(one('const b=new Int32Array(2); b[1]=2147483648; return b[0]+b[1];',-2147483648),true)
  assert.equal(one('/* range */ let x=Infinity; for(const v of a)x=Math.min(x,v); return x; // end\n',1),true)
  assert.equal(one('return a.length;',13),false)
})

test('argument arrays including nested aliases are immutable and no examples leak between cases',()=>{
  const args=[[[7],[5],[2]]]
  for(const body of ['a[0]=[1];','a[0][0]++;','a.push([2]);','a.sort((x,y)=>x[0]-y[0]);','const b=a[0]; b.push(5);']){
    assert.equal(one(body+'return 0;',0,args),false,body)
    assert.deepEqual(args,[[[7],[5],[2]]])
  }
  assert.equal(checkCases('function f(x){const b=[]; b.push(x);return b;}','f',['x'],[
    {args:[1],expected:[1]},{args:[2],expected:[2]}]),true)
})

test('unknown grammar, external names and hidden operations all require independent review',()=>{
  for(const unsupported of [
    'let i=0; true || 1<!--i; return 0;\na[0]=1;return 0;',
    'return a.constructor;','return a["length"];','return a.__proto__;','return a[-1];',
    'return process.pid;','return Math.random();','if(false)unknown();return 0;',
    'return {x:1};','function nested(){} return 0;','return new Date();','return new Map();',
    'const b=[]; b.sort((x,y)=>x*y); return 0;','return a.map(x=>x);',
    'return\n0;','return/*\n*/0;','return a[999];','return a[0.5];','let a=1;return 0;',
    'const b=1;b++;return 0;','let v=1;return v()} function extra(){return 0;'
  ])assert.equal(one(unsupported),undefined,unsupported)
})

test('execution, source, recursion and allocation budgets bound work even on hostile data',()=>{
  for(const body of [
    'while(true){}return 0;','for(;;)continue;','const b=[]; while(true)b.push(1);return 0;',
    'const x=new Array(1e9);return 0;','const b=[];b[1000000]=1;return 0;',
    'return '+'('.repeat(80)+'0'+')'.repeat(80)+';',
    '{'.repeat(80)+'return 0;'+'}'.repeat(80),' '.repeat(10001)+'return 0;'
  ])assert.equal(one(body),undefined)
  assert.equal(one('return 0;',0,[Array(3000).fill(1)]),undefined)
  assert.equal(one('return 0;',0,[{a:42}]),undefined)
  const cycle=[];cycle.push(cycle)
  assert.equal(one('return 0;',0,[cycle]),undefined)
})

test('numeric copies and fills are bounded and lexical bindings cannot see stale slots',()=>{
  assert.equal(one('const b=new Array(a.length).fill(0);b[0]+=a[0];return b;',[3,0,0]),true)
  assert.equal(one('const b=Int32Array.from(a,x=>-x);return b[2];',-2),true)
  assert.equal(one('return Array.from(a);',[3,1,2]),true)
  assert.equal(one('const b=Array.from(a,x=>x*x);return 0;'),undefined)
  assert.equal(one('a.fill(0);return 0;'),false)
  assert.equal(one('for(let i=0;i<2;++i){const b=i?b:0;}return 0;'),undefined)
})
