// 东织AI（Eastloommind，广州东织彤雅网络科技有限责任公司）
// UI only: no analytics, persistent message storage, or signalling service.
import { PrivateChat } from './rtc.js';

const byId = (id) => document.getElementById(id);
const ui = Object.fromEntries([
  'state-pill', 'state-label', 'status-detail', 'feedback', 'role-offer',
  'role-join', 'offer-panel', 'join-panel', 'create-offer', 'offer-code',
  'copy-offer', 'answer-input', 'apply-answer', 'offer-input', 'accept-offer',
  'answer-code', 'copy-answer', 'verification-code', 'verify-peer',
  'messages', 'empty-chat', 'chat-scroll', 'chat-subtitle', 'message-form',
  'message-input', 'byte-count', 'send-message', 'disconnect',
].map((id) => [id, byId(id)]));

const MAX_TEXT_BYTES = 8192;
const MAX_VISIBLE_MESSAGES = 200;
const encoder = new TextEncoder();
const stateLabels = {
  idle: '尚未连接', gathering: '正在生成连接码', waiting: '等待对方回执',
  connecting: '正在连接', verify: '等待核对', ready: '可以聊天',
  closed: '连接已关闭', error: '连接未完成',
};
const stateHints = {
  idle: '请选择发起或加入。无需麦克风、摄像头权限。',
  gathering: '正在收集本地连接信息，请保持页面打开。',
  waiting: '把连接码发给对方，再粘贴对方生成的回执码。',
  connecting: '正在尝试直连。若持续无法连接，请检查是否同一局域网及网络隔离设置。',
  verify: '连接已建立。请通过独立渠道核对验证码；双方都勾选后再发送。',
  ready: '本页已完成核对。请确认对方也完成核对，再开始谈话。',
  closed: '连接已关闭，本页聊天与连接码已清空。剪贴板和对方留存不会被擦除。',
  error: '连接出现问题，本页记录已清空。请核对网络条件后重新开始。',
};

let role = 'offer';
let currentState = 'idle';
let busy = false;
let operation = 0;
let codeReady = false;

function feedback(message, tone = 'info') {
  ui.feedback.textContent = message;
  ui.feedback.dataset.tone = tone;
  ui.feedback.hidden = !message;
}

function countBytes() {
  const bytes = encoder.encode(ui['message-input'].value).byteLength;
  ui['byte-count'].textContent = `${bytes} / ${MAX_TEXT_BYTES} 字节`;
  ui['byte-count'].classList.toggle('over-limit', bytes > MAX_TEXT_BYTES);
  ui['send-message'].disabled = currentState !== 'ready' || !ui['verify-peer'].checked
    || !ui['message-input'].value.trim() || bytes > MAX_TEXT_BYTES;
}

function clearPage() {
  for (const id of ['offer-code', 'answer-code', 'answer-input', 'offer-input', 'message-input']) {
    ui[id].value = '';
  }
  ui.messages.replaceChildren();
  ui['empty-chat'].hidden = false;
  ui['verification-code'].textContent = '等待连接';
  ui['verification-code'].classList.remove('has-code');
  ui['verify-peer'].checked = false;
  codeReady = false;
  countBytes();
}

function render() {
  const canStart = !busy && ['idle', 'closed', 'error'].includes(currentState);
  ui['role-offer'].disabled = !canStart;
  ui['role-join'].disabled = !canStart;
  ui['create-offer'].disabled = !canStart;
  ui['accept-offer'].disabled = !canStart;
  ui['offer-input'].disabled = !canStart;
  const awaitingAnswer = !busy && role === 'offer' && currentState === 'waiting';
  ui['answer-input'].disabled = !awaitingAnswer;
  ui['apply-answer'].disabled = !awaitingAnswer || !ui['answer-input'].value.trim();
  ui['copy-offer'].disabled = !ui['offer-code'].value;
  ui['copy-answer'].disabled = !ui['answer-code'].value;
  const canVerify = codeReady && ['verify', 'ready'].includes(currentState);
  ui['verify-peer'].disabled = !canVerify;
  if (!canVerify) ui['verify-peer'].checked = false;
  const canChat = currentState === 'ready' && ui['verify-peer'].checked;
  ui['message-input'].disabled = !canChat;
  ui['message-input'].placeholder = canChat ? '写下这次想说的话…' : '先建立连接并核对验证码';
  ui['chat-subtitle'].textContent = canChat ? '仅显示在本页；断开或刷新后不保留。' : '核对完成后，发送区会解锁。';
  ui['state-label'].textContent = stateLabels[currentState] || '连接状态变化';
  ui['state-pill'].dataset.state = currentState;
  countBytes();
}

function changeRole(nextRole) {
  role = nextRole;
  const isOffer = role === 'offer';
  ui['offer-panel'].hidden = !isOffer;
  ui['join-panel'].hidden = isOffer;
  ui['role-offer'].classList.toggle('active', isOffer);
  ui['role-join'].classList.toggle('active', !isOffer);
  ui['role-offer'].setAttribute('aria-pressed', String(isOffer));
  ui['role-join'].setAttribute('aria-pressed', String(!isOffer));
  feedback('');
  render();
}

function appendMessage(text, direction) {
  const item = document.createElement('li');
  item.className = direction === 'outgoing' ? 'message outgoing' : 'message incoming';
  const meta = document.createElement('div');
  meta.className = 'message-meta';
  meta.textContent = direction === 'outgoing' ? '我 · 已提交通道' : '对方';
  const bubble = document.createElement('div');
  bubble.className = 'message-bubble';
  bubble.textContent = text;
  item.append(meta, bubble);
  ui.messages.append(item);
  while (ui.messages.children.length > MAX_VISIBLE_MESSAGES) ui.messages.firstElementChild.remove();
  ui['empty-chat'].hidden = true;
  ui['chat-scroll'].scrollTop = ui['chat-scroll'].scrollHeight;
}

const chat = new PrivateChat({
  onState(state, detail) {
    currentState = state;
    if (state === 'closed' || state === 'error') {
      operation += 1;
      busy = false;
      clearPage();
      feedback('');
    }
    ui['status-detail'].textContent = typeof detail === 'string' && detail
      ? detail : stateHints[state] || '连接状态已更新。';
    render();
  },
  onMessage(text, direction) {
    appendMessage(text, direction);
  },
  onCode(code) {
    codeReady = Boolean(code);
    ui['verification-code'].textContent = code || '等待连接';
    ui['verification-code'].classList.toggle('has-code', codeReady);
    ui['verify-peer'].checked = false;
    render();
  },
});

async function runOperation(action) {
  const token = ++operation;
  busy = true;
  feedback('');
  render();
  try {
    await action(token);
  } catch (error) {
    if (token === operation) {
      feedback(error instanceof Error ? error.message : '操作未完成，请检查连接码并重试。', 'error');
    }
  } finally {
    if (token === operation) {
      busy = false;
      render();
    }
  }
}

async function copySignal(id) {
  const field = ui[id];
  if (!field.value) return;
  const token = operation;
  try {
    await navigator.clipboard.writeText(field.value);
    if (token === operation) feedback('已复制。请通过可信的渠道，只发给这次要聊天的人。');
  } catch {
    if (token !== operation) return;
    field.focus();
    field.select();
    feedback('浏览器未允许自动复制，已选中内容。请使用系统的复制操作。');
  }
}

ui['role-offer'].addEventListener('click', () => changeRole('offer'));
ui['role-join'].addEventListener('click', () => changeRole('join'));
ui['create-offer'].addEventListener('click', () => runOperation(async (token) => {
  const result = await chat.createOffer();
  if (token === operation) ui['offer-code'].value = result;
}));
ui['accept-offer'].addEventListener('click', () => runOperation(async (token) => {
  const result = await chat.acceptOffer(ui['offer-input'].value);
  if (token === operation) ui['answer-code'].value = result;
}));
ui['apply-answer'].addEventListener('click', () => runOperation(async () => {
  await chat.acceptAnswer(ui['answer-input'].value);
}));
ui['answer-input'].addEventListener('input', render);
ui['copy-offer'].addEventListener('click', () => copySignal('offer-code'));
ui['copy-answer'].addEventListener('click', () => copySignal('answer-code'));
ui['verify-peer'].addEventListener('change', () => {
  try {
    chat.verifyPeer(ui['verify-peer'].checked);
    feedback('');
  } catch (error) {
    ui['verify-peer'].checked = false;
    feedback(error instanceof Error ? error.message : '暂时无法核对，请检查连接状态。', 'error');
    render();
  }
});
ui['message-input'].addEventListener('input', countBytes);
ui['message-form'].addEventListener('submit', (event) => {
  event.preventDefault();
  if (currentState !== 'ready' || !ui['verify-peer'].checked) {
    feedback('请先建立连接，并通过独立渠道核对验证码。', 'error');
    return;
  }
  try {
    chat.send(ui['message-input'].value);
    ui['message-input'].value = '';
    feedback('');
    countBytes();
    ui['message-input'].focus();
  } catch (error) {
    feedback(error instanceof Error ? error.message : '消息未发送，请检查连接状态。', 'error');
  }
});
ui.disconnect.addEventListener('click', () => {
  operation += 1;
  busy = false;
  chat.close();
  clearPage();
  feedback('');
  render();
});
window.addEventListener('pagehide', () => chat.close());

if (!window.isSecureContext || !window.RTCPeerConnection || !window.crypto?.subtle) {
  busy = true;
  ui['status-detail'].textContent = '请用支持 WebRTC 的浏览器，从 localhost 或 HTTPS 打开本页。';
  feedback('当前环境不满足要求，无法开始连接。不会请求麦克风或摄像头权限。', 'error');
}
render();
