'use strict';

function withLoginNameHelp(steps, host) {
  if (host.includes('@')) return steps;
  return [...(steps ?? []), {
    text: `By default, ssh logs in with this computer's user name. If the server uses a different name, type name@${host}.`,
  }];
}

module.exports = { withLoginNameHelp };
