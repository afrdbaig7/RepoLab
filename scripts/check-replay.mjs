import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
mkdirSync('.tmp', { recursive: true });
const folder = mkdtempSync('.tmp/replay-evidence-');
console.log('artifacts', folder);
const urls = [],
  servers = [];
for (const build of ['old', 'new', 'fixed']) {
  const server = createServer((req, res) => {
    if (req.url === '/submit') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      const q = req.headers['x-app'];
      return res.end(build === 'fixed' || q === build ? 'ok' : 'expired');
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(
      '<input id="title"><button id="other">Other</button><button id="send">Send</button><p id="receipt">Ready</p><script>document.querySelector("#send").onclick=async()=>{const outcome=await (await fetch("/submit",{headers:{"X-App":"' +
        build +
        '"}})).text();document.querySelector("#receipt").textContent=document.querySelector("#title").value?outcome:"empty"};</script>',
    );
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  servers.push(server);
  urls.push('http://127.0.0.1:' + server.address().port);
}
const flow = {
  name: 'order',
  steps: [
    { action: 'click', selector: '#other' },
    { action: 'fill', selector: '#title', value: 'order' },
    { action: 'click', selector: '#send' },
    { action: 'expect', selector: '#receipt', value: 'ok' },
  ],
};
async function run(mode, flow) {
  const input = path.join(folder, mode + '-input.json'),
    out = path.join(folder, mode + '.json');
  writeFileSync(input, JSON.stringify(flow));
  const result = await promisify(execFile)(
    process.execPath,
    [
      'packages/repolab/dist/cli.js',
      mode,
      input,
      '--out',
      out,
      '--before',
      urls[0],
      '--after',
      urls[1],
      ...(mode === 'proof' ? ['--fixed', urls[2]] : []),
    ],
    { windowsHide: true, timeout: 180000 },
  ).catch((e) => {
    if (e.code === 2 && mode === 'handoff') return e;
    throw e;
  });
  console.log(result.stdout, result.stderr);
  return JSON.parse(readFileSync(out, 'utf8'));
}
try {
  const result = await run('handoff', flow);
  assert.deepEqual(
    result.trials.map((t) => t.outcome.passed),
    [true, true, false, false, true],
  );
  const rescue = await run('rescue', result.trials[3].journey);
  assert.equal(rescue.reduced.steps.length, 4);
  const proof = await run('proof', rescue.reduced);
  assert.deepEqual(
    proof.trials.map((t) => t.outcome.passed),
    [false, false, true, true],
  );
  console.log('browser replay PASS');
} finally {
  for (const server of servers) server.close();
}
