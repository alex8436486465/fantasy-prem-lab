# Fantasy Prem Lab

**Live site: https://fantasypremlab.co.uk**

A Fantasy Premier League stats site and transfer planner. It runs entirely on Azure's **free** tier and carries Google AdSense ads.

**What this project shows:**

- **Cloud:** Azure Static Web Apps with managed Azure Functions (Node 20), infrastructure as code in Bicep, and a CI/CD workflow in GitHub Actions.
- **Networking:** a custom domain on Cloudflare DNS (CNAME flattening at the apex, TXT ownership validation), managed TLS, HSTS and a strict Content Security Policy. A caching API proxy has SSRF allowlisting, request coalescing, timeouts and stale-if-error fallback. A live diagnostics page reports protocol, DNS, TLS, TTFB and cache hits.
- **Front end:** framework-free ES modules. The transfer planner simulates budget, the official FPL selling-price rule, rolling free transfers, hits and projected points across five gameweeks, and it saves plans as shareable links.
- **SEO and monetisation:** canonical URLs, Open Graph tags, JSON-LD structured data, a sitemap, ads.txt and AdSense.

| Page | What it does |
|---|---|
| `planner.html` | Transfer planner for the next 5 gameweeks: budget, selling prices, free transfers, hits, projected points and shareable plans |
| `index.html` | Deadline countdown, gameweek stats, captain shortlist, form players, transfers, price changes, value picks, differentials |
| `players.html` | Sortable, filterable table of every player, with a details pop-up (recent scores, next fixtures) |
| `fixtures.html` | Fixture difficulty ticker for 3–10 gameweeks, with blank and double gameweeks handled |
| `team.html` | Enter an FPL team ID to see the squad, captain, live points, rank history chart, chips and hits |
| `architecture.html` | Architecture diagram, design write-up and **live network diagnostics**: protocol, DNS, TLS, TTFB, API round-trip time, cache HIT/MISS, security headers |
| `pros.html` | "See what the Pros are saying": latest posts from six big FPL creators on X. `bot/pros.mjs` (`pros-refresh.yml`, twice a day) refreshes `data/pros.json` through the X API, and the page reads it from GitHub. Needs X API credits |
| `privacy.html` | Privacy and cookie policy (AdSense requires one) |

## Architecture

```
Browser ──HTTPS──▶ Azure Static Web Apps (global edge, TLS, headers)
                     ├── /*      static files from src/
                     └── /api/*  Azure Functions (api/) ──▶ fantasy.premierleague.com/api
GitHub Actions ──deploy──▶ Static Web Apps
```

- **`api/src/lib/fplProxy.js`** is the core of the networking showcase:
  - an allowlist of upstream paths, so it can't be used as an open proxy (SSRF protection)
  - a memory cache with a TTL per endpoint, plus `Cache-Control` and `stale-while-revalidate` headers
  - request coalescing, so many simultaneous cache misses make one upstream call
  - an 8 s upstream timeout, and stale-if-error fallback when FPL is down
  - the 1.8 MB bootstrap payload cut down to only the fields the site uses
  - `X-Cache` and `Server-Timing` headers for observability
- **`src/staticwebapp.config.json`** sets HSTS, CSP (already allows Google AdSense), and the other security headers, cache rules, the 404 page and the Node 20 API runtime.
- **`infra/main.bicep`** is the infrastructure as code: a Free-tier Static Web App with an optional custom domain.
- **`.github/workflows/azure-static-web-apps.yml`** is the CI/CD pipeline: syntax checks, deploy on push to `main`, and preview environments for pull requests.
- No framework and no build step: plain HTML, CSS and ES modules.

## Run it locally

**Option A, no install needed (Python):**

```powershell
python dev_server.py
```

Open http://localhost:4280. This mimics the API in Python so you can work on the front end.

**Option B, the real Azure Functions code (needs Node 20+):**

```powershell
npm install -g @azure/static-web-apps-cli azure-functions-core-tools@4
```

```powershell
swa start src --api-location api
```

## Redeploy from this PC (current setup)

The live site is https://fantasypremlab.co.uk. It's the Static Web App `gameweek-lab` in resource group `rg-gameweek-lab` (East US 2). To push changes, run this from the `gameweek-lab` folder in PowerShell. `api/node_modules` must be installed, because `swa deploy` uploads the API as-is:

```powershell
cd api; npm install --omit=dev; cd ..; swa deploy src --api-location api --api-language node --api-version 20 --env production --deployment-token (az staticwebapp secrets list -n gameweek-lab -g rg-gameweek-lab --query properties.apiKey -o tsv)
```

West Europe wasn't accepting new Static Web Apps customers, so the app is in East US 2. Content is still served from Azure's global edge.

## Deploy to Azure (free)

You need: the Azure CLI (already installed on this PC), a GitHub account, and your Azure subscription.

1. **Put the code on GitHub.** Create an empty repo, then from the `gameweek-lab` folder:

   ```powershell
   git init; git add .; git commit -m "Initial commit"
   ```

   ```powershell
   git remote add origin https://github.com/<you>/gameweek-lab.git; git branch -M main; git push -u origin main
   ```

2. **Create the Azure resources:**

   ```powershell
   az login
   ```

   ```powershell
   az group create -n rg-gameweek-lab -l westeurope
   ```

   ```powershell
   az deployment group create -g rg-gameweek-lab -f infra/main.bicep -p name=gameweek-lab
   ```

   The output shows your site's URL (`https://<random>.azurestaticapps.net`).

3. **Connect GitHub to Azure.** Get the deployment token:

   ```powershell
   az staticwebapp secrets list -n gameweek-lab -g rg-gameweek-lab --query properties.apiKey -o tsv
   ```

   In GitHub, open the repo's **Settings → Secrets and variables → Actions**. Add a secret named `AZURE_STATIC_WEB_APPS_API_TOKEN` with that value. Push any commit, or re-run the workflow, and the site deploys.

Free tier limits: 100 GB bandwidth a month, 2 custom domains, 0.5 GB of app storage. That's plenty to start.

## Custom domain (you need one for ads)

AdSense won't approve a `*.azurestaticapps.net` address, so buy a domain (about £10 a year from Cloudflare, Namecheap, Porkbun and so on).

1. At your DNS provider, add a **CNAME** record: `www` → `<random>.azurestaticapps.net`.
2. Then run:

   ```powershell
   az deployment group create -g rg-gameweek-lab -f infra/main.bicep -p name=gameweek-lab customDomain=www.yourdomain.com
   ```

   Azure issues a free TLS certificate automatically.
3. To make the bare domain (`yourdomain.com`) work, use your DNS provider's ALIAS/ANAME or CNAME-flattening, or a redirect to `www`. Cloudflare does this for free.
4. Replace `https://www.example.com` in `src/robots.txt` and `src/sitemap.xml` with your domain.

## Making money

**1. Google AdSense (display ads)**
1. Apply at https://adsense.google.com with your custom domain. Approval usually needs real content, a privacy policy (included) and some traffic. It can take a few weeks.
2. Once approved:
   - Put your publisher ID in `src/js/core.js`: `ADSENSE_CLIENT = 'ca-pub-…'`
   - Put the same ID in `src/ads.txt` (replace `pub-0000000000000000`)
   - Create ad units in AdSense and paste each unit's slot ID into the `data-ad-slot=""` attributes on the `.ad-slot` divs in each page
3. **Consent (required for UK/EU visitors):** in AdSense, go to **Privacy & messaging** and turn on the GDPR consent message. It's Google's own certified consent tool and needs no code changes. The CSP already allows it.
4. Update the contact email and date in `privacy.html`.

**2. Other income ideas** (often better than ads for a small site):
- **Affiliate links:** football shirts and kit, football books, sports streaming services. (Betting affiliates pay well but need age gating and gambling-advertising compliance.) The privacy page already includes an affiliate disclosure.
- **Buy Me a Coffee / Ko-fi** button for donations.
- **Mini-league sponsorship** or a paid "premium" tool later on.

**Be realistic:** display ads pay roughly £1–£5 per 1,000 page views in the UK. Traffic is what earns money. The fastest way to get it is sharing your tools in FPL communities (Reddit r/FantasyPL, X/Twitter FPL accounts, Discord servers) every gameweek, and making pages people bookmark, like the fixture ticker and the team analyser.

## Tweet bot (@FantasyPremLab)

Two GitHub Actions workflows draft and post gameweek tweets from live FPL data. Each batch opens a pull request, and **it merges itself 1–2 hours before its first tweet is due unless you stop it**. Each tweet ends with three to six FPL hashtags (#FPL, #GWn, a topic tag, then #FPLCommunity, #FantasyPL and #PremierLeague, as many as fit).

| When (before the deadline) | Tweet |
|---|---|
| ~48 hours | Price risers since the last deadline, with a link to the selling-prices guide |
| ~20 hours | Transfer targets: fit, regular starters in form, ranked by their next three fixtures (one per club, two per position) |
| ~5 hours | Captain shortlist |

How it works:
1. **`tweet-draft.yml`** runs every hour. When a batch is due (4 days before the deadline for price risers, 30 hours before for transfer targets and captains, so those use fresh injury news), `bot/draft.mjs` writes `bot/queue/gwN-early.json` or `gwN-late.json` and opens a pull request that shows every tweet.
2. **`bot/automerge.mjs`** (in the same workflow) merges each tweet PR 1–2 hours before its first tweet is due. To stop a batch, **close the PR** or add the **`hold` label**. Edit the text in the PR before then if you like, or merge it yourself sooner.
3. **`tweet-post.yml`** runs every 30 minutes and on merge. `bot/post.mjs` posts each approved tweet once its `post_at` time arrives, at most two per run, and records the tweet ID back in the file. Tweets that weren't approved before the deadline are marked expired and never posted.

Preview what the bot would write right now:

```powershell
node bot/draft.mjs --print
```

### One-time setup

The bot posts with **OAuth 2.0**. X apps created from December 2026 can't use OAuth 1.0a, so the old API key/access token pairs don't apply.

1. **X developer app.** At https://developer.x.com, signed in as @FantasyPremLab, open the app's **User authentication settings** and set:
   - App permissions: **Read and write**
   - Type of App: **Web App, Automated App or Bot**
   - Callback URI: `http://127.0.0.1:3000/callback`
   - Website URL: `https://fantasypremlab.co.uk`

   Save, then copy the **OAuth 2.0 Client ID and Client Secret** from **Keys and tokens**. Check the current pricing and posting limits there. Four to five tweets a week is very low volume.
2. **A GitHub token that can update secrets.** X hands out a new refresh token every time the bot uses one, and the bot has to save it. At https://github.com/settings/personal-access-tokens/new, create a fine-grained token with access to **only this repository** and the permission **Secrets: Read and write**. Note its expiry date. When it expires, make a new one and run step 3 again.
3. **Connect the account.** From the repo folder, run `node bot/authorize.mjs`. It asks for the Client ID, Client Secret and GitHub token without showing them, opens X for you to approve the app as @FantasyPremLab, and saves `X_CLIENT_ID`, `X_CLIENT_SECRET`, `X_REFRESH_TOKEN` and `GH_SECRETS_PAT` as repository secrets. Until they're set, the poster only does dry runs. If a posting run ever fails with `invalid_grant`, run this again. To test the login at any time without posting, run **Actions → Post approved tweets → Run workflow** with *Only check the X login works* ticked.
4. **Label the account as automated.** On X, go to **Settings → Your account → Account information → Automation** and link @FantasyPremLab to your personal account. X's rules require this for bots.
5. **Notifications.** Watch the repo, or keep GitHub's email notifications on, so you see each "Tweets for GWN" PR.

## Important: legal and branding

- **Data:** the site uses the unofficial public FPL API. The data belongs to the Premier League. Many fan sites use it, but commercial use isn't explicitly licensed. Keep the "not affiliated" disclaimer, don't present the site as official, and keep request volume low (the cache does this).
- **Branding:** don't use the Premier League or FPL logos, club badges, player photos or the official purple/green look. They're trademarked or copyrighted. This site uses its own name, colours and no images for that reason.
- **Name:** the site is called "Fantasy Prem Lab" to match the domain. To rename it, edit the brand in each HTML file's header, the titles and the structured data.
- **Upstream blocks:** if FPL ever blocks Azure's IP ranges, the API returns `502` and serves stale cached data where it has it. The diagnostics page shows the upstream probe status.

## Project layout

```
gameweek-lab/
├── src/                      static site (deployed as-is)
│   ├── *.html                pages
│   ├── css/styles.css
│   ├── js/                   core.js (API client, helpers, ads) + one module per page
│   ├── staticwebapp.config.json
│   └── ads.txt, robots.txt, sitemap.xml, favicon.svg
├── api/                      Azure Functions (Node 20, v4 programming model)
│   ├── src/functions/fpl.js  HTTP triggers: /api/fpl/{path}, /api/health
│   └── src/lib/fplProxy.js   allowlist, cache, coalescing, payload trimming
├── infra/main.bicep          Azure resources
├── .github/workflows/        CI/CD
└── dev_server.py             zero-install local preview
```
