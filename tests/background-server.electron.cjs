// Run after `npm run prep:web --workspace apps/desktop` with Electron, not Node.
const { app, utilityProcess } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'vaulty-server-test-'));
app.setPath('userData', profile);
let child;
const timeout = setTimeout(() => finish(new Error('Background server test timed out')), 30000);
let finishing = false;
function finish(error) {
  if (finishing) return;
  finishing = true;
  clearTimeout(timeout);
  child?.kill();
  if (error) console.error(error);
  else console.log('PASS: background utility serves Vaulty, reports as a utility, and shuts down cleanly.');
  app.exit(error ? 1 : 0);
}

app.whenReady().then(async () => {
  app.dock?.hide();
  const reservation = net.createServer();
  await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const web = path.resolve(__dirname, '../apps/desktop/resources/web');
  child = utilityProcess.fork(path.join(web, '.next/standalone/server.js'), [], {
    cwd: web,
    env: { ...process.env, PORT: String(port), HOSTNAME: '127.0.0.1' },
    stdio: 'pipe',
    serviceName: 'Vaulty Web Server',
  });
  let output = '';
  let checking = false;
  child.stderr.on('data', chunk => process.stderr.write(chunk));
  child.stdout.on('data', chunk => {
    output += chunk.toString();
    if (checking || !output.includes('Ready in')) return;
    checking = true;
    (async () => {
      const response = await fetch(`http://127.0.0.1:${port}`);
      assert.equal(response.status, 200);
      assert.match(await response.text(), /Vaulty/);
      const metric = app.getAppMetrics().find(entry => entry.pid === child.pid);
      assert.equal(metric?.type, 'Utility');
      assert.equal(metric?.name, 'Vaulty Web Server');
      const exited = new Promise(resolve => child.once('exit', resolve));
      assert.equal(child.kill(), true);
      await exited;
      assert.equal(child.pid, undefined);
      finish();
    })().catch(finish);
  });
  child.on('exit', code => {
    if (!checking) finish(new Error(`Server exited before readiness: ${code}`));
  });
}).catch(finish);
