// One-time setup: connect the bot to @FantasyPremLab with OAuth 2.0 and store the secrets in GitHub.
//
//   node bot/authorize.mjs
//
// Run it from the repo folder on your own PC, with the GitHub CLI signed in.
// It asks for the app's Client ID and Client Secret (from the X developer portal, Keys and tokens tab),
// and a GitHub token that may update this repo's secrets. Then it opens X so you can approve the app
// while signed in as @FantasyPremLab, and saves everything as repository secrets.
// Nothing secret is printed or written to disk.
//
// In the X app's "User authentication settings", the callback URL must be exactly:
//   http://127.0.0.1:3000/callback

import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { AUTHORIZE_URL, SCOPES, tokenRequest } from './x-oauth.mjs';

// Print failures as one line, not a stack trace.
for (const ev of ['uncaughtException', 'unhandledRejection']) {
  process.on(ev, (e) => { console.error(`\nStopped: ${e.message}. Fix that and run this again.`); process.exit(1); });
}

const PORT = 3000;
const REDIRECT_URI = `http://127.0.0.1:${PORT}/callback`;

function ask(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((done) => rl.question(question, (a) => { rl.close(); done(a.trim()); }));
}

// Prompt without echoing what's typed or pasted.
function askHidden(question) {
  return new Promise((done) => {
    process.stdout.write(question);
    const stdin = process.stdin;
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode?.(false); stdin.pause(); stdin.off('data', onData);
          process.stdout.write('\n'); return done(value.trim());
        }
        if (ch === '\u0003') { process.stdout.write('\n'); process.exit(1); }        // Ctrl+C
        if (ch === '\u0008' || ch === '\u007f') { value = value.slice(0, -1); continue; } // Backspace
        value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

// A terminal opened before the GitHub CLI was installed won't have it on PATH, so try its default folder too.
const WIN_GH = 'C:\\Program Files\\GitHub CLI\\gh.exe';
const GH = process.platform === 'win32' && spawnSync('gh', ['--version']).error && existsSync(WIN_GH) ? WIN_GH : 'gh';

function setSecret(name, value) {
  const r = spawnSync(GH, ['secret', 'set', name], { input: value, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`gh secret set ${name} failed: ${(r.stderr || '').trim()}`);
  console.log(`  ✓ saved ${name}`);
}

const gh = spawnSync(GH, ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], { encoding: 'utf8' });
if (gh.status !== 0) {
  const why = gh.error?.code === 'ENOENT' ? "the GitHub CLI (gh) isn't installed or isn't on PATH" : (gh.stderr || '').trim();
  console.error(`Couldn't read the repo with the GitHub CLI: ${why}\nRun this from the repo folder, with gh signed in (gh auth status).`);
  process.exit(1);
}
console.log(`Repository: ${gh.stdout.trim()}\n`);

const clientId = await ask('X Client ID: ');
const clientSecret = await askHidden('X Client Secret (hidden): ');
const pat = await askHidden('GitHub token with "Secrets: read and write" on this repo (hidden, Enter to keep the one already saved): ');
if (!clientId || !clientSecret) { console.error('Client ID and Client Secret are both needed.'); process.exit(1); }

// PKCE + state
const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');
const state = randomBytes(16).toString('hex');
const url = `${AUTHORIZE_URL}?${new URLSearchParams({
  response_type: 'code', client_id: clientId, redirect_uri: REDIRECT_URI, scope: SCOPES.join(' '),
  state, code_challenge: challenge, code_challenge_method: 'S256',
})}`;

const code = await new Promise((resolve, reject) => {
  const server = createServer((req, res) => {
    const u = new URL(req.url, REDIRECT_URI);
    if (u.pathname !== '/callback') { res.writeHead(404).end(); return; }
    const finish = (msg, err, value) => {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(msg);
      server.close();
      err ? reject(new Error(err)) : resolve(value);
    };
    if (u.searchParams.get('state') !== state) return finish('State mismatch. Run the script again.', 'State mismatch');
    if (u.searchParams.get('error')) return finish('You declined, or X returned an error. You can close this tab.', `X returned: ${u.searchParams.get('error')}`);
    finish('Done. You can close this tab and go back to the terminal.', null, u.searchParams.get('code'));
  });
  server.listen(PORT, '127.0.0.1', () => {
    console.log('\nOpening X. Make sure you are signed in as @FantasyPremLab, then click "Authorize app".');
    console.log(`If no browser opens, paste this into one:\n${url}\n`);
    if (process.platform === 'win32') spawn('rundll32', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore' }).unref();
    else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  });
  server.on('error', reject);
});

const tokens = await tokenRequest(clientId, clientSecret, {
  grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI, code_verifier: verifier,
});
if (!tokens.refresh_token) { console.error('X gave no refresh token. Check the app requests the offline.access scope.'); process.exit(1); }

const me = await fetch('https://api.x.com/2/users/me', { headers: { Authorization: `Bearer ${tokens.access_token}` } })
  .then((r) => r.json()).catch(() => ({}));
const handle = me.data?.username;
console.log(`\nAuthorized as @${handle ?? '(unknown)'}`);
if (handle && handle.toLowerCase() !== 'fantasypremlab') {
  const go = await ask(`That isn't @FantasyPremLab. Save it anyway? (y/N) `);
  if (go.toLowerCase() !== 'y') { console.log('Nothing saved. Sign in to X as @FantasyPremLab and run this again.'); process.exit(1); }
}

console.log('\nSaving GitHub secrets:');
setSecret('X_CLIENT_ID', clientId);
setSecret('X_CLIENT_SECRET', clientSecret);
setSecret('X_REFRESH_TOKEN', tokens.refresh_token);
if (pat) setSecret('GH_SECRETS_PAT', pat);
console.log('\nAll set. The bot will post approved tweets from now on.');
process.exit(0); // don't wait for the browser's keep-alive connection to close
