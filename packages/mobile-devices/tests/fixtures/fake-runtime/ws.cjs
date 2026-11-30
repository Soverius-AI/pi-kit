'use strict';
const { EventEmitter } = require('node:events');

class WebSocket extends EventEmitter {
  constructor(url) {
    super();
    this.url = url;
    this.readyState = 0;
    setImmediate(() => {
      const relay = globalThis.__fakeRelay;
      if (!relay) {
        this.readyState = 3;
        this.emit('error', new Error('no relay'));
        return;
      }
      this.readyState = 1;
      relay.accept(this);
      this.emit('open');
    });
  }

  send(text) {
    setImmediate(() => globalThis.__fakeRelay?.receive(this, JSON.parse(text)));
  }

  deliver(message) {
    if (this.readyState !== 1) return;
    if (Buffer.isBuffer(message)) this.emit('message', message, true);
    else this.emit('message', Buffer.from(JSON.stringify(message)), false);
  }

  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    globalThis.__fakeRelay?.drop(this);
    setImmediate(() => this.emit('close', 1000));
  }
}

module.exports = WebSocket;
module.exports.WebSocket = WebSocket;
