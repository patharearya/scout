// Claude Code runs this when something happens (see setup.js). It tells the helper
// what happened and exits. It prints nothing, because Claude would read anything it prints.
const http = require('http'), path = require('path'), { spawn } = require('child_process');
const PORT = +process.env.SCOUT_PORT || 47615;
const at = Date.now() - Math.round(process.uptime() * 1000); // when Claude started this script

// Is the last paragraph a question? Only the yes or no leaves this script, never the text.
const asks = t => /[?？]["'”’)\]*_]*\s*$/.test(String(t || '').trim());

// How many agents are still working in the background? Commands left running (like a local
// website) don't count, because they may never end. undefined means Claude didn't say.
const agents = t => (Array.isArray(t) ? t.filter(x => !/^(shell|monitor)$/i.test(x?.type) && !/complet|fail|kill|stop|cancel|done|error/i.test(x?.status)).length : undefined);

function send(body, tries) {
  const again = () => {
    if (tries <= 0) return process.exit(0);
    if (tries === 12) spawn(process.execPath, [path.join(__dirname, 'server.js')], { cwd: __dirname, detached: true, stdio: 'ignore', windowsHide: true }).unref();
    setTimeout(() => send(body, tries - 1), 150);
  };
  const req = http.request({ host: '127.0.0.1', port: PORT, path: '/event', method: 'POST', timeout: 1500,
    headers: { 'x-scout': '1', 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } },
    res => { res.resume(); res.on('end', () => process.exit(0)); });
  req.on('timeout', () => req.destroy());
  req.on('error', again);
  req.end(body);
}

let input = '';
process.stdin.on('data', d => (input += d)).on('end', () => {
  let i; try { i = JSON.parse(input); } catch { process.exit(0); }
  send(JSON.stringify({
    at, event: i.hook_event_name, session: i.session_id, cwd: i.cwd, root: process.env.CLAUDE_PROJECT_DIR, transcript: i.transcript_path,
    tool: i.tool_name, notice: i.notification_type, sub: !!i.agent_id, agents: agents(i.background_tasks), auto: /^\s*</.test(i.prompt || ''), asks: asks(i.last_assistant_message),
    vscode: /vscode/i.test(process.env.CLAUDE_CODE_ENTRYPOINT || '')
  }), 12);
});
setTimeout(() => process.exit(0), 8000);
