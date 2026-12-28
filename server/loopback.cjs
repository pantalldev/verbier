// Loaded into every app before its own code.
// An app with no shutdown handler of its own would be killed before its coverage is written.
process.on('SIGTERM', () => {
  if (process.listenerCount('SIGTERM') === 1) process.exit(0);
});

// "listen on every network" becomes "listen on this computer".
const { Server } = require('node:net');
const listen = Server.prototype.listen;
Server.prototype.listen = function (...args) {
  if (args[0] !== null && typeof args[0] === 'object') {
    if (args[0].port !== undefined) args[0] = { ...args[0], host: '127.0.0.1' };
  } else if (args[0] === undefined || typeof args[0] === 'function' || /^\d+$/.test(String(args[0]))) {
    const done = args.find((a) => typeof a === 'function');
    args = [
      { port: Number(typeof args[0] === 'function' ? 0 : (args[0] ?? 0)), host: '127.0.0.1' },
      ...(done ? [done] : []),
    ];
  }
  return listen.apply(this, args);
};
