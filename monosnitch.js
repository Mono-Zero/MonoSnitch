#!/usr/bin/env node
/**
 * MonoSnitch: snitches on who a website secretly talks to.
 *
 * Copyright (c) 2026 MonoZero
 * SPDX-License-Identifier: MIT
 * Licensed under the MIT License. See the LICENSE file for details.
 */

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const USER_AGENT =
  'MonoSnitch/0.1 (+https://github.com/Mono-Zero/monosnitch)';
const MAX_BYTES = 2 * 1024 * 1024; // stop reading after 2 MB
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 10000; // for the whole run redirects included

// reading the cmd line

const args = process.argv.slice(2);
const wantJson = args.includes('--json');
const input = args.find((a) => !a.startsWith('--'));
if (!input) {
  console.error('Usage: monosnitch <url> [--json]');
  process.exit(1);
}

let url;
try {
  url = new URL(input.includes('://') ? input : 'https://' + input);
} catch {
  console.error('That does not look like a URL.');
  process.exit(1);
}

// safe guards

const blocked = (msg = 'Refusing to snitch on local or private addresses.') =>
  Object.assign(new Error(msg), { blocked: true });

const isPrivateIPv4 = (ip) => {
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224 // multicast and reserved
  );
};

const isPrivateIPv6 = (ip) => {
  const x = ip.toLowerCase();
  return (
    x === '::' ||
    x === '::1' ||
    x.startsWith('::ffff:') || // IPv4-mapped
    /^f[cd]/.test(x) || // unique local
    /^fe[89ab]/.test(x) // link-local
  );
};

const isPrivateIp = (ip) =>
  isIP(ip) === 4 ? isPrivateIPv4(ip) : isPrivateIPv6(ip);

// Checks one URL run on the first URL and any redirects
async function assertPublic(u) {
  if (!['http:', 'https:'].includes(u.protocol)) {
    throw blocked('Only http and https URLs are supported.');
  }
  const host = u.hostname.replace(/\.$/, '').toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw blocked();
  }
  if (host.startsWith('[')) throw blocked(); // IPv6 address literals
  if (isIP(host)) {
    if (isPrivateIp(host)) throw blocked();
    return;
  }
  // A normal looking name can look like a private address
  const addrs = await lookup(host, { all: true });
  if (addrs.some((a) => isPrivateIp(a.address))) throw blocked();
}

// website text doesn't touch the terminal
const clean = (s) =>
  String(s).replace(/[\u0000-\u001f\u007f-\u009f]/g, '?').slice(0, 100);

// fetching the page limiting manual redirects

let res;
let html = '';
let current = url;
const setCookies = [];
try {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let redirects = 0;
  while (true) {
    await assertPublic(current);
    res = await fetch(current, {
      headers: { 'User-Agent': USER_AGENT },
      redirect: 'manual',
      signal,
    });
    setCookies.push(...(res.headers.getSetCookie?.() ?? []));

    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel();
      if (++redirects > MAX_REDIRECTS) throw new Error('Too many redirects');
      current = new URL(location, current);
      continue;
    }
    break;
  }

  if (res.body) {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_BYTES) {
        await reader.cancel();
        break;
      }
      chunks.push(value);
    }
    html = Buffer.concat(chunks).toString('utf8');
  }
} catch (err) {
  const why = err.blocked
    ? err.message
    : err.cause?.code ??
      (typeof err.code === 'string' ? err.code : err.message);
  console.error(err.blocked ? why : `Could not fetch that page: ${why}`);
  process.exit(1);
}

const finalUrl = current.href;

// third party domains

const pageHost = current.hostname;

// Suffixes where the site is sitting under like free host sites and country domains
const MULTI_PART_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk',
  'com.au', 'net.au', 'org.au',
  'co.nz', 'co.jp', 'co.in', 'co.za',
  'com.br', 'com.mx', 'com.tr', 'com.cn',
  'vercel.app', 'netlify.app', 'github.io', 'pages.dev', 'workers.dev',
  'herokuapp.com', 'web.app', 'firebaseapp.com', 'blogspot.com', 'wordpress.com',
]);

const baseDomain = (host) => {
  const parts = host.split('.');
  const lastTwo = parts.slice(-2).join('.');
  return MULTI_PART_SUFFIXES.has(lastTwo) ? parts.slice(-3).join('.') : lastTwo;
};

// Tag length is capped so a hostile page cannot make the regex crawl
const tagPattern =
  /<(script|img|iframe|link|source|video|audio|embed|form)\b[^>]{0,2000}>/gi;
const attrPattern = /\b(?:src|href|action|data-src)\s*=\s*["']([^"']+)["']/gi;

const thirdParty = new Map(); // gives domain and tag types

for (const tag of html.match(tagPattern) ?? []) {
  const type = tag.slice(1).split(/[\s>]/)[0].toLowerCase();
  for (const m of tag.matchAll(attrPattern)) {
    try {
      const host = new URL(m[1], finalUrl).hostname;
      if (host && baseDomain(host) !== baseDomain(pageHost)) {
        if (!thirdParty.has(host)) thirdParty.set(host, new Set());
        thirdParty.get(host).add(type);
      }
    } catch {
      // not a real URL stuff like a blob and etc just skip it
    }
  }
}

// Lable known trackers and etc

// a small known list you can add or remove stuff here
const KNOWN = {
  'googletagmanager.com': ['Google Tag Manager', 'tracker'],
  'google-analytics.com': ['Google Analytics', 'tracker'],
  'doubleclick.net': ['Google Ads', 'tracker'],
  'googlesyndication.com': ['Google Ads', 'tracker'],
  'facebook.net': ['Meta Pixel', 'tracker'],
  'adthrive.com': ['AdThrive ad network', 'tracker'],
  'hotjar.com': ['Hotjar session recording', 'tracker'],
  'clarity.ms': ['Microsoft Clarity', 'tracker'],
  'ck.page': ['Kit (ConvertKit) signup forms', 'email'],
  'youtube.com': ['YouTube embed', 'embed'],
  'youtube-nocookie.com': ['YouTube embed (privacy mode)', 'embed'],
  'fonts.googleapis.com': ['Google Fonts', 'font'],
  'fonts.gstatic.com': ['Google Fonts', 'font'],
  'cdnjs.cloudflare.com': ['cdnjs', 'cdn'],
  'cdn.jsdelivr.net': ['jsDelivr', 'cdn'],
  'unpkg.com': ['unpkg', 'cdn'],
  'mzfonts.pages.dev': ['MzFonts', 'font'],
};

const label = (host) => {
  for (const [domain, info] of Object.entries(KNOWN)) {
    if (host === domain || host.endsWith('.' + domain)) return info;
  }
  return ['Unknown', 'other'];
};

// this is the cookies the server sets this will not show the value of any cookies

const cookies = setCookies.map((raw) => {
  const [first, ...rest] = raw.split(';').map((p) => p.trim());
  const attrs = {};
  for (const part of rest) {
    const [k, ...v] = part.split('=');
    attrs[k.toLowerCase()] = v.join('=') || true;
  }

  let lifetime = 'session only';
  let days = NaN;
  if (attrs['max-age']) days = Number(attrs['max-age']) / 86400;
  else if (attrs.expires) days = (new Date(attrs.expires) - Date.now()) / 86400000;
  if (Number.isFinite(days)) {
    lifetime = days < 1 ? 'under a day' : `${Math.round(days)} day(s)`;
  }

  const flags = ['secure', 'httponly'].filter((f) => attrs[f]);
  return { name: clean(first.split('=')[0]), lifetime, flags };
});

// print the final report

if (wantJson) {
  const domains = [...thirdParty].map(([host, types]) => {
    const [name, kind] = label(host);
    return { host, name, kind, loadedBy: [...types] };
  });
  console.log(
    JSON.stringify(
      {
        url: finalUrl,
        status: res.status,
        thirdPartyDomains: domains,
        cookies,
        note: 'static HTML only; JavaScript-injected trackers and cookies are not shown',
      },
      null,
      2
    )
  );
} else {
  console.log(`\n${res.status} ${clean(finalUrl)}`);
  if (thirdParty.size === 0) {
    console.log('No third-party domains found in the HTML.');
  } else {
    const rows = [...thirdParty].sort(
      (a, b) => (label(b[0])[1] === 'tracker') - (label(a[0])[1] === 'tracker')
    );
    const trackers = rows.filter(([host]) => label(host)[1] === 'tracker').length;
    console.log(`Talks to ${thirdParty.size} other domain(s), ${trackers} known tracker(s):\n`);
    for (const [host, types] of rows) {
      const [name, kind] = label(host);
      console.log(`  ${kind.padEnd(8)} ${clean(host)}  ${name} (${[...types].join(', ')})`);
    }
  }

  console.log(`\nCookies set by the server: ${cookies.length}`);
  for (const c of cookies) {
    const flags = c.flags.length ? `, ${c.flags.join(' ')}` : '';
    console.log(`  ${c.name}  lasts ${c.lifetime}${flags}`);
  }

  console.log(
    '\nNote: static HTML only. Trackers and cookies added by JavaScript are not shown.'
  );
}

// Copyright (c) 2026 MonoZero. MIT License.
