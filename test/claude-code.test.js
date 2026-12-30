// Tests the Claude Code side: setup, the helper, and what Scout shows for it.
const { chromium } = require('playwright'), http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync, spawn } = require('child_process');
const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'scout test ')), '.claude'), bin = path.join(dir, '../bin'), env = { ...process.env, CLAUDE_CONFIG_DIR: dir, PATH: bin + ':' + process.env.PATH, SCOUT_WAIT_CMD: path.join(bin, 'wait') };
const SRC = path.join(__dirname, '../scout/claude-code'), EXT = path.join(__dirname, '../scout'), SHOTS = path.join(__dirname, 'shots');
const W = ms => new Promise(r => setTimeout(r, ms)); let fails = 0;
const ok = (n, c, x = '') => { console.log(c ? 'PASS' : 'FAIL', n, c ? '' : JSON.stringify(x)); if (!c) fails++; };
const setup = (...a) => spawnSync('node', [path.join(SRC, 'setup.js'), ...a], { env, encoding: 'utf8' });
const hook = (o, vs = true) => spawnSync('node', [path.join(dir, 'scout/hook.js')], { env: { ...env, CLAUDE_CODE_ENTRYPOINT: vs ? 'claude-vscode' : 'cli' }, input: JSON.stringify(o), encoding: 'utf8' });
const get = (headers = { 'x-scout': '1' }) => new Promise(r => http.get({ host: '127.0.0.1', port: 47615, path: '/state', headers }, s => { let b = ''; s.on('data', d => b += d).on('end', () => r({ code: s.statusCode, ...JSON.parse(b) })); }).on('error', () => r({})));
const state = async id => (await get()).sessions?.find(s => s.id === id);
const E = (hook_event_name, session_id = 'a', more = {}) => ({ hook_event_name, session_id, cwd: '/home/me/My Site', transcript_path: path.join(dir, 'projects/p/' + session_id + '.jsonl'), ...more });
const log = (id, o) => fs.appendFileSync(path.join(dir, 'projects/p', id + '.jsonl'), JSON.stringify({ timestamp: new Date().toISOString(), cwd: '/home/me/Other', entrypoint: 'claude-vscode', ...o }) + '\n');
(async () => {
  fs.mkdirSync(path.join(dir, 'projects/p'), { recursive: true }); fs.mkdirSync(SHOTS, { recursive: true });
  // stands in for VS Code: writes down what it was asked to open, and fails if told to
  fs.mkdirSync(bin); fs.writeFileSync(path.join(bin, 'code'), `#!/bin/sh\necho "$1" >> "${bin}/opened"\ntest ! -e "${bin}/fail"\n`, { mode: 0o755 });
  // stands in for noticing that you're looking at VS Code: true while the file 'front' exists
  fs.writeFileSync(path.join(bin, 'wait'), `#!/bin/sh\nwhile ! test -e "${bin}/front"; do sleep 0.1; done\n`, { mode: 0o755 });
  const mine = { model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } }, file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, JSON.stringify(mine));
  const out = setup(); ok('setup', /^Done/.test(out.stdout), out);
  let s = JSON.parse(fs.readFileSync(file)); ok('keeps other settings', s.model === 'opus' && s.hooks.Stop[0].hooks[0].command === 'echo mine' && s.hooks.Stop.length === 2, s);
  setup(); s = JSON.parse(fs.readFileSync(file)); ok('running it twice adds nothing', s.hooks.Stop.length === 2 && s.hooks.PreToolUse.length === 1, s);
  ok('backup kept', JSON.parse(fs.readFileSync(file + '.before-scout')).hooks.Stop.length === 1);
  // Windows won't let you delete a folder that a running program was started from
  const where = () => { const pid = spawnSync('pgrep', ['-f', 'scout/server.js'], { encoding: 'utf8' }).stdout.trim().split('\n').pop(); return fs.readlinkSync(`/proc/${pid}/cwd`); };
  if (process.platform === 'linux') ok('helper keeps no folder of yours busy', where() === fs.realpathSync(path.join(dir, 'scout')), where());
  ok('websites are refused', (await get({})).code === 403 && (await get({ 'x-scout': '1', origin: 'https://evil.com' })).code === 403 && (await get({ 'x-scout': '1', host: 'evil.com:47615' })).code === 403);

  const ctx = await chromium.launchPersistentContext('', { headless: false, viewport: { width: 900, height: 600 }, args: ['--disable-extensions-except=' + EXT, '--load-extension=' + EXT] });
  await ctx.route('https://example.com/**', r => r.fulfill({ contentType: 'text/html', body: '<title>x</title><h1 style="font:28px Georgia;margin:40px">Some other website</h1>' }));
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker'); sw.on('console', m => console.log('SW', m.text()));
  const pg = await ctx.newPage(); await pg.goto('https://example.com/'); await W(1500);
  const C = id => sw.evaluate(i => code[i], id), linked = () => sw.evaluate(() => linked), shot = n => pg.screenshot({ path: path.join(SHOTS, n + '.png') });
  ok('Scout connects', await linked());
  // added to a page twice at once (right after an install): the first copy must not come back
  const copies = () => pg.evaluate(() => [...document.documentElement.children].filter(e => e.tagName === 'DIV').length);
  await sw.evaluate(async () => { const t = (await chrome.tabs.query({ url: 'https://example.com/*' }))[0].id; await Promise.all([1, 2, 3].map(() => chrome.scripting.executeScript({ target: { tabId: t }, files: ['buddy.js'] }))); }); await W(500);
  ok('only one Scout on a page', await copies() === 1, await copies());
  const h = hook(E('UserPromptSubmit')); ok('hook prints nothing', h.stdout === '' && h.status === 0, h);
  await W(600); ok('working', (await C('a'))?.state === 'working', await C('a')); await shot('code-1-working');
  hook(E('PreToolUse', 'a', { tool_name: 'Bash' })); hook(E('Stop', 'a', { agent_id: 'x' })); await W(400); ok('a helper finishing is ignored', (await C('a')).state === 'working');
  hook(E('Stop', 'a', { last_assistant_message: 'All done.' })); await W(700); ok('finished', (await C('a')).alert === 'finished' && (await C('a')).title === 'My Site in VS Code', await C('a')); await shot('code-2-finished');
  // already looking at VS Code
  const front = on => on ? fs.writeFileSync(path.join(bin, 'front'), '') : fs.rmSync(path.join(bin, 'front'), { force: true });
  const focus = on => sw.evaluate(on => { self.realFocus ||= chrome.windows.getLastFocused; chrome.windows.getLastFocused = on ? realFocus : async () => ({ focused: false }); }, on);
  front(true); await W(500); ok('looking at VS Code clears the bubble', !(await C('a')).alert && (await C('a')).state === 'finished', await C('a')); front(false);
  await focus(false); hook(E('UserPromptSubmit')); front(true); hook(E('Stop')); await W(4000); ok('stayed in VS Code: nothing is said', !(await C('a')).alert && (await C('a')).seen, await C('a'));
  front(false); await focus(true); await sw.evaluate(() => run(publish)); await W(300); ok('nor when you come back to Chrome', !(await C('a')).alert); await shot('code-4-seen');
  await focus(false); hook(E('UserPromptSubmit')); hook(E('Stop')); await W(1500); ok('in another app: waits a moment', !(await C('a')).alert); await W(2300); ok('then keeps the bubble for you', (await C('a')).alert === 'finished', await C('a')); await focus(true);
  hook(E('UserPromptSubmit')); await W(400); ok('no watcher left while working', !spawnSync('pgrep', ['-f', 'bin/wait'], { encoding: 'utf8' }).stdout); hook(E('Stop')); await W(600);
  // the button: click it for real, wherever it is inside the closed bubble
  const cdp = await ctx.newCDPSession(pg), click = async text => {
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true }); let hit; const tx = n => (n.nodeValue || '') + (n.children || []).map(tx).join('');
    (function w(n) { if (n.nodeName === 'BUTTON' && tx(n) === text) hit = n; [...(n.children || []), ...(n.shadowRoots || [])].forEach(w); })(root); if (!hit) return false;
    const { model: { content: q } } = await cdp.send('DOM.getBoxModel', { nodeId: hit.nodeId }); await pg.mouse.click((q[0] + q[2]) / 2, (q[1] + q[5]) / 2); await W(900); return true; };
  const opened = () => fs.readFileSync(path.join(bin, 'opened'), 'utf8').trim().split('\n');
  ok('Go to VS Code opens the folder', await click('Go to VS Code') && opened().pop() === '/home/me/My Site'); ok('and closes the bubble', !(await C('a')).alert && !(await C('a')).opening, await C('a'));
  hook(E('Stop', 't', { last_assistant_message: 'ok' }), false); await W(600); ok('terminal sessions say Got it', await click('Got it') && !(await C('t')).alert, await C('t'));
  fs.writeFileSync(path.join(bin, 'fail'), ''); hook(E('UserPromptSubmit')); hook(E('Stop')); await W(600);
  await sw.evaluate(() => { const real = chrome.tabs.update; self.links = []; chrome.tabs.update = (id, o) => { links.push(o.url); return real(id, o); }; });
  await click('Go to VS Code'); const links = await sw.evaluate(() => links);
  ok('uses a link if that fails', links[0] === 'vscode://file/home/me/My%20Site', links); ok('page stays put', pg.url() === 'https://example.com/' && await pg.evaluate(() => document.body.innerText.includes('Some other website')), pg.url());
  fs.rmSync(path.join(bin, 'fail'));
  hook(E('UserPromptSubmit')); await W(500); ok('new prompt clears it', (await C('a')).alert === null);
  hook(E('PermissionRequest', 'a', { tool_name: 'Bash' })); await W(500); ok('permission', (await C('a')).alert === 'permission', await C('a')); await shot('code-3-permission');
  log('a', { type: 'user', message: { content: [{ type: 'tool_result', content: 'x' }] } }); await W(700); ok('approved, working again', (await C('a')).state === 'working', await C('a'));
  hook(E('Stop', 'a', { last_assistant_message: 'Which one do you want?' })); await W(500); ok('question', (await C('a')).alert === 'question');
  // VS Code on Windows: no "prompt sent" signal, only the log
  log('b', { type: 'user', origin: { kind: 'human' }, message: { content: [{ type: 'text', text: '<ide_opened_file>x</ide_opened_file>' }, { type: 'text', text: 'fix it' }] } }); await W(900);
  ok('log alone shows working', (await C('b'))?.state === 'working' && (await C('b')).app === 'VS Code', await C('b'));
  log('b', { type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } }); await W(700); ok('stopping Claude yourself is silent', (await C('b')).state === 'stopped' && !(await C('b')).alert, await C('b'));
  log('b', { type: 'user', origin: { kind: 'human' }, message: { content: 'again' } }); await W(500); log('b', { type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Fixed.' }] } }); await W(2500); const rev = (await C('b')).rev;
  hook(E('Stop', 'b')); await W(500); ok('finish reported twice alerts once', (await C('b')).alert === 'finished' && (await C('b')).rev === rev, await C('b'));
  // background agents
  const bg = (...st) => ({ background_tasks: [{ id: 'z', type: 'shell', status: 'running' }, ...st.map((status, i) => ({ id: 'g' + i, type: 'subagent', status }))] });
  const busyNow = () => sw.evaluate(async () => viewFor(-1, await settings()).working);
  await sw.evaluate(() => { for (const id in code) clearCode(id); return run(publish); });
  hook(E('UserPromptSubmit', 'g', { prompt: 'go' })); hook(E('Stop', 'g', bg('running', 'running', 'running'))); await W(700);
  ok('agents still working: an update, not finished', (await C('g')).alert === 'finished' && (await C('g')).agents === 3, await C('g')); await shot('code-5-agents');
  await sw.evaluate(() => { clearCode('g'); return run(publish); }); await W(500); ok('stays busy after you close it', await busyNow()); await shot('code-6-agents-busy');
  hook(E('UserPromptSubmit', 'g', { prompt: '<task-notification>x' })); await W(300); hook(E('Stop', 'g', bg('running', 'running', 'completed'))); await W(700);
  ok('one agent back: busy and quiet', !(await C('g')).alert && (await C('g')).agents === 2 && await busyNow(), await C('g'));
  hook(E('PreToolUse', 'g', { tool_name: 'Read' })); await W(300); hook(E('Stop', 'g', bg())); await W(700);
  ok('last agent back: finished', (await C('g')).alert === 'finished' && (await C('g')).agents === 0 && !(await busyNow()), await C('g'));
  hook(E('UserPromptSubmit', 'g', { prompt: 'more' })); hook(E('Stop', 'g', bg('running'))); await W(500); hook(E('UserPromptSubmit', 'g', { prompt: 'and this' })); hook(E('Stop', 'g', bg('running'))); await W(700);
  ok('your own prompt still gets an answer', (await C('g')).alert === 'finished' && (await C('g')).agents === 1, await C('g')); hook(E('SessionEnd', 'g')); await W(500); ok('closing the session ends it', !(await busyNow()));
  // older Claude Code: count agents from the log
  log('k', { type: 'user', origin: { kind: 'human' }, message: { content: 'go' } }); log('k', { type: 'user', toolUseResult: { status: 'async_launched', agentId: 'q1' }, message: { content: [{ type: 'tool_result', content: 'x' }] } });
  log('k', { type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Started.' }] } }); await W(2600); ok('counts agents from the log', (await C('k')).agents === 1 && await busyNow(), await C('k'));
  log('k', { type: 'user', origin: { kind: 'task-notification' }, message: { content: '<task-notification><task-id>q1</task-id></task-notification>' } }); hook(E('PreToolUse', 'k', { tool_name: 'Read' })); await W(500);
  log('k', { type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'All done.' }] } }); await W(2600); ok('and notices the last one', (await C('k')).agents === 0 && (await C('k')).alert === 'finished', await C('k'));
  log('c', { type: 'assistant', timestamp: new Date(Date.now() - 36e5).toISOString(), message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Old.' }] } }); await W(700); ok('old sessions are ignored', !(await C('c')));
  hook(E('UserPromptSubmit', 'e')); hook(E('SessionEnd', 'e')); log('e', { type: 'user', origin: { kind: 'human' }, timestamp: new Date(Date.now() - 3000).toISOString(), message: { content: 'x' } }); await W(800); ok('an ended session stays ended', (await C('e')).state === 'stopped', await C('e'));
  // helper stops and comes back by itself on the next prompt
  await new Promise(r => http.request({ host: '127.0.0.1', port: 47615, path: '/quit', method: 'POST', headers: { 'x-scout': '1' } }, x => { x.resume(); x.on('end', r); }).end()); await W(900);
  ok('notices the helper is gone', !(await linked())); hook(E('UserPromptSubmit', 'd')); await sw.evaluate(() => { link(); }); await W(200); await W(900); ok('helper restarts itself', (await C('d'))?.state === 'working', await C('d'));
  if (process.platform === 'linux') ok('nor after a restart', where() === fs.realpathSync(path.join(dir, 'scout')), where());
  await W(33000); ok('still connected after 33 seconds', await linked()); hook(E('Stop', 'd')); await W(600); ok('and still hears about it', (await C('d')).alert === 'finished');
  await ctx.close();
  setup('--remove'); s = JSON.parse(fs.readFileSync(file)); ok('remove puts settings back', JSON.stringify(s) === JSON.stringify(mine), s); ok('helper stopped', !(await get()).app);
  fs.writeFileSync(file, '{oops'); ok('broken settings are left alone', setup().status === 1 && fs.readFileSync(file, 'utf8') === '{oops');
  console.log(fails ? fails + ' failed' : 'All passed'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
