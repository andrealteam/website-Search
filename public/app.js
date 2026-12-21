const $ = (id) => document.getElementById(id);
const siteStates = new Map(); // website address -> result of the last test
let statuses = [];
let view = 'search'; // or "leads"
let data = null; // last search response
let leads = [];
let shown = []; // businesses currently in the list
let page = 1;
let request = 0; // identifies the newest search or view change
let viewNumber = 0;

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null && c !== false && c !== ''));
  return node;
}

function button(text, onClick, props = {}) {
  const node = el('button', { type: 'button', textContent: text, ...props });
  node.addEventListener('click', onClick);
  return node;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

// A button with an icon, and its text in a <span> so that setLabel can change it.
function iconButton(name, text, onClick, props = {}) {
  const node = button('', onClick, props);
  node.append(icon(name), el('span', { textContent: text }));
  return node;
}

// An icon without visible text needs a name for screen readers and a tooltip.
function squareButton(name, title, onClick) {
  const node = button('', onClick, { className: 'square', title });
  node.setAttribute('aria-label', title);
  node.append(icon(name));
  return node;
}

const setLabel = (control, text) => { (control.querySelector('span') || control).textContent = text; };

const link = (href, text) => el('a', { href, textContent: text, target: '_blank', rel: 'noopener noreferrer' });

// Leaves the page, so whoever is waiting for an answer never gets one.
function signInAgain() {
  location.replace('/login.html?' + new URLSearchParams({ next: location.pathname + location.search }));
  return new Promise(() => {});
}

// How the server finds a business again.
const ref = ({ id, lat, lon }) => ({ id, lat, lon });

async function api(path, body) {
  let response;
  try {
    response = await fetch(path, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    throw new Error('Cannot reach Business Finder. Check that it is still running.');
  }
  if (response.status === 401) return signInAgain();
  // A crashed or overloaded server may answer with something other than JSON.
  const result = await response.json().catch(() => ({ error: 'The server did not answer properly. Please try again.' }));
  if (!response.ok || (result.error && !Array.isArray(result))) throw new Error(result.error);
  return result;
}

const number = (n) => n.toLocaleString('en');
const host = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};
const googleUrl = (b) => 'https://www.google.com/search?' + new URLSearchParams({ q: [b.name, b.city].filter(Boolean).join(' ') });

function showMessage(text, isError = false, ...extra) {
  $('message').replaceChildren(text, ...extra);
  $('message').classList.toggle('error', isError);
}

/* ---------- Map ---------- */

const map = L.map('map', { zoomControl: false }).setView([20, 10], 2);
L.control.zoom({ position: 'topright' }).addTo(map);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);
const layer = L.layerGroup().addTo(map);
const markers = new Map();
new ResizeObserver(() => map.invalidateSize()).observe($('map'));

const pinIcon = (text, kind = '', size = 26) => L.divIcon({ className: `marker ${kind}`, html: String(text), iconSize: [size, size] });

function drawMap() {
  layer.clearLayers();
  markers.clear();
  shown.forEach((business, i) => {
    const marker = L.marker([business.lat, business.lon], { icon: pinIcon(i + 1, `s-${business.websiteStatus}`), title: business.name, alt: business.name });
    marker.on('click', () => select(business, { scroll: true }));
    markers.set(business.id, marker.addTo(layer));
  });
  const points = shown.map((b) => [b.lat, b.lon]);
  if (view === 'search' && data) {
    const center = [data.center.lat, data.center.lon];
    L.marker(center, { icon: pinIcon('', hereAt ? 'here' : 'center', hereAt ? 18 : 14), title: data.location, alt: data.location, zIndexOffset: -100 }).bindTooltip(data.location).addTo(layer);
    if (data.radiusKm) {
      const circle = L.circle(center, { radius: data.radiusKm * 1000, color: '#0d6a58', weight: 1.5, fillOpacity: 0.04, interactive: false }).addTo(layer);
      points.push(circle.getBounds().getNorthEast(), circle.getBounds().getSouthWest());
    } else points.push(center);
  }
  if (points.length) map.fitBounds(points, { padding: [30, 30], maxZoom: 16, animate: false });
}

function select(business, { scroll = false } = {}) {
  document.querySelector('#rows .selected')?.classList.remove('selected');
  const row = rowOf(business.id);
  row?.classList.add('selected');
  if (scroll) row?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  shown.forEach((b, i) => {
    const marker = markers.get(b.id);
    marker?.setIcon(pinIcon(i + 1, b.id === business.id ? 'selected' : `s-${b.websiteStatus}`));
    marker?.setZIndexOffset(b.id === business.id ? 1000 : 0);
  });
  if ($('viewer').hidden) map.panInside([business.lat, business.lon], { padding: [60, 60] });
}

/* ---------- Search ---------- */

const FIELDS = ['q', 'where', 'radius', 'find', 'website', 'category', 'sort'];

// "22.586,88.49" while the Where field holds your own position; '' for a typed place.
let hereAt = '';
let findTimer;
function setHere(at) {
  hereAt = at;
  $('locate').classList.toggle('on', Boolean(at));
}

function currentParams() {
  const params = new URLSearchParams();
  for (const id of FIELDS) {
    const value = $(id).value.trim();
    if (value) params.set(id, value);
  }
  if (hereAt) params.set('at', hereAt);
  if ($('phone').checked) params.set('phone', '1');
  return params;
}

function showLoading() {
  setHome(false);
  $('google-off').hidden = true;
  $('start').hidden = true;
  $('heading').hidden = true;
  $('pager').hidden = true;
  $('rows').replaceChildren(...Array.from({ length: 6 }, () => el('li', { className: 'loading' }, el('span'), el('div', {}, el('div', { className: 'bar' }), el('div', { className: 'bar' }), el('div', { className: 'bar' })))));
}

// typing: keep the list on screen until the new one is there, and do not fill the browser history.
async function search({ toPage = 1, updateAddress = true, typing = false } = {}) {
  clearTimeout(findTimer);
  const mine = ++request;
  setView('search');
  const params = currentParams();
  if (toPage > 1) params.set('page', toPage);
  if (!typing) {
    $('search-button').disabled = true;
    showLoading();
    showMessage('Searching…');
  }
  const started = Date.now();
  const timer = setInterval(() => {
    const seconds = Math.round((Date.now() - started) / 1000);
    if (mine === request && seconds >= 3) showMessage(`Downloading business data for this area (${seconds} s). This can take up to a minute for a large city and happens once per area.`);
  }, 1000);
  try {
    const result = await api('/api/search?' + params);
    if (mine !== request) return;
    data = result;
    page = result.page;
    if (updateAddress) history[typing ? 'replaceState' : 'pushState'](null, '', '?' + params);
    renderSearch();
  } catch (error) {
    if (mine !== request) return;
    data = null;
    renderList([]);
    $('toolbar').hidden = true;
    showMessage(error.message, true);
  } finally {
    clearInterval(timer);
    if (mine === request) $('search-button').disabled = false;
  }
}

function renderSearch() {
  const notes = [];
  if (data.correctedTo) notes.push(`Nothing matched “${$('q').value.trim()}”, so these are results for “${data.correctedTo}”.`);
  if (data.limited) notes.push(`This place is large, so only the ${data.radiusKm} km around its centre is searched.`);
  const find = $('find').value.trim();
  const clear = find && data.total && !data.filtered && button('Clear this search', () => {
    $('find').value = '';
    $('find').focus();
    refine();
  });
  if (data.total && !data.filtered) notes.push(data.matching || !find ? 'No businesses match these filters.' : `None of the ${number(data.total)} results match “${find}”.`);
  const wider = [2, 5, 10, 25].find((km) => data.radiusKm && km > data.radiusKm);
  const widen = data.total < 5 && wider && button(`Search within ${wider} km`, () => {
    $('radius').value = String(wider);
    search();
  });
  if (widen) notes.push(data.total ? 'Only a few businesses are this close.' : 'Nothing matched this close.');
  else if (!data.total) notes.push('Try a broader term or a larger area.');
  showMessage(notes.join(' '), false, ...[widen, clear].filter(Boolean));

  $('toolbar').hidden = !data.total;
  $('heading').hidden = false;
  const count = data.filtered === data.total ? number(data.total) : `${number(data.filtered)} of ${number(data.total)}`;
  $('heading').querySelector('h2').textContent = `${count} ${data.total === 1 ? 'result' : 'results'} ${data.radiusKm ? `within ${data.radiusKm} km of` : 'in'} ${data.location}`;
  renderCounts();

  const selected = $('category').value;
  const options = data.categories.map((c) => [c.value, `${c.label} (${c.count})`]);
  if (selected && !options.some(([value]) => value === selected)) options.push([selected, `${selected.replace(/_/g, ' ')} (0)`]);
  $('category').replaceChildren(...[['', 'All categories'], ...options].map(([value, textContent]) => el('option', { value, textContent })));
  $('category').value = selected;
  markActiveFilters();

  $('pager').hidden = data.pages <= 1;
  $('page-label').textContent = `Page ${page} of ${number(data.pages)}`;
  $('previous').disabled = page <= 1;
  $('next').disabled = page >= data.pages;
  renderList(data.items);
  findMissingWebsites();
}

function renderCounts() {
  $('google-off').hidden = !(googleOff && view === 'search' && data.unknownWebsite);
  $('heading').querySelector('p').textContent = data.total ? `${number(data.withPhone)} with a phone number` : '';
  const tabs = [['', 'All', data.matching], ['yes', 'Has a website', data.withWebsite], ['possible', 'To confirm', data.possibleWebsite],
    ['unknown', 'Not found yet', data.unknownWebsite], ['no', 'No website', data.noWebsite]];
  // Keep the keyboard focus when the counts change while websites are being found.
  const focused = [...$('status-tabs').children].indexOf(document.activeElement);
  $('status-tabs').replaceChildren(...tabs.map(([value, label, count]) => {
    const tab = button('', () => {
      keepSearchTerms();
      $('website').value = value;
      search();
    }, { className: value && `s-${value}` });
    tab.setAttribute('aria-pressed', String($('website').value === value));
    tab.append(el('b', { textContent: number(count) }), el('span', {}, value && el('i'), label));
    return tab;
  }));
  $('status-tabs').children[focused]?.focus();
}

function markActiveFilters() {
  for (const id of ['category', 'lead-filter']) $(id).classList.toggle('active', Boolean($(id).value));
}

/* ---------- Leads ---------- */

function setView(next) {
  view = next;
  $('tab-search').toggleAttribute('aria-current', next === 'search');
  $('tab-leads').toggleAttribute('aria-current', next === 'leads');
  $('search-filters').hidden = next === 'leads';
  $('find-box').hidden = next === 'leads';
  if (next === 'leads') $('status-tabs').replaceChildren();
  $('lead-filter').hidden = next !== 'leads';
  $('find-all').hidden = next === 'leads';
}

async function openLeads({ updateAddress = true } = {}) {
  const mine = ++request;
  closeViewer();
  setView('leads');
  $('search-button').disabled = false;
  if (updateAddress) history.pushState(null, '', '?view=leads');
  showLoading();
  showMessage('');
  try {
    const result = await api('/api/leads');
    if (mine !== request) return;
    leads = result;
    renderLeads();
  } catch (error) {
    if (mine !== request) return;
    renderList([]);
    showMessage(error.message, true);
  }
}

function renderLeads() {
  $('google-off').hidden = true;
  const filter = $('lead-filter').value;
  const list = leads.filter((b) => !filter || b.lead.status === filter);
  $('toolbar').hidden = !leads.length;
  $('heading').hidden = false;
  $('pager').hidden = true;
  $('heading').querySelector('h2').textContent = filter ? `${number(list.length)} of ${number(leads.length)} leads` : `${number(leads.length)} ${leads.length === 1 ? 'lead' : 'leads'}`;
  $('heading').querySelector('p').textContent = leads.length ? 'Most recently changed first' : 'Set a status or write a note on any search result to save it here.';
  markActiveFilters();
  renderList(list);
}

/* ---------- List ---------- */

const rowOf = (id) => document.querySelector(`#rows > li[data-id="${CSS.escape(id)}"]`);

function renderList(items) {
  shown = items;
  $('start').hidden = true;
  $('rows').replaceChildren(...items.map(renderRow));
  $('check-sites').disabled = !items.some((b) => b.website);
  for (const id of ['export-xlsx', 'export-csv']) $(id).disabled = !items.length;
  drawMap();
}

function renderRow(business, index) {
  const pin = button(index + 1, () => {
    closeViewer();
    showMap(true);
    select(business);
    map.setView([business.lat, business.lon], Math.max(map.getZoom(), 16));
  }, { className: 'pin', title: 'Show on map' });
  pin.setAttribute('aria-label', `Show ${business.name} on the map`);
  const details = [business.category, business.address].filter(Boolean).join(' · ');
  const row = el('li', {}, pin, el('div', {},
    el('div', { className: 'top' },
      el('span', { className: 'name', textContent: business.name }),
      business.temporarilyClosed && el('span', { className: 'tag warn', textContent: 'Temporarily closed' }),
      business.confidence === 'Low' && el('span', { className: 'tag warn', textContent: 'Unreliable listing', title: 'The data source is not confident this listing is correct or current' }),
      view === 'search' && el('span', { className: 'distance', textContent: `${business.distance.toFixed(1)} km` })),
    el('div', { className: 'sub' }, details, details ? ' · ' : '', link(business.mapUrl, 'Google Maps')),
    el('div', { className: 'columns' }, contactCell(business), websiteCell(business), leadCell(business))));
  row.dataset.id = business.id;
  row.className = `s-${business.websiteStatus}`;
  row.addEventListener('mouseenter', () => markers.get(business.id)?.setZIndexOffset(900));
  return row;
}

const callLink = (phone) => el('a', { className: 'button call', href: `tel:${phone.dial}` }, icon('phone'), el('span', { textContent: 'Call' }));

function contactCell(business) {
  const cell = el('div');
  const [first, ...others] = business.phones;
  if (first) {
    cell.append(
      el('div', { className: 'value', textContent: first.text }),
      el('div', { className: 'small' },
        callLink(first),
        copyButton(first.text),
        others.length ? iconButton('qr', `${business.phones.length} numbers`, () => openCallDialog(business)) : squareButton('qr', 'Scan a code to call from your phone', () => openCallDialog(business))),
    );
  } else cell.append(el('div', { className: 'none', textContent: 'No phone number' }));
  if (business.emails[0]) {
    cell.append(el('a', { className: 'email', href: `mailto:${encodeURIComponent(business.emails[0]).replace('%40', '@')}`, textContent: business.emails[0], title: business.emails[0] }));
  }
  return cell;
}

const SOURCES = {
  verified: ['Found and verified', 'Not in the public listing. The page shows this business’s own contact details.'],
  linked: ['From another listing', 'Another listing with the same phone number and a matching name has this website.'],
  google: ['Google Maps', 'Google lists this website. Choose Save to keep it.'],
};

const siteLine = (kind, text) => el('div', { className: 'site-line' }, el('i'), el('span', { className: kind, textContent: text }));

function websiteCell(business) {
  const cell = el('div', { className: 'website' });
  if (business.website) {
    const state = el('div', { className: 'state' });
    state.dataset.site = business.website;
    showSiteState(state);
    cell.append(
      siteLine('value', host(business.website)),
      !SOURCES[business.websiteSource] ? '' : el('span', { className: 'tag', textContent: SOURCES[business.websiteSource][0], title: SOURCES[business.websiteSource][1] }),
      el('div', { className: 'small' }, iconButton('globe', 'View website', () => openWebsite(business, business.website)), business.websiteSource === 'google' ? button('Save', () => saveWebsite(business, business.website), { title: 'Confirm this address to keep it and include it in exports' }) : squareButton('edit', 'Change the website', () => openSiteDialog(business))),
      state,
    );
  } else if (business.possibleWebsite) {
    cell.append(
      siteLine('value', host(business.possibleWebsite)),
      el('span', { className: 'tag warn', textContent: 'Is this theirs?', title: 'The address fits this business, but the page does not show its contact details' }),
      el('div', { className: 'small' },
        iconButton('globe', 'View', () => openWebsite(business, business.possibleWebsite)),
        button('Yes', () => saveWebsite(business, business.possibleWebsite)),
        button('No', () => openSiteDialog(business, ''), { title: 'Enter the right website, or save it empty if there is none' })),
    );
  } else if (business.checkWebsite && view === 'search') {
    cell.append(siteLine('none', 'Looking for a website…'));
  } else {
    const confirmed = business.websiteStatus === 'no';
    const google = link(googleUrl(business), '');
    google.className = 'button';
    google.append(icon('search'), el('span', { textContent: 'Check Google' }));
    cell.append(
      siteLine('none', confirmed ? 'No website (confirmed)' : 'Website not found yet'),
      el('div', { className: 'small' }, !confirmed && google, button(confirmed ? 'Change' : 'Set', () => openSiteDialog(business), { title: 'Enter the website, or confirm that there is none' })),
    );
  }
  const profiles = business.profiles.slice(0, 3).flatMap((url, i) => [i ? ', ' : '', link(url, host(url).replace(/\.com$/, ''))]);
  if (profiles.length) cell.append(el('div', { className: 'sub' }, ...profiles));
  return cell;
}

function updateBusiness(business, changes) {
  Object.assign(business, changes);
  const row = rowOf(business.id);
  if (row) {
    row.querySelector('.website').replaceWith(websiteCell(business));
    const selected = row.classList.contains('selected');
    row.className = `s-${business.websiteStatus}${selected ? ' selected' : ''}`;
    if (!selected) markers.get(business.id)?.setIcon(pinIcon(shown.indexOf(business) + 1, `s-${business.websiteStatus}`));
  }
  $('check-sites').disabled = !shown.some((b) => b.website);
}

function leadCell(business) {
  const status = el('select', {}, ...statuses.map((s) => el('option', { value: s, textContent: s || 'Set status' })));
  status.setAttribute('aria-label', `Lead status for ${business.name}`);
  status.value = business.lead.status;
  status.classList.toggle('set', Boolean(status.value));
  const note = el('input', { type: 'text', maxLength: 1000, placeholder: 'Note', value: business.lead.note });
  note.setAttribute('aria-label', `Note for ${business.name}`);
  const save = async () => {
    const lead = { status: status.value, note: note.value };
    try {
      const result = await api('/api/lead', { ...ref(business), ...lead });
      business.lead = lead;
      status.classList.toggle('set', Boolean(lead.status));
      $('lead-count').textContent = number(result.leads);
      if ($('message').classList.contains('error')) showMessage('');
    } catch (error) {
      showMessage(`Could not save ${business.name}: ${error.message}`, true);
    }
  };
  status.addEventListener('change', save);
  note.addEventListener('change', save);
  return el('div', { className: 'lead' }, status, note);
}

function copyButton(text) {
  const node = squareButton('copy', 'Copy the number', async () => {
    const copied = await navigator.clipboard.writeText(text).then(() => true, () => false);
    node.replaceChildren(icon(copied ? 'check' : 'close'));
    node.setAttribute('aria-label', copied ? 'Copied' : 'Copying failed');
    setTimeout(() => {
      node.replaceChildren(icon('copy'));
      node.setAttribute('aria-label', 'Copy the number');
    }, 1500);
  });
  return node;
}

/* ---------- Calling ---------- */

function openCallDialog(business) {
  const dialog = $('call-dialog');
  dialog.querySelector('h2').textContent = business.name;
  $('call-numbers').replaceChildren(...business.phones.map((phone) => el('div', { className: 'call-number' },
    el('div', { className: 'value', textContent: phone.text }),
    el('div', { className: 'small' }, callLink(phone), copyButton(phone.text)),
    el('img', { src: `/api/qr?tel=${encodeURIComponent(phone.dial)}`, alt: `QR code for ${phone.text}` }),
    el('p', { className: 'sub', textContent: 'Scan with your phone camera to call' }))));
  dialog.showModal();
}

/* ---------- Finding and correcting websites ---------- */

// Runs `work` on every item, a few at a time.
async function pool(items, size, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: size }, async () => {
    while (queue.length) await work(queue.shift());
  }));
}

async function findMissingWebsites() {
  const mine = request;
  let failures = 0;
  await pool(shown.filter((b) => b.checkWebsite), 5, async (business) => {
    if (mine !== request) return;
    try {
      const found = await api('/api/website/find', ref(business));
      if (mine !== request) return;
      countChange(business.websiteStatus, found.websiteStatus);
      updateBusiness(business, pickWebsite(found));
      showGoogle(found);
    } catch {
      failures++;
      updateBusiness(business, { checkWebsite: false });
    }
  });
  if (failures && mine === request) showMessage(`The website check failed for ${failures} of these businesses. Search again to retry.`, true);
}

const pickWebsite = ({ website, websiteSource, possibleWebsite, websiteStatus, checkWebsite }) => ({ website, websiteSource, possibleWebsite, websiteStatus, checkWebsite });

// Keeps the counts in the heading right when a business changes state.
function countChange(from, to) {
  if (view !== 'search' || !data || from === to) return;
  const field = { yes: 'withWebsite', possible: 'possibleWebsite', unknown: 'unknownWebsite', no: 'noWebsite' };
  data[field[from]]--;
  data[field[to]]++;
  renderCounts();
}

let googleOff = false;
function showGoogle(result) {
  if (result.google) $('google').textContent = result.google;
  googleOff = result.google ? result.google === 'off' : googleOff;
}

// Goes through every page of the current search. Press again to stop; what was found is kept.
const MAX_FIND_ALL = 1000;
let findingAll = false;
async function findAllWebsites() {
  if (findingAll) {
    findingAll = false;
    return;
  }
  findingAll = true;
  const control = $('find-all');
  const mine = request;
  const params = new URLSearchParams(location.search);
  // Finding a website changes which results match this filter, so collect without it.
  params.delete('website');
  const due = [];
  let failures = 0;
  let done = 0;
  try {
    setLabel(control, 'Stop');
    for (let p = 1, pages = 1; p <= pages && due.length < MAX_FIND_ALL && findingAll; p++) {
      params.set('page', p);
      const result = await api('/api/search?' + params);
      pages = result.pages;
      due.push(...result.items.filter((b) => b.checkWebsite));
    }
    await pool(due.slice(0, MAX_FIND_ALL), 6, async (business) => {
      if (!findingAll || mine !== request) return;
      const result = await api('/api/website/find', ref(business)).catch(() => null);
      if (!result || result.googleFailed) failures++;
      if (result) showGoogle(result);
      setLabel(control, `Stop (${++done} of ${Math.min(due.length, MAX_FIND_ALL)})`);
    });
  } catch (error) {
    showMessage(error.message, true);
  }
  findingAll = false;
  setLabel(control, 'Find all websites');
  if (mine !== request) return;
  await search({ toPage: page, updateAddress: false });
  if (failures) showMessage(`${failures} checks failed, so those stay unknown. The Google status is shown at the bottom of the list.`, true);
}
$('find-all').addEventListener('click', findAllWebsites);

async function saveWebsite(business, url) {
  try {
    const result = await api('/api/website/set', { ...ref(business), url });
    countChange(business.websiteStatus, result.websiteStatus);
    updateBusiness(business, pickWebsite(result));
  } catch (error) {
    showMessage(error.message, true);
  }
}

let editing = null;
function openSiteDialog(business, value = business.website) {
  editing = business;
  $('site-form').querySelector('h2').textContent = business.name;
  $('site-url').value = value;
  $('site-google').href = googleUrl(business);
  $('site-error').textContent = '';
  $('site-dialog').showModal();
}
$('site-cancel').addEventListener('click', () => $('site-dialog').close());
$('site-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const result = await api('/api/website/set', { ...ref(editing), url: $('site-url').value });
    countChange(editing.websiteStatus, result.websiteStatus);
    updateBusiness(editing, pickWebsite(result));
    $('site-dialog').close();
  } catch (error) {
    $('site-error').textContent = error.message;
  }
});

/* ---------- Testing and viewing websites ---------- */

async function checkSite(url) {
  if (!siteStates.has(url)) siteStates.set(url, await api('/api/website/check?' + new URLSearchParams({ url })));
  return siteStates.get(url);
}

function showSiteState(node) {
  const result = siteStates.get(node.dataset.site);
  if (!result) return;
  node.className = `state ${result.state}`;
  node.textContent = result.message;
}

async function checkAllSites() {
  const nodes = [...document.querySelectorAll('[data-site]')];
  const control = $('check-sites');
  let done = 0;
  control.disabled = true;
  await pool(nodes, 6, async (node) => {
    if (!siteStates.has(node.dataset.site)) node.textContent = 'Testing…';
    try {
      await checkSite(node.dataset.site);
      showSiteState(node);
    } catch {
      node.textContent = 'Could not be tested';
    }
    setLabel(control, `Tested ${++done} of ${nodes.length}`);
  });
  setLabel(control, 'Test websites');
  control.disabled = !shown.some((b) => b.website);
}

async function openWebsite(business, url) {
  const mine = ++viewNumber;
  $('viewer').hidden = false;
  select(business);
  $('viewer-title').querySelector('strong').textContent = business.name;
  $('viewer-title').querySelector('span').textContent = url;
  $('viewer-open').href = url;
  $('viewer-note').textContent = 'Loading website…';
  $('viewer-frame').replaceChildren();

  let result;
  try {
    result = await checkSite(url);
  } catch (error) {
    if (mine === viewNumber) $('viewer-note').textContent = error.message;
    return;
  }
  if (mine !== viewNumber) return;
  document.querySelectorAll('[data-site]').forEach(showSiteState);
  if (result.state === 'down') {
    $('viewer-note').textContent = `${result.message}. You can still try opening it in a new tab.`;
    return;
  }

  const frame = el('iframe', { title: `Website of ${business.name}`, referrerPolicy: 'no-referrer' });
  if (result.embed) {
    // The sandbox stops the site from replacing this page; it keeps its own, separate origin.
    frame.sandbox = 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox';
    frame.src = result.url;
    $('viewer-note').textContent = '';
  } else {
    frame.sandbox = 'allow-scripts allow-popups allow-popups-to-escape-sandbox';
    frame.src = '/api/website/preview?' + new URLSearchParams({ url: result.url });
    frame.dataset.preview = result.url;
    $('viewer-note').textContent = 'This site does not allow embedding, so this is a preview copy. Some parts may not work; open it in a new tab for the full site.';
  }
  $('viewer-frame').replaceChildren(frame);
}

// A preview copy that stays empty is loaded again without its scripts, which often shows the plain content.
window.addEventListener('message', (event) => {
  const frame = $('viewer-frame').querySelector('iframe[data-preview]');
  if (!frame || event.source !== frame.contentWindow || event.data !== 'business-finder:blank') return;
  const url = frame.dataset.preview;
  frame.removeAttribute('data-preview');
  frame.src = '/api/website/preview?' + new URLSearchParams({ url, scripts: '0' });
  $('viewer-note').textContent = 'This site does not allow embedding, so this is a simplified preview copy without scripts. Open it in a new tab for the full site.';
});

function closeViewer() {
  viewNumber++;
  $('viewer').hidden = true;
  $('viewer-frame').replaceChildren();
}

/* ---------- Export ---------- */

async function exportFile(format, control) {
  const label = control.textContent.trim();
  control.disabled = true;
  setLabel(control, 'Exporting…');
  try {
    // Use the search that is on screen, not text typed since.
    const params = new URLSearchParams(location.search);
    params.delete('page');
    params.set('format', format);
    const response = await fetch((view === 'leads' ? '/api/leads/export?' : '/api/export?') + params);
    if (response.status === 401) return await signInAgain();
    if (!response.ok) throw new Error((await response.json()).error);
    const name = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition'))[1];
    const anchor = el('a', { href: URL.createObjectURL(await response.blob()), download: name });
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 10000);
  } catch (error) {
    showMessage(`Export failed: ${error.message}`, true);
  } finally {
    setLabel(control, label);
    control.disabled = false;
  }
}

/* ---------- Your location ---------- */

const LOCATION_ERRORS = {
  1: 'Location access is blocked. Allow it for this page in your browser (the icon beside the address), or type a place instead.',
  2: 'Your device could not find its location. Check that location is turned on in your system settings, or type a place instead.',
  3: 'Finding your location took too long. Try again, or type a place instead.',
};

// Fills in where you are. Searches straight away if there is something to search for.
async function useMyLocation() {
  const controls = [$('locate'), $('locate-start')];
  const say = (text, isError) => (document.body.classList.contains('home') ? ($('start-message').textContent = text) : showMessage(text, isError));
  if (!navigator.geolocation) return say('This browser cannot share your location. Type a place instead.', true);
  for (const c of controls) Object.assign(c, { disabled: true }).classList.add('busy');
  setLabel($('locate-start'), 'Finding your location…');
  try {
    const { coords } = await new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 });
    });
    const { label, at } = await api('/api/here', { lat: coords.latitude, lon: coords.longitude });
    $('where').value = label;
    setHere(at);
    if (!$('radius').value) $('radius').value = '5';
    // A computer without GPS can be kilometres off, so say so instead of searching the wrong area quietly.
    const rough = coords.accuracy > 1500 ? `Your device only knows its location to within about ${Math.round(coords.accuracy / 1000)} km. If “${label}” is wrong, type your area instead.` : '';
    if ($('q').value.trim()) {
      await newSearch();
      if (rough && data) showMessage(rough);
    } else {
      say(rough);
      map.setView([coords.latitude, coords.longitude], 14);
      layer.clearLayers();
      L.marker([coords.latitude, coords.longitude], { icon: pinIcon('', 'here', 18), title: label, alt: label }).addTo(layer);
      $('q').focus();
    }
  } catch (error) {
    say(LOCATION_ERRORS[error.code] || error.message, true);
  } finally {
    for (const c of controls) Object.assign(c, { disabled: false }).classList.remove('busy');
    setLabel($('locate-start'), 'Use my current location');
  }
}
// Typing replaces the filled-in name instead of adding to it.
$('where').addEventListener('click', () => hereAt && $('where').select());
$('locate').addEventListener('click', useMyLocation);
$('locate-start').addEventListener('click', useMyLocation);

/* ---------- Location suggestions ---------- */

let suggestTimer;
$('where').addEventListener('input', (event) => {
  setHere('');
  clearTimeout(suggestTimer);
  if (event.inputType === 'insertReplacementText' || !event.inputType) return; // a suggestion was picked
  const text = $('where').value.trim();
  if (text.length < 3) return;
  suggestTimer = setTimeout(async () => {
    const places = await api('/api/suggest?' + new URLSearchParams({ q: text })).catch(() => []);
    if ($('where').value.trim() === text) $('places').replaceChildren(...places.map((value) => el('option', { value })));
  }, 350);
});

/* ---------- Events ---------- */

function newSearch() {
  // A new search starts without the old category, which may not exist in the new results.
  $('category').value = '';
  $('website').value = '';
  $('find').value = '';
  closeViewer();
  showMap(false);
  return search();
}
$('search-form').addEventListener('submit', (event) => {
  event.preventDefault();
  newSearch();
});

// Filters and paging apply to the search on screen, so restore its terms if they were edited since.
function keepSearchTerms() {
  const params = new URLSearchParams(location.search);
  for (const id of ['q', 'where', 'radius']) $(id).value = params.get(id) || '';
  setHere(params.get('at') || '');
}

// Search inside the results, while typing.
function refine() {
  if (view !== 'search' || !data) return;
  keepSearchTerms();
  search({ typing: true }).then(() => document.querySelector('main').scrollTo(0, 0));
}
$('find').addEventListener('input', () => {
  clearTimeout(findTimer);
  findTimer = setTimeout(refine, 300);
});
$('find').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.isComposing) refine();
});
for (const id of ['category', 'sort', 'phone']) {
  $(id).addEventListener('change', () => {
    keepSearchTerms();
    search();
  });
}
const goTo = (target) => {
  keepSearchTerms();
  search({ toPage: target }).then(() => document.querySelector('main').scrollTo(0, 0));
};
$('previous').addEventListener('click', () => goTo(page - 1));
$('next').addEventListener('click', () => goTo(page + 1));
$('lead-filter').addEventListener('change', renderLeads);
$('check-sites').addEventListener('click', checkAllSites);
$('export-xlsx').addEventListener('click', (event) => exportFile('xlsx', event.currentTarget));
$('export-csv').addEventListener('click', (event) => exportFile('csv', event.currentTarget));
$('viewer-close').addEventListener('click', closeViewer);
$('tab-leads').addEventListener('click', () => openLeads());
$('tab-search').addEventListener('click', () => {
  if (view === 'search') return;
  if ($('q').value.trim() && $('where').value.trim()) search();
  else goHome();
});

function goHome() {
  history.pushState(null, '', '/');
  restore();
}
$('brand').addEventListener('click', goHome);
$('sign-out').addEventListener('click', () => api('/api/logout', {}).then(() => location.replace('/login.html'), (error) => showMessage(error.message, true)));

// On a small screen the map and the list take turns.
function showMap(on) {
  document.body.classList.toggle('show-map', on);
  $('map-toggle').replaceChildren(icon(on ? 'list' : 'map'), el('span', { textContent: on ? 'List' : 'Map' }));
}
$('map-toggle').addEventListener('click', () => showMap(!document.body.classList.contains('show-map')));

// The start screen holds the search form itself; everywhere else it is in the header.
function setHome(on) {
  document.body.classList.toggle('home', on);
  const slot = $(on ? 'start-slot' : 'header-slot');
  if ($('search-form').parentElement !== slot) slot.append($('search-form'));
}

const QUICK = [['gym', 'Gyms', 'gym'], ['restaurant', 'Restaurants', 'food'], ['school', 'Schools', 'school'], ['dentist', 'Dentists', 'care'],
  ['hotel', 'Hotels', 'bed'], ['beauty salon', 'Salons', 'salon'], ['clothing store', 'Clothing', 'shop'], ['real estate agent', 'Real estate', 'home']];
$('quick').append(...QUICK.map(([q, label, name]) => iconButton(name, label, () => {
  $('q').value = q;
  if ($('where').value.trim()) return newSearch();
  $('start-message').textContent = `${label}: now enter a place, or use your current location.`;
  return $('where').focus();
})));

async function showStart() {
  request++;
  data = null;
  setView('search');
  $('toolbar').hidden = true;
  $('heading').hidden = true;
  $('pager').hidden = true;
  $('search-button').disabled = false;
  showMessage('');
  renderList([]);
  showMap(false);
  setHome(true);
  $('google-off').hidden = true;
  $('start-message').textContent = '';
  $('start').hidden = false;
  const home = await loadHome();
  drawRecent(home);
  $('recent').replaceChildren(...(home.recent.length ? [el('h3', { textContent: 'Recent searches' })] : []), ...home.recent.slice(0, 6).map((r) => {
    const row = button('', () => {
      $('q').value = r.q;
      $('where').value = r.where;
      $('radius').value = r.radius || '';
      setHere(r.position ? `${r.position.lat},${r.position.lon}` : '');
      newSearch();
    });
    row.title = `${r.q} in ${r.where}${r.radius ? `, within ${r.radius} km` : ''}`;
    row.append(icon(r.position ? 'locate' : 'clock'), el('div', {}, el('strong', { textContent: r.q }), ` ${r.radius ? `${r.radius} km around` : 'in'} ${r.where}`), el('span', { textContent: number(r.total) }));
    return row;
  }));
  $('q').focus();
}

// The start map shows where you searched before.
function drawRecent(home) {
  layer.clearLayers();
  const places = new Map(home.recent.filter((r) => r.center).map((r) => [`${r.center.lat},${r.center.lon}`, r]));
  for (const r of places.values()) {
    L.marker([r.center.lat, r.center.lon], { icon: pinIcon('', 's-yes', 22), title: r.where, alt: r.where }).bindTooltip(r.where).addTo(layer)
      .on('click', () => {
        $('where').value = r.where;
        setHere(r.position ? `${r.position.lat},${r.position.lon}` : '');
        $('q').focus();
      });
  }
  const { area } = home;
  if (places.size) map.fitBounds([...places.values()].map((r) => [r.center.lat, r.center.lon]), { padding: [80, 80], maxZoom: 13, animate: false });
  else if (area) map.fitBounds([[area.south, area.west], [area.north, area.east]], { animate: false });
  else map.setView([20, 10], 2);
}

async function loadHome() {
  const home = await api('/api/home');
  statuses = home.statuses;
  $('storage').textContent = home.storage;
  $('sign-out').hidden = !home.login;
  showGoogle(home);
  $('lead-count').textContent = number(home.leads);
  return home;
}

// The address bar holds the search, so results can be bookmarked and Back works.
async function restore() {
  closeViewer();
  const params = new URLSearchParams(location.search);
  if (params.get('view') === 'leads') return openLeads({ updateAddress: false });
  for (const id of FIELDS) if (id !== 'category') $(id).value = params.get(id) || '';
  setHere(params.get('at') || '');
  const category = params.get('category') || '';
  $('category').replaceChildren(el('option', { value: '', textContent: 'All categories' }), ...(category ? [el('option', { value: category, textContent: category })] : []));
  $('category').value = category;
  $('phone').checked = params.get('phone') === '1';
  if ($('q').value && $('where').value) return search({ toPage: Number(params.get('page')) || 1, updateAddress: false });
  return showStart();
}
window.addEventListener('popstate', restore);

try {
  await loadHome();
  $('lead-filter').replaceChildren(el('option', { value: '', textContent: 'All leads' }), ...statuses.filter(Boolean).map((s) => el('option', { value: s, textContent: s })));
  await restore();
} catch (error) {
  showMessage(error.message, true);
}
