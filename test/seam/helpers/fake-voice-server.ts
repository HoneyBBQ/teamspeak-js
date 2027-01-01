/**
 * Minimal in-process TeamSpeak 3 UDP voice server for offline seam tests.
 *
 * Implements the real TS3 wire protocol (TS3INIT1, P-256 ECDH `clientinitiv`,
 * AES-128-EAX encryption, Ack/Pong, and text commands) over a real `node:dgram`
 * socket (IPv4 or IPv6), using only public `@honeybbq/teamspeak*` APIs and
 * `node:*` built-ins.
 */

import { createCipheriv, createECDH, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createSocket, type RemoteInfo, type Socket } from "node:dgram";
import { once } from "node:events";
import { escape, unescape } from "@honeybbq/teamspeak";
import { generateIdentitySync } from "@honeybbq/teamspeak/client";

const DUMMY_KEY = Buffer.from("c:\\windows\\syste");
const DUMMY_NONCE = Buffer.from("m\\firewall32.cpl");
const INIT1_MAC = Buffer.from("TS3INIT1");
const ZERO_IV = Buffer.alloc(16);
const RB = Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x87);

function aesEcb(key: Uint8Array, block: Uint8Array): Uint8Array {
  const cipher = createCipheriv("aes-128-ecb", key, null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(block), cipher.final()]);
}

function shiftLeft1(b: Uint8Array): Uint8Array {
  const out = new Uint8Array(16);
  let carry = 0;
  for (let i = 15; i >= 0; i--) {
    out[i] = ((b[i]! << 1) | carry) & 0xff;
    carry = b[i]! >> 7;
  }
  return out;
}

function xor16(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = a[i]! ^ b[i]!;
  return out;
}

function aesCmac(key: Uint8Array, message: Uint8Array): Uint8Array {
  const l = aesEcb(key, ZERO_IV);
  let k1 = shiftLeft1(l);
  if ((l[0]! & 0x80) !== 0) k1 = xor16(k1, RB);
  let k2 = shiftLeft1(k1);
  if ((k1[0]! & 0x80) !== 0) k2 = xor16(k2, RB);

  const blocks = Math.max(1, Math.ceil(message.length / 16));
  const complete = message.length > 0 && message.length % 16 === 0;
  const padded = Buffer.alloc(blocks * 16);
  padded.set(message);
  if (!complete) padded[message.length] = 0x80;
  const subkey = complete ? k1 : k2;
  const last = (blocks - 1) * 16;
  for (let i = 0; i < 16; i++) padded[last + i] = padded[last + i]! ^ subkey[i]!;

  const cipher = createCipheriv("aes-128-cbc", key, ZERO_IV);
  cipher.setAutoPadding(false);
  const out = cipher.update(padded);
  return Uint8Array.from(out.subarray(out.length - 16));
}

function eaxCmac(key: Uint8Array, tagByte: number, data: Uint8Array): Uint8Array {
  const input = new Uint8Array(16 + data.length);
  input[15] = tagByte;
  input.set(data, 16);
  return aesCmac(key, input);
}

function aesCtr(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
  const cipher = createCipheriv("aes-128-ctr", key, iv);
  return Buffer.concat([cipher.update(data), cipher.final()]);
}

function eaxEncrypt(
  key: Uint8Array,
  nonce: Uint8Array,
  header: Uint8Array,
  plaintext: Uint8Array,
): [Uint8Array, Uint8Array] {
  const nStar = eaxCmac(key, 0, nonce);
  const hStar = eaxCmac(key, 1, header);
  const ciphertext = aesCtr(key, nStar, plaintext);
  const cStar = eaxCmac(key, 2, ciphertext);
  const tag = new Uint8Array(8);
  for (let i = 0; i < 8; i++) tag[i] = nStar[i]! ^ hStar[i]! ^ cStar[i]!;
  return [ciphertext, tag];
}

function eaxDecrypt(
  key: Uint8Array,
  nonce: Uint8Array,
  header: Uint8Array,
  ciphertext: Uint8Array,
  tag: Uint8Array,
): Uint8Array {
  const nStar = eaxCmac(key, 0, nonce);
  const hStar = eaxCmac(key, 1, header);
  const cStar = eaxCmac(key, 2, ciphertext);
  const expected = new Uint8Array(8);
  for (let i = 0; i < 8; i++) expected[i] = nStar[i]! ^ hStar[i]! ^ cStar[i]!;
  if (!timingSafeEqual(expected, tag.subarray(0, 8))) {
    throw new Error("EAX tag mismatch");
  }
  return aesCtr(key, nStar, ciphertext);
}

function readDerTlv(
  data: Uint8Array,
  expectedTag: number,
  offset = 0,
): { value: Uint8Array; consumed: number } {
  if (data[offset] !== expectedTag) throw new Error(`unexpected DER tag ${data[offset]}`);
  let len = data[offset + 1]!;
  let pos = offset + 2;
  if ((len & 0x80) !== 0) {
    const count = len & 0x7f;
    len = 0;
    for (let i = 0; i < count; i++) len = (len << 8) | data[pos++]!;
  }
  return { value: data.subarray(pos, pos + len), consumed: pos + len - offset };
}

function pad32(intBytes: Uint8Array): Uint8Array {
  let start = 0;
  while (start < intBytes.length && intBytes[start] === 0) start++;
  const trimmed = intBytes.subarray(start);
  const out = new Uint8Array(32);
  out.set(trimmed, 32 - trimmed.length);
  return out;
}

function parseTsPublicKeyPoint(der: Uint8Array): Uint8Array {
  const seq = readDerTlv(der, 0x30).value;
  let offset = 0;
  offset += readDerTlv(seq, 0x03, offset).consumed;
  offset += readDerTlv(seq, 0x02, offset).consumed;
  const x = readDerTlv(seq, 0x02, offset);
  offset += x.consumed;
  const y = readDerTlv(seq, 0x02, offset);
  const point = new Uint8Array(65);
  point[0] = 0x04;
  point.set(pad32(x.value), 1);
  point.set(pad32(y.value), 33);
  return point;
}

function parseLine(raw: string): { name: string; params: Record<string, string> } {
  const tokens = raw.trim().split(" ").filter(Boolean);
  const name = tokens[0] ?? "";
  const params: Record<string, string> = {};
  for (const token of tokens.slice(1)) {
    const eq = token.indexOf("=");
    if (eq === -1) params[token] = "";
    else params[token.slice(0, eq)] = unescape(token.slice(eq + 1));
  }
  return { name, params };
}

export interface FakeVoiceCommandContext {
  readonly name: string;
  readonly params: Readonly<Record<string, string>>;
  readonly raw: string;
  readonly returnCode: string | undefined;
  /** Send a command/notification/error line back to the connected client. */
  send(line: string): void;
  /** Send a standard `error id=<code> msg=<msg>` line matching this command's `return_code`. */
  replyError(code: number, msg?: string, extra?: string): void;
}

export interface FakeVoiceServerOptions {
  readonly family?: 4 | 6;
  readonly version?: string;
  readonly serverName?: string;
  readonly onCommand?: (ctx: FakeVoiceCommandContext) => void | Promise<void>;
}

/**
 * A real UDP socket speaking the TeamSpeak 3 voice protocol to one client at a time.
 */
export class FakeVoiceServer {
  readonly #socket: Socket;
  readonly #serverIdentity = generateIdentitySync(0);
  readonly #serverPrivBytes: Buffer;
  readonly #version: string;
  readonly #serverName: string;
  readonly #onCommand: FakeVoiceServerOptions["onCommand"];
  readonly receivedCommands: Array<{ name: string; params: Record<string, string>; raw: string }> =
    [];

  #ivStruct: Uint8Array | undefined;
  #s2cPacketId = 0;
  #ackPacketId = 0;
  #clientEndpoint: { address: string; port: number } | undefined;
  #closed = false;

  private constructor(socket: Socket, options: FakeVoiceServerOptions) {
    this.#socket = socket;
    this.#serverPrivBytes = Buffer.from(this.#serverIdentity.export().split(":")[0]!, "base64");
    this.#version = options.version ?? "3.13.8 [Build: 1700000000]";
    this.#serverName = options.serverName ?? "Fake Seam Server";
    this.#onCommand = options.onCommand;
    this.#socket.on("message", (msg, rinfo) => this.#onMessage(msg, rinfo));
  }

  static async start(options: FakeVoiceServerOptions = {}): Promise<FakeVoiceServer> {
    const family = options.family ?? 4;
    const host = family === 6 ? "::1" : "127.0.0.1";
    const socket = createSocket(family === 6 ? "udp6" : "udp4");
    socket.bind(0, host);
    await once(socket, "listening");
    return new FakeVoiceServer(socket, options);
  }

  get address(): string {
    return this.#socket.address().address;
  }

  get port(): number {
    return this.#socket.address().port;
  }

  get hostPort(): string {
    return this.address.includes(":")
      ? `[${this.address}]:${this.port}`
      : `${this.address}:${this.port}`;
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    const closed = once(this.#socket, "close");
    this.#socket.close();
    await closed;
  }

  #keyNonce(
    fromServer: boolean,
    packetId: number,
    packetType: number,
    dummy: boolean,
  ): [Uint8Array, Uint8Array] {
    if (dummy) return [DUMMY_KEY, DUMMY_NONCE];
    const tmp = new Uint8Array(6 + this.#ivStruct!.length);
    tmp[0] = fromServer ? 0x30 : 0x31;
    tmp[1] = packetType & 0x0f;
    new DataView(tmp.buffer).setUint32(2, 0, false);
    tmp.set(this.#ivStruct!, 6);
    const hash = createHash("sha256").update(tmp).digest();
    const key = Uint8Array.from(hash.subarray(0, 16));
    key[0] = key[0]! ^ ((packetId >> 8) & 0xff);
    key[1] = key[1]! ^ (packetId & 0xff);
    return [key, Uint8Array.from(hash.subarray(16, 32))];
  }

  #sendDatagram(tag: Uint8Array, header: Uint8Array, payload: Uint8Array): void {
    if (!this.#clientEndpoint || this.#closed) return;
    const out = Buffer.alloc(8 + header.length + payload.length);
    out.set(tag.subarray(0, 8), 0);
    out.set(header, 8);
    out.set(payload, 8 + header.length);
    this.#socket.send(out, this.#clientEndpoint.port, this.#clientEndpoint.address);
  }

  #sendInit1(payload: Uint8Array): void {
    const header = Uint8Array.of(0, 101, 8);
    this.#sendDatagram(INIT1_MAC, header, payload);
  }

  #sendCommand(line: string, dummy = false): void {
    const id = this.#s2cPacketId++ & 0xffff;
    const header = Uint8Array.of((id >> 8) & 0xff, id & 0xff, 2 | 0x20);
    const [key, nonce] = this.#keyNonce(true, id, 2, dummy);
    const [ciphertext, tag] = eaxEncrypt(key, nonce, header, Buffer.from(line, "utf8"));
    this.#sendDatagram(tag, header, ciphertext);
  }

  #sendAck(ackedPacketId: number, dummy = false): void {
    const id = this.#ackPacketId++ & 0xffff;
    const header = Uint8Array.of((id >> 8) & 0xff, id & 0xff, 6);
    const payload = Uint8Array.of((ackedPacketId >> 8) & 0xff, ackedPacketId & 0xff);
    const [key, nonce] = this.#keyNonce(true, id, 6, dummy);
    const [ciphertext, tag] = eaxEncrypt(key, nonce, header, payload);
    this.#sendDatagram(tag, header, ciphertext);
  }

  #sendPong(pingId: number): void {
    const id = this.#ackPacketId++ & 0xffff;
    const header = Uint8Array.of((id >> 8) & 0xff, id & 0xff, 5);
    const payload = Uint8Array.of((pingId >> 8) & 0xff, pingId & 0xff);
    const [key, nonce] = this.#keyNonce(true, id, 5, false);
    const [ciphertext, tag] = eaxEncrypt(key, nonce, header, payload);
    this.#sendDatagram(tag, header, ciphertext);
  }

  #onMessage(raw: Buffer, rinfo: RemoteInfo): void {
    if (raw.length < 13) return;
    this.#clientEndpoint = { address: rinfo.address, port: rinfo.port };

    const tag = raw.subarray(0, 8);
    const header = raw.subarray(8, 13);
    const packetId = (header[0]! << 8) | header[1]!;
    const packetType = header[4]! & 0x0f;
    const body = raw.subarray(13);

    if (packetType === 8) {
      this.#handleInit1(body);
      return;
    }

    if (packetType === 4 && this.#ivStruct !== undefined) {
      this.#sendPong(packetId);
      return;
    }

    if (packetType === 2) {
      let plaintext: Uint8Array;
      let usedDummy = false;
      if (this.#ivStruct !== undefined) {
        try {
          const [key, nonce] = this.#keyNonce(false, packetId, 2, false);
          plaintext = eaxDecrypt(key, nonce, header, body, tag);
        } catch {
          const [key, nonce] = this.#keyNonce(false, packetId, 2, true);
          plaintext = eaxDecrypt(key, nonce, header, body, tag);
          usedDummy = true;
        }
      } else {
        const [key, nonce] = this.#keyNonce(false, packetId, 2, true);
        plaintext = eaxDecrypt(key, nonce, header, body, tag);
        usedDummy = true;
      }

      this.#sendAck(packetId, usedDummy);
      const text = Buffer.from(plaintext).toString("utf8");
      const { name, params } = parseLine(text);

      if (name === "clientinit") {
        this.#sendCommand(
          `initserver aclid=1 acn=${escape(params["client_nickname"] ?? "Bot")} virtualserver_name=${escape(this.#serverName)} virtualserver_version=${escape(this.#version)} virtualserver_platform=Linux`,
        );
        this.#sendCommand("channellist cid=1 pid=0 channel_order=0 channel_name=Default");
        this.#sendCommand("channellistfinished");
        return;
      }

      if (name === "clientdisconnect") {
        this.#sendCommand("notifyclientleftview cfid=1 ctid=0 reasonid=8 clid=1");
        return;
      }

      this.receivedCommands.push({ name, params, raw: text });
      const returnCode = params["return_code"];
      const ctx: FakeVoiceCommandContext = {
        name,
        params,
        raw: text,
        returnCode,
        send: (line) => this.#sendCommand(line),
        replyError: (code, msg = code === 0 ? "ok" : "error", extra = "") => {
          const rc = returnCode !== undefined ? ` return_code=${returnCode}` : "";
          const extraPart = extra !== "" ? ` ${extra}` : "";
          this.#sendCommand(`error id=${code} msg=${escape(msg)}${extraPart}${rc}`);
        },
      };

      if (this.#onCommand !== undefined) {
        void Promise.resolve(this.#onCommand(ctx));
      } else {
        ctx.replyError(0, "ok");
      }
    }
  }

  #handleInit1(body: Uint8Array): void {
    if (body.length < 5) return;
    const step = body[4]!;
    if (step === 0) {
      // Reply with Init1 step 1 (21 bytes: 0x01 + 16-byte cookie + 4-byte reversed rand)
      const reply = new Uint8Array(21);
      reply[0] = 0x01;
      reply.set(randomBytes(16), 1);
      // Reverse the 4-byte client rand at body[9..13] into reply[17..21]
      reply[17] = body[12]!;
      reply[18] = body[11]!;
      reply[19] = body[10]!;
      reply[20] = body[9]!;
      this.#sendInit1(reply);
      return;
    }
    if (step === 2) {
      // Reply with Init1 step 3 (233 bytes: 0x03 + 64-byte x + 64-byte n + 4-byte level(0) + 100-byte cookie)
      const reply = new Uint8Array(1 + 64 + 64 + 4 + 100);
      reply[0] = 0x03;
      reply[64] = 2; // x = 2
      reply[128] = 7; // n = 7 (non-zero modulus)
      // level = 0 (bytes 129..132)
      this.#sendInit1(reply);
      return;
    }
    if (step === 4) {
      // Step 4 carries 4-byte version + 1-byte step + 64 x + 64 n + 4 level + 100 cookie + 64 y + clientinitiv text
      const cmdText = Buffer.from(body.subarray(4 + 1 + 64 + 64 + 4 + 100 + 64)).toString("utf8");
      const { params } = parseLine(cmdText);
      const alpha = Buffer.from(params["alpha"] ?? "", "base64");
      const clientOmega = Buffer.from(params["omega"] ?? "", "base64");
      const beta = randomBytes(10);

      const ecdh = createECDH("prime256v1");
      ecdh.setPrivateKey(this.#serverPrivBytes);
      const rawSecret = ecdh.computeSecret(parseTsPublicKeyPoint(clientOmega));
      const sharedKey = createHash("sha1").update(rawSecret).digest();

      this.#ivStruct = new Uint8Array(20);
      for (let i = 0; i < 10; i++) this.#ivStruct[i] = sharedKey[i]! ^ alpha[i]!;
      for (let i = 0; i < 10; i++) this.#ivStruct[10 + i] = sharedKey[10 + i]! ^ beta[i]!;

      this.#sendCommand(
        `clientinitiv alpha=${alpha.toString("base64")} beta=${beta.toString("base64")} omega=${this.#serverIdentity.publicKey()}`,
        true,
      );
    }
  }
}
