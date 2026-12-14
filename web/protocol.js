// 东织AI（Eastloommind，广州东织彤雅网络科技有限责任公司）
// AI-assisted implementation. MIT. WebRTC provides transport encryption.
export const MAX_TEXT_BYTES = 8192;
export const MAX_SIGNAL_BYTES = 102400;
const MAX_SDP_BYTES = 65536;
const MAX_WIRE_BYTES = 65536;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function exactKeys(value, expected) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === expected.length
    && expected.every((key) => Object.hasOwn(value, key));
}

function fingerprint(sdp) {
  if (typeof sdp !== 'string' || encoder.encode(sdp).length > MAX_SDP_BYTES || sdp.includes('\0')) {
    throw new Error('连接描述为空、过长或格式不正确。');
  }
  const lines = sdp.split(/\r?\n/);
  const media = lines.filter((line) => line.startsWith('m='));
  if (lines[0] !== 'v=0' || media.length !== 1 || !/^m=application\s+\d+\s+UDP\/DTLS\/SCTP\s+webrtc-datachannel\s*$/.test(media[0])) {
    throw new Error('只接受一个文字数据通道，不接受音视频或多通道连接描述。');
  }
  const fingerprints = lines.filter((line) => line.startsWith('a=fingerprint:'));
  if (!fingerprints.length) throw new Error('连接描述缺少证书指纹。');
  const parsed = fingerprints.map((line) => {
    const match = /^a=fingerprint:sha-256 ((?:[0-9a-f]{2}:){31}[0-9a-f]{2})\s*$/i.exec(line);
    if (!match) throw new Error('连接描述只接受完整的SHA-256指纹。');
    return match[1].replaceAll(':', '').toUpperCase();
  });
  if (new Set(parsed).size !== 1) throw new Error('连接描述中存在矛盾的证书指纹。');
  return parsed[0];
}

function validateDescription(value, expectedType) {
  if (!value || !['offer', 'answer'].includes(value.type) || (expectedType && value.type !== expectedType)) {
    throw new Error('连接码类型不对：请在对应步骤粘贴发起码或回执码。');
  }
  fingerprint(value.sdp);
  return { type: value.type, sdp: value.sdp };
}

export function encodeSignal(description) {
  const value = validateDescription(description);
  const bytes = encoder.encode(JSON.stringify({ app: 'eastloom-private-chat', version: 1, ...value }));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const result = btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  if (result.length > MAX_SIGNAL_BYTES) throw new Error('连接码过长。');
  return result;
}

export function decodeSignal(text, expectedType) {
  if (typeof text !== 'string' || text.length > MAX_SIGNAL_BYTES) throw new Error('连接码为空或过长。');
  const code = text.trim();
  if (!code || !/^[A-Za-z0-9_-]+$/.test(code)) throw new Error('连接码不完整或包含非法字符。');
  let value;
  try {
    const binary = atob(code.replaceAll('-', '+').replaceAll('_', '/'));
    value = JSON.parse(decoder.decode(Uint8Array.from(binary, (char) => char.charCodeAt(0))));
  } catch {
    throw new Error('无法读取连接码，请完整复制后重试。');
  }
  if (!exactKeys(value, ['app', 'version', 'type', 'sdp']) || value.app !== 'eastloom-private-chat' || value.version !== 1) {
    throw new Error('不是本工具支持的连接码版本。');
  }
  return validateDescription(value, expectedType);
}

export async function verificationCode(localSDP, remoteSDP) {
  const pair = [fingerprint(localSDP), fingerprint(remoteSDP)].sort();
  if (pair[0] === pair[1]) throw new Error('不能将同一个证书指纹作为双方身份。');
  const bytes = encoder.encode(`eastloom-private-chat/verification/v1\n${pair[0]}\n${pair[1]}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const code = [...digest.slice(0, 12)].map((byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
  return code.match(/.{4}/g).join('-');
}

export function validateText(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('请先输入文字。');
  if (encoder.encode(text).length > MAX_TEXT_BYTES) throw new Error('每条消息不能超过8KiB（中文约2730字）。');
  return text;
}

export function encodeMessage(text) {
  return JSON.stringify({ kind: 'text', id: crypto.randomUUID(), text: validateText(text) });
}

export function decodeMessage(raw) {
  if (typeof raw !== 'string' || raw.length > MAX_WIRE_BYTES || encoder.encode(raw).length > MAX_WIRE_BYTES) throw new Error('不支持该消息类型或消息过长。');
  let value;
  try { value = JSON.parse(raw); } catch { throw new Error('无法读取消息。'); }
  if (!exactKeys(value, ['kind', 'id', 'text']) || value.kind !== 'text' || typeof value.id !== 'string' || !UUID.test(value.id)) {
    throw new Error('消息格式不受支持。');
  }
  return { kind: 'text', id: value.id, text: validateText(value.text) };
}
