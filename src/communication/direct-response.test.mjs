import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { decodeFlashRead } from './direct-response.ts';

test('bootloader read response strips CRC and ACK and rejects corrupt/truncated replies', () => {
 // CRC16/ARC reference vector 123456789 => BB3D, initial value zero.
 const frame=new Uint8Array([...new TextEncoder().encode('123456789'),0x3D,0xBB,0x30]);
 assert.equal(new TextDecoder().decode(decodeFlashRead(frame,9)),'123456789');
 const badCRC=frame.slice();badCRC[0]^=1;
 assert.throws(()=>decodeFlashRead(badCRC,9),/CRC mismatch/);
 const badACK=frame.slice();badACK[11]=0xC1;
 assert.throws(()=>decodeFlashRead(badACK,9),/ACK 0xc1/);
 assert.throws(()=>decodeFlashRead(frame.subarray(0,11),9),/expected 12/);
});

test('actual Direct readChunked removes service bytes from every UART reply', async () => {
 const require=createRequire(import.meta.url);
 const ts=require('typescript');
 const memory=Uint8Array.from({length:256},(_,i)=>i);let address=0;
 const serial={write:async(buffer)=>{
  const command=new Uint8Array(buffer);let response;
  if(command[0]===0xFF){address=(command[2]<<8)|command[3];response=new Uint8Array([0x30]);}
  else if(command[0]===0x03){
   const data=memory.slice(address-0xFC00,address-0xFC00+(command[1]||256));
   // Equivalent bit-at-a-time recurrence used by bootloader makeCrc().
   let crc=0;for(let byte of data)for(let bit=0;bit<8;bit++){const xor=(byte^crc)&1;crc>>>=1;if(xor)crc^=0xA001;byte>>>=1;}
   response=new Uint8Array([...data,crc&255,crc>>>8,0x30]);
  }else throw Error('unexpected command');
  return new Uint8Array([...command,...response]);
 }};
 const exports={};
 const source=ts.transpileModule(readFileSync(new URL('./direct.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 runInNewContext(source,{exports,Uint8Array,console,delay:async()=>{},mergeUint8Arrays:(a,b)=>new Uint8Array([...a,...b]),require:(name)=>{
  if(name==='./serial')return{default:serial};
  if(name==='./direct-response')return{decodeFlashRead};
  return{};
 }});
 const direct=new exports.Direct(()=>{},()=>{},()=>{});exports.Direct.instance=direct;
 assert.deepEqual(await direct.readChunked(0xFC00,256),memory);
 assert.deepEqual(await direct.readChunked(0xFC00,24),memory.subarray(0,24));
});

test('four-way short replies cannot masquerade as zero-filled flash', async () => {
 const require=createRequire(import.meta.url);const ts=require('typescript');const exports={};
 const source=ts.transpileModule(readFileSync(new URL('./four_way.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 runInNewContext(source,{exports,Uint8Array,console,require:()=>({})});
 const errors=[];const fourWay=new exports.FourWay(()=>{},()=>{},message=>errors.push(message));
 fourWay.sendWithPromise=async()=>({params:new Uint8Array(1).fill(255)});
 assert.equal(await fourWay.readChunked(0xFC00,256),null);
 assert.match(errors[0],/0xfc00/);
 fourWay.sendWithPromise=async()=>({params:new Uint8Array(32).fill(255)});
 assert.deepEqual(await fourWay.readChunked(0xFC00,256),new Uint8Array(256).fill(255));
});
