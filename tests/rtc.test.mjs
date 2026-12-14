import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { PrivateChat } from '../web/rtc.js';
import { encodeSignal, encodeMessage } from '../web/protocol.js';

const fingerprint = (byte) => Array(32).fill(byte).join(':');
const description = (type, byte) => ({ type, sdp: `v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 ${fingerprint(byte)}\r\n` });
class FakeChannel extends EventTarget {
  constructor(label = 'eastloom-text') { super(); this.label = label; this.readyState = 'connecting'; this.bufferedAmount = 0; this.sent = []; }
  open() { this.readyState = 'open'; this.dispatchEvent(new Event('open')); }
  receive(data) { this.dispatchEvent(new MessageEvent('message', { data })); }
  send(data) { if (this.readyState !== 'open') throw new Error('closed'); this.sent.push(data); }
  close() { if (this.readyState === 'closed') return; this.readyState = 'closed'; this.dispatchEvent(new Event('close')); }
}
class FakePeer extends EventTarget {
  static instances = [];
  static pauseOffer = false;
  constructor(config) { super(); this.config = config; this.iceGatheringState = 'complete'; this.connectionState = 'new'; this.localDescription = null; this.remoteDescription = null; FakePeer.instances.push(this); }
  createDataChannel(label) { this.channel = new FakeChannel(label); return this.channel; }
  async createOffer() { if (FakePeer.pauseOffer) await new Promise((resolve) => { this.resumeOffer = resolve; }); return description('offer', 'AA'); }
  async createAnswer() { return description('answer', 'BB'); }
  async setLocalDescription(desc) { this.localDescription = desc; }
  async setRemoteDescription(desc) { this.remoteDescription = desc; }
  close() { this.connectionState = 'closed'; this.dispatchEvent(new Event('connectionstatechange')); }
}
globalThis.RTCPeerConnection = FakePeer;
const active = [];
afterEach(() => { for (const session of active.splice(0)) session.close(); FakePeer.instances = []; FakePeer.pauseOffer = false; });
function setup() {
  const states = [], messages = [], codes = [];
  const session = new PrivateChat({ onState: (state, detail) => states.push([state, detail]), onMessage: (text, direction) => messages.push([text, direction]), onCode: (code) => codes.push(code) });
  active.push(session); return { session, states, messages, codes };
}
function controlledTimers(t) {
  let nextId = 1;
  const pending = new Map();
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    const id = nextId++;
    pending.set(id, { callback, delay });
    return id;
  });
  t.mock.method(globalThis, 'clearTimeout', (id) => pending.delete(id));
  return {
    fire(delay) {
      for (const [id, item] of [...pending]) if (item.delay === delay) {
        pending.delete(id);
        item.callback();
      }
    },
    pending,
  };
}
async function connected() {
  const result = setup();
  await result.session.createOffer();
  const peer = FakePeer.instances.at(-1);
  await result.session.acceptAnswer(encodeSignal(description('answer', 'BB')));
  peer.channel.open();
  await new Promise((resolve) => setImmediate(resolve));
  return { ...result, peer, channel: peer.channel };
}

test('offer uses no configured third-party ICE server and waits for answer', async () => {
  const { session } = setup();
  const code = await session.createOffer();
  assert.ok(code.length > 20);
  assert.deepEqual(FakePeer.instances[0].config.iceServers, []);
  assert.equal(session.state, 'waiting');
});
test('invalid imported offer preserves the current waiting session', async () => {
  const { session } = setup(); await session.createOffer();
  await assert.rejects(session.acceptOffer('bad'));
  assert.equal(session.state, 'waiting');
  assert.equal(FakePeer.instances.length, 1);
});
test('incoming and outgoing text are gated until verification', async () => {
  const { session, channel, messages, codes } = await connected();
  assert.equal(session.state, 'verify'); assert.match(codes.at(-1), /^[0-9A-F-]{29}$/);
  assert.throws(() => session.send('禁止发送'));
  channel.receive(encodeMessage('未核对的消息'));
  assert.deepEqual(messages, []);
  session.verifyPeer(true);
  session.send('你好');
  channel.receive(encodeMessage('已核对'));
  assert.deepEqual(messages, [['你好', 'outgoing'], ['已核对', 'incoming']]);
});
test('revoking verification immediately locks both directions', async () => {
  const { session, channel, messages } = await connected();
  session.verifyPeer(true); session.verifyPeer(false);
  assert.equal(session.state, 'verify');
  assert.throws(() => session.send('x')); channel.receive(encodeMessage('x'));
  assert.deepEqual(messages, []);
});
test('verification cannot be confirmed before the channel and code are ready', () => {
  const { session } = setup(); assert.throws(() => session.verifyPeer(true));
  assert.notEqual(session.state, 'ready');
});
test('unverified packet floods do not cause one UI update per packet', async () => {
  const { channel, states, messages } = await connected();
  const before = states.length;
  for (let i = 0; i < 1000; i++) channel.receive(encodeMessage('未核验'));
  assert.ok(states.length - before <= 1);
  assert.deepEqual(messages, []);
});
test('malformed packet floods produce a bounded status update', async () => {
  const { session, channel, states, messages } = await connected(); session.verifyPeer(true);
  const before = states.length;
  for (let i = 0; i < 1000; i++) channel.receive('{');
  assert.ok(states.length - before <= 1);
  assert.deepEqual(messages, []);
});
test('replayed ids are delivered only once', async () => {
  const { session, channel, messages } = await connected(); session.verifyPeer(true);
  const raw = encodeMessage('one'); channel.receive(raw); channel.receive(raw);
  assert.deepEqual(messages, [['one', 'incoming']]);
});
test('incoming rate limit admits no more than 20 texts per second', async () => {
  const { session, channel, messages } = await connected(); session.verifyPeer(true);
  for (let i = 0; i < 25; i++) channel.receive(encodeMessage(String(i)));
  assert.equal(messages.length, 20);
});
test('rate-window boundary cannot admit two near-simultaneous bursts', async (t) => {
  const { session, channel, messages } = await connected(); session.verifyPeer(true);
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  channel.receive(encodeMessage('first'));
  now = 1999;
  for (let i = 0; i < 19; i++) channel.receive(encodeMessage(`before${i}`));
  now = 2000;
  for (let i = 0; i < 20; i++) channel.receive(encodeMessage(`after${i}`));
  assert.equal(messages.length, 21);
});
test('oversize binary malformed and foreign packets do not reach the UI', async () => {
  const { session, channel, messages } = await connected(); session.verifyPeer(true);
  for (const raw of ['{', new ArrayBuffer(3), JSON.stringify({ kind: 'html', text: 'x' }), 'x'.repeat(20000)]) channel.receive(raw);
  assert.deepEqual(messages, []);
});
test('backpressure prevents outgoing history from claiming a send', async () => {
  const { session, channel, messages } = await connected(); session.verifyPeer(true);
  channel.bufferedAmount = 256 * 1024;
  assert.throws(() => session.send('x')); assert.deepEqual(messages, []);
});
test('close clears verification and ignores stale messages', async () => {
  const { session, channel, messages, codes } = await connected(); session.verifyPeer(true); session.close();
  channel.receive(encodeMessage('stale'));
  assert.equal(session.state, 'closed'); assert.equal(codes.at(-1), ''); assert.deepEqual(messages, []);
  assert.throws(() => session.send('x'));
});
test('closing while offer is pending cannot resurrect the session', async () => {
  FakePeer.pauseOffer = true;
  const { session, states } = setup(); const pending = session.createOffer();
  const peer = FakePeer.instances.at(-1); session.close(); peer.resumeOffer();
  await assert.rejects(pending); assert.equal(session.state, 'closed');
  assert.equal(states.at(-1)[0], 'closed');
});
test('remote close clears verification and returns to closed state', async () => {
  const { session, channel, codes } = await connected(); session.verifyPeer(true); channel.close();
  assert.equal(session.state, 'closed'); assert.equal(codes.at(-1), '');
});
test('joiner rejects a second or wrong-label incoming channel', async () => {
  const { session } = setup(); await session.acceptOffer(encodeSignal(description('offer', 'AA')));
  const peer = FakePeer.instances.at(-1);
  const unexpected = new FakeChannel('other');
  const event = new Event('datachannel'); event.channel = unexpected; peer.dispatchEvent(event);
  assert.equal(unexpected.readyState, 'closed');
  const first = new FakeChannel(), second = new FakeChannel();
  for (const channel of [first, second]) { const e = new Event('datachannel'); e.channel = channel; peer.dispatchEvent(e); }
  assert.equal(second.readyState, 'closed'); assert.notEqual(first.readyState, 'closed');
});
test('gathering timeout terminates the session and releases the timer', async (t) => {
  const timers = controlledTimers(t);
  const { session } = setup();
  const pending = session.createOffer();
  FakePeer.instances.at(-1).iceGatheringState = 'gathering';
  const rejection = assert.rejects(pending, /超时/);
  await new Promise((resolve) => setImmediate(resolve));
  timers.fire(10000);
  await rejection;
  assert.equal(session.state, 'error');
  assert.equal(timers.pending.size, 0);
});
test('closing during gathering cancels the operation without a later error state', async (t) => {
  const timers = controlledTimers(t);
  const { session, states } = setup();
  const pending = session.createOffer();
  FakePeer.instances.at(-1).iceGatheringState = 'gathering';
  const rejection = assert.rejects(pending, /取消/);
  await new Promise((resolve) => setImmediate(resolve));
  session.close();
  await rejection;
  timers.fire(10000);
  assert.equal(session.state, 'closed');
  assert.equal(states.at(-1)[0], 'closed');
  assert.equal(timers.pending.size, 0);
});
test('connection timeout clears the certificate code and enters error', async (t) => {
  const timers = controlledTimers(t);
  const { session, codes } = setup();
  await session.createOffer();
  await session.acceptAnswer(encodeSignal(description('answer', 'BB')));
  timers.fire(30000);
  assert.equal(session.state, 'error');
  assert.equal(codes.at(-1), '');
  assert.equal(timers.pending.size, 0);
});
test('joiner gets five minutes to hand back its reply instead of thirty seconds', async (t) => {
  const timers = controlledTimers(t);
  const { session, codes } = setup();
  await session.acceptOffer(encodeSignal(description('offer', 'AA')));
  timers.fire(30000);
  assert.equal(session.state, 'connecting');
  assert.ok(codes.at(-1));
  timers.fire(300000);
  assert.equal(session.state, 'error');
  assert.equal(codes.at(-1), '');
});
test('near-full buffer accounts for bytes of the next encoded packet', async () => {
  const { session, channel, messages } = await connected(); session.verifyPeer(true);
  channel.bufferedAmount = 256 * 1024 - 5;
  assert.throws(() => session.send('中'));
  assert.deepEqual(messages, []);
});
