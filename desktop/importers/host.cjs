'use strict';

const path = require('node:path');
const { Worker } = require('node:worker_threads');

let running = null;

// Runs the importers in a worker thread. onBatch({ rows, states, limits }) runs in this thread and must store
// the batch before returning: the worker reads on only after the ack. A second call while one runs gets the same run.
function runImport({ home, env, platform, state = {}, enabled = {}, only, extraRoots, copied = {}, onBatch, onProgress }) {
  if (running) return running;
  running = new Promise((resolve, reject) => {
    // Packaged builds unpack the importers next to app.asar, because a worker reads its script from disk.
    const folder = __dirname.replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked');
    const worker = new Worker(path.join(folder, 'worker.cjs'), {
      workerData: { home, env: { ...env }, platform, state, enabled, only, extraRoots, copied },
    });
    let settled = false;
    const finish = (error, summary) => {
      if (settled) return;
      settled = true;
      worker.terminate();
      if (error) reject(error);
      else resolve(summary);
    };
    worker.on('message', (message) => {
      if (message.type === 'batch') {
        try {
          onBatch(message.batch);
        } catch (error) {
          // No ack: the worker stops and no offset past this batch is ever saved.
          finish(error);
          return;
        }
        worker.postMessage({ type: 'ack' });
      } else if (message.type === 'progress') {
        try {
          onProgress?.(message.progress);
        } catch {
          // Progress is cosmetic. A failing listener must not stop the import.
        }
      } else if (message.type === 'done') {
        finish(null, message.summary);
      } else if (message.type === 'error') {
        finish(new Error(message.message));
      }
    });
    worker.on('error', (error) => finish(error));
    worker.on('exit', (code) => finish(new Error(`The import worker stopped (code ${code}).`)));
  }).finally(() => {
    running = null;
  });
  return running;
}

module.exports = { runImport };
