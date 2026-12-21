// Looks for the website of a business whose public listing has none.
// It guesses likely addresses from the social pages, email and name, then reads each page for proof.
//   "verified": the page shows the business's own phone number, email, or name with postcode.
//   "possible": the address fits the business, but nothing on the page proves it. A person decides.
import dns from "node:dns/promises";
import { fetchPage } from "./website.js";
import { NOT_OFFICIAL_REGEX } from "./places.js";

const FREE_MAIL =
  /^(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|aol|rediffmail|proton|protonmail|gmx|zoho|mail|yandex|qq|163)\./;
const PARKED =
  /domain (name )?(is |may be |could be )?(for sale|parked|available)|buy this domain|sedoparking|hugedomains|brand new domain|this domain (has|is) (expired|registered)|default web ?page|welcome to nginx|apache2? (ubuntu )?default|account (has been )?suspended|index of \//i;
const LEGAL = /\b(pvt|private|ltd|limited|llp|llc|inc|plc|gmbh)\b\.?/gi;
const NOT_A_HANDLE = new Set([
  "pages",
  "people",
  "profile",
  "groups",
  "share",
  "sharer",
  "intent",
  "home",
  "watch",
  "channel",
  "user",
  "company",
  "places",
  "reel",
  "explore",
  "public",
]);
const COUNTRY_ENDINGS = {
  IN: ["com", "in", "co.in", "co"],
  GB: ["co.uk", "com", "uk"],
  US: ["com", "net", "us"],
  AU: ["com.au", "com"],
  BD: ["com", "com.bd"],
  AE: ["com", "ae"],
  CA: ["ca", "com"],
};
const MAX_PAGES = 8;
const COMMON = new Set([
  "restaurant",
  "community",
  "government",
  "international",
  "national",
  "primary",
  "institute",
  "academy",
  "fitness",
  "hospital",
  "computer",
  "electronics",
  "physiotherapy",
]);

const plain = (text) =>
  String(text || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
export const squash = (text) =>
  plain(text)
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]/g, "");
const official = new RegExp(NOT_OFFICIAL_REGEX, "i");

function coreName(name) {
  // "Gold's Gym | Koramangala, Bangalore" -> "Gold's Gym"
  return (
    name
      .split(/\s[|–—-]\s|[|(,]/)[0]
      .replace(LEGAL, " ")
      .trim() || name
  );
}

function handles(profiles) {
  const found = [];
  for (const link of profiles) {
    let url;
    try {
      url = new URL(link);
    } catch {
      continue;
    }
    if (
      !/(facebook|instagram|youtube|twitter|linkedin|x)\.com$/i.test(
        url.hostname,
      )
    )
      continue;
    const part = url.pathname
      .split("/")
      .filter(Boolean)
      .find((p) => !NOT_A_HANDLE.has(p.toLowerCase()));
    const handle = squash(decodeURIComponentSafe(part || ""));
    if (
      handle.length >= 5 &&
      handle.length <= 40 &&
      !/^\d+$/.test(handle) &&
      !/\d{8}/.test(handle)
    )
      found.push(handle);
  }
  return found;
}

function decodeURIComponentSafe(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

// "Kangaroo Kids International Preschool" -> ["kangarookids"]: the part a chain would use for its website.
function brandNames(business) {
  const words = plain(coreName(business.name))
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const city = squash(business.city);
  const brands = [];
  if (words.length > 2 && !COMMON.has(words[0]))
    brands.push(words.slice(0, 2).join(""));
  if (words.length > 1 && !COMMON.has(words[0])) brands.push(words[0]);
  return brands.filter((b) => b.length >= 8 && b !== city);
}

// Returns [{ host, own }]; own = it comes from the business's own email or social name.
export function candidates(business) {
  const name = squash(coreName(business.name));
  const category = squash((business.category || "").split(" ").pop());
  const endings = COUNTRY_ENDINGS[business.country] || [
    "com",
    (business.country || "com").toLowerCase(),
  ];
  const list = new Map();
  const add = (host, own) => {
    if (!list.has(host)) list.set(host, { host, own });
  };
  for (const email of business.emails) {
    const domain = email.split("@")[1]?.toLowerCase();
    if (
      domain &&
      /^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain) &&
      !FREE_MAIL.test(domain) &&
      !official.test(`https://${domain}/`)
    )
      add(domain, true);
  }
  const labels = new Map();
  for (const handle of handles(business.profiles)) {
    // A social name unlike the business name is still worth a look, but then the page must prove the match.
    labels.set(
      handle,
      name.length >= 4 && (handle.includes(name) || name.includes(handle)),
    );
  }
  if (name.length >= 5 && name.length <= 40) {
    if (!labels.has(name)) labels.set(name, false);
    if (
      category.length >= 3 &&
      !name.includes(category) &&
      !labels.has(name + category)
    )
      labels.set(name + category, false);
  }
  for (const [label, own] of labels)
    for (const ending of endings) add(`${label}.${ending}`, own);
  for (const brand of brandNames(business)) {
    for (const ending of endings)
      if (!list.has(`${brand}.${ending}`))
        list.set(`${brand}.${ending}`, {
          host: `${brand}.${ending}`,
          own: false,
          brand,
        });
  }
  return [...list.values()].slice(0, 24);
}

export function visibleText(html) {
  return html
    .replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&(nbsp|#160);/gi, " ")
    .replace(/&(#39|rsquo|apos);/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function phonePattern(dial) {
  const digits = dial.replace(/\D/g, "");
  if (digits.length < 9) return null;
  // The last digits, allowing the usual separators, and not as part of a longer number.
  return new RegExp(
    `${digits
      .slice(-Math.min(10, digits.length - 1))
      .split("")
      .join("[\\s().\\-]{0,3}")}(?!\\d)`,
  );
}

// brand = the address is only the first part of the name, so without contact details it is at most "possible".
export function judge(html, business, own, brand) {
  const text = visibleText(html);
  if (text.length < 30 || PARKED.test(text)) return null;
  if (business.phones.some((p) => phonePattern(p.dial)?.test(html)))
    return "verified";
  const lower = html.toLowerCase();
  if (
    business.emails.some((e) => e.length > 5 && lower.includes(e.toLowerCase()))
  )
    return "verified";
  const hasName = squash(text).includes(squash(coreName(business.name)));
  const words = plain(text);
  if (brand)
    return business.city &&
      squash(text).includes(brand) &&
      words.includes(plain(business.city))
      ? "possible"
      : null;
  if (
    hasName &&
    business.postcode &&
    new RegExp(
      `(^|\\D)${business.postcode.replace(/[^\w ]/g, "")}(\\D|$)`,
      "i",
    ).test(text)
  )
    return "verified";
  if (own) return "possible";
  return hasName && business.city && words.includes(plain(business.city))
    ? "possible"
    : null;
}

function contactLink(html, base) {
  for (const [, href] of html.matchAll(
    /<a\b[^>]*href\s*=\s*["']([^"'#]+)["']/gi,
  )) {
    if (!/contact|reach-?us|about/i.test(href)) continue;
    try {
      const url = new URL(href, base);
      if (url.hostname === new URL(base).hostname && url.href !== base)
        return url.href;
    } catch {
      // Not a usable link.
    }
  }
  return null;
}

async function inspect({ host, own, brand }, business, load) {
  const page = await load(`https://${host}/`)
    .catch(() => load(`http://${host}/`))
    .catch(() => null);
  if (!page || official.test(page.url)) return null;
  let level = judge(page.html, business, own, brand);
  if (level === "verified") return { url: page.url, level };
  const contact = level && contactLink(page.html, page.url);
  if (contact) {
    const second = await load(contact).catch(() => null);
    if (second && judge(second.html, business, own, brand) === "verified")
      level = "verified";
  }
  return level && { url: page.url, level };
}

// Resolves to { url, level } where level is "verified", "possible" or "none".
export async function findWebsite(
  business,
  {
    load = fetchPage,
    exists = (host) =>
      dns.lookup(host).then(
        () => true,
        () => false,
      ),
  } = {},
) {
  const options = candidates(business);
  const alive = await Promise.all(options.map((o) => exists(o.host)));
  const live = options.filter((_, i) => alive[i]).slice(0, MAX_PAGES);
  const results = (
    await Promise.all(live.map((option) => inspect(option, business, load)))
  ).filter(Boolean);
  return (
    results.find((r) => r.level === "verified") ||
    results[0] || { url: "", level: "none" }
  );
}
