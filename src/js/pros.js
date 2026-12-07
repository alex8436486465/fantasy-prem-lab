// Pros page: shows each creator's latest posts from X, but only after the visitor asks,
// because X's widget sets cookies.
//
// The list of post IDs is data/pros.json in the GitHub repo, refreshed twice a day by
// .github/workflows/pros-refresh.yml, so new posts appear without redeploying the site.

const KEY = 'fpl-pros-autoload';
const DATA = 'https://raw.githubusercontent.com/alex8436486465/fantasy-prem-lab/main/data/pros.json';
const WIDGETS = 'https://platform.twitter.com/widgets.js';
const SHOW = 2; // posts per creator
const button = document.getElementById('load-pros');
const remember = document.getElementById('remember-pros');
const updated = document.getElementById('pros-updated');

function loadWidgets() {
  if (window.twttr?.widgets) return Promise.resolve(window.twttr);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = WIDGETS;
    s.async = true;
    s.onload = () => (window.twttr?.ready ? window.twttr.ready(resolve) : resolve(window.twttr));
    s.onerror = () => reject(new Error('X widget script failed to load'));
    document.head.appendChild(s);
  });
}

function note(box, handle, text) {
  box.innerHTML = '';
  const p = document.createElement('p');
  p.className = 'muted small';
  p.append(`${text} `);
  const a = document.createElement('a');
  a.href = `https://x.com/${handle}`;
  a.rel = 'noopener';
  a.textContent = `See @${handle} on X`;
  p.append(a);
  box.append(p);
}

function ago(iso) {
  const h = Math.round((Date.now() - Date.parse(iso)) / 3600e3);
  if (h < 1) return 'less than an hour ago';
  if (h < 48) return `${h} hour${h === 1 ? '' : 's'} ago`;
  return `${Math.round(h / 24)} days ago`;
}

async function loadAll() {
  button.disabled = true;
  button.textContent = 'Loading…';
  const cards = [...document.querySelectorAll('.pro')];
  let data, twttr;
  try {
    [data, twttr] = await Promise.all([
      fetch(DATA, { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }),
      loadWidgets(),
    ]);
  } catch {
    for (const c of cards) note(c.querySelector('.pro-embed'), c.dataset.handle, "The posts couldn't load here (an ad or tracker blocker can stop them).");
    button.textContent = 'Try again';
    button.disabled = false;
    return;
  }
  if (data.updated_at) updated.textContent = `Latest posts checked ${ago(data.updated_at)}.`;

  await Promise.all(cards.map(async (card) => {
    const handle = card.dataset.handle;
    const box = card.querySelector('.pro-embed');
    const posts = (data.creators?.[handle]?.posts || []).slice(0, SHOW);
    box.innerHTML = '';
    if (!posts.length) return note(box, handle, 'No recent posts to show.');
    let shown = 0;
    for (const post of posts) {
      const slot = document.createElement('div');
      box.append(slot);
      const el = await twttr.widgets.createTweet(post.id, slot, { theme: 'dark', dnt: true, conversation: 'none', align: 'center' }).catch(() => null);
      if (el) shown++; else slot.remove(); // deleted or protected posts come back empty
    }
    if (!shown) note(box, handle, "X didn't return these posts.");
  }));
  button.hidden = true;
}

remember.checked = localStorage.getItem(KEY) === '1';
remember.addEventListener('change', () => {
  if (remember.checked) localStorage.setItem(KEY, '1');
  else localStorage.removeItem(KEY);
});
button.addEventListener('click', loadAll);
if (remember.checked) loadAll();
