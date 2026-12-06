# First Dibs

**Hear about the role before everyone else.**

**Startup Radar:** the best startups to work at are small, new and invisible on job sites. The Radar lists recent Y Combinator startups that are hiring, with their live open roles and a "new this week" count, filterable by AI, San Francisco and Remote.

**Just raised:** startups that announced a round in the last two weeks, read from public funding news (Google News searches across publishers, plus TechCrunch and Crunchbase News) by Cloudflare Workers AI: round, amount, what they do, and their open roles. A freshly funded startup is about to hire.

**Watch:** pick the companies you'd love to work at, say what you're looking for ("engineer, AI, new grad" in "San Francisco, Remote"), and get a push notification on your phone the moment a matching role is posted. No account, no email, runs entirely on Cloudflare.

**Try it:** <your-workers-url>

DELETE THIS LINE AND ADD A DEMO GIF

## Why

<!-- Write this in your own words. Starter: -->
At startups, a good role gets hundreds of applicants in the first few days, and job sites surface it late, if at all. The companies I care about post on their own careers pages first, so I wanted to know the moment that happens, without refreshing ten tabs every morning.

## How it works

```mermaid
flowchart LR
  U["You: companies + role words"] --> W["Cloudflare Worker"]
  W --> KV["Workers KV: your watch"]
  C["Cron Trigger, every hour"] --> W
  W --> B["Public job boards: Greenhouse, Lever, Ashby"]
  W -->|"new matching role"| N["ntfy push / Discord / Slack"]
```

- **Startup Radar:** a daily list of recent YC startups marked as hiring (from yc-oss, an open-source mirror of YC's public directory), with roles read from each startup's YC jobs page (often with salary, equity and "new grads OK"), or else from a job board linked on its own website. YC companies are never matched by name guessing, which can land on a different company's board. Boards are looked up as people browse, and an hourly pass fills in the rest, staying within the free plan's request limits. Each role's first-seen time powers "new this week."
- **Just raised:** twice a day the Worker reads funding headlines from public RSS feeds (Google News searches for seed and Series A to D rounds over the last 14 days, plus TechCrunch and Crunchbase News), and Workers AI pulls out each company, round, amount and what it does. Each deal is only kept if its headline really names the company, and every card shows which job board its roles came from, so wrong matches are easy to spot. A tiny team with far more open roles than people gets a "might be a different company" warning.
- **Find the board:** type a company name, or paste a careers page. First Dibs finds the Greenhouse, Lever or Ashby board behind it (including boards embedded in a company's own site). Those platforms publish every company's open roles as public data, so nothing is scraped and nothing needs a login.
- **Fill from your resume:** upload a PDF (or paste text) and Workers AI suggests your role words and places. Cloudflare converts the PDF to text, a model on Workers AI picks job-title words that fit your experience, and the resume is never stored.
- **Instant preview:** you see every matching role open right now, before you even start watching.
- **Hourly check:** a Cron Trigger fetches each watched board once per run (shared across everyone watching it), compares with the last run, and only alerts on genuinely new roles that match your words and places.
- **Alerts without email:** push notifications through the free ntfy app, or a Discord or Slack channel.

## Results

<!-- Fill in after a few days: -->
- Watching __ companies; first alert arrived __ hours after the role was posted.

## Run it yourself

```bash
npm install --save-dev wrangler
npx wrangler login
npx wrangler kv namespace create WATCHES   # paste the id into wrangler.jsonc
npm run dev                                 # then open http://localhost:8787
npm run deploy
```

To trigger the hourly check locally: `curl "http://localhost:8787/__scheduled?cron=0+*+*+*+*"`.

## What I'd change

- Email alerts (needs a sending domain).
- More hiring platforms (Workable, SmartRecruiters), and Cloudflare Browser Rendering for custom careers pages.
- A daily digest option instead of instant pings.

## License

MIT
