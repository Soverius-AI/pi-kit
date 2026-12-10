import fs from 'node:fs';
import http from 'node:http';

class Journal {
  static write(line) {
    if (process.env.FAKE_RELAY_JOURNAL) fs.appendFileSync(process.env.FAKE_RELAY_JOURNAL, `${line}\n`);
  }
}

export function initDb() {
  Journal.write(`db ${process.env.TAPFLOW_DATA_DIR === undefined ? 'no-data-dir' : 'data-dir'}`);
}

export function getDb() {
  return {
    prepare(sql) {
      return {
        run(...values) {
          if (sql.startsWith('INSERT INTO personal_access_tokens')) Journal.write(`token-scope ${values[3]}`);
          return { lastInsertRowid: 1 };
        },
        get() {
          return { id: 1 };
        },
      };
    },
  };
}

export function closeDb() {
  Journal.write('db-closed');
}

export class RelayServer {
  constructor(options) {
    this.options = options;
    this.sockets = new Set();
    this.holders = new Map();
    this.posture = 'open';
    this.devices = [
      {
        id: 'DEVICE-A',
        sessionId: 'session-a',
        name: 'iPhone Fake',
        platform: 'ios',
        status: 'shutdown',
        osVersion: '27.0',
      },
      { id: 'DEVICE-B', sessionId: 'session-b', name: 'Pixel Fake', platform: 'android', status: 'booted' },
      { id: 'DEVICE-C', sessionId: 'session-c', name: 'Broken Fake', platform: 'ios', status: 'booted' },
    ];
    this.httpServer = http.createServer((request, response) => {
      const match = /^\/api\/v1\/sessions\/([^/]+)\/screenshot\?format=(png|jpeg)$/.exec(request.url ?? '');
      if (!match) {
        response.writeHead(404).end();
        return;
      }
      if (!/^Bearer tflw_pat_[0-9a-f]{64}$/.test(request.headers.authorization ?? '')) {
        response.writeHead(401).end();
        return;
      }
      Journal.write(`screenshot ${match[1]} ${match[2]}`);
      response.writeHead(200, { 'content-type': 'image/png' }).end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
    });
  }

  start() {
    return new Promise((resolve) => {
      this.httpServer.listen({ port: this.options.port, host: '::', ipv6Only: false }, () => {
        const address = this.httpServer.address();
        Journal.write(
          `listening ${address.address}:${address.port} idle=${this.options.idleTimeoutMs} screenshot=${this.options.screenshotTimeoutMs}`,
        );
        globalThis.__fakeRelay = this;
        resolve();
      });
    });
  }

  stop() {
    return new Promise((resolve) => {
      Journal.write('relay-stopped');
      globalThis.__fakeRelay = undefined;
      this.httpServer.close(() => resolve());
      this.httpServer.closeAllConnections();
    });
  }

  accept(socket) {
    this.sockets.add(socket);
  }

  drop(socket) {
    this.sockets.delete(socket);
    for (const [sessionId, holder] of this.holders) if (holder === socket) this.holders.delete(sessionId);
  }

  frame(flags, payload) {
    const data = Buffer.alloc(22 + payload.length);
    data.write('TFFE', 0, 'latin1');
    data[4] = 1;
    data[5] = flags;
    data.writeBigUInt64BE(1700000000000n, 6);
    data.writeBigUInt64BE(1700000000001n, 14);
    Buffer.from(payload).copy(data, 22);
    return data;
  }

  idrRequester(sessionId) {
    return () => Journal.write(`keyframe ${sessionId}`);
  }

  postures(sessionId) {
    return {
      type: 'device:postures',
      sessionId,
      payload: {
        postures: [{ id: 'closed', label: 'Folded' }, { id: 'open', label: 'Unfolded' }, { id: 'stuck' }],
        currentId: this.posture,
      },
    };
  }

  receive(socket, message) {
    const device = this.devices.find((entry) => entry.sessionId === message.sessionId);
    switch (message.type) {
      case 'agents:list':
        socket.deliver({ type: 'agents:listed', sessions: [{ agentName: 'fake', devices: this.devices }] });
        return;
      case 'session:start':
        if (this.holders.has(message.sessionId)) {
          socket.deliver({ type: 'error', sessionId: message.sessionId, reason: 'busy', message: 'Session busy' });
          return;
        }
        this.holders.set(message.sessionId, socket);
        Journal.write(`join ${message.sessionId} as ${message.clientKind}`);
        socket.deliver({ type: 'session:joined', sessionId: message.sessionId, capabilities: [] });
        return;
      case 'device:boot': {
        if (message.payload.deviceId === 'DEVICE-C') {
          socket.deliver({
            type: 'device:boot-error',
            sessionId: message.sessionId,
            requestId: message.requestId,
            message: 'boot failed on purpose',
          });
          return;
        }
        const cold = device.status === 'shutdown';
        device.status = 'booted';
        Journal.write(
          `boot ${device.id} h264=${message.payload.acceptH264 === true} extras=${Object.keys(message.payload)
            .filter((key) => key !== 'deviceId' && key !== 'acceptH264')
            .join(',')}`,
        );
        socket.deliver({
          type: 'device:ready',
          sessionId: message.sessionId,
          requestId: message.requestId,
          payload: { deviceId: device.id, cold },
        });
        if (device.id === 'DEVICE-B') socket.deliver(this.postures(message.sessionId));
        socket.deliver(this.frame(4, [9, 9]));
        socket.deliver(this.frame(3, [0, 0, 0, 1, 0x27]));
        socket.deliver(this.frame(1, [0, 0, 0, 1, 0x21]));
        socket.deliver(this.frame(1, [0, 0, 0, 1, 0x22]));
        return;
      }
      case 'input:touch:start':
      case 'input:touch:move':
        Journal.write(`${message.type} ${message.payload.x},${message.payload.y}`);
        return;
      case 'input:touch:cancel':
        Journal.write(message.type);
        return;
      case 'input:type':
        Journal.write(`${message.type} ${JSON.stringify(message.payload)}`);
        if (message.payload.text === 'refuse')
          socket.deliver({
            type: 'input:type-error',
            sessionId: message.sessionId,
            requestId: message.requestId,
            reason: 'channel-unavailable',
            message: 'input channel not ready',
          });
        else socket.deliver({ type: 'input:type-done', sessionId: message.sessionId, requestId: message.requestId });
        socket.deliver(this.frame(1, [0, 0, 0, 1, 0x23]));
        return;
      case 'input:touch:end':
      case 'input:key':
      case 'input:button':
        Journal.write(`${message.type} ${JSON.stringify(message.payload)}`);
        if (message.payload.name === 'turn')
          socket.deliver({ type: 'session:chrome', sessionId: message.sessionId, payload: { streamRotation: 90 } });
        if (message.payload.name === 'frame')
          socket.deliver({
            type: 'session:chrome',
            sessionId: message.sessionId,
            payload: {
              framePng: 'iVBORw0KGgoBODY',
              compositeWidth: 1040,
              compositeHeight: 1424,
              screenRect: { x: 52, y: 40, width: 932, height: 1356 },
              screenCornerRadius: 118,
              screenCornerRadii: { topLeft: 16, topRight: 118, bottomRight: 118, bottomLeft: 16 },
              scaleBasis: 1856,
            },
          });
        if (message.payload.name === 'torn-frame')
          socket.deliver({
            type: 'session:chrome',
            sessionId: message.sessionId,
            payload: {
              framePng: 'iVBORw0KGgoTORN',
              compositeWidth: 100,
              compositeHeight: 100,
              screenRect: { x: 50, y: 0, width: 80, height: 50 },
            },
          });
        if (message.payload.name === 'refuse')
          socket.deliver({
            type: 'input:error',
            sessionId: message.sessionId,
            requestId: message.requestId,
            reason: 'channel-unavailable',
          });
        else socket.deliver({ type: 'input:done', sessionId: message.sessionId, requestId: message.requestId });
        socket.deliver(this.frame(1, [0, 0, 0, 1, 0x23]));
        return;
      case 'input:rotate':
        Journal.write(`${message.type} ${message.payload.direction}`);
        socket.deliver({
          type: 'session:chrome',
          sessionId: message.sessionId,
          payload: { streamRotation: message.payload.direction === 'clockwise' ? 90 : 270 },
        });
        return;
      case 'input:posture':
        Journal.write(`${message.type} ${message.payload.postureId}`);
        if (message.payload.postureId !== 'stuck') this.posture = message.payload.postureId;
        socket.deliver({ type: 'session:chrome', sessionId: message.sessionId, payload: {} });
        socket.deliver(this.postures(message.sessionId));
        return;
      case 'device:shutdown':
        Journal.write(`shutdown ${message.payload.deviceId}`);
        device.status = 'shutdown';
        socket.deliver({
          type: 'device:shutdown-done',
          sessionId: message.sessionId,
          requestId: message.requestId,
          payload: { deviceId: device.id },
        });
        return;
      case 'session:leave':
        Journal.write(`leave ${message.sessionId}`);
        this.holders.delete(message.sessionId);
        return;
      default:
        Journal.write(`unknown ${message.type}`);
    }
  }
}
