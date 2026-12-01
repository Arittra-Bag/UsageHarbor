'use strict';

const { parentPort, workerData } = require('node:worker_threads');
const { createImporter } = require('./index.cjs');

let waiting = null;
parentPort.on('message', (message) => {
  if (message?.type !== 'ack' || !waiting) return;
  const { resolve, reject } = waiting;
  waiting = null;
  if (message.error) reject(new Error(message.error));
  else resolve();
});

// Each batch waits for the parent's ack, which comes after the parent stored it.
function commit(batch) {
  return new Promise((resolve, reject) => {
    waiting = { resolve, reject };
    parentPort.postMessage({ type: 'batch', batch });
  });
}

const importer = createImporter({ ...workerData, commit });
importer.runOnce((progress) => parentPort.postMessage({ type: 'progress', progress }))
  .then((summary) => parentPort.postMessage({ type: 'done', summary }))
  .catch((error) => parentPort.postMessage({ type: 'error', message: String(error?.message || error) }));
