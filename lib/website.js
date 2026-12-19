// Checks business websites and prepares a viewable copy when a site refuses to be embedded.
// The addresses come from public data, so requests to private networks are always refused.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { UserError } from './net.js';

const MAX_BYTES = 4 * 1024 * 1024;
const TIMEOUT = 15000;
const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) BusinessFinder/1.0',
  Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en,*;q=0.5',
  'Accept-Encoding': 'gzip, deflate, br',
};

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(address, prefix, 'ipv4');
const publicV6 = new net.BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');

export function isPublicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  // 6to4 and Teredo addresses can wrap a private IPv4 address.
  if (family === 6) return publicV6.check(address, 'ipv6') && !/^(2002:|2001:0?:)/i.test(address);
  return false;
}

// Checking inside the lookup means the address we verified is the address we connect to.
function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    const allowed = addresses.filter((a) => isPublicAddress(a.address));
    if (!allowed.length) return callback(Object.assign(new Error('Address not allowed'), { code: 'EBLOCKED' }));
    return options.all ? callback(null, allowed) : callback(null, allowed[0].address, allowed[0].family);
  });
}

export function parseUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new UserError('That website address is not valid.');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const badPort = url.port && !['80', '443', '8080', '8443'].includes(url.port);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || badPort || (net.isIP(host) && !isPublicAddress(host))) {
    throw new UserError('That website address is not allowed.');
  }
  return url;
}

function request(url, signal) {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    client.get(url, { headers: BROWSER_HEADERS, lookup: safeLookup, signal }, resolve).on('error', reject);
  });
}

// Follows redirects and returns the final response with its body still unread.
async function open(address, signal) {
  let url = parseUrl(address);
  for (let hop = 0; hop < 8; hop++) {
    const response = await request(url, signal);
    const { location } = response.headers;
    if (response.statusCode < 300 || response.statusCode > 399 || !location) return { url, response };
    response.destroy();
    url = parseUrl(new URL(location, url).href);
  }
  throw Object.assign(new Error('Too many redirects'), { code: 'EREDIRECT' });
}

export function canEmbed(headers) {
  if (/deny|sameorigin|allow-from/i.test(headers['x-frame-options'] || '')) return false;
  const policy = /frame-ancestors([^;,]*)/i.exec(String(headers['content-security-policy'] || ''));
  return !policy || /(^|\s)(\*|https?:)(\s|$)/.test(policy[1]);
}

function explain(error) {
  const code = error.code || error.name || '';
  if (/ENOTFOUND|EAI_AGAIN|ENODATA/.test(code)) return 'The domain does not exist';
  if (/ABORT|TIMEDOUT|Timeout/i.test(code)) return 'The site did not answer in time';
  if (/CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO|ALTNAME|EPROTO/.test(code)) return 'The site has a security certificate problem';
  if (code === 'EREDIRECT') return 'The site redirects endlessly';
  if (code === 'EBLOCKED') return 'The address is not a public website';
  return 'The site refused the connection';
}

// state: "ok" (works), "unsure" (answers, but blocks automated checks), "down".
export async function checkWebsite(address) {
  parseUrl(address);
  try {
    const { url, response } = await open(address, AbortSignal.timeout(TIMEOUT));
    response.destroy();
    const status = response.statusCode;
    const result = { status, url: url.href, embed: canEmbed(response.headers) };
    if (status < 400) return { ...result, state: 'ok', message: 'Working' };
    if ([401, 403, 405, 406, 429, 503].includes(status)) return { ...result, state: 'unsure', message: 'Answers, but blocks automated checks' };
    return { ...result, state: 'down', message: `Error ${status}` };
  } catch (error) {
    return { state: 'down', embed: false, url: address, message: error instanceof UserError ? error.message : explain(error) };
  }
}

const decoders = { gzip: promisify(zlib.gunzip), 'x-gzip': promisify(zlib.gunzip), br: promisify(zlib.brotliDecompress), deflate: promisify(zlib.inflate) };

// The copy runs in an isolated origin where browser storage and history changes throw errors, which
// stops many sites from starting. Give them harmless stand-ins, and report a page that stays empty.
const HELPER = `<script>(function(){
var make=function(){var d={};return{getItem:function(k){return Object.prototype.hasOwnProperty.call(d,k)?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d={}},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}};
['localStorage','sessionStorage'].forEach(function(n){try{Object.defineProperty(window,n,{value:make(),configurable:true})}catch(e){}});
try{Object.defineProperty(document,'cookie',{get:function(){return ''},set:function(){},configurable:true})}catch(e){}
['pushState','replaceState'].forEach(function(n){var f=history[n];history[n]=function(){try{return f.apply(history,arguments)}catch(e){}}});
setTimeout(function(){var b=document.body;if(!b||(b.innerText||'').trim().length<20)parent.postMessage('business-finder:blank','*')},5000);
})()</script>`;

export function prepareHtml(buffer, baseUrl, { scripts = false } = {}) {
  // latin1 keeps every byte intact, whatever the page's real character set is.
  const base = `<base href="${baseUrl.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}">`;
  const html = buffer.toString('latin1').replace(/<meta[^>]+http-equiv\s*=\s*["']?(content-security-policy|x-frame-options)[^>]*>/gi, '');
  const extra = (/<base\s[^>]*href/i.test(html) ? '' : base) + (scripts ? HELPER : '');
  const head = /<head(\s[^>]*)?>/i;
  return Buffer.from(head.test(html) ? html.replace(head, (tag) => tag + extra) : extra + html, 'latin1');
}

async function download(address, timeout) {
  const { url, response } = await open(address, AbortSignal.timeout(timeout));
  const type = response.headers['content-type'] || 'text/html';
  if (!/text\/html|xhtml/i.test(type)) {
    response.destroy();
    throw new UserError('This address is not a web page.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new UserError('This page is too large to preview.');
    chunks.push(chunk);
  }
  let body = Buffer.concat(chunks);
  const decode = decoders[(response.headers['content-encoding'] || '').toLowerCase()];
  if (decode && body.length) body = await decode(body, { maxOutputLength: MAX_BYTES * 4 });
  return { url, type, body, status: response.statusCode };
}

// The text of a working page, for lib/finder.js.
export async function fetchPage(address) {
  const { url, body, status } = await download(address, 9000);
  if (status >= 400) throw new Error(`Error ${status}`);
  return { url: url.href, html: body.toString('utf8') };
}

// Fetches the page so it can be shown in a locked-down frame (see the sandbox header in server.js).
export async function fetchPreview(address, options) {
  try {
    const { url, type, body } = await download(address, TIMEOUT);
    return { type, body: prepareHtml(body, url.href, options) };
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw new UserError(explain(error) + '.', 502);
  }
}
