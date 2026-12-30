// The helper. Keeps a list of Claude Code sessions and whether each one is working,
// finished or waiting. Scout asks it for that list. It only answers programs on this
// computer, and it only shares folder names and states, never prompts or replies.
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), { spawn } = require('child_process');
const PORT = +process.env.SCOUT_PORT || 47615, VERSION = 4;
const PROJECTS = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
const STALE = 20 * 60e3, QUIT_AFTER = 12 * 3600e3;

// sessions: id -> { state, at, rev, since, title, vscode, file }
const sessions = new Map(), offsets = new Map();
let seq = 1, waiting = [], lastSeen = Date.now();

const ENDED = ['finished', 'question'];
const view = () => ({ app: 'scout', version: VERSION, seq, now: Date.now(),
  sessions: [...sessions].filter(([, s]) => s.state).map(([id, s]) => ({ id, state: s.state, rev: s.rev, since: s.since, title: s.title, vscode: s.vscode, seen: !!s.seen, agents: ENDED.includes(s.state) ? s.agents : 0 })) });
const reply = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
function changed() { seq++; const w = waiting; waiting = []; for (const f of w) f(); }

function note(id, info) {
  let s = sessions.get(id);
  if (!s) sessions.set(id, (s = { state: '', at: 0, rev: 0, since: 0, title: 'Claude Code', vscode: false, agents: 0, launched: new Set(), auto: false }));
  // The folder that's open in VS Code. Claude can move into other folders, so keep the first one.
  const folder = info.root ? String(info.root).replace(/^\/([a-z])\//i, '$1:/') : s.folder || info.cwd;
  if (folder) { s.folder = String(folder); s.title = s.folder.split(/[\\/]/).filter(Boolean).pop() || s.title; }
  if (info.vscode) s.vscode = true;
  if (info.file) s.file = info.file;
  return s;
}
// `at` is when it really happened. Reports can arrive out of order, so older ones are dropped.
function set(id, state, at, info = {}) {
  const s = note(id, info);
  lastSeen = Date.now();
  if (at < s.at) return;
  s.at = at;
  if (s.state === state) return;
  if (ENDED.includes(state) && ENDED.includes(s.state)) return; // same ending, reported twice
  // Agents reporting back wake Claude up by themselves. That isn't you sending a prompt.
  if (state === 'working' && ENDED.includes(s.state)) s.auto = s.agents > 0;
  s.state = state; s.since = at; s.rev = ++seq; s.seen = false;
  s.watcher?.kill(); s.watcher = null;
  if (s.vscode && ['finished', 'question', 'permission'].includes(state)) watchFor(s);
  changed();
}
// Claude's turn is over. If agents are still working, it will carry on when they report back.
function end(id, state, at, info, agents) {
  const s = note(id, info);
  if (at < s.at) return;
  const n = agents ?? s.launched.size, again = ENDED.includes(s.state);
  const news = s.agents !== n; s.agents = n;
  if (again) { s.at = at; if (news) changed(); return; }
  set(id, state, at, info);
  // One agent of several came back: not worth interrupting you for. Wait for the last one.
  if (n && s.auto) { s.seen = true; s.watcher?.kill(); s.watcher = null; changed(); }
}
// Notice when you look at that VS Code window, so Scout doesn't tell you what you've already
// seen. It runs only while something is waiting for you. Windows only for now.
function watchFor(s) {
  const cmd = process.env.SCOUT_WAIT_CMD || (process.platform === 'win32' && 'powershell.exe');
  if (!cmd) return;
  const rev = s.rev, args = process.env.SCOUT_WAIT_CMD ? [] : ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'open.ps1')];
  const p = spawn(cmd, args, { env: { ...process.env, SCOUT_FOLDER: s.title, SCOUT_WAIT: '1' }, cwd: __dirname, stdio: 'ignore', windowsHide: true });
  s.watcher = p;
  p.on('error', () => {});
  p.on('exit', c => { if (s.watcher === p) s.watcher = null; if (c === 0 && s.rev === rev) { s.seen = true; changed(); } });
}
process.on('exit', () => { for (const s of sessions.values()) s.watcher?.kill(); });

function onEvent(e) {
  if (!e || typeof e.session !== 'string') return;
  const info = { cwd: e.cwd, root: e.root, vscode: e.vscode, file: e.transcript }, at = +e.at || Date.now();
  note(e.session, info);
  if (e.sub) return; // helpers that Claude starts don't count as you waiting
  switch (e.event) {
    case 'UserPromptSubmit': set(e.session, 'working', at, info); if (!e.auto) sessions.get(e.session).auto = false; return;
    case 'PreToolUse': return set(e.session, /^(AskUserQuestion|ExitPlanMode)$/.test(e.tool) ? 'question' : 'working', at, info);
    case 'PermissionRequest': return /^(AskUserQuestion|ExitPlanMode)$/.test(e.tool) ? undefined : set(e.session, 'permission', at, info);
    case 'Notification': return e.notice === 'permission_prompt' && sessions.get(e.session).state === 'working' ? set(e.session, 'permission', at, info) : undefined;
    case 'Stop': return end(e.session, e.asks ? 'question' : 'finished', at, info, e.agents);
    case 'SessionEnd': { // keep a finished one, so you still hear about it
      const s = sessions.get(e.session);
      if (s.agents) { s.agents = 0; changed(); }
      if (ENDED.includes(s.state)) s.at = Math.max(s.at, at); else set(e.session, 'stopped', at, info);
    }
  }
}

// Backup: Claude Code also writes each session to a log file. In VS Code on Windows the
// "prompt sent" signal sometimes never comes, and stopping Claude yourself sends no signal.
function onLine(id, file, line) {
  let d; try { d = JSON.parse(line); } catch { return; }
  if (d.isSidechain || d.isMeta || !d.message) return;
  const at = Date.parse(d.timestamp) || Date.now(), c = d.message.content;
  if (Date.now() - at > 10 * 60e3) return; // copied from an older session
  const info = { cwd: d.cwd, file, vscode: /vscode/i.test(d.entrypoint || '') };
  const parts = Array.isArray(c) ? c : [{ type: 'text', text: String(c ?? '') }];
  const text = parts.filter(p => p.type === 'text').map(p => p.text).join('\n').trim();
  const s = sessions.get(id);
  // Keep our own count of background agents too, for versions of Claude Code that don't list them.
  if (d.toolUseResult?.status === 'async_launched') note(id, info).launched.add(d.toolUseResult.agentId);
  for (const m of text.matchAll(/<task-id>([^<]+)<\/task-id>/g)) s?.launched.delete(m[1].trim());
  if (d.type === 'user') {
    if (/^\[Request interrupted by user/.test(text)) return set(id, 'stopped', at, info);
    if (parts.some(p => p.type === 'tool_result')) { if (s && ['permission', 'question'].includes(s.state)) set(id, 'working', at, info); return; }
    const human = d.origin ? d.origin.kind === 'human' : text && !/^<(command|local-command|task-notification|bash)/.test(text);
    if (human) { set(id, 'working', at, info); sessions.get(id).auto = false; }
  } else if (d.type === 'assistant') {
    const over = d.isApiErrorMessage || (d.message.stop_reason === 'end_turn' && text);
    const state = !d.isApiErrorMessage && /[?？]["'”’)\]*_]*$/.test(text) ? 'question' : 'finished';
    // Claude's own signal knows more, so let it go first. Once it's in, this one is too old to count.
    if (over) setTimeout(() => end(id, state, at, info), 1500);
  }
}
function readNew(file) {
  let size; try { size = fs.statSync(file).size; } catch { return; }
  const from = offsets.get(file) ?? 0;
  if (size <= from) { if (size < from) offsets.set(file, size); return; }
  let buf;
  try { const fd = fs.openSync(file, 'r'); buf = Buffer.alloc(Math.min(size - from, 8e6)); const n = fs.readSync(fd, buf, 0, buf.length, from); fs.closeSync(fd); buf = buf.subarray(0, n); } catch { return; }
  const end = buf.lastIndexOf(10);
  if (end < 0) { if (buf.length >= 8e6) offsets.set(file, from + buf.length); return; } // wait for the rest of the line
  offsets.set(file, from + end + 1);
  const id = path.basename(file, '.jsonl');
  for (const l of buf.subarray(0, end).toString('utf8').split('\n')) if (l) onLine(id, file, l);
  if (size > from + end + 1 && buf.length >= 8e6) readNew(file);
}
// Only <projects>/<folder>/<session>.jsonl. Deeper files belong to Claude's own helpers.
function scan(first) {
  let dirs = []; try { dirs = fs.readdirSync(PROJECTS, { withFileTypes: true }).filter(d => d.isDirectory()); } catch { return; }
  for (const d of dirs) {
    let files = []; try { files = fs.readdirSync(path.join(PROJECTS, d.name)); } catch { continue; }
    for (const f of files) if (f.endsWith('.jsonl')) {
      const p = path.join(PROJECTS, d.name, f);
      if (first) { try { offsets.set(p, fs.statSync(p).size); } catch {} } else readNew(p);
    }
  }
}
scan(true);
function watch() {
  try {
    const timers = new Map();
    fs.watch(PROJECTS, { recursive: true }, (_e, name) => {
      if (!name || !/^[^\\/]+[\\/][^\\/]+\.jsonl$/.test(name)) return;
      const p = path.join(PROJECTS, name);
      clearTimeout(timers.get(p)); timers.set(p, setTimeout(() => { timers.delete(p); readNew(p); }, 100));
    }).on('error', () => setTimeout(watch, 30e3));
  } catch { setTimeout(watch, 30e3); }
}
watch();
setInterval(() => scan(false), 5000); // in case the computer misses a file change
setInterval(() => {
  for (const [id, s] of sessions) {
    let touched = s.at; try { touched = Math.max(touched, fs.statSync(s.file).mtimeMs); } catch {}
    const quiet = Date.now() - touched;
    if (s.state === 'working' && quiet > STALE) set(id, 'stopped', Date.now());
    if (s.agents && ENDED.includes(s.state) && quiet > STALE) { // agents keep their own logs
      const dir = path.join(path.dirname(s.file || ''), id, 'subagents');
      let last = 0; try { for (const f of fs.readdirSync(dir)) last = Math.max(last, fs.statSync(path.join(dir, f)).mtimeMs); } catch {}
      if (Date.now() - last > STALE) { s.agents = 0; s.launched.clear(); changed(); }
    }
    if (s.state !== 'working' && quiet > 6 * 3600e3) { s.watcher?.kill(); sessions.delete(id); changed(); }
  }
  if (Date.now() - lastSeen > QUIT_AFTER) process.exit(0);
}, 60e3);

// Bring VS Code to the front. If that fails, Scout opens the link instead, and Chrome asks first.
function open(id, res) {
  const s = sessions.get(id);
  if (!s?.folder) return reply(res, 200, { ok: false });
  const url = 'vscode://file/' + s.folder.replace(/\\/g, '/').replace(/^\//, '').split('/').map(encodeURIComponent).join('/').replace(/^([a-z])%3A/i, '$1:');
  const done = ok => { if (!res.writableEnded) reply(res, 200, { ok, url }); };
  const [cmd, ...args] = process.platform === 'win32'
    ? ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'open.ps1')]
    : process.platform === 'darwin' ? ['open', '-a', 'Visual Studio Code', s.folder] : ['code', s.folder];
  const p = spawn(cmd, args, { env: { ...process.env, SCOUT_FOLDER: s.title }, cwd: __dirname, stdio: 'ignore', windowsHide: true, timeout: 8000 });
  p.on('error', () => done(false)); p.on('exit', c => done(c === 0));
}

const server = http.createServer((req, res) => {
  // Websites can't add this header without permission, which is never given, so they can't
  // read this. The other two checks stop a site from pretending to be this computer.
  const { host = '', origin } = req.headers;
  if (req.headers['x-scout'] !== '1' || !/^(127\.0\.0\.1|localhost):\d+$/.test(host) || (origin && !origin.startsWith('chrome-extension://'))) return reply(res, 403, {});
  const url = new URL(req.url, 'http://x');
  if (req.method === 'GET' && url.pathname === '/state') {
    if (+url.searchParams.get('since') !== seq) return reply(res, 200, view());
    // Nothing new: hold the line for up to 20 seconds so changes arrive right away.
    const done = () => { clearTimeout(t); waiting = waiting.filter(f => f !== done); if (!res.writableEnded) reply(res, 200, view()); };
    const t = setTimeout(done, 20e3); waiting.push(done); res.on('close', () => { clearTimeout(t); waiting = waiting.filter(f => f !== done); });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/open') return open(url.searchParams.get('id'), res);
  if (req.method === 'POST' && (url.pathname === '/event' || url.pathname === '/quit') && !origin) {
    let body = '';
    req.on('data', d => { body += d; if (body.length > 1e5) req.destroy(); });
    req.on('end', () => {
      if (url.pathname === '/quit') { reply(res, 200, {}); return setTimeout(() => process.exit(0), 50); }
      try { onEvent(JSON.parse(body)); } catch {}
      reply(res, 200, {});
    });
    return;
  }
  reply(res, 404, {});
});
server.on('error', () => process.exit(0)); // another copy is already running
server.listen(PORT, '127.0.0.1');
