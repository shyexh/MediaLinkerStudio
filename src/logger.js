import fs from 'node:fs';
import path from 'node:path';

const MAX = 2000;
let buffer = [];
let seq = 0;
const subscribers = new Set();
let logDir = null;
let logFile = null;
let fileEnabled = false;

export function initLogger(dir, enabled = true) {
  logDir = dir;
  fs.mkdirSync(dir, { recursive: true });
  logFile = path.join(dir, 'medialinker.log');
  fileEnabled = enabled;
}

const LEVELS = { debug: 0, info: 1, warn: 2, error: 3 };
let level = 'info';

export function setLogLevel(l) { level = LEVELS[l] === undefined ? 'info' : l; }

export function log(lv, tag, msg, extra) {
  if (LEVELS[lv] === undefined) lv = 'info';
  if (LEVELS[lv] < LEVELS[level]) return;
  const item = {
    id: ++seq,
    ts: new Date().toISOString(),
    level: lv,
    tag,
    msg: String(msg),
    extra: extra === undefined ? null : safe(extra),
  };
  buffer.push(item);
  if (buffer.length > MAX) buffer.shift();
  for (const fn of subscribers) { try { fn(item); } catch { /* ignore */ } }
  const line = `[${item.ts}] [${lv.toUpperCase()}] [${tag}] ${item.msg}${item.extra ? ' ' + JSON.stringify(item.extra) : ''}\n`;
  if (lv !== 'debug') process.stdout.write(line);
  if (fileEnabled && logFile) {
    try { fs.appendFileSync(logFile, line); } catch { /* ignore */ }
  }
}

function safe(v) {
  try { return JSON.parse(JSON.stringify(v, (k, val) => typeof val === 'bigint' ? String(val) : val)); }
  catch { return String(v); }
}

export function getLogs(since = 0, limit = 500) {
  return buffer.filter(i => i.id > since).slice(-limit);
}

export function clearLogs() { buffer = []; }

export function subscribe(fn) {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

export function getLogFile() { return logFile; }
