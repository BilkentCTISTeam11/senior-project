'use strict';
/** `node --require` preload for a child API of a test: whatever address the server asks for, it listens on loopback only. */
const { Server } = require('node:net');
const listen = Server.prototype.listen;
Server.prototype.listen = function loopback(...args) {
  if (typeof args[0] === 'number') {
    const rest = args.slice(1).filter((a) => typeof a !== 'string');
    return listen.call(this, args[0], '127.0.0.1', ...rest);
  }
  if (args[0] && typeof args[0] === 'object' && 'port' in args[0])
    return listen.call(this, { ...args[0], host: '127.0.0.1' }, ...args.slice(1));
  return listen.apply(this, args);
};
