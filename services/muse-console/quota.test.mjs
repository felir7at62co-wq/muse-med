import test from 'node:test';
import assert from 'node:assert/strict';
import {stopListDocument} from './quota.mjs';
import {walletState,walletWords} from './quota-people.mjs';

test('the stop list file lists nobody: only the gateway wallet balance stops anyone (owner 12-04)',()=>{
 const now=Date.UTC(2026,10,27);
 assert.deepEqual(stopListDocument(now),{version:1,generated_at:now,month:'2026-11',blocked:[]});
});

test('one 额度: a wallet state and its words, with 已停 only where the gateway stops a spent-out person',()=>{
 const state=(left,received)=>walletState({left,received});
 assert.deepEqual([state(-1,100),state(0,0),state(0,100),state(10_000,100_000),state(10_001,100_000)],['overdrawn','unallocated','empty','low','ok']);
 assert.equal(walletState(null),'unallocated','no wallet: the money never came');
 assert.deepEqual(walletWords('empty','enforce'),['bad','已用尽，已停']);
 assert.deepEqual(walletWords('overdrawn','enforce'),['bad','已透支，已停']);
 assert.deepEqual(walletWords('empty','record'),['bad','已用尽'],'only recording: nobody is stopped');
 assert.deepEqual(walletWords('unallocated','enforce'),['off','没收到钱']);
 assert.deepEqual(walletWords('low','enforce'),['warn','余额偏低']);
 assert.deepEqual(walletWords('ok'),['ok','充足']);
});
