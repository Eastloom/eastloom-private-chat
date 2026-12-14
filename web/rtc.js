// 东织AI（Eastloommind，广州东织彤雅网络科技有限责任公司）
// AI-assisted demonstration. MIT. No signaling, STUN or TURN service.
import { encodeSignal, decodeSignal, verificationCode, encodeMessage, decodeMessage } from './protocol.js';

const BUFFER_LIMIT = 256 * 1024;
const SEEN_LIMIT = 2000;
const RATE_LIMIT = 20;
const encoder = new TextEncoder();

export class PrivateChat {
  constructor({ onState = () => {}, onMessage = () => {}, onCode = () => {} } = {}) {
    this.state = 'idle';
    this.onState = onState;
    this.onMessage = onMessage;
    this.onCode = onCode;
    this._generation = 0;
    this._pendingCancels = new Set();
    this._peer = null;
    this._channel = null;
    this._code = '';
    this._verified = false;
    this._seen = new Set();
    this._rateTimes = [];
    this._lastDropNotice = -Infinity;
    this._connectTimer = null;
  }

  _setState(state, detail) {
    this.state = state;
    this.onState(state, detail);
  }

  _guard(generation) {
    if (generation !== this._generation || !this._peer) throw new Error('操作已取消，请重新建立连接。');
  }

  _dispose() {
    this._generation += 1;
    const channel = this._channel;
    const peer = this._peer;
    this._channel = null;
    this._peer = null;
    this._verified = false;
    this._code = '';
    this._seen.clear();
    this._rateTimes = [];
    this._lastDropNotice = -Infinity;
    clearTimeout(this._connectTimer);
    this._connectTimer = null;
    for (const cancel of [...this._pendingCancels]) cancel();
    channel?.close();
    peer?.close();
    this.onCode('');
  }

  _fail(generation, detail) {
    if (generation !== this._generation) return;
    this._dispose();
    this._setState('error', detail);
  }

  _begin() {
    this._dispose();
    if (typeof RTCPeerConnection === 'undefined' || !globalThis.crypto?.subtle) {
      this._setState('error', '浏览器不支持所需能力。请用新版浏览器，在localhost或可信HTTPS页面打开。');
      throw new Error('当前浏览器缺少WebRTC或Web Crypto能力。');
    }
    const generation = this._generation;
    const peer = new RTCPeerConnection({ iceServers: [] });
    this._peer = peer;
    peer.addEventListener('connectionstatechange', () => {
      if (generation !== this._generation) return;
      if (['failed', 'disconnected'].includes(peer.connectionState)) {
        this._fail(generation, '连接失败或中断。请检查双方网络，断开后重新交换连接码；本例不含跨公网中继。');
      } else if (peer.connectionState === 'closed') {
        this.close();
      }
    });
    peer.addEventListener('datachannel', (event) => {
      if (generation !== this._generation || this._channel || event.channel.label !== 'eastloom-text') {
        event.channel.close();
        return;
      }
      this._attachChannel(event.channel, generation);
    });
    this._setState('gathering', '正在生成连接信息，请稍候。');
    return { peer, generation };
  }

  _attachChannel(channel, generation) {
    this._channel = channel;
    channel.addEventListener('open', () => this._syncOpen(generation));
    channel.addEventListener('close', () => {
      if (generation === this._generation) this.close();
    });
    channel.addEventListener('error', () => this._fail(generation, '文字通道发生错误，请断开后重新连接。'));
    channel.addEventListener('message', (event) => this._receive(event.data, generation));
    this._syncOpen(generation);
  }

  _syncOpen(generation) {
    if (generation !== this._generation || this._channel?.readyState !== 'open' || !this._code) return;
    clearTimeout(this._connectTimer);
    this._connectTimer = null;
    this._setState(this._verified ? 'ready' : 'verify', this._verified ? '核对已确认，可以发送文字。' : '通道已建立。请用独立渠道核对双方验证码，再勾选确认。');
  }

  _waitGather(peer, generation) {
    this._guard(generation);
    if (peer.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise((resolve, reject) => {
      let timer;
      const cleanup = () => {
        clearTimeout(timer);
        peer.removeEventListener('icegatheringstatechange', check);
        this._pendingCancels.delete(cancel);
      };
      const cancel = () => { cleanup(); reject(new Error('操作已取消。')); };
      const check = () => {
        if (generation !== this._generation) { cancel(); return; }
        if (peer.iceGatheringState === 'complete') { cleanup(); resolve(); }
      };
      this._pendingCancels.add(cancel);
      peer.addEventListener('icegatheringstatechange', check);
      timer = setTimeout(() => { cleanup(); reject(new Error('连接信息收集超时，请检查网络后重新连接。')); }, 10000);
      check();
    });
  }

  _startConnectTimer(generation, replyHandoff = false) {
    if (this._channel?.readyState === 'open') return;
    clearTimeout(this._connectTimer);
    const delay = replyHandoff ? 300000 : 30000;
    const detail = replyHandoff
      ? '回执交接等待已满5分钟，请重新交换连接码；浏览器或网络仍可能更早中断。'
      : '应用回执后30秒内未建立文字通道。请核对连接码与网络；本例不含STUN/TURN服务。';
    this._connectTimer = setTimeout(() => this._fail(generation, detail), delay);
  }

  async _setCode(peer, generation) {
    const code = await verificationCode(peer.localDescription.sdp, peer.remoteDescription.sdp);
    this._guard(generation);
    this._code = code;
    this.onCode(code);
    this._syncOpen(generation);
  }

  async createOffer() {
    const { peer, generation } = this._begin();
    this._attachChannel(peer.createDataChannel('eastloom-text', { ordered: true }), generation);
    try {
      const offer = await peer.createOffer();
      this._guard(generation);
      await peer.setLocalDescription(offer);
      this._guard(generation);
      await this._waitGather(peer, generation);
      this._guard(generation);
      const code = encodeSignal(peer.localDescription);
      this._setState('waiting', '发起码已生成，请交给对方，再粘贴对方返回的回执码。');
      return code;
    } catch (error) {
      this._fail(generation, error.message);
      throw error;
    }
  }

  async acceptOffer(code) {
    const offer = decodeSignal(code, 'offer');
    const { peer, generation } = this._begin();
    try {
      await peer.setRemoteDescription(offer);
      this._guard(generation);
      const answer = await peer.createAnswer();
      this._guard(generation);
      await peer.setLocalDescription(answer);
      this._guard(generation);
      await this._waitGather(peer, generation);
      this._guard(generation);
      const reply = encodeSignal(peer.localDescription);
      await this._setCode(peer, generation);
      this._guard(generation);
      if (this._channel?.readyState !== 'open') this._setState('connecting', '回执码已生成，请在5分钟内交回发起方，再等待连接；网络或浏览器可能更早中断。');
      this._startConnectTimer(generation, true);
      return reply;
    } catch (error) {
      this._fail(generation, error.message);
      throw error;
    }
  }

  async acceptAnswer(code) {
    const answer = decodeSignal(code, 'answer');
    if (this.state !== 'waiting' || !this._peer) throw new Error('请先生成本次发起码，再接收回执码。');
    const peer = this._peer;
    const generation = this._generation;
    try {
      this._setState('connecting', '正在连接对方，请稍候。');
      await peer.setRemoteDescription(answer);
      this._guard(generation);
      await this._setCode(peer, generation);
      this._guard(generation);
      this._startConnectTimer(generation);
    } catch (error) {
      this._fail(generation, error.message);
      throw error;
    }
  }

  verifyPeer(confirmed) {
    if (!confirmed) {
      this._verified = false;
      if (this._channel?.readyState === 'open' && this._code) this._setState('verify', '核对已撤销，文字收发已锁定。');
      return;
    }
    if (this._channel?.readyState !== 'open' || !this._code) throw new Error('连接和验证码尚未就绪，不能确认。');
    this._verified = true;
    this._setState('ready', '核对已确认，可以发送文字；发送不代表对方已读。');
  }

  send(text) {
    if (!this._verified || this.state !== 'ready' || this._channel?.readyState !== 'open') throw new Error('请先建立连接，并通过独立渠道核对验证码。');
    const raw = encodeMessage(text);
    if (this._channel.bufferedAmount + encoder.encode(raw).length > BUFFER_LIMIT) throw new Error('发送缓冲暂满，请稍后重试。');
    this._channel.send(raw);
    this.onMessage(text, 'outgoing');
  }

  _dropNotice(detail, now) {
    if (now - this._lastDropNotice < 1000) return;
    this._lastDropNotice = now;
    this.onState(this.state, detail);
  }

  _receive(raw, generation) {
    if (generation !== this._generation) return;
    const now = performance.now();
    this._rateTimes = this._rateTimes.filter((time) => now - time < 1000);
    if (this._rateTimes.length >= RATE_LIMIT) {
      this._dropNotice('对方消息过快，部分消息已丢弃。', now);
      return;
    }
    this._rateTimes.push(now);
    if (!this._verified || this.state !== 'ready') {
      this._dropNotice('收到未核对会话的消息，已丢弃；请先用独立渠道核对验证码。', now);
      return;
    }
    let message;
    try { message = decodeMessage(raw); } catch {
      this._dropNotice('收到格式不支持或过长的消息，已丢弃。', now);
      return;
    }
    if (this._seen.has(message.id)) return;
    this._seen.add(message.id);
    if (this._seen.size > SEEN_LIMIT) this._seen.delete(this._seen.values().next().value);
    this.onMessage(message.text, 'incoming');
  }

  close() {
    this._dispose();
    this._setState('closed', '连接已断开。请重新交换连接码开始新会话。');
  }
}
