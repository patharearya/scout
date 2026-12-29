// Connects Claude Code (VS Code and terminal) to Scout.
//   node setup.js           set it up, or update it
//   node setup.js --remove  take it out again
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http'), { spawn } = require('child_process');
const PORT = +process.env.SCOUT_PORT || 47615;
const claude = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const home = path.join(claude, 'scout'), file = path.join(claude, 'settings.json');
const remove = process.argv.includes('--remove');
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'Notification', 'Stop', 'SessionEnd'];
const command = `node "${path.join(home, 'hook.js').replace(/\\/g, '/')}"`;
const isOurs = h => typeof h?.command === 'string' && /[\\/]scout[\\/]hook\.js"?$/.test(h.command);

const call = (method, p) => new Promise(ok => {
  const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method, timeout: 2000, headers: { 'x-scout': '1' } }, res => {
    let b = ''; res.on('data', d => (b += d)).on('end', () => { try { ok(JSON.parse(b)); } catch { ok(null); } });
  });
  r.on('error', () => ok(null)).on('timeout', () => r.destroy()).end();
});
const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  let text = '{}', settings;
  if (fs.existsSync(file)) text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '') || '{}';
  try { settings = JSON.parse(text); } catch {
    console.log(`Nothing was changed. Your Claude settings file has a mistake in it, so I left it alone:\n${file}`); process.exit(1);
  }
  const before = JSON.stringify(settings);
  settings.hooks ||= {};
  for (const ev of Object.keys(settings.hooks)) { // take out ours only, keep everyone else's
    if (!Array.isArray(settings.hooks[ev])) continue;
    settings.hooks[ev] = settings.hooks[ev]
      .map(g => (g?.hooks?.some(isOurs) ? { ...g, hooks: g.hooks.filter(h => !isOurs(h)) } : g))
      .filter(g => !(Array.isArray(g?.hooks) && !g.hooks.length));
    if (!settings.hooks[ev].length) delete settings.hooks[ev];
  }
  if (!remove) for (const ev of EVENTS) (settings.hooks[ev] ||= []).push({ hooks: [{ type: 'command', command, async: true, timeout: 10 }] });
  if (!Object.keys(settings.hooks).length) delete settings.hooks;

  await call('POST', '/quit'); await wait(300);
  if (remove) fs.rmSync(home, { recursive: true, force: true });
  else {
    fs.mkdirSync(home, { recursive: true });
    for (const f of ['hook.js', 'server.js', 'open.ps1']) fs.copyFileSync(path.join(__dirname, f), path.join(home, f));
  }
  if (JSON.stringify(settings) !== before) {
    if (fs.existsSync(file) && !fs.existsSync(file + '.before-scout')) fs.copyFileSync(file, file + '.before-scout');
    fs.writeFileSync(file + '.tmp', JSON.stringify(settings, null, 2) + '\n'); fs.renameSync(file + '.tmp', file);
  }
  if (remove) return console.log('Removed. Claude Code no longer talks to Scout.');

  spawn(process.execPath, [path.join(home, 'server.js')], { cwd: home, detached: true, stdio: 'ignore', windowsHide: true }).unref();
  let up = null; for (let i = 0; i < 20 && !up; i++) { await wait(200); up = await call('GET', '/state'); }
  if (up?.app !== 'scout') { console.log(`The settings are in place, but the helper didn't start. Something else may be using port ${PORT}.`); process.exit(1); }
  console.log('Done. Now restart VS Code (or your Claude Code session), send a prompt, and switch to Chrome.');
})();
