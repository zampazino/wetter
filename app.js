/* Wetter-App: Vorhersage, einzelne Stunden und Regenradar.
   Daten: Deutscher Wetterdienst über https://api.brightsky.dev (ohne Schlüssel). */
'use strict';
{
const $ = i => document.getElementById(i);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d } catch { return d } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)) } catch { } },
};
const API = 'https://api.brightsky.dev/', ZONE = 'Europe/Berlin', MIN = 60e3, HOUR = 3600e3;
const START = { name: 'Nürnberg', sub: 'Bayern', lat: 49.45, lon: 11.08 };
const FRESH = 15 * MIN;
let place = store.get('a.place', START), places = store.get('a.places', [START]);
let data = null, near = null, job = 0;   // data: Vorhersage. near: Radar am Ort für die nächsten 2 Stunden
const key = p => p.gps ? 'gps' : p.lat + ',' + p.lon;

/* ---------- Zeit ---------- */
const fmt = o => new Intl.DateTimeFormat('de-DE', { timeZone: ZONE, ...o });
const F = { clock: fmt({ hour: '2-digit', minute: '2-digit' }), hour: fmt({ hour: '2-digit', hourCycle: 'h23' }), wd: fmt({ weekday: 'long' }), dm: fmt({ day: 'numeric', month: 'short' }), dl: fmt({ weekday: 'short', hour: '2-digit', minute: '2-digit' }) };
const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
const clock = t => F.clock.format(t), hourOf = t => parseInt(F.hour.format(t), 10), dayOf = t => ymd.format(t);
const utc = t => new Date(t).toISOString().slice(0, 16) + 'Z';

/* Sonnenauf- und -untergang (NOAA-Näherung, auf etwa eine Minute genau) */
function sun(day, lat, lon) {
  const rad = Math.PI / 180, n = Date.parse(day + 'T12:00Z') / 864e5 - 10957.5, J = n - lon / 360;
  const M = (357.5291 + .98560028 * J) % 360, C = 1.9148 * Math.sin(M * rad) + .02 * Math.sin(2 * M * rad) + .0003 * Math.sin(3 * M * rad), L = (M + C + 282.9372) % 360;
  const noon = J + .0053 * Math.sin(M * rad) - .0069 * Math.sin(2 * L * rad), dec = Math.asin(Math.sin(L * rad) * Math.sin(23.44 * rad));
  const w = Math.acos((Math.sin(-.833 * rad) - Math.sin(lat * rad) * Math.sin(dec)) / (Math.cos(lat * rad) * Math.cos(dec))) / rad / 360;
  const ms = d => (d + 10957.5) * 864e5;
  return [ms(noon - w), ms(noon + w)];
}

/* ---------- Laden ---------- */
async function getJSON(u) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), 25000);
  try {
    const r = await fetch(u, { signal: c.signal });
    if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { status: r.status });
    return await r.json();
  } finally { clearTimeout(t) }
}
const locate = () => new Promise((ok, no) => navigator.geolocation ? navigator.geolocation.getCurrentPosition(
  g => ok({ name: 'Mein Standort', gps: true, lat: +g.coords.latitude.toFixed(3), lon: +g.coords.longitude.toFixed(3) }), no, { timeout: 9000, maximumAge: 5 * MIN }) : no(new Error('kein Standort')));

/* Jede Zeile gilt ab ihrer Uhrzeit. Der DWD bezieht Niederschlag, Böen und Sonne auf die Stunde davor, deshalb kommen diese Werte aus dem nächsten Eintrag. */
function toRows(list) {
  const w = list.filter(h => h.temperature != null).map(h => ({ t: Date.parse(h.timestamp), h })), next = new Map(w.map(x => [x.t, x.h]));
  return w.map(({ t, h }) => {
    const n = next.get(t + HOUR);
    return { t, c: h.temperature, w: h.wind_speed, cl: h.cloud_cover, mm: n?.precipitation ?? null, p: n?.precipitation_probability ?? null, g: n?.wind_gust_speed ?? null, s: n?.sunshine ?? null, k: n?.condition ?? h.condition };
  });
}
async function load(force) {
  const my = ++job, cached = store.get('a.d.' + key(place), null);
  data = cached; near = null; render(); note('');
  if (place.gps) { try { const g = await locate(); if (my !== job) return; place = { ...place, lat: g.lat, lon: g.lon }; store.set('a.place', place) } catch { } }
  if (my !== job) return;
  $('reload').className = 'spin';
  const at = `lat=${place.lat}&lon=${place.lon}`, now = Date.now(), from = Math.floor(now / (5 * MIN)) * 5 * MIN;
  /* Jede Antwort erscheint, sobald sie da ist: Die Vorhersage wartet nicht auf Radar und Warnungen. */
  const mine = f => v => { if (my === job) f(v) }, save = () => { if (data) store.set('a.d.' + key(place), data) };
  const weather = cached && !force && now - cached.t < FRESH ? Promise.resolve() : getJSON(`${API}weather?${at}&date=${dayOf(now)}&last_date=${dayOf(now + 11 * 24 * HOUR)}&tz=${ZONE}`).then(mine(w => {
    data = { alerts: [], town: '', ...data, t: now, rows: toRows(w.weather) }; save(); render(); radarText();
  }), mine(e => {
    const why = e.status === 404 ? 'Für diesen Ort hat der DWD keine Vorhersage.' : navigator.onLine === false ? 'Keine Internetverbindung.' : 'Der Wetterdienst antwortet nicht.';
    note(why + (data ? ' Du siehst den letzten gespeicherten Stand.' : ''));
    if (!data) $('cond').textContent = 'Keine Vorhersage verfügbar';
  }));
  const radar = getJSON(`${API}radar?${at}&distance=1000&format=plain&date=${utc(from - 5 * MIN)}&last_date=${utc(from + 2 * HOUR)}`).then(mine(r => {
    const p = r.latlon_position; if (!r.radar?.length || !p) return; const y = Math.round(p.y), x = Math.round(p.x);
    near = r.radar.map(f => ({ t: Date.parse(f.timestamp), v: f.precipitation_5[y]?.[x] ?? 0 })); if (data) render(); radarText();
  }), () => { });
  const alerts = getJSON(`${API}alerts?${at}`).then(async a => { await weather; mine(() => { if (!data) return; data.alerts = a.alerts ?? []; data.town = a.location?.name_short ?? ''; save(); render(); radarText() })() }, () => { });
  await Promise.all([weather, radar, alerts]);
  if (my === job) $('reload').className = '';
}
function note(t) { $('msg').hidden = !t; $('msg').firstElementChild.textContent = t }

/* ---------- Auswertung ---------- */
const NAME = { clear: 'Klar', part: 'Teils bewölkt', cloud: 'Bedeckt', fog: 'Nebel', rain: 'Regen', sleet: 'Schneeregen', snow: 'Schnee', storm: 'Gewitter' };
const falls = k => k === 'rain' || k === 'sleet' || k === 'snow' || k === 'storm';
const isWet = r => r.mm >= .1 && (r.p == null || r.p >= 30);
const sky = c => c == null ? 'cloud' : c <= 20 ? 'clear' : c <= 65 ? 'part' : 'cloud';
const kind = r => r.k === 'thunderstorm' || r.k === 'hail' ? 'storm' : ['rain', 'sleet', 'snow'].includes(r.k) && isWet(r) ? r.k : r.k === 'fog' ? 'fog' : sky(r.cl);
/* Tagessymbol: was zwischen 7 und 20 Uhr überwiegt, nicht die schlimmste Einzelstunde */
function dayKind(rows) {
  const mid = rows.filter(r => { const h = hourOf(r.t); return h >= 7 && h < 20 }), use = mid.length ? mid : rows, ks = use.map(kind), n = k => ks.filter(x => x === k).length;
  if (n('storm')) return 'storm';
  const most = a => ['snow', 'sleet', 'rain'].sort((x, y) => a.filter(k => k === y).length - a.filter(k => k === x).length)[0];
  if (ks.filter(falls).length >= Math.min(3, use.length)) return most(ks);
  const all = rows.map(kind);
  if (all.filter(falls).length >= 6) return most(all);
  if (n('fog') > use.length / 2) return 'fog';
  const c = use.map(r => r.cl).filter(v => v != null);
  return sky(c.length ? c.reduce((a, b) => a + b, 0) / c.length : null);
}
const deg = t => t == null ? '–' : (Math.round(t) || 0).toString().replace('-', '−') + '°';
const num = (x, n = 0) => x == null ? '–' : x.toLocaleString('de-DE', { maximumFractionDigits: n });
const mm = x => x == null ? '–' : num(x, x < 10 ? 1 : 0);
function hue(t) {
  const s = [[-12, [92, 96, 200]], [0, [58, 142, 214]], [9, [52, 170, 170]], [18, [240, 184, 56]], [27, [236, 120, 40]], [35, [208, 48, 40]]];
  if (t <= s[0][0]) return `rgb(${s[0][1]})`;
  for (let i = 1; i < s.length; i++) if (t <= s[i][0]) { const [a, p] = s[i - 1], [b, q] = s[i], f = (t - a) / (b - a); return `rgb(${p.map((v, k) => Math.round(v + (q[k] - v) * f))})` }
  return `rgb(${s.at(-1)[1]})`;
}
/* Für die nächsten 2 Stunden entscheidet das Radar über das Stundensymbol */
function kindSoon(r) {
  const k = kind(r), a = (near || []).filter(x => x.t >= Math.max(r.t, Date.now() - 5 * MIN) && x.t <= r.t + HOUR); if (a.length < 6) return k;
  return a.some(x => x.v >= 2) ? falls(k) ? k : r.c <= .5 ? 'snow' : 'rain' : falls(k) ? 'cloud' : k;
}
/* Radar am Ort: v in 0,01 mm je 5 Minuten. Ab 2 gilt es als Niederschlag. */
function soonText(cold) {
  const up = (near || []).filter(x => x.t > Date.now() - 5 * MIN);
  if (up.length < 6) return null;
  const word = cold ? 'Schnee' : 'Regen', start = up.find(x => x.v >= 2), end = up.find(x => x.v < 2);
  if (up[0].v >= 2) return { wet: true, text: end ? `${word} bis etwa ${clock(end.t)} Uhr` : `${word} in den nächsten 2 Stunden` };
  return start ? { wet: false, text: `${word} ab etwa ${clock(start.t)} Uhr` } : { wet: false, dry: up.at(-1).t };
}

/* ---------- Symbole ---------- */
function icon(k, night) {
  const sn = (x, y, r) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#f7b52c"/>` + [...Array(8)].map((_, i) => { const a = i * Math.PI / 4; return `<path d="M${(x + Math.cos(a) * (r + 2.6)).toFixed(1)} ${(y + Math.sin(a) * (r + 2.6)).toFixed(1)}L${(x + Math.cos(a) * (r + 5.4)).toFixed(1)} ${(y + Math.sin(a) * (r + 5.4)).toFixed(1)}" stroke="#f7b52c" stroke-width="2.2" stroke-linecap="round"/>` }).join('');
  const moon = (x, y, s) => `<path transform="translate(${x} ${y}) scale(${s})" d="M4-10A10 10 0 1 0 10 5 8.5 8.5 0 0 1 4-10Z" fill="#e9c75c"/>`;
  const cl = (f = '#9fb1bf', y = 0) => `<path transform="translate(0 ${y})" d="M11 27a6.5 6.5 0 0 1 .6-13 9 9 0 0 1 17-1.2A7.2 7.2 0 0 1 29 27Z" fill="${f}"/>`;
  const dr = (n, l) => [13, 20, 27].slice(0, n).map((x, i) => `<path d="M${x} ${30 + i % 2 * 2}l${-l / 2.5} ${l}" stroke="#3d9be0" stroke-width="2.4" stroke-linecap="round"/>`).join('');
  const fl = a => a.map((x, i) => `<circle cx="${x}" cy="${31 + i % 2 * 4}" r="2" fill="#7fc4ef"/>`).join('');
  const orb = night ? moon(27, 11, .72) : sn(27, 11, 5.5);
  const g = { clear: night ? moon(19, 20, 1.15) : sn(20, 20, 8), part: orb + cl(), cloud: cl('#8799a7', 3), fog: cl('#a8b7c2', -3) + '<path d="M9 29h22M13 34h15" stroke="#a8b7c2" stroke-width="2.6" stroke-linecap="round"/>',
    rain: cl('#8799a7') + dr(3, 6), sleet: cl('#8799a7') + dr(2, 5) + fl([27]), snow: cl() + fl([13, 20, 27]), storm: cl('#74838f') + '<path d="M21 23l-6 8h5l-2 7 8-10h-5l3-5Z" fill="#f7b52c"/>' }[k];
  return `<svg viewBox="0 0 40 40" role="img" aria-label="${NAME[k]}">${g}</svg>`;
}
function scene(k, night, cold) {
  const wet = k === 'rain' || k === 'sleet' || k === 'storm', sn = k === 'snow', grey = wet || sn || k === 'cloud' || k === 'fog';
  const [a, b] = night ? (grey ? ['#1b2733', '#3a4c5c'] : ['#0d1b3a', '#33508a']) : k === 'storm' ? ['#2d3947', '#5a6a78'] : wet ? ['#3a5870', '#64859b'] : sn ? ['#4b6c88', '#86a3b8'] : grey ? ['#3d6484', '#7592a4'] : k === 'part' ? ['#1c66a6', '#5a9fce'] : ['#1262ad', '#4fa3dc'];
  const w = cold || sn, h = night ? (w ? ['#5a7090', '#7288a6', '#91a5bf'] : ['#22405a', '#1a3247', '#122434']) : w ? ['#a9c0d1', '#c9d9e4', '#e9f1f6'] : grey ? ['#4a6f6c', '#3a5d52', '#2a483c'] : ['#4f927f', '#3a7b5c', '#28603f'];
  const cloud = (x, y, s, o) => `<path transform="translate(${x} ${y}) scale(${s})" d="M0 40a19 19 0 0 1 3-38 28 28 0 0 1 53-6 23 23 0 0 1 8 44Z" fill="#fff" opacity="${o}"/>`;
  let s = `<defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="400" height="420" fill="url(#g)"/>`;
  if (night && !grey) s += [...Array(26)].map((_, i) => `<circle cx="${(i * 97) % 400}" cy="${(i * 53) % 210}" r="${i % 3 ? .9 : 1.5}" fill="#fff" opacity=".75"/>`).join('');
  if (!grey) s += night ? '<path transform="translate(306 118) scale(3.1)" d="M4-10A10 10 0 1 0 10 5 8.5 8.5 0 0 1 4-10Z" fill="#f3dc94"/>' : '<circle cx="306" cy="122" r="64" fill="#ffd978" opacity=".28"/><circle cx="306" cy="122" r="40" fill="#ffd05a"/>';
  const o = night ? .16 : .5;
  if (k === 'part') s += cloud(286, 138, 1.15, night ? .3 : .85) + cloud(206, 96, .6, o);
  if (grey) s += cloud(236, 84, 1.7, o * .8) + cloud(180, 136, 1, o * .55) + cloud(318, 146, 1.1, o);
  if (wet) s += [...Array(34)].map((_, i) => `<path d="M${(i * 61) % 420} ${150 + (i * 37) % 150}l-5 15" stroke="#cfe8f8" stroke-width="1.6" opacity=".5" stroke-linecap="round"/>`).join('');
  if (sn) s += [...Array(44)].map((_, i) => `<circle cx="${(i * 61) % 400}" cy="${90 + (i * 47) % 230}" r="${1.4 + i % 3 * .7}" fill="#fff" opacity=".85"/>`).join('');
  s += `<path d="M0 268Q70 226 150 258T300 240T400 256V420H0Z" fill="${h[0]}"/><path d="M0 292Q90 262 190 290T400 274V420H0Z" fill="${h[1]}"/>`;
  const tr = night ? '#0f1f2c' : w ? '#4d6b70' : '#1f4d38';
  s += [[262, 291, .9], [282, 289, 1.25], [303, 287, 1], [340, 283, 1.15], [36, 284, .95], [56, 282, 1.2]].map(([x, y, z]) => `<path transform="translate(${x} ${y}) scale(${z})" d="M0-30l8 13h-4l7 12H-11l7-12h-4Z" fill="${tr}"/>`).join('');
  s += `<path d="M0 318Q120 286 240 312T400 304V420H0Z" fill="${h[2]}"/>`;
  if (k === 'fog') s += '<rect y="222" width="400" height="26" fill="#fff" opacity=".28"/><rect y="264" width="400" height="34" fill="#fff" opacity=".24"/>';
  $('scene').innerHTML = s; document.querySelector('header').style.background = a; document.querySelector('meta[name=theme-color]').content = a;
}

/* ---------- Vorhersage anzeigen ---------- */
const title = () => place.gps && data?.town ? data.town : place.name;
const isNight = (t, cache = {}) => { const d = dayOf(t), s = cache[d] ??= sun(d, place.lat, place.lon); return t < s[0] || t > s[1] };
function render() {
  $('place').firstElementChild.textContent = title();
  if (!data?.rows?.length) {
    for (const i of ['now', 'say', 'stand']) $(i).textContent = '';
    $('cond').textContent = 'Vorhersage wird geladen'; $('hours').hidden = $('h').hidden = $('soon').hidden = true; $('days').innerHTML = $('alerts').innerHTML = ''; scene('part', false, false); return;
  }
  const now = Date.now(), up = data.rows.filter(r => r.t > now - HOUR), cur = up[0];
  if (!cur) { $('now').textContent = $('say').textContent = ''; $('cond').textContent = 'Gespeicherte Vorhersage ist abgelaufen'; $('hours').hidden = $('h').hidden = $('soon').hidden = true; $('days').innerHTML = ''; return }
  /* Zwischen zwei vollen Stunden wird die Temperatur anteilig gerechnet */
  const f = Math.max(0, (now - cur.t) / HOUR), T = up[1] ? cur.c + (up[1].c - cur.c) * f : cur.c, cold = kind(cur) === 'snow' || T <= .5, so = soonText(cold);
  let k = kind(cur); if (so) k = so.wet ? (falls(k) ? k : cold ? 'snow' : 'rain') : falls(k) ? 'cloud' : k;
  const night = isNight(now);
  $('now').textContent = deg(T); $('cond').textContent = k === 'clear' && !night ? 'Sonnig' : NAME[k];
  $('say').textContent = so && !so.dry ? so.text : outlook(up.slice(0, 25), so?.dry ?? 0);
  scene(k, night, T <= 0);
  $('hours').hidden = false;
  $('hours').innerHTML = up.slice(0, 25).map((r, i) => `<div>${i ? hourOf(r.t) + ' Uhr' : 'Jetzt'}${icon(i ? kindSoon(r) : k, isNight(r.t))}<b>${deg(i ? r.c : T)}</b><i>${r.p >= 10 ? num(r.p) + ' %' : ''}</i></div>`).join('');
  renderAlerts(); renderSoon(so); renderDays(now);
  const st = new Date(data.t); $('stand').textContent = `Vorhersage abgerufen: ${F.dl.format(st)} Uhr.`;
}
function outlook(rows, after) {
  const when = (w, r) => `${dayOf(r.t) === dayOf(Date.now()) ? '' : 'morgen '}${w} etwa ${hourOf(r.t)} Uhr`, s = rows.find(r => r.t >= after - HOUR / 2 && falls(kind(r)));
  if (!after && s === rows[0]) { const e = rows.find(r => !falls(kind(r))); return e ? `${NAME[kind(s)]} ${when('bis', e)}` : `${NAME[kind(s)]} in den nächsten 24 Stunden` }
  return s ? `${NAME[kind(s)]} ${when('ab', s)}` : 'In den nächsten 24 Stunden voraussichtlich trocken';
}
function renderAlerts() {
  const lv = { minor: 1, moderate: 2, severe: 3, extreme: 4 }, now = Date.now();
  const a = (data.alerts || []).filter(x => !x.expires || Date.parse(x.expires) > now).sort((x, y) => (lv[y.severity] || 1) - (lv[x.severity] || 1));
  $('alerts').innerHTML = a.map(x => `<details class="s${lv[x.severity] || 1}"><summary>${esc((x.headline_de || x.event_de || 'Warnung').replace(/^Amtliche /, 'Amtliche '))}<small>${esc(span(x))}</small></summary><p>${esc(x.description_de)}</p>${x.instruction_de ? `<p>${esc(x.instruction_de)}</p>` : ''}</details>`).join('');
}
function span(x) { const a = Date.parse(x.onset || x.effective), b = Date.parse(x.expires); return (a > Date.now() ? `ab ${F.dl.format(a)} Uhr` : 'jetzt gültig') + (b ? `, bis ${F.dl.format(b)} Uhr` : '') }
function renderSoon(so) {
  const el = $('soon'), up = (near || []).filter(x => x.t > Date.now() - 5 * MIN); el.hidden = !so; if (!so) return;
  const any = up.some(x => x.v >= 2), top = Math.max(20, ...up.map(x => x.v)), W = 320, bw = W / up.length;
  const g = any ? `<svg class="g" viewBox="0 0 ${W} 64" preserveAspectRatio="none" aria-hidden="true">${up.map((x, i) => x.v >= 1 ? `<rect x="${(i * bw + .8).toFixed(1)}" width="${(bw - 1.6).toFixed(1)}" y="${(64 - Math.max(3, x.v / top * 62)).toFixed(1)}" height="${Math.max(3, x.v / top * 62).toFixed(1)}" rx="1.5" fill="var(--rain)"/>` : '').join('')}</svg><div class="r"><small>${clock(up[0].t)}</small><small>${clock(up.at(-1).t)} Uhr</small></div>` : '';
  el.innerHTML = `<div class="r"><b>${any ? 'Niederschlag am Ort laut Radar' : 'Kein Regen in den nächsten 2 Std.'}</b><span>Radar</span></div>${g}`;
}
function renderDays(now) {
  const open = [...document.querySelectorAll('#days details[open]')].map(e => e.dataset.d), by = {}, today = dayOf(now);
  for (const r of data.rows) (by[dayOf(r.t)] ??= []).push(r);
  const L = Object.entries(by).filter(([d, a]) => d >= today && (d === today || a.length >= 23)).slice(0, 10).map(([d, a], i) => {
    const c = a.map(r => r.c), p = a.map(r => r.p).filter(v => v != null);
    return { d, i, a, lo: Math.min(...c), hi: Math.max(...c), mm: a.reduce((s, r) => s + (r.mm || 0), 0), p: p.length ? Math.max(...p) : null, k: dayKind(a), sun: a.reduce((s, r) => s + (r.s || 0), 0) };
  });
  $('h').hidden = !L.length; $('h').textContent = `Die nächsten ${L.length} Tage`;
  const lo = Math.min(...L.map(x => x.lo)), hi = Math.max(...L.map(x => x.hi)), sp = Math.max(hi - lo, 1);
  $('days').innerHTML = L.map(x => {
    const t = x.a[Math.floor(x.a.length / 2)].t, wd = F.wd.format(t), nm = x.i === 0 ? 'Heute' : x.i === 1 ? 'Morgen' : wd;
    return `<details data-d="${x.d}"><summary aria-label="${nm}, ${NAME[x.k]}, ${deg(x.lo)} bis ${deg(x.hi)}"><span class="d">${x.i < 2 ? nm : wd.slice(0, 2)}<small>${F.dm.format(t).replace(/\.$/, '')}</small></span>${icon(x.k)}
<span class="p">${x.p >= 10 ? num(x.p) + ' %' : ''}${x.mm >= .1 ? `<small>${mm(x.mm)} mm</small>` : ''}</span><span class="lo">${deg(x.lo)}</span>
<span class="bar"><i style="left:${(x.lo - lo) / sp * 100}%;right:${(hi - x.hi) / sp * 100}%;background:linear-gradient(90deg,${hue(x.lo)},${hue(x.hi)})"></i></span><span class="hi">${deg(x.hi)}</span></summary><div class="more"></div></details>`;
  }).join('');
  $('days').querySelectorAll('details').forEach(e => {
    const x = L.find(y => y.d === e.dataset.d); e.addEventListener('toggle', () => { if (e.open) more(e, x) }); if (open.includes(x.d)) e.open = true;
  });
}
function more(e, x) {
  const box = e.querySelector('.more'); if (box.firstChild) return;
  const now = Date.now(), [a, b] = sun(x.d, place.lat, place.lon), rows = x.a.filter(r => r.t > now - HOUR);
  box.innerHTML = `<svg class="ch" role="img" aria-label="Temperatur im Tagesverlauf"></svg><p>Sonnenaufgang ${clock(a)}, Sonnenuntergang ${clock(b)} Uhr. ${num(x.sun / 60, 1)} Stunden Sonne.</p>
<div class="hr hh"><span>Uhrzeit</span><span></span><b>Temp.</b><span class="p">Regen</span><span class="wi">Wind, Böen</span></div>` + rows.map(r => `<div class="hr${r.t <= now ? ' cur' : ''}"><span>${hourOf(r.t)} Uhr</span>${icon(kindSoon(r), isNight(r.t + HOUR / 2))}<b>${deg(r.c)}</b><span class="p">${r.p == null ? '' : num(r.p) + ' %'}${r.mm >= .1 ? ` · ${mm(r.mm)} mm` : ''}</span><span class="wi">${num(r.w)}${r.g != null ? ', ' + num(r.g) : ''} km/h</span></div>`).join('');
  curve(box.querySelector('svg'), x.a);
}
function curve(svg, a) {
  const W = svg.clientWidth || 340, P = a.map(r => ({ h: hourOf(r.t), t: r.c })), ts = P.map(p => p.t), lo = Math.min(...ts), hi = Math.max(...ts);
  const X = h => 16 + h / 23 * (W - 32), Y = t => 26 + (hi - t) / Math.max(hi - lo, 2) * 44, lab = (p, dy) => `<circle cx="${X(p.h)}" cy="${Y(p.t)}" r="3.5" fill="${hue(p.t)}"/><text x="${X(p.h)}" y="${Y(p.t) + dy}" text-anchor="middle" font-size="14" font-weight="600" fill="var(--ink)">${deg(p.t)}</text>`;
  svg.setAttribute('viewBox', `0 0 ${W} 112`);
  svg.innerHTML = [0, 6, 12, 18].map(h => `<text x="${X(h)}" y="107" font-size="13" fill="var(--mut)" text-anchor="${h ? 'middle' : 'start'}">${h} Uhr</text>`).join('') + `<polyline points="${P.map(p => X(p.h) + ',' + Y(p.t)).join(' ')}" fill="none" stroke="${hue((lo + hi) / 2)}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>` + lab(P.find(p => p.t === hi), -9) + (hi - lo >= .5 ? lab(P.find(p => p.t === lo), 19) : '');
}

/* ---------- Regenradar ---------- */
/* Projektion des DWD-Radarnetzes: polarstereografisch, WGS84, 1 Bildpunkt = 1 km² */
const PROJ = (() => {
  const a = 6378137, e = Math.sqrt(1 - (6356752.3142451802 / a) ** 2), rad = Math.PI / 180;
  const ts = f => Math.tan(Math.PI / 4 - f / 2) / Math.pow((1 - e * Math.sin(f)) / (1 + e * Math.sin(f)), e / 2);
  const f0 = 60 * rad, k = a * Math.cos(f0) / Math.sqrt(1 - (e * Math.sin(f0)) ** 2) / ts(f0);
  return (lat, lon) => { const p = k * ts(lat * rad), l = (lon - 10) * rad; return [(p * Math.sin(l) + 543196.83521776402) / 1000, (p * Math.cos(l) - 3622588.8619310018) / 1000] };   // Spalte, Zeile
})();
const SCALE = [[2, 154, 212, 255, 'unter 0,5'], [4, 79, 170, 240, '0,5'], [8, 36, 118, 214, '1'], [17, 24, 68, 170, '2'], [42, 246, 200, 40, '5'], [83, 240, 134, 30, '10'], [167, 220, 50, 45, '20'], [333, 150, 30, 130, '40']];   // ab Wert (0,01 mm je 5 Minuten), Farbe, mm/h
const LUT = (() => { const t = new Uint32Array(1024); for (let v = 2; v < 1024; v++) { const c = SCALE.findLast(s => v >= s[0]); t[v] = (225 << 24 | c[3] << 16 | c[2] << 8 | c[1]) >>> 0 } return t })();
const REACH = 150;   // km in jede Richtung
let map, marker, layer, rad = null, idx = 0, timer = 0, rjob = 0, busy = false;
const visible = () => !$('r').hidden;

async function inflate(text) {
  const bin = Uint8Array.from(atob(text), c => c.charCodeAt(0));
  return new Uint16Array(await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
}
async function loadRadar(lat, lon) {
  const my = ++rjob, now = Date.now(), base = Math.floor(now / (5 * MIN)) * 5 * MIN; busy = true; radarLabel();
  try {
    const d = await getJSON(`${API}radar?lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}&distance=${REACH * 1000}&date=${utc(base - HOUR)}&last_date=${utc(base + 2 * HOUR)}`);
    if (!d.radar?.length) throw new Error('keine Bilder');
    const grids = await Promise.all(d.radar.map(f => inflate(f.precipitation_5)));
    if (my !== rjob) return;
    const [top, left, bottom, right] = d.bbox, w = right - left + 1, h = bottom - top + 1;
    if (grids[0].length !== w * h) throw new Error('unerwartetes Format');
    const keep = rad ? rad.t[idx] : null, t = d.radar.map(f => Date.parse(f.timestamp));
    rad = { t, grids, w, h, top, left, lat, lon, at: now, seen: d.radar.map(f => Date.parse(f.source.slice(-25)) === Date.parse(f.timestamp)) };
    rad.now = Math.max(0, t.findLastIndex(x => x <= Date.now()));
    build(); idx = keep == null || keep < t[0] || !rad.moved ? rad.now : Math.max(0, t.findLastIndex(x => x <= keep)); rad.moved = true;
    slider(); show(idx);
  } catch (e) { if (my === rjob && !rad) radarLabel(e.status === 404 ? 'Hier gibt es kein DWD-Radar' : navigator.onLine === false ? 'Keine Internetverbindung' : 'Radar gerade nicht erreichbar'); }
  finally { if (my === rjob) { busy = false; if (rad) radarLabel() } }
}
/* Zuordnung Kartenpunkt -> Radarfeld, einmal je Ausschnitt */
function build() {
  const R = 6378137, d2 = Math.PI / 180, my = f => Math.log(Math.tan(Math.PI / 4 + f * d2 / 2)), inv = y => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) / d2;
  const dLat = REACH / 111.2, dLon = REACH / (111.3 * Math.cos(rad.lat * d2)), n = rad.lat + dLat, s = rad.lat - dLat, we = rad.lon - dLon, ea = rad.lon + dLon, W = 520, H = Math.round(W * (my(n) - my(s)) / ((ea - we) * d2));
  const m = new Int32Array(W * H).fill(-1);
  for (let y = 0; y < H; y++) { const la = inv(my(n) - (y + .5) / H * (my(n) - my(s))); for (let x = 0; x < W; x++) { const [c, r] = PROJ(la, we + (x + .5) / W * (ea - we)), i = Math.round(c) - rad.left, j = Math.round(r) - rad.top; if (i >= 0 && j >= 0 && i < rad.w && j < rad.h) m[y * W + x] = j * rad.w + i } }
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H; rad.ctx = cv.getContext('2d'); rad.img = rad.ctx.createImageData(W, H); rad.px = new Uint32Array(rad.img.data.buffer); rad.map = m;
  if (layer) layer.remove(); layer = L.svgOverlay(cv, [[s, we], [n, ea]], { opacity: .78, interactive: false }).addTo(map);
}
function show(i) {
  if (!rad) return; idx = Math.min(Math.max(i, 0), rad.t.length - 1);
  const g = rad.grids[idx], m = rad.map, px = rad.px;
  for (let k = 0; k < m.length; k++) px[k] = m[k] < 0 ? 0 : LUT[Math.min(g[m[k]], 1023)];
  rad.ctx.putImageData(rad.img, 0, 0); $('t').value = idx; radarLabel();
}
function slider() {
  const n = rad.t.length - 1, pc = i => i / n * 100; $('t').max = n;
  document.querySelector('.tr i').style.width = pc(rad.now) + '%';
  $('tk').innerHTML = [-60, 0, 60, 120].map(d => { const i = rad.now + d / 5; return i < 0 || i > n + 1 ? '' : `<span class="${d ? '' : 'n'}" style="left:${pc(Math.min(i, n))}%">${d ? clock(rad.t[Math.min(i, n)]) : 'Jetzt'}</span>` }).join('');
}
function radarLabel(err) {
  const [a, b, c] = $('rl').children;
  if (!rad) { a.textContent = err ? '–' : ''; b.textContent = err || 'Radar wird geladen'; c.textContent = ''; return }
  const d = Math.round((rad.t[idx] - rad.t[rad.now]) / MIN), [x, y] = PROJ(place.lat, place.lon), i = Math.round(x) - rad.left, j = Math.round(y) - rad.top, v = i >= 0 && j >= 0 && i < rad.w && j < rad.h ? rad.grids[idx][j * rad.w + i] : null;
  a.textContent = clock(rad.t[idx]); b.textContent = busy ? 'wird aktualisiert' : d === 0 ? 'jetzt' : d < 0 ? `vor ${-d} Min.` : `in ${d} Min.`;
  c.textContent = v == null ? '' : v < 2 ? 'am Ort trocken' : `am Ort ${num(v * .12, 1)} mm/h`;
  $('t').setAttribute('aria-valuetext', `${clock(rad.t[idx])} Uhr`);
}
function radarText() {
  const cold = data?.rows?.find(r => r.t > Date.now() - HOUR)?.c <= .5, s = soonText(cold);
  $('rp').firstElementChild.textContent = title(); $('rp').lastElementChild.textContent = s ? s.dry ? 'Kein Regen in den nächsten 2 Std.' : s.text : 'Regenradar des DWD';
}
function stop() { clearInterval(timer); timer = 0; $('play').innerHTML = '<svg viewBox="0 0 24 24"><path d="M7 4l13 8-13 8Z"/></svg>'; $('play').ariaLabel = 'Abspielen' }
function play() {
  if (timer) return stop(); if (!rad) return;
  $('play').innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>'; $('play').ariaLabel = 'Anhalten';
  let rest = 0; if (idx >= rad.t.length - 1) show(0);
  timer = setInterval(() => { if (idx >= rad.t.length - 1) { if (++rest > 6) { rest = 0; show(0) } } else show(idx + 1) }, 180);
}
function openMap() {
  if (!window.L) { radarLabel('Karte konnte nicht geladen werden'); return }
  if (!map) {
    map = L.map('map', { zoomControl: false, minZoom: 6, maxZoom: 13, maxBounds: [[45.5, 3], [56.5, 17.5]], attributionControl: true }).setView([place.lat, place.lon], 9);
    map.attributionControl.setPrefix(false);
    L.tileLayer('https://sgx.geodatenzentrum.de/wmts_basemapde/tile/1.0.0/de_basemapde_web_raster_grau/default/GLOBAL_WEBMERCATOR/{z}/{y}/{x}.png', { attribution: `© GeoBasis-DE / <a href="https://www.bkg.bund.de">BKG</a> (${new Date().getFullYear()}) CC BY 4.0 · Radar: DWD`, maxZoom: 18 }).addTo(map);
    marker = L.marker([place.lat, place.lon], { icon: L.divIcon({ className: 'me', iconSize: [18, 18] }), interactive: false, keyboard: false }).addTo(map);
    map.on('moveend', () => { const c = map.getCenter(); if (rad && !busy && map.distance(c, [rad.lat, rad.lon]) > 80e3) { stop(); loadRadar(c.lat, c.lng) } });
  }
  map.invalidateSize();
}
function centre() { if (!map) return; marker.setLatLng([place.lat, place.lon]); map.setView([place.lat, place.lon], Math.max(map.getZoom(), 8), { animate: false }) }
function newPlaceOnMap() { stop(); rad = null; if (layer) { layer.remove(); layer = null } if (map) centre(); radarLabel(); if (visible()) loadRadar(place.lat, place.lon) }

/* ---------- Ansichten ---------- */
function go(view) {
  const r = view === 'radar'; $('r').hidden = !r; $('v').hidden = r;
  $('nr').toggleAttribute('aria-current', r); $('nv').toggleAttribute('aria-current', !r); (r ? $('nr') : $('nv')).setAttribute('aria-current', 'page');
  if (r) { openMap(); radarText(); if (map && (!rad || Date.now() - rad.at > 5 * MIN)) { const c = rad ? [rad.lat, rad.lon] : [place.lat, place.lon]; loadRadar(...c) } } else stop();
}
const view = () => location.hash === '#radar' ? 'radar' : 'wetter';
addEventListener('hashchange', () => go(view()));
$('nv').onclick = () => { if (visible()) location.hash = ''; else scrollTo({ top: 0, behavior: 'smooth' }) };
$('nr').onclick = $('soon').onclick = () => { location.hash = 'radar' };
$('play').onclick = play; $('here').onclick = () => { stop(); centre() };
$('t').addEventListener('input', e => { stop(); show(+e.target.value) });
$('leg').innerHTML = '<div>mm/h</div>' + [...SCALE].reverse().map(s => `<div><i style="background:rgb(${s[1]},${s[2]},${s[3]})"></i>${s[4]}</div>`).join('');

/* ---------- Orte ---------- */
let found = null, sj = 0, st;
function list() {
  const a = found || places;
  $('list').innerHTML = a.map((p, i) => `<div class="pl"><button data-i="${i}">${esc(p.name)}<small>${esc(p.sub || '')}</small></button>${found || places.length < 2 ? '' : `<button class="x" data-x="${i}" aria-label="${esc(p.name)} entfernen">Entfernen</button>`}</div>`).join('');
}
function choose(p) {
  place = p; store.set('a.place', p); if (!places.some(q => key(q) === key(p))) { places = [p, ...places].slice(0, 10); store.set('a.places', places) }
  $('dlg').close(); scrollTo(0, 0); load(); newPlaceOnMap(); radarText();
}
async function search() {
  const q = $('q').value.trim(), my = ++sj; $('hint').textContent = ''; if (q.length < 2) { found = null; list(); return }
  try {
    const j = await getJSON('https://geocoding-api.open-meteo.com/v1/search?' + new URLSearchParams({ name: q, count: 10, language: 'de', format: 'json', countryCode: 'DE' })); if (my !== sj) return;
    found = (j.results || []).map(r => ({ name: r.name, sub: [r.admin3 !== r.name && r.admin3, r.admin1].filter(Boolean).join(', '), lat: +r.latitude.toFixed(3), lon: +r.longitude.toFixed(3) }));
    if (!found.length) $('hint').textContent = 'Kein Ort in Deutschland gefunden.'; list();
  } catch { if (my === sj) $('hint').textContent = 'Die Ortssuche ist gerade nicht erreichbar.' }
}
$('place').onclick = $('rp').onclick = () => { found = null; $('q').value = ''; $('hint').textContent = ''; list(); $('dlg').showModal() };
$('close').onclick = () => $('dlg').close();
$('dlg').onclick = e => { if (e.target === $('dlg')) $('dlg').close() };
$('f').onsubmit = e => { e.preventDefault(); clearTimeout(st); search() };
$('q').oninput = () => { clearTimeout(st); st = setTimeout(search, 350) };
$('list').onclick = e => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.x) { places.splice(+b.dataset.x, 1); store.set('a.places', places); list() } else choose((found || places)[+b.dataset.i]) };
$('gps').onclick = async () => { $('hint').textContent = 'Standort wird ermittelt …'; try { choose(await locate()) } catch { $('hint').textContent = 'Der Standort ist nicht verfügbar. Prüfe die Freigabe im Browser oder suche den Ort.' } };

/* ---------- Start und Auffrischen ---------- */
$('reload').onclick = $('retry').onclick = () => load(true);
let last = Date.now();
function wake() { if (document.hidden) { stop(); return } if (Date.now() - last > 5 * MIN) { last = Date.now(); load(); if (visible() && !timer && !busy) loadRadar(rad?.lat ?? place.lat, rad?.lon ?? place.lon) } }
document.addEventListener('visibilitychange', wake); setInterval(wake, MIN); addEventListener('online', () => load());
load(); go(view());
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => { });
self.wetterTest = { PROJ, inflate, sun };
}
