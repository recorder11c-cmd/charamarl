// 2段階認証（認証アプリの6けた＝TOTP・RFC 6238）と、予備コード。サーバー側だけで使う。
//   SHA-1・6けた・30秒。前後1つぶん（±30秒）のずれまで通す。
//   同じコードは2回使えない（通った時刻の番号を覚えておき、それ以下は通さない）。
const crypto = require('crypto');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP = 30, DIGITS = 6, WINDOW = 1;

function b32encode(buf) {
  let bits = 0, val = 0, out = '';
  for (const byte of buf) {
    val = (val << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function b32decode(str) {
  const s = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, val = 0; const out = [];
  for (const ch of s) {
    val = (val << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

function hotp(secretBuf, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', secretBuf).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** DIGITS).padStart(DIGITS, '0');
}

const eq = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

const newSecret = () => b32encode(crypto.randomBytes(20));

// 合っていれば、その時刻の番号（1以上）を返す。合わない・使用済みなら 0。
function verify(secretB32, code, lastStep, nowMs) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c) || !secretB32) return 0;
  const key = b32decode(secretB32);
  if (key.length < 10) return 0;
  const cur = Math.floor((nowMs === undefined ? Date.now() : nowMs) / 1000 / STEP);
  let hit = 0;
  for (let d = -WINDOW; d <= WINDOW; d++) {
    const step = cur + d;
    if (eq(hotp(key, step), c) && step > (Number(lastStep) || 0)) hit = Math.max(hit, step);
  }
  return hit;
}

// 認証アプリに渡す形。SHA1・6けた・30秒は、どのアプリでも既定なので書かない（QRが小さくなり、読み取りやすい）
function uri(name, secretB32) {
  return `otpauth://totp/CHARAMARL:${encodeURIComponent(String(name))}?secret=${secretB32}&issuer=CHARAMARL`;
}

// ---- 予備コード（1回ずつ・10個）。読みまちがえやすい字（0 O 1 I L）は使わない ----
const BK_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const BK_COUNT = 10, BK_LEN = 12;
function normBackup(code) {
  const s = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return (s.length === BK_LEN && [...s].every(ch => BK_CHARS.includes(ch))) ? s : null;
}
const hashBackup = (norm, salt) => crypto.createHash('sha256').update(String(salt) + ':' + norm).digest('hex');
function newBackup() {
  const salt = crypto.randomBytes(16).toString('hex');
  const codes = [], hashes = [];
  for (let i = 0; i < BK_COUNT; i++) {
    let s = '';
    while (s.length < BK_LEN) {
      const b = crypto.randomBytes(1)[0];
      if (b < 248) s += BK_CHARS[b % BK_CHARS.length];   // 248 = 31×8。かたよりを出さない
    }
    codes.push(s.match(/.{4}/g).join('-'));
    hashes.push(hashBackup(s, salt));
  }
  return { codes, hashes, salt };
}

module.exports = { newSecret, verify, uri, hotp, b32encode, b32decode, normBackup, hashBackup, newBackup, STEP };
