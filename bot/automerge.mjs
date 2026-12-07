// Merges open tweet PRs shortly before their first tweet is due, unless you've stopped them.
// Run by .github/workflows/tweet-draft.yml every hour.
//
// To stop a batch: close its PR, or add the "hold" label. You can edit the PR's text up to the merge.

import { spawnSync } from 'node:child_process';

const MERGE_BEFORE = 2 * 3600e3; // the hourly run merges 1-2 hours before the first tweet's post_at
const HOLD = 'hold';

function gh(args) {
  const r = spawnSync('gh', args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${(r.stderr || '').trim()}`);
  return r.stdout;
}

const prs = JSON.parse(gh(['pr', 'list', '--state', 'open', '--json', 'number,headRefName,labels,files', '--limit', '50']))
  .filter((p) => p.headRefName.startsWith('tweets/'));
if (!prs.length) { console.log('No open tweet PRs.'); process.exit(0); }

let failed = false;
for (const pr of prs) {
  const tag = `PR #${pr.number} (${pr.headRefName})`;
  try {
    if (pr.labels.some((l) => l.name.toLowerCase() === HOLD)) { console.log(`${tag}: on hold, leaving it.`); continue; }

    // Read the queue files as they are on the PR branch, so your edits count.
    const files = pr.files.map((f) => f.path).filter((p) => /^bot\/queue\/.+\.json$/.test(p));
    const times = [];
    for (const path of files) {
      const raw = gh(['api', `repos/{owner}/{repo}/contents/${path}?ref=${encodeURIComponent(pr.headRefName)}`, '-H', 'Accept: application/vnd.github.raw']);
      for (const t of JSON.parse(raw).tweets) times.push(Date.parse(t.post_at));
    }
    if (!times.length) { console.log(`${tag}: no tweets found, leaving it.`); continue; }

    const first = Math.min(...times);
    const mergeAt = first - MERGE_BEFORE;
    if (Date.now() < mergeAt) { console.log(`${tag}: will merge from ${new Date(mergeAt).toISOString()} unless closed or put on hold.`); continue; }

    gh(['pr', 'merge', String(pr.number), '--squash', '--delete-branch']);
    gh(['pr', 'comment', String(pr.number), '--body', `Merged automatically. The first tweet posts at ${new Date(first).toISOString()} (UTC).`]);
    console.log(`${tag}: merged.`);
  } catch (err) {
    console.log(`::error::${tag}: ${err.message}`);
    failed = true;
  }
}
if (failed) process.exitCode = 1;
