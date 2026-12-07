// 本机合成终端协议客户端：line(JSONL) / binary(2 字节大端长度) / udp(JSON 报文)。
// 严格遵循 docs/terminals.md：请求以 id 配对；推送为 {device,at,boot,index,kind,body}；
// 设备重启后 boot+1、index 重新起算；read 的 gap 表示不能跨代次解释历史。

import { EventEmitter } from 'node:events';
import { createConnection } from 'node:net';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { pack, unpack } from '../tools/fixture.mjs';

const DEFAULT_TIMEOUT_MS = 4000;
const RECONNECT_MS = 60;

export class ProtocolError extends Error {
  constructor(message, { retriable = false, code } = {}) {
    super(message);
    this.name = 'ProtocolError';
    this.retriable = retriable;
    this.code = code;
  }
}

let requestCounter = 0;
export function nextRequestId(prefix = 'req') {
  requestCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${requestCounter}`;
}

/**
 * 设备链路。一个实例对应一个设备端口；维护：
 *  - 已配对请求（id -> resolve/reject/timer）
 *  - 最新代次 boot（任何入站报文的 meta.boot）
 *  - 推送事件 EventEmitter('event', envelope)
 *  - TCP 断线自动重连（与显式 connect 合并为同一个 _connecting）；
 *    UDP 在恢复后重新 listen 注册。
 */
export class DeviceLink extends EventEmitter {
  constructor({ id, mode, port, host = '127.0.0.1', timeoutMs = DEFAULT_TIMEOUT_MS }) {
    super();
    this.deviceId = id;
    this.mode = mode;
    this.port = port;
    this.host = host;
    this.timeoutMs = timeoutMs;
    this.socket = null;
    this.connected = false;
    this.closed = false;
    this.boot = null;
    this.depth = null;
    this.pending = new Map();
    this._reconnectTimer = null;
    this._connecting = null;
    this._decoder = null;
  }

  get isUdp() {
    return this.mode === 'udp';
  }

  /** 打开链路；并发调用合并到同一个连接 Promise。 */
  connect() {
    if (this.closed) return Promise.reject(new ProtocolError(`设备 ${this.deviceId} 链路已关闭`));
    if (this.connected && this.socket && !this.socket.destroyed) return Promise.resolve();
    if (this._connecting) return this._connecting;
    this._connecting = (async () => {
      await this._openSocket();
      this.connected = true;
      this._connecting = null;
      this.emit('connect', { device: this.deviceId });
    })().catch((err) => {
      this._connecting = null;
      throw err;
    });
    return this._connecting;
  }

  /** 发送前确保持有一条活连接；处理“服务端已拆、客户端 close 尚未处理”的陈旧窗口。 */
  async ensureConnected(timeoutMs = 6000) {
    if (this.closed) throw new ProtocolError(`设备 ${this.deviceId} 链路已关闭`);
    if (this.connected && this.socket && !this.socket.destroyed) return;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    await this.connect();
    const until = Date.now() + timeoutMs;
    while (!this.connected && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 10));
    }
    if (!this.connected) throw new ProtocolError(`设备 ${this.deviceId} 连接超时`, { retriable: true, code: 'connect-timeout' });
  }

  async _openSocket() {
    if (this.isUdp) {
      const socket = createSocket('udp4');
      socket.on('error', () => { /* 由 send/recv 路径暴露；无监听者时不崩进程 */ });
      await new Promise((resolve, reject) => {
        socket.bind(0, this.host, (err) => (err ? reject(err) : resolve()));
      });
      this.socket = socket;
      this._decoder = unpack('udp', (message) => this._onMessage(message));
      socket.on('message', (data) => {
        try {
          this._decoder(data);
        } catch (err) {
          this.emit('protocol-error', err);
        }
      });
      socket.on('close', () => this._onSocketClose(socket));
      return;
    }

    const socket = createConnection({ port: this.port, host: this.host });
    this.socket = socket;
    this._decoder = unpack(this.mode, (message) => this._onMessage(message));
    socket.on('data', (chunk) => {
      try {
        this._decoder(chunk);
      } catch (err) {
        this.emit('protocol-error', err);
      }
    });
    socket.on('error', () => { /* close 会紧随其后 */ });
    socket.on('close', () => this._onSocketClose(socket));
    await once(socket, 'connect');
  }

  _onSocketClose(socket) {
    // 旧 socket 的迟到 close 不得拆掉新链路的状态
    if (socket && this.socket && socket !== this.socket) return;
    if (process.env.WB_DEBUG) {
      console.error(`[proto ${this.deviceId}] socket close; pending=${this.pending.size}; closedFlag=${this.closed}; isUdp=${this.isUdp}`);
    }
    this.connected = false;
    this._failAllPending(new ProtocolError(`设备 ${this.deviceId} 连接断开`, { retriable: true, code: 'link-closed' }));
    this.emit('close', { device: this.deviceId });
    if (this.closed || this.isUdp) return; // UDP 无连接，bench 侧清监听由 recover 重新注册
    this._scheduleReconnect();
  }

  _scheduleReconnect() {
    if (this.closed || this._reconnectTimer) return;
    if (process.env.WB_DEBUG) console.error(`[proto ${this.deviceId}] scheduling reconnect in ${RECONNECT_MS}ms`);
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      this.connect().then(() => {
        if (process.env.WB_DEBUG) console.error(`[proto ${this.deviceId}] reconnect socket ready`);
        this.emit('reconnect', { device: this.deviceId });
      }).catch((err) => {
        if (process.env.WB_DEBUG) console.error(`[proto ${this.deviceId}] reconnect failed: ${err.message}`);
        this._scheduleReconnect();
      });
    }, RECONNECT_MS);
    if (this._reconnectTimer.unref) this._reconnectTimer.unref();
  }

  /** 等待链路可用（恢复场景用）。 */
  async whenConnected(timeoutMs = 5000) {
    const until = Date.now() + timeoutMs;
    while (!this.connected && !this.closed && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 10));
    }
    if (!this.connected) throw new ProtocolError(`设备 ${this.deviceId} 重连超时`, { retriable: true });
  }

  /**
   * 恢复用：丢弃可能处于陈旧窗口的当前 socket，确保一条全新连接并重新注册。
   * 合并在途连接，避免自动重连定时器与显式恢复各开一条 socket。
   */
  async reconnect() {
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this._connecting) {
      try { await this._connecting; } catch { /* 下面重建 */ }
    }
    const old = this.socket;
    this.connected = false;
    this._failAllPending(new ProtocolError(`设备 ${this.deviceId} 主动重连`, { retriable: true, code: 'reconnect' }));
    if (old) {
      old.removeAllListeners?.();
      try {
        if (this.isUdp) await new Promise((resolve) => old.close(() => resolve()));
        else old.destroy();
      } catch { /* 已关闭 */ }
    }
    this.socket = null;
    this._decoder = null;
    await this.connect();
    await this.register();
    return this;
  }

  _onMessage(message) {
    if (!message || typeof message !== 'object') return;
    if (typeof message.boot === 'number') this.boot = message.boot;
    if (typeof message.depth === 'number') this.depth = message.depth;
    // 有 type 的是协议应答；带 kind 的无 type 报文是设备推送事件。
    if (message.type && message.id != null && this.pending.has(message.id)) {
      const { resolve, timer } = this.pending.get(message.id);
      clearTimeout(timer);
      this.pending.delete(message.id);
      resolve(message);
      return;
    }
    if (message.kind) {
      this.emit('event', message);
    } else {
      this.emit('message', message);
    }
  }

  _failAllPending(error) {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
      this.pending.delete(id);
    }
  }

  send(object) {
    if (!this.socket) throw new ProtocolError(`设备 ${this.deviceId} 尚未连接`);
    const buffer = pack(this.mode, object);
    if (this.isUdp) {
      this.socket.send(buffer, 0, buffer.length, this.port, this.host);
    } else {
      this.socket.write(buffer);
    }
  }

  /** 发送带 id 的请求并配对应答；超时或断连抛出 retriable 错误。 */
  request(object, { id = nextRequestId(`${this.deviceId}-req`), timeoutMs = this.timeoutMs } = {}) {
    const payload = { ...object, id };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new ProtocolError(`设备 ${this.deviceId} 请求 ${object.op ?? '?'} 超时（id=${id}）`, {
            retriable: true, code: 'timeout',
          }));
        }
      }, timeoutMs);
      if (timer.unref) timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      (async () => {
        try {
          await this.ensureConnected();
          this.send(payload);
        } catch (err) {
          if (this.pending.get(id)?.timer === timer) {
            clearTimeout(timer);
            this.pending.delete(id);
            reject(err);
          }
        }
      })();
    });
  }

  /** hello（TCP）或 listen（UDP）注册推送并取回代次/历史深度。 */
  async register({ id = nextRequestId(`${this.deviceId}-hello`) } = {}) {
    const op = this.isUdp ? 'listen' : 'hello';
    return this.request({ op }, { id, timeoutMs: this.timeoutMs });
  }

  async read({ boot, after = 0, id = nextRequestId(`${this.deviceId}-read`) } = {}) {
    return this.request({ op: 'read', boot, after }, { id });
  }

  async close() {
    this.closed = true;
    if (this._reconnectTimer) clearTimeout(this._reconnectTimer);
    this._failAllPending(new ProtocolError(`设备 ${this.deviceId} 已关闭`));
    if (this.socket) {
      if (this.isUdp) await new Promise((resolve) => this.socket.close(() => resolve()));
      else this.socket.destroy();
    }
    this.connected = false;
  }
}

/**
 * 现场控制端（JSON 行）。操作严格一问一答、无推送，按发送顺序配对。
 * 连接断开后下次 call 自动重连；simulateDrop 用于本机重现控制端短时掉线。
 */
export class ControllerLink extends EventEmitter {
  constructor({ port, host = '127.0.0.1', timeoutMs = DEFAULT_TIMEOUT_MS }) {
    super();
    this.port = port;
    this.host = host;
    this.timeoutMs = timeoutMs;
    this.socket = null;
    this.connected = false;
    this.closed = false;
    this._decoder = null;
    this._queue = Promise.resolve();
    this._waiter = null;
  }

  async connect() {
    if (this.connected && this.socket && !this.socket.destroyed) return;
    const socket = createConnection({ port: this.port, host: this.host });
    this.socket = socket;
    this._decoder = unpack('line', (message) => this._onMessage(message));
    socket.on('data', (chunk) => {
      try { this._decoder(chunk); } catch (err) { this.emit('protocol-error', err); }
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      this.connected = false;
      if (this._waiter) {
        const w = this._waiter;
        this._waiter = null;
        clearTimeout(w.timer);
        w.reject(new ProtocolError('控制端连接断开', { retriable: true, code: 'controller-closed' }));
      }
      this.emit('close');
    });
    await once(socket, 'connect');
    this.connected = true;
    this.emit('connect');
  }

  _onMessage(message) {
    if (this._waiter) {
      const w = this._waiter;
      this._waiter = null;
      clearTimeout(w.timer);
      w.resolve(message);
    } else {
      this.emit('message', message);
    }
  }

  /** 串行化控制操作；断线自动重连后重试（默认不重试，避免 inject 重复）。 */
  call(operation, { retries = 0 } = {}) {
    const run = async () => {
      for (let attempt = 0; attempt <= retries; attempt += 1) {
        try {
          if (!this.connected || !this.socket || this.socket.destroyed) await this.connect();
          return await this._exchange(operation);
        } catch (err) {
          if (attempt >= retries || !err.retriable) throw err;
          await new Promise((r) => setTimeout(r, RECONNECT_MS));
        }
      }
    };
    // 保证控制操作按调用顺序发送与配对
    const result = this._queue.then(run, run);
    this._queue = result.catch(() => {});
    return result;
  }

  _exchange(operation) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this._waiter) {
          this._waiter = null;
          reject(new ProtocolError(`控制操作 ${operation.op} 超时`, { retriable: true, code: 'timeout' }));
        }
      }, this.timeoutMs);
      if (timer.unref) timer.unref();
      this._waiter = { resolve, reject, timer };
      try {
        this.socket.write(pack('line', operation));
      } catch (err) {
        clearTimeout(timer);
        this._waiter = null;
        reject(new ProtocolError(`控制操作 ${operation.op} 发送失败：${err.message}`, { retriable: true }));
      }
    });
  }

  /** 测试/演练用：主动断开控制端，模拟短时掉线。 */
  simulateDrop() {
    if (this.socket) this.socket.destroy();
  }

  async close() {
    this.closed = true;
    if (this.socket) this.socket.destroy();
    this.connected = false;
  }
}
