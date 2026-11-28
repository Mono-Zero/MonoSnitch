# MonoSnitch

Snitches on who a website talks to.

Point it at a URL and it tells you which other domains that page loads things from (scripts, images, embeds, fonts), which of them are known trackers, and which cookies the site's server sets.

No tracking. No storage. No telemetry. No dependencies. Open source.

## Why it exists

Plenty of tools will tell you what a site is doing, and a lot of them want to know what *you* are doing in return. MonoSnitch is the version that doesn't. It runs on your machine, makes its request straight to the site you asked about, prints a report, and forgets everything. There is no server, no account, no database, and nothing that phones home. The only network traffic is the page you pointed it at.

## Usage

You need [Node.js](https://nodejs.org) 20 or newer.

```
npx monosnitch example.com
```

Or run it from source:

```
git clone https://github.com/Mono-Zero/monosnitch
cd monosnitch
node monosnitch.js example.com
```

The `https://` is optional. Add `--json` for machine-readable output:

```
npx monosnitch example.com --json
```

### Example

```
200 https://vetnab.vercel.app/
Talks to 1 other domain(s), 0 known tracker(s):

  font     mzfonts.pages.dev  MzFonts (link)

Cookies set by the server: 0

Note: static HTML only. Trackers and cookies added by JavaScript are not shown.
```

And the same page with `--json`:

```json
{
  "url": "https://vetnab.vercel.app/",
  "status": 200,
  "thirdPartyDomains": [
    {
      "host": "mzfonts.pages.dev",
      "name": "MzFonts",
      "kind": "font",
      "loadedBy": ["link"]
    }
  ],
  "cookies": [],
  "note": "static HTML only; JavaScript-injected trackers and cookies are not shown"
}
```
## Installing right now

MonoSnitch isn't on npm yet. My signup is being blocked as a suspected bot, so `npx monosnitch` won't work for now.

Run it straight from GitHub instead (needs Node 20+ and git):

```
npx github:Mono-Zero/monosnitch example.com
```

Same flags, same output. Once the npm account goes through, this section goes away.

## What it can't see

MonoSnitch is honest about its blind spots, so here they are:

- **Static HTML only.** It reads the page the way it arrives. It does not run JavaScript, so trackers and cookies that scripts add afterwards will not show up. A real browser with a blocker will often count more than MonoSnitch does, especially on ad-heavy sites, where ad scripts pull in more ad scripts.
- **Server cookies only.** It reports cookies the page's own server sets through response headers, including during redirects. Cookies set by scripts or by other domains are invisible to it. It prints cookie names and lifetimes, never their values.
- **A small, hand-made label list.** Domains it doesn't recognise show up as `other`. An `other` is not a clean bill of health, it just means MonoSnitch has no label for it yet.
- **One page at a time.** It audits only the page you give it. Site-wide trackers usually show up on any page, but page-specific embeds (a video, a checkout widget) may only appear on the pages that use them.

## How it behaves

- Makes one page request per run (plus any redirects, up to 5) and nothing else.
- Identifies itself honestly: `MonoSnitch/0.1 (+https://github.com/Mono-Zero/monosnitch)`.
- Does not crawl and does not read `robots.txt`. It fetches the single page you ask for, the same as opening it in a browser.
- Refuses `localhost`, private network addresses, and anything that resolves to one, including after a redirect. This is a best-effort guard, not a hardened sandbox, so don't wrap MonoSnitch in a public service without adding your own protections.
- Stops reading after 2 MB, and gives up after 10 seconds for the whole run.
- Strips control characters from anything a website controls before printing it, so a hostile page can't mess with your terminal.

## Adding to the tracker list

The labels live in one block near the top of `monosnitch.js`:

```js
'googletagmanager.com': ['Google Tag Manager', 'tracker'],
```

Domain on the left, `[friendly name, kind]` on the right. Kinds currently in use are `tracker`, `embed`, `font`, `cdn`, and `email`. Adding a domain is a one-line pull request, and it's the easiest way to help.

## License

MIT. Copyright (c) 2026 MonoZero. See [LICENSE](LICENSE).
