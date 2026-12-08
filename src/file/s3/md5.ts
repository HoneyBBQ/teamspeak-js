/**
 * Pure JavaScript RFC 1321 MD5 digest over raw bytes.
 *
 * Used by {@link uploadS3Avatar} to compute `client_flag_avatar` with zero
 * `node:crypto` or `Buffer` dependencies so `@honeybbq/teamspeak/file/s3`
 * runs in any JavaScript runtime.
 */

const SHIFT = new Uint8Array([
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14,
  20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6,
  10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
]);

// RFC 1321 §3.4 table: floor(2^32 * abs(sin(i + 1))).
const K = new Uint32Array([
  0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
  0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
  0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
  0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
  0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
  0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
  0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
  0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
]);

const HEX = "0123456789abcdef";

function hexWordLE(word: number): string {
  const b0 = word & 0xff;
  const b1 = (word >>> 8) & 0xff;
  const b2 = (word >>> 16) & 0xff;
  const b3 = (word >>> 24) & 0xff;
  return (
    HEX[b0 >>> 4]! +
    HEX[b0 & 15]! +
    HEX[b1 >>> 4]! +
    HEX[b1 & 15]! +
    HEX[b2 >>> 4]! +
    HEX[b2 & 15]! +
    HEX[b3 >>> 4]! +
    HEX[b3 & 15]!
  );
}

/**
 * Compute the RFC 1321 MD5 digest of `data` as a 32-character lower-case hex
 * string.
 */
export function md5Hex(data: Uint8Array): string {
  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const words = new Int32Array(16);

  const compress = (view: DataView, offset: number): void => {
    for (let j = 0; j < 16; j++) {
      words[j] = view.getInt32(offset + j * 4, true);
    }
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i++) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) & 15;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) & 15;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) & 15;
      }
      const nextA = d;
      d = c;
      c = b;
      const sum = (a + f + K[i]! + words[g]!) | 0;
      const s = SHIFT[i]!;
      b = (b + ((sum << s) | (sum >>> (32 - s)))) | 0;
      a = nextA;
    }
    a0 = (a0 + a) | 0;
    b0 = (b0 + b) | 0;
    c0 = (c0 + c) | 0;
    d0 = (d0 + d) | 0;
  };

  const fullEnd = data.byteLength - (data.byteLength & 63);
  if (fullEnd > 0) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (let offset = 0; offset < fullEnd; offset += 64) {
      compress(view, offset);
    }
  }

  const rem = data.byteLength - fullEnd;
  const tail = new Uint8Array(rem < 56 ? 64 : 128);
  tail.set(data.subarray(fullEnd));
  tail[rem] = 0x80;
  const tailView = new DataView(tail.buffer);
  tailView.setUint32(tail.byteLength - 8, (data.byteLength << 3) >>> 0, true);
  tailView.setUint32(tail.byteLength - 4, Math.floor(data.byteLength / 0x2000_0000) >>> 0, true);
  for (let offset = 0; offset < tail.byteLength; offset += 64) {
    compress(tailView, offset);
  }

  return hexWordLE(a0) + hexWordLE(b0) + hexWordLE(c0) + hexWordLE(d0);
}
