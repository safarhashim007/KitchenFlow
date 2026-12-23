import {test} from 'node:test';
import assert from 'node:assert/strict';
import {encodeTicket} from './printer.mjs';
test('initializes, preserves notes and feeds before cut',()=>{const b=encodeTicket('2 x Soup\nNO SALT\n');assert.deepEqual([...b.subarray(0,2)],[27,64]);assert.ok(b.includes(Buffer.from('NO SALT')));assert.deepEqual([...b.subarray(-9)],[10,10,10,10,10,10,29,86,0]);});
test('removes embedded control commands',()=>{assert.equal(encodeTicket('A\x1bB').subarray(2,-9).toString(),'A?B')});
