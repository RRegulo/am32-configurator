import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, encodeIdentity, decodeIdentity, ensureEscIdentity } from './esc-identity.ts';

test('64-bit GD identifier, CRC reference vector, bit corruption', () => {
 assert.equal(crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
 const record = encodeIdentity(new Uint8Array([0x12,0x34,0x56,0x78,0x9A,0xBC]));
 assert.equal(record.length, 24);
 assert.equal(decodeIdentity(record), 'GD123456789ABC');
 assert.equal(new DataView(record.buffer).getBigUint64(4, false), 0x4744123456789ABCn);
 for (let bit=0;bit<160;bit++) {const broken=record.slice();broken[bit>>3]^=1<<(bit&7);assert.equal(decodeIdentity(broken),null);}
});
test('CH32 and VK035 read existing ID; empty page never written or saved', async () => {
 globalThis.localStorage={getItem(){throw Error('unexpected storage read')},setItem(){throw Error('unexpected storage write')}};
 for(const signature of [0x1F06,0x3506]) {
  const page=new Uint8Array(1024).fill(255);
  const read=async(a,n)=>page.slice(0,n);
  const write=()=>{throw Error('unexpected flash write')};
  assert.equal(await ensureEscIdentity(signature,read,write),undefined);
  page.set(encodeIdentity(new Uint8Array([1,2,3,4,5,6])));
  assert.equal(await ensureEscIdentity(signature,read,write),'GD010203040506');
  page[12]^=1;assert.equal(await ensureEscIdentity(signature,read,write),undefined);
 }
});
test('legacy IDs are readable; unsupported MCU and incomplete reads never write',async()=>{
 const old=new Uint8Array([71,68,73,1,71,68,18,52,0,0,0,0,165,90,195,60]);new DataView(old.buffer).setUint32(8,crc32(old.subarray(0,8)),true);
 assert.equal(decodeIdentity(old),'GD1234');
 assert.equal(await ensureEscIdentity(0x0506,()=>{throw Error('unexpected read')},()=>{}),undefined);
 await assert.rejects(ensureEscIdentity(0x3506,async()=>new Uint8Array(8),()=>{throw Error('unexpected write')}),/incomplete/);
});

test('default config assigns 64-bit ID once and reads it back on both MCUs', async () => {
 for (const signature of [0x1F06,0x3506]) {
  const page = new Uint8Array(1024).fill(255); let writes=0;
  const read=async(address,size)=>{assert.equal(address,0xFC00);return page.slice(0,size)};
  const write=async(address,bytes)=>{assert.equal(address,0xFC00);assert.equal(bytes.length,24);writes++;page.set(bytes)};
  const id=await ensureEscIdentity(signature,read,write,true);
  assert.match(id,/^GD[0-9A-F]{12}$/);
  assert.equal(await ensureEscIdentity(signature,read,write,true),id);
  assert.equal(writes,1);
  page[12]^=1;
  const replacement=await ensureEscIdentity(signature,read,write,true);
  assert.match(replacement,/^GD[0-9A-F]{12}$/);
  assert.equal(decodeIdentity(page),replacement);
  assert.equal(writes,2);
 }
});

test('failed ID write or readback cannot produce an accepted ID', async () => {
 const blank=async(address,size)=>new Uint8Array(size).fill(255);
 await assert.rejects(ensureEscIdentity(0x3506,blank,async()=>{},true),/verification failed/);
 await assert.rejects(ensureEscIdentity(0x3506,blank,async()=>{throw Error('write failed')},true),/write failed/);
});

test('CH32 checks only the physical erase page, leaving the following pages alone', async () => {
 const memory=new Uint8Array(1024).fill(255); memory[256]=0x42;memory[1023]=0x77;
 const reads=[];
 const read=async(address,size)=>{reads.push(size);return memory.slice(0,size)};
 const write=async(address,bytes)=>{memory.fill(255,0,256);memory.set(bytes)};
 assert.match(await ensureEscIdentity(0x1F06,read,write,true),/^GD/);
 assert.deepEqual(reads,[256,24]);
 assert.equal(memory[256],0x42);assert.equal(memory[1023],0x77);
});

test('default config replaces invalid contents of the dedicated page on both MCUs; reads never write', async () => {
 for(const signature of [0x1F06,0x3506])for(const fill of [0,0x42,255]) {
  const page=new Uint8Array(signature===0x1F06?256:1024).fill(fill);let writes=0;
  const read=async(address,size)=>page.slice(0,size);
  const write=async(address,bytes)=>{writes++;page.fill(255);page.set(bytes)};
  assert.equal(await ensureEscIdentity(signature,read,write),undefined);assert.equal(writes,0);
  const id=await ensureEscIdentity(signature,read,write,true);
  assert.equal(await ensureEscIdentity(signature,read,write,true),id);assert.equal(writes,1);
  page[12]^=1;
  assert.equal(await ensureEscIdentity(signature,read,write),undefined);assert.equal(writes,1);
  const replacement=await ensureEscIdentity(signature,read,write,true);
  assert.equal(decodeIdentity(page),replacement);assert.equal(writes,2);
 }
});
