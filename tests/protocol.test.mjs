import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeSignal, decodeSignal, verificationCode, validateText, encodeMessage, decodeMessage } from '../web/protocol.js';

const fpA = Array(32).fill('AA').join(':');
const fpB = Array(32).fill('BB').join(':');
const sdp = (fingerprint = fpA, extra = '') => `v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 ${fingerprint}\r\n${extra}`;
const rawCode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const packet = (text = '你好', id = '00000000-0000-4000-8000-000000000001') => JSON.stringify({ kind: 'text', id, text });

test('signal roundtrip preserves application SDP and expected role', () => {
  const original = { type: 'offer', sdp: sdp() };
  assert.deepEqual(decodeSignal(encodeSignal(original), 'offer'), original);
});
test('wrong role rejects before returning a description', () => {
  assert.throws(() => decodeSignal(encodeSignal({ type: 'answer', sdp: sdp() }), 'offer'));
});
test('foreign app and unsupported version are not accepted as signaling', () => {
  for (const override of [{ app: 'other-chat' }, { version: 2 }]) {
    assert.throws(() => decodeSignal(rawCode({ app: 'eastloom-private-chat', version: 1, type: 'offer', sdp: sdp(), ...override }), 'offer'));
  }
});
test('malformed base64 or malformed decoded JSON is rejected', () => {
  for (const code of ['!!!!', 'e30', Buffer.from('{').toString('base64url'), '', 'a'.repeat(102401)]) {
    assert.throws(() => decodeSignal(code, 'offer'));
  }
});
test('missing or conflicting SHA256 fingerprint is rejected', () => {
  for (const value of ['v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n', sdp('AA:BB'), sdp(fpA, `a=fingerprint:sha-256 ${fpB}\r\n`)]) {
    assert.throws(() => encodeSignal({ type: 'offer', sdp: value }));
  }
});
test('audio and video descriptions cannot be imported', () => {
  for (const kind of ['audio', 'video']) assert.throws(() => encodeSignal({ type: 'offer', sdp: sdp(fpA, `m=${kind} 9 UDP/TLS/RTP/SAVPF 111\r\n`) }));
});
test('a second application section and weaker fingerprint algorithms are rejected', () => {
  assert.throws(() => encodeSignal({ type: 'offer', sdp: sdp(fpA, 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n') }));
  assert.throws(() => encodeSignal({ type: 'offer', sdp: sdp(fpA, 'a=fingerprint:sha-1 AA:BB\r\n') }));
});
test('overlarge SDP cannot generate a connection code', () => {
  assert.throws(() => encodeSignal({ type: 'offer', sdp: sdp(fpA, 'a='.repeat(40000)) }));
});
test('verification code agrees regardless of which participant is local', async () => {
  const first = await verificationCode(sdp(fpA), sdp(fpB));
  assert.match(first, /^(?:[0-9A-F]{4}-){5}[0-9A-F]{4}$/);
  assert.equal(first, await verificationCode(sdp(fpB), sdp(fpA)));
});
test('a changed peer fingerprint changes the verification code', async () => {
  const fpC = Array(32).fill('CC').join(':');
  assert.notEqual(await verificationCode(sdp(fpA), sdp(fpB)), await verificationCode(sdp(fpA), sdp(fpC)));
});
test('a session cannot verify the same certificate as both endpoints', async () => {
  await assert.rejects(verificationCode(sdp(fpA), sdp(fpA)));
});
test('text retains markup and whitespace as literal data', () => {
  const text = '  <img src=x onerror=alert(1)>\n你好  ';
  assert.equal(validateText(text), text);
  assert.equal(decodeMessage(encodeMessage(text)).text, text);
});
test('empty, nonstring and oversized UTF8 messages are rejected', () => {
  for (const value of ['', ' \n ', 1, null, '中'.repeat(2731)]) assert.throws(() => validateText(value));
  assert.equal(validateText('x'.repeat(8192)).length, 8192);
});
test('message ids are generated rather than taken from text', () => {
  const first = decodeMessage(encodeMessage('same'));
  const second = decodeMessage(encodeMessage('same'));
  assert.match(first.id, /^[0-9a-f-]{36}$/i);
  assert.notEqual(first.id, second.id);
});
test('unknown message types, foreign fields and bad ids are rejected', () => {
  for (const raw of [packet('', 'bad'), '{', '{}', JSON.stringify({ kind: 'html', id: '00000000-0000-4000-8000-000000000001', text: 'x' }), JSON.stringify({ kind: 'text', id: '00000000-0000-4000-8000-000000000001', text: 'x', extra: 'hidden' }), packet('中'.repeat(2731)), new ArrayBuffer(3)]) assert.throws(() => decodeMessage(raw));
});
