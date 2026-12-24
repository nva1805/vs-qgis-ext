// @ts-check
// Lõi nhẹ: chạy trong worker_thread, nói cùng giao thức với engine/server.py nhưng chỉ xem.
const { parentPort, workerData } = require('worker_threads');
const { setLanguage, t } = require('../l10n');
const { Session } = require('./session');

const port = /** @type {import('worker_threads').MessagePort} */ (parentPort);
setLanguage(workerData.lang);
/** @type {Map<string, Session>} */
const sessions = new Map();

port.on('message', async ({ id, doc, op, args }) => {
  const send = (/** @type {any} */ msg, /** @type {Uint8Array|undefined} */ bin) => port.postMessage({ msg, bin }, bin ? [/** @type {ArrayBuffer} */ (bin.buffer)] : []);
  try {
    let result;
    if (op === 'language') setLanguage(args.code);
    else if (op === 'session.close') { sessions.get(doc)?.close(); sessions.delete(doc); } else if (op === 'session.open') {
      sessions.get(doc)?.close();
      const s = new Session((ev, data, bin) => send({ ev, doc, ...data }, bin));
      sessions.set(doc, s);
      result = await s.open(args);
    } else {
      const s = sessions.get(doc);
      /** @type {any} */
      const fn = s && /** @type {any} */ (s)['op_' + op];
      if (!fn) throw new Error(s ? t('This function needs QGIS. Light mode is view-only.') : t('The project is not open'));
      result = await fn.call(s, args || {});
    }
    send({ id, ok: true, result }, undefined);
  } catch (e) {
    send({ id, ok: false, error: e instanceof Error ? e.message : String(e) }, undefined);
  }
});
port.postMessage({ msg: { ev: 'ready' } });
