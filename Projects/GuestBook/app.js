/* ---------------------------------------------------------------
   Guest Book: a globe, a search field, and a travel planner.

   Three layers of data:

     data/public.json   first names, town-level places, dates.
                        Everyone sees this.
     data/vault.bin     the full entries (messages, contact details,
     data/p/NN.bin      exact places, page photos), AES-256-GCM
                        encrypted. Opened in the browser with a key
                        that is only ever stored on the device.
     data/airports.json every airport with scheduled flights, used to
                        find the nearest one to any point on Earth.

   Fares come from /api/flights (functions/api/flights.js). Place
   search and "what is here" use Photon, the OpenStreetMap geocoder.
   To add a guest: add them to the private guests.json and run
   tools/guestbook/build.mjs. Nothing in this file names a guest.
   --------------------------------------------------------------- */
(function () {
  'use strict';

  var HOME = { name: 'Vordingborg', country: 'Denmark', lat: 55.008, lon: 11.911 };
  var STYLE = 'https://tiles.openfreemap.org/styles/liberty';
  var SEA = '#173f5f';
  var PHOTON = 'https://photon.komoot.io';
  var NAVY = '#0b2540', CREAM = '#faf6ee', GOLD = '#c99a4b';
  var KIND_NOTE = { area: 'Only the country or region is known, so the pin is approximate.', guess: 'This location is a guess.' };
  var TYPE = { email: 'Email', phone: 'Phone', instagram: 'Instagram', web: 'Website', facebook: 'Facebook', address: 'Address' };

  var $ = function (id) { return document.getElementById(id); };
  var S = { pub: [], full: null, key: null, airports: [], view: null, trip: [], mapReady: false };
  var store = {
    get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) {} }
  };

  /* ---------------- small helpers ---------------- */
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function km(a, b) {
    var r = Math.PI / 180, d1 = (b.lat - a.lat) * r, d2 = (b.lon - a.lon) * r;
    var h = Math.sin(d1 / 2) * Math.sin(d1 / 2) + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(d2 / 2) * Math.sin(d2 / 2);
    return 12742 * Math.asin(Math.sqrt(h));
  }
  function kmText(d) { return (d < 100 ? Math.round(d) : Math.round(d / 10) * 10).toLocaleString('en') + ' km'; }
  // Points along the great circle from a to b, longitudes left unwrapped so the
  // line crosses the date line instead of running the long way round.
  function arc(a, b, n) {
    var r = Math.PI / 180, la1 = a.lat * r, lo1 = a.lon * r, la2 = b.lat * r, lo2 = b.lon * r;
    var d = 2 * Math.asin(Math.sqrt(Math.pow(Math.sin((la2 - la1) / 2), 2) + Math.cos(la1) * Math.cos(la2) * Math.pow(Math.sin((lo2 - lo1) / 2), 2)));
    if (d < 1e-6) return [[a.lon, a.lat], [b.lon, b.lat]];
    var out = [], prev = null;
    for (var i = 0; i <= n; i++) {
      var f = i / n, A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
      var x = A * Math.cos(la1) * Math.cos(lo1) + B * Math.cos(la2) * Math.cos(lo2);
      var y = A * Math.cos(la1) * Math.sin(lo1) + B * Math.cos(la2) * Math.sin(lo2);
      var z = A * Math.sin(la1) + B * Math.sin(la2);
      var lat = Math.atan2(z, Math.sqrt(x * x + y * y)) / r, lon = Math.atan2(y, x) / r;
      if (prev !== null) { while (lon - prev > 180) lon -= 360; while (lon - prev < -180) lon += 360; }
      prev = lon; out.push([lon, lat]);
    }
    return out;
  }
  function wide() { return window.matchMedia('(min-width:760px)').matches; }
  function iso(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }

  /* ---------------- data ---------------- */
  function guests() { return S.full || S.pub; }
  function guest(id) { var a = guests(); for (var i = 0; i < a.length; i++) if (a[i].id === id) return a[i]; return null; }
  function placeText(p) { return p.place === p.country ? p.place : p.place + ', ' + p.country; }
  function allPins() { var out = []; guests().forEach(function (g) { g.pins.forEach(function (p) { out.push({ g: g, p: p }); }); }); return out; }

  /* ---------------- the vault ---------------- */
  function b64u(s) {
    s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '=';
    var b = atob(s), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u;
  }
  function open(buf, key) { var u = new Uint8Array(buf); return crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.slice(0, 12) }, key || S.key, u.slice(12)); }
  function unlock(text) {
    var raw;
    try { raw = b64u(String(text).trim()); } catch (e) { return Promise.reject(new Error('bad')); }
    if (raw.length !== 32 || !window.crypto || !crypto.subtle) return Promise.reject(new Error('bad'));
    var key;
    return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt'])
      .then(function (k) { key = k; return fetch('data/vault.bin'); })
      .then(function (r) { if (!r.ok) throw new Error('net'); return r.arrayBuffer(); })
      .then(function (buf) { return open(buf, key); })
      .then(function (plain) {
        S.full = JSON.parse(new TextDecoder().decode(plain)); S.key = key;
        store.set('gb-key', String(text).trim());
        $('lock').classList.add('open'); $('lock').title = 'Unlocked on this device';
        $('shackle').setAttribute('d', 'M8 11V8a4 4 0 0 1 7.5-2');
        drawPins(); rerender();
      });
  }
  var pageCache = {};
  function page(no) {
    if (!pageCache[no]) pageCache[no] = fetch('data/p/' + no + '.bin').then(function (r) { return r.arrayBuffer(); }).then(function (buf) { return open(buf); })
      .then(function (plain) { return URL.createObjectURL(new Blob([plain], { type: 'image/jpeg' })); });
    return pageCache[no];
  }

  /* ---------------- airports ---------------- */
  // [iata, name, city, country, lat, lon, large]
  function nearestAirports(pt, n) {
    return S.airports.map(function (a) { var d = km(pt, { lat: a[4], lon: a[5] }); return { a: a, d: d, score: a[6] ? d : d * 1.7 + 35 }; })
      .sort(function (x, y) { return x.score - y.score; }).slice(0, n);
  }
  function airportLabel(x) { return x.a[0] + ' · ' + (x.a[2] || x.a[1]) + ' (' + kmText(x.d) + ')'; }

  /* ---------------- map ---------------- */
  var map = null;
  var EMPTY = { type: 'FeatureCollection', features: [] };
  function initMap() {
    if (!window.maplibregl) { $('sigline').textContent = 'The map could not load. Check the connection and reload.'; return; }
    map = new maplibregl.Map({
      container: 'map', style: STYLE, center: [9, 49], zoom: wide() ? 2.9 : 2.2,
      minZoom: 1.1, maxZoom: 16, attributionControl: false, dragRotate: false, pitchWithRotate: false
    });
    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
    map.touchZoomRotate.disableRotation();
    map.on('style.load', function () {
      try { map.setProjection({ type: 'globe' }); } catch (e) {}
      try { map.setSky({ 'sky-color': '#0d2c4a', 'horizon-color': '#7fb0d6', 'fog-color': '#0d2c4a', 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 1, 7, 0] }); } catch (e) {}
      tuneBasemap(); addPinImages();
      ['arc', 'trip', 'guests', 'marks'].forEach(function (id) { map.addSource(id, { type: 'geojson', data: EMPTY }); });
      map.addLayer({ id: 'trip', type: 'line', source: 'trip', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': GOLD, 'line-width': 2.2, 'line-opacity': 0.9 } });
      map.addLayer({ id: 'arc', type: 'line', source: 'arc', layout: { 'line-cap': 'round' }, paint: { 'line-color': GOLD, 'line-width': 2, 'line-dasharray': [1.5, 2] } });
      map.addLayer({ id: 'halo', type: 'circle', source: 'guests', filter: ['==', ['get', 'sel'], 1], paint: { 'circle-radius': 17, 'circle-color': GOLD, 'circle-opacity': 0.28 } });
      // Pins are symbols, not circles, so they take part in label placement:
      // a town name that would sit under a pin steps aside instead of being
      // half covered, and the pin's own label carries the place name.
      map.addLayer({
        id: 'pins', type: 'symbol', source: 'guests',
        layout: {
          'icon-image': ['case', ['==', ['get', 'sel'], 1], 'pin-sel', ['concat', 'pin-', ['get', 'kind']]],
          'icon-size': ['interpolate', ['linear'], ['zoom'], 1, 0.7, 4, 0.9, 9, 1.1],
          'icon-allow-overlap': true, 'icon-ignore-placement': false, 'symbol-sort-key': ['get', 'sel'],
          'text-field': ['step', ['zoom'], '', 4.2, ['format', ['get', 'name'], {}, '\n', {}, ['get', 'place'], { 'font-scale': 0.82 }]],
          'text-font': ['Noto Sans Regular'], 'text-size': 12.5, 'text-max-width': 10, 'text-line-height': 1.15,
          'text-variable-anchor': ['top', 'bottom', 'right', 'left'], 'text-radial-offset': 0.95, 'text-justify': 'auto', 'text-optional': true
        },
        paint: { 'text-color': NAVY, 'text-halo-color': CREAM, 'text-halo-width': 1.7 }
      });
      map.addLayer({
        id: 'marks', type: 'circle', source: 'marks',
        paint: {
          'circle-radius': ['case', ['==', ['get', 't'], 'home'], 6.5, 9],
          'circle-color': ['case', ['==', ['get', 't'], 'home'], GOLD, 'rgba(201,154,75,0.18)'],
          'circle-stroke-color': ['case', ['==', ['get', 't'], 'home'], NAVY, GOLD],
          'circle-stroke-width': ['case', ['==', ['get', 't'], 'home'], 2, 3]
        }
      });
      var text = { 'text-font': ['Noto Sans Regular'], 'text-size': 12, 'text-offset': [0, 1], 'text-anchor': 'top', 'text-optional': true, 'text-max-width': 9 };
      var ink = { 'text-color': NAVY, 'text-halo-color': CREAM, 'text-halo-width': 1.5 };
      map.addLayer({ id: 'mark-names', type: 'symbol', source: 'marks', minzoom: 3, layout: Object.assign({ 'text-field': ['get', 'name'] }, text), paint: ink });
      S.mapReady = true; drawPins(); drawMarks(); drawTrip();
      if (S.view) show(S.view);
    });
    map.on('mouseenter', 'pins', function () { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', 'pins', function () { map.getCanvas().style.cursor = ''; });
    map.on('click', function (e) {
      if (!$('sugg').hidden) { closeSugg(); return; }
      var hit = S.mapReady ? map.queryRenderedFeatures([[e.point.x - 9, e.point.y - 9], [e.point.x + 9, e.point.y + 9]], { layers: ['pins'] }) : [];
      if (hit.length) { show({ t: 'guest', id: hit[0].properties.id }); return; }
      whatIsHere(e.lngLat.lat, e.lngLat.lng);
    });
  }
  // The stock style is a friendly pale blue. Here the sea goes deep navy so the
  // globe sits in the page's own palette and the land's relief does the talking.
  function tuneBasemap() {
    try { map.setPaintProperty('background', 'background-color', '#e9e2d0'); } catch (e) {}
    map.getStyle().layers.forEach(function (l) {
      try {
        if (l.type === 'fill' && /^water/.test(l.id)) map.setPaintProperty(l.id, 'fill-color', SEA);
        if (l.type === 'line' && /^water/.test(l.id)) map.setPaintProperty(l.id, 'line-color', SEA);
        if (l.type === 'symbol' && /water|ocean|sea|marine/.test(l.id)) { map.setPaintProperty(l.id, 'text-color', '#b9d3e6'); map.setPaintProperty(l.id, 'text-halo-color', 'rgba(15,45,70,0.6)'); }
      } catch (e) {}
    });
  }
  function addPinImages() {
    var dot = function (fill, ring, w) {
      var c = document.createElement('canvas'); c.width = c.height = 48; var x = c.getContext('2d');
      x.shadowColor = 'rgba(3,12,22,0.45)'; x.shadowBlur = 5; x.shadowOffsetY = 1.5;
      x.beginPath(); x.arc(24, 24, 13, 0, Math.PI * 2); x.fillStyle = fill; x.fill();
      x.shadowColor = 'transparent'; x.lineWidth = w; x.strokeStyle = ring; x.stroke();
      return { width: 48, height: 48, data: x.getImageData(0, 0, 48, 48).data };
    };
    var add = function (id, img) { if (!map.hasImage(id)) map.addImage(id, img, { pixelRatio: 2 }); };
    add('pin-city', dot(NAVY, CREAM, 4.5)); add('pin-area', dot(CREAM, NAVY, 6.5));
    add('pin-guess', dot(CREAM, 'rgba(11,37,64,0.5)', 6.5)); add('pin-sel', dot(GOLD, NAVY, 4.5));
  }
  function setData(id, data) { if (S.mapReady && map.getSource(id)) map.getSource(id).setData(data); }
  function pt(lon, lat, props) { return { type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: props }; }
  function drawPins() {
    var selId = S.view && S.view.t === 'guest' ? S.view.id : null;
    setData('guests', { type: 'FeatureCollection', features: allPins().map(function (x) {
      return pt(x.p.lon, x.p.lat, { id: x.g.id, kind: x.p.kind, name: x.p.label || (x.g.pub || x.g.names), place: x.p.place, sel: x.g.id === selId ? 1 : 0 });
    }) });
  }
  function drawMarks() {
    var f = [pt(HOME.lon, HOME.lat, { t: 'home', name: 'Home' })];
    if (S.view && S.view.t === 'place') f.push(pt(S.view.lon, S.view.lat, { t: 'dest', name: S.view.name }));
    setData('marks', { type: 'FeatureCollection', features: f });
  }
  function drawArc(targets) {
    setData('arc', { type: 'FeatureCollection', features: targets.map(function (t) {
      return { type: 'Feature', geometry: { type: 'LineString', coordinates: arc(HOME, t, 72) }, properties: {} };
    }) });
  }
  function padding() {
    return wide() ? { left: 440, top: 40, right: 40, bottom: 40 } : { left: 30, right: 30, top: 90, bottom: Math.round(window.innerHeight * 0.5) };
  }
  function flyTo(points) {
    if (!S.mapReady || !points.length) return;
    var reduce = window.matchMedia('(prefers-reduced-motion:reduce)').matches;
    if (points.length === 1) {
      map.flyTo({ center: [points[0].lon, points[0].lat], zoom: Math.min(Math.max(map.getZoom(), 5), 9), padding: padding(), duration: reduce ? 0 : 1500, essential: true });
    } else {
      var lons = points.map(function (p) { return p.lon; }), lats = points.map(function (p) { return p.lat; });
      map.fitBounds([[Math.min.apply(0, lons), Math.min.apply(0, lats)], [Math.max.apply(0, lons), Math.max.apply(0, lats)]], { padding: padding(), maxZoom: 7, duration: reduce ? 0 : 1500 });
    }
  }

  /* ---------------- the panel ---------------- */
  function openPanel(html) {
    $('pc').innerHTML = html; $('pc').scrollTop = 0; $('panel').hidden = false; document.body.classList.add('has-panel');
  }
  function closePanel() {
    $('panel').hidden = true; $('panel').classList.remove('tall'); document.body.classList.remove('has-panel');
    S.view = null; drawPins(); drawMarks(); drawArc([]);
    try { history.replaceState(null, '', location.pathname); } catch (e) {}
  }
  function rerender() { if (S.view) show(S.view, { quiet: true }); }

  function show(view, opt) {
    opt = opt || {}; S.view = view; closeSugg();
    if (view.t === 'guest') {
      var g = guest(view.id); if (!g) return;
      openPanel(guestHtml(g)); drawPins(); drawMarks(); drawArc(g.pins);
      if (!opt.quiet) flyTo(g.pins);
      try { history.replaceState(null, '', '#' + g.id); } catch (e) {}
      if (S.full) [].forEach.call($('pc').querySelectorAll('.thumb'), function (b) {
        page(b.dataset.no).then(function (url) { b.querySelector('img').src = url; b.classList.add('done'); }).catch(function () {});
      });
    } else if (view.t === 'place') {
      openPanel(placeHtml(view)); drawPins(); drawMarks(); drawArc([view]);
      if (!opt.quiet) flyTo([view]);
    } else if (view.t === 'trip') {
      openPanel(tripHtml()); drawPins(); drawMarks(); drawArc([]);
      if (!opt.quiet) flyTo(tripStops().concat([HOME]));
    }
    wireFlights();
  }

  function contactRow(c) {
    var val = c.href ? '<a href="' + esc(c.href) + '"' + (/^https?:/.test(c.href) ? ' target="_blank" rel="noopener"' : '') + '>' + esc(c.value) + '</a>' : '<span class="plain">' + esc(c.value) + '</span>';
    return '<li class="ct"><small>' + (TYPE[c.type] || esc(c.type)) + (c.who ? ' · ' + esc(c.who) : '') + (c.check ? '<span class="flag" title="Hard to read in the book. Compare with the page photo.">check the page</span>' : '') + '</small>' + val +
      '<button type="button" class="copy" data-copy="' + esc(c.value) + '">Copy</button></li>';
  }
  function nearbyHtml(target, skipId, title) {
    var near = [];
    allPins().forEach(function (x) {
      if (x.g.id === skipId) return; var d = km(target, x.p);
      if (!near.some(function (n) { return n.g === x.g; })) near.push({ g: x.g, p: x.p, d: d });
      else near.forEach(function (n) { if (n.g === x.g && d < n.d) { n.d = d; n.p = x.p; } });
    });
    near.sort(function (a, b) { return a.d - b.d; });
    var close = near.filter(function (n) { return n.d <= 400; }).slice(0, 8), list = close.length ? close : near.slice(0, 2);
    if (!list.length) return '';
    return '<h3>' + (close.length ? title : 'Nobody within 400 km. The nearest') + '</h3><div class="people">' + list.map(function (n) {
      return '<button type="button" class="opt" data-guest="' + esc(n.g.id) + '"><b>' + esc(n.g.pub && !S.full ? n.g.pub : n.g.names) + '</b><span>' + esc(placeText(n.p)) + '</span><i>' + kmText(n.d) + '</i></button>';
    }).join('') + '</div>';
  }
  function tripButton(stop) {
    var inTrip = S.trip.some(function (s) { return s.key === stop.key; });
    return '<button type="button" class="btn" data-trip="' + esc(JSON.stringify(stop)) + '">' + (inTrip ? 'Remove from trip' : 'Add to trip') + '</button>';
  }
  function guestHtml(g) {
    var names = S.full ? g.names : (g.pub || g.names);
    var where = g.pins.length ? g.pins.map(function (p) { return (p.label ? esc(p.label) + ': ' : '') + esc(placeText(p)) + ' · ' + kmText(km(HOME, p)) + ' from home'; }).join('<br>') : 'Home not known';
    var notes = g.pins.map(function (p) { return KIND_NOTE[p.kind]; }).filter(function (x, i, a) { return x && a.indexOf(x) === i; });
    var h = '<p class="eye">' + esc(g.date) + '</p><h2>' + esc(names) + '</h2><p class="where">' + where + '</p>';
    if (S.full) {
      if (g.note) notes.push(g.note);
      h += (g.trip ? '<p class="trail">' + esc(g.trip) + '</p>' : '') + '<p class="msg">' + esc(g.text) + '</p>' + (g.en ? '<p class="en"><b>In English:</b> ' + esc(g.en) + '</p>' : '') +
        '<h3>Get in touch</h3>' + (g.contacts.length ? '<ul class="cts">' + g.contacts.map(contactRow).join('') + '</ul>' : '<p class="note">They left no contact details in the book.</p>') +
        '<h3>From the book</h3><div class="thumbs">' + g.pages.map(function (no, i) { return '<button type="button" class="thumb" data-no="' + esc(no) + '" data-i="' + i + '" aria-label="Open page photo ' + (i + 1) + '"><img alt=""></button>'; }).join('') + '</div>';
    } else {
      h += '<div class="locked"><p>Their message' + (g.contact ? ', contact details' : '') + ' and the page from the book are for family.</p><button type="button" class="btn go" data-act="unlock">Open the book</button></div>';
    }
    if (g.pins.length) {
      var p0 = g.pins[0];
      h += flightsHtml({ name: p0.place, lat: p0.lat, lon: p0.lon }) + nearbyHtml(p0, g.id, 'Also near here') +
        '<div class="actions">' + tripButton({ key: 'g:' + g.id, t: 'guest', id: g.id }) + '</div>';
    }
    if (notes.length) h += '<h3>Reading notes</h3><p class="note">' + esc(notes.join(' ')) + '</p>';
    return h;
  }
  function placeHtml(v) {
    return '<p class="eye">Destination</p><h2>' + esc(v.name) + '</h2><p class="where">' + (v.sub ? esc(v.sub) + ' · ' : '') + kmText(km(HOME, v)) + ' from home</p>' +
      flightsHtml(v) + nearbyHtml(v, null, 'People you know near here') +
      '<div class="actions">' + tripButton({ key: 'p:' + v.lat.toFixed(2) + ',' + v.lon.toFixed(2), t: 'place', name: v.name, sub: v.sub || '', lat: v.lat, lon: v.lon }) + '</div>';
  }

  /* ---------------- flights ---------------- */
  var F = { from: null, out: null, back: null, oneway: false, to: null, target: null };
  (function defaults() {  // a long weekend about six weeks out: Friday to Tuesday
    var d = new Date(); d.setDate(d.getDate() + 42); while (d.getDay() !== 5) d.setDate(d.getDate() + 1);
    var b = new Date(d); b.setDate(b.getDate() + 4); F.out = iso(d); F.back = iso(b);
  })();
  var fareCache = {};
  function googleUrl() {
    var q = 'Flights from ' + F.from + ' to ' + F.to + ' on ' + F.out + (F.oneway ? ' one way' : ' through ' + F.back);
    return 'https://www.google.com/travel/flights?q=' + encodeURIComponent(q) + '&curr=DKK&hl=en';
  }
  function flightsHtml(target) {
    F.target = target;
    if (!S.airports.length) return '';
    var tos = nearestAirports(target, 5), froms = nearestAirports(HOME, 5);
    if (!F.from || !froms.some(function (x) { return x.a[0] === F.from; })) F.from = froms[0].a[0];
    F.to = tos[0].a[0];
    if (km(HOME, target) < 180) return '<h3>Getting there</h3><p class="note">' + kmText(km(HOME, target)) + ' from home. Closer by train or car than by plane.</p>';
    if (F.to === F.from && tos[1]) F.to = tos[1].a[0];
    var opts = function (list, cur) { return list.map(function (x) { return '<option value="' + x.a[0] + '"' + (x.a[0] === cur ? ' selected' : '') + '>' + esc(airportLabel(x)) + '</option>'; }).join(''); };
    return '<h3>Getting there</h3>' +
      '<div class="route"><label class="field"><small>From</small><select id="f-from">' + opts(froms, F.from) + '</select></label><span aria-hidden="true">→</span>' +
      '<label class="field"><small>To</small><select id="f-to">' + opts(tos, F.to) + '</select></label></div>' +
      '<div class="dates"><label class="field"><small>Out</small><input type="date" id="f-out" value="' + F.out + '" min="' + iso(new Date()) + '"></label>' +
      '<label class="field"><small>Back</small><input type="date" id="f-back" value="' + F.back + '"' + (F.oneway ? ' disabled' : '') + '></label></div>' +
      '<label class="ow"><input type="checkbox" id="f-ow"' + (F.oneway ? ' checked' : '') + '> One way</label>' +
      '<div class="frow"><button type="button" class="btn go" data-act="fares">Check live prices</button><a class="btn" id="f-google" target="_blank" rel="noopener" href="' + esc(googleUrl()) + '">Google Flights ↗</a></div>' +
      '<div id="f-res"></div>';
  }
  function wireFlights() {
    if (!$('f-from')) return;
    var sync = function () {
      F.from = $('f-from').value; F.to = $('f-to').value; F.out = $('f-out').value || F.out; F.oneway = $('f-ow').checked;
      if ($('f-back').value) F.back = $('f-back').value; if (F.back < F.out) { F.back = F.out; $('f-back').value = F.back; }
      $('f-back').disabled = F.oneway; $('f-back').min = F.out; $('f-google').href = googleUrl();
      var k = fareKey(); $('f-res').innerHTML = fareCache[k] ? fareHtml(fareCache[k]) : '';
    };
    ['f-from', 'f-to', 'f-out', 'f-back', 'f-ow'].forEach(function (id) { $(id).addEventListener('change', sync); });
    sync();
  }
  function fareKey() { return [F.from, F.to, F.out, F.oneway ? '' : F.back].join('|'); }
  function money(v, cur) { try { return new Intl.NumberFormat('da-DK', { style: 'currency', currency: cur || 'DKK', maximumFractionDigits: 0 }).format(v); } catch (e) { return v + ' ' + (cur || ''); } }
  function clock(s) { var m = /(\d{2}:\d{2})/.exec(s || ''); return m ? m[1] : '–'; }
  function dur(min) { if (!min) return ''; var h = Math.floor(min / 60), m = min % 60; return (h ? h + ' h ' : '') + (m ? m + ' min' : ''); }
  function fareHtml(d) {
    if (!d.ok) {
      var why = { no_key: 'Live prices are not switched on yet: the flight data key is missing in Cloudflare.', quota_or_key: 'The flight data service refused the request. The monthly quota may be used up, or the key is wrong.', past_date: 'Pick a departure date in the future.', bad_dates: 'Check the dates and try again.' }[d.reason] || 'Live prices are not available right now.';
      return '<p class="ins">' + esc(why) + ' Google Flights still has them.</p>';
    }
    if (!d.options.length) return '<p class="ins">Google Flights lists no flights for these airports and dates. Try another airport or date.</p>';
    var h = '';
    if (d.insights) {
      var lv = d.insights.level;
      h += '<p class="ins"><b>' + money(d.insights.lowest, d.currency) + '</b>lowest' + (d.insights.typical ? ' · usually ' + money(d.insights.typical[0], d.currency) + '–' + money(d.insights.typical[1], d.currency) : '') +
        (lv ? ' · <span class="lvl ' + esc(lv) + '">' + esc(lv) + ' right now</span>' : '') + '</p>';
    }
    h += '<ul class="fares">' + d.options.map(function (o) {
      return '<li class="fare"><span class="t">' + clock(o.dep) + ' – ' + clock(o.arr) + '</span><span class="p">' + money(o.price, d.currency) + '</span><span class="d">' +
        esc([o.airlines.join(', '), dur(o.minutes), o.stops ? o.stops + (o.stops === 1 ? ' stop' : ' stops') + (o.via.length ? ' via ' + o.via.join(', ') : '') : 'Nonstop'].filter(Boolean).join(' · ')) + '</span></li>';
    }).join('') + '</ul>';
    h += '<p class="fine">' + (d.roundTrip ? 'Round-trip price per person; times are for the outbound flight.' : 'One-way price per person.') + ' From Google Flights, checked ' + new Date(d.checked).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) + '.' +
      (d.url ? ' <a href="' + esc(d.url) + '" target="_blank" rel="noopener">See all and book</a>' : '') + '</p>';
    return h;
  }
  function checkFares(btn) {
    var k = fareKey(), res = $('f-res');
    if (fareCache[k]) { res.innerHTML = fareHtml(fareCache[k]); return; }
    btn.disabled = true; res.innerHTML = '<div class="skel"></div><div class="skel"></div><div class="skel"></div>';
    var qs = new URLSearchParams({ from: F.from, to: F.to, out: F.out, cur: 'DKK' }); if (!F.oneway) qs.set('back', F.back);
    fetch('/api/flights?' + qs.toString(), { headers: { accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .catch(function () { return { ok: false, reason: 'offline' }; })
      .then(function (d) { if (d.ok) fareCache[k] = d; btn.disabled = false; if (fareKey() === k && $('f-res')) $('f-res').innerHTML = fareHtml(d); });
  }

  /* ---------------- trip ---------------- */
  function tripStops() {
    return S.trip.map(function (s) {
      if (s.t === 'place') return s;
      var g = guest(s.id); return g && g.pins.length ? { key: s.key, t: 'guest', id: s.id, name: g.pub && !S.full ? g.pub : g.names, sub: placeText(g.pins[0]), lat: g.pins[0].lat, lon: g.pins[0].lon } : null;
    }).filter(Boolean);
  }
  function tripKm(stops) { var d = 0, prev = HOME; stops.concat([HOME]).forEach(function (s) { d += km(prev, s); prev = s; }); return d; }
  function drawTrip() {
    var stops = tripStops(), b = $('tripbtn');
    b.hidden = !stops.length;
    b.textContent = 'Trip · ' + stops.length + (stops.length === 1 ? ' stop' : ' stops');
    var coords = [], prev = HOME;
    stops.concat([HOME]).forEach(function (s) { var seg = arc(prev, s, 48); if (coords.length) { var shift = Math.round((coords[coords.length - 1][0] - seg[0][0]) / 360) * 360; seg = seg.map(function (c) { return [c[0] + shift, c[1]]; }); } coords = coords.concat(seg); prev = s; });
    setData('trip', stops.length ? { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: {} }] } : EMPTY);
  }
  function toggleTrip(stop) {
    var i = -1; S.trip.forEach(function (s, n) { if (s.key === stop.key) i = n; });
    if (i >= 0) S.trip.splice(i, 1); else S.trip.push(stop);
    store.set('gb-trip', JSON.stringify(S.trip)); drawTrip();
  }
  function tripHtml() {
    var stops = tripStops();
    if (!stops.length) return '<p class="eye">Trip</p><h2>No stops yet</h2><p class="where">Open a guest or a place and choose Add to trip.</p>';
    var prev = HOME;
    return '<p class="eye">Trip from ' + esc(HOME.name) + '</p><h2>' + stops.length + (stops.length === 1 ? ' stop' : ' stops') + ', ' + kmText(tripKm(stops)) + '</h2><p class="where">Straight-line distance, out and home again. Stops are in the order you added them.</p>' +
      '<h3>Stops</h3><ul class="cts">' + stops.map(function (s, i) {
        var leg = km(prev, s); prev = s;
        return '<li class="ct"><small>Stop ' + (i + 1) + ' · ' + kmText(leg) + ' from ' + (i ? 'the last stop' : 'home') + '</small><a href="#" data-stop="' + i + '">' + esc(s.name) + (s.sub ? ', ' + esc(s.sub) : '') + '</a>' +
          '<button type="button" class="copy" data-up="' + i + '"' + (i ? '' : ' disabled') + ' aria-label="Move earlier">↑</button></li>';
      }).join('') + '</ul><div class="actions"><button type="button" class="btn" data-act="clear-trip">Clear trip</button></div>';
  }

  /* ---------------- search ---------------- */
  var sugg = $('sugg'), q = $('q'), places = [], placeTimer = 0, placeSeq = 0;
  function closeSugg() { sugg.hidden = true; }
  function guestMatches(text) {
    var t = text.toLowerCase(), list = guests().slice().sort(function (a, b) { return a.sort < b.sort ? 1 : -1; });
    if (!t) return list;
    return list.filter(function (g) {
      var hay = [g.names, g.pub || '', g.date].concat(g.pins.map(function (p) { return p.place + ' ' + p.country + ' ' + (p.label || ''); }));
      if (S.full) hay = hay.concat([g.text, g.en || '', g.trip || ''], g.contacts.map(function (c) { return c.value; }));
      return hay.join(' ').toLowerCase().indexOf(t) >= 0;
    });
  }
  function renderSugg() {
    var text = q.value.trim(), gs = guestMatches(text), h = '';
    if (gs.length) h += '<h4>' + (text ? 'Guests' : 'Guests · ' + gs.length + ', newest first') + '</h4>' + (text ? gs.slice(0, 6) : gs).map(function (g) {
      return '<button type="button" class="opt" data-guest="' + esc(g.id) + '"><b>' + esc(S.full ? g.names : (g.pub || g.names)) + '</b><span>' + esc(g.pins.length ? g.pins.map(placeText).join(' and ') : 'Home not known') + '</span><i>' + esc(g.sort.slice(0, 4)) + '</i></button>';
    }).join('');
    if (text && places.length) h += '<h4>Places</h4>' + places.map(function (p, i) {
      return '<button type="button" class="opt" data-place="' + i + '"><b>' + esc(p.name) + '</b><span>' + esc(p.sub) + '</span><i>' + kmText(km(HOME, p)) + '</i></button>';
    }).join('');
    if (!h) h = '<p class="empty">' + (text.length < 3 ? 'Keep typing to search places.' : 'Nothing found. Try another spelling, or tap the globe.') + '</p>';
    sugg.innerHTML = h; sugg.hidden = false;
  }
  function photonPlace(f) {
    var p = f.properties || {}, c = f.geometry.coordinates;
    var name = p.name || p.city || p.county || p.state || p.country || 'Somewhere';
    var sub = [p.city, p.state, p.country].filter(function (x, i, a) { return x && x !== name && a.indexOf(x) === i; }).join(', ');
    return { t: 'place', name: name, sub: sub, lat: c[1], lon: c[0] };
  }
  function searchPlaces(text) {
    clearTimeout(placeTimer); if (text.length < 3) { places = []; return; }
    var seq = ++placeSeq;
    placeTimer = setTimeout(function () {
      fetch(PHOTON + '/api/?limit=6&lang=en&q=' + encodeURIComponent(text)).then(function (r) { return r.json(); }).then(function (d) {
        if (seq !== placeSeq) return; places = (d.features || []).map(photonPlace); if (!sugg.hidden) renderSugg();
      }).catch(function () {});
    }, 260);
  }
  function whatIsHere(lat, lon) {
    var v = { t: 'place', name: Math.abs(lat).toFixed(2) + '°' + (lat < 0 ? 'S' : 'N') + ', ' + Math.abs(lon).toFixed(2) + '°' + (lon < 0 ? 'W' : 'E'), sub: '', lat: lat, lon: ((lon + 540) % 360) - 180 };
    show(v, { quiet: true });
    fetch(PHOTON + '/reverse?lang=en&lat=' + lat + '&lon=' + v.lon).then(function (r) { return r.json(); }).then(function (d) {
      if (S.view !== v || !d.features || !d.features.length) return;
      var p = d.features[0].properties || {};
      v.name = p.city || p.name || p.county || p.state || p.country || v.name;
      v.sub = [p.state, p.country].filter(function (x, i, a) { return x && x !== v.name && a.indexOf(x) === i; }).join(', ');
      show(v, { quiet: true });
    }).catch(function () {});
  }
  q.addEventListener('focus', renderSugg);
  q.addEventListener('input', function () { places = []; renderSugg(); searchPlaces(q.value.trim()); });
  q.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { closeSugg(); q.blur(); }
    if (e.key === 'Enter') { var first = sugg.querySelector('.opt'); if (first) first.click(); }
  });
  sugg.addEventListener('click', function (e) {
    var b = e.target.closest('.opt'); if (!b) return; q.blur();
    if (b.dataset.guest) { q.value = ''; show({ t: 'guest', id: b.dataset.guest }); }
    else { var p = places[+b.dataset.place]; q.value = p.name; show(p); }
  });

  /* ---------------- panel clicks ---------------- */
  $('close').addEventListener('click', closePanel);
  $('grab').addEventListener('click', function () { $('panel').classList.toggle('tall'); });
  $('tripbtn').addEventListener('click', function () { show({ t: 'trip' }); });
  $('pc').addEventListener('click', function (e) {
    var el;
    if ((el = e.target.closest('.copy[data-copy]'))) {
      var done = function () { el.textContent = 'Copied'; setTimeout(function () { el.textContent = 'Copy'; }, 1400); };
      try { navigator.clipboard.writeText(el.dataset.copy).then(done, function () {}); } catch (err) {}
    } else if ((el = e.target.closest('.thumb'))) { openLb(guest(S.view.id), +el.dataset.i); }
    else if ((el = e.target.closest('[data-guest]'))) { show({ t: 'guest', id: el.dataset.guest }); }
    else if ((el = e.target.closest('[data-trip]'))) { toggleTrip(JSON.parse(el.dataset.trip)); rerender(); }
    else if ((el = e.target.closest('[data-stop]'))) { e.preventDefault(); var s = tripStops()[+el.dataset.stop]; show(s.t === 'guest' ? { t: 'guest', id: s.id } : s); }
    else if ((el = e.target.closest('[data-up]'))) { var i = +el.dataset.up; if (i > 0) { var keys = tripStops().map(function (x) { return x.key; }), a = keys[i], b = keys[i - 1];
      var ia = -1, ib = -1; S.trip.forEach(function (x, n) { if (x.key === a) ia = n; if (x.key === b) ib = n; }); var tmp = S.trip[ia]; S.trip[ia] = S.trip[ib]; S.trip[ib] = tmp;
      store.set('gb-trip', JSON.stringify(S.trip)); drawTrip(); rerender(); } }
    else if ((el = e.target.closest('[data-act]'))) {
      if (el.dataset.act === 'unlock') askKey();
      if (el.dataset.act === 'fares') checkFares(el);
      if (el.dataset.act === 'clear-trip') { S.trip = []; store.set('gb-trip', '[]'); drawTrip(); closePanel(); }
    }
  });

  /* ---------------- key dialog ---------------- */
  var dlg = $('unlock');
  function askKey() { $('unlock-err').textContent = ''; $('key').value = ''; $('unlock-forget').hidden = !S.full; if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', ''); $('key').focus(); }
  $('lock').addEventListener('click', askKey);
  $('unlock-cancel').addEventListener('click', function () { dlg.close(); });
  $('unlock-forget').addEventListener('click', function () { store.del('gb-key'); location.replace(location.pathname); });
  $('unlock-form').addEventListener('submit', function (e) {
    e.preventDefault();
    unlock($('key').value).then(function () { dlg.close(); }, function (err) {
      $('unlock-err').textContent = err && err.message === 'net' ? 'The book could not be downloaded. Check the connection.' : 'That key does not open the book.';
    });
  });

  /* ---------------- page photos ---------------- */
  var lb = $('lb'), lbG = null, lbI = 0;
  function showLb() {
    $('lbcap').textContent = lbG.names + (lbG.pages.length > 1 ? ' · page ' + (lbI + 1) + ' of ' + lbG.pages.length : '');
    $('lbprev').hidden = $('lbnext').hidden = lbG.pages.length < 2; $('lbscroll').classList.remove('zoom');
    $('lbimg').removeAttribute('src'); $('lbimg').alt = 'Guest book page, ' + lbG.names;
    var want = lbG.pages[lbI]; page(want).then(function (url) { if (lbG.pages[lbI] === want) $('lbimg').src = url; });
  }
  function openLb(g, i) { if (!g || !S.full) return; lbG = g; lbI = i; showLb(); if (lb.showModal) lb.showModal(); else lb.setAttribute('open', ''); }
  $('lbclose').addEventListener('click', function () { lb.close(); });
  $('lbprev').addEventListener('click', function () { lbI = (lbI + lbG.pages.length - 1) % lbG.pages.length; showLb(); });
  $('lbnext').addEventListener('click', function () { lbI = (lbI + 1) % lbG.pages.length; showLb(); });
  function zoom() { $('lbscroll').classList.toggle('zoom'); }
  $('lbzoom').addEventListener('click', zoom); $('lbimg').addEventListener('click', zoom);
  lb.addEventListener('keydown', function (e) { if (e.key === 'ArrowLeft') $('lbprev').click(); if (e.key === 'ArrowRight') $('lbnext').click(); });

  /* ---------------- start ---------------- */
  try { S.trip = JSON.parse(store.get('gb-trip') || '[]') || []; } catch (e) { S.trip = []; }
  initMap();
  var hash = decodeURIComponent((location.hash || '').slice(1)), linkKey = null;
  if (hash.indexOf('k=') === 0) { linkKey = hash.slice(2); hash = ''; try { history.replaceState(null, '', location.pathname); } catch (e) {} }

  fetch('data/public.json').then(function (r) { return r.json(); }).then(function (d) {
    S.pub = d;
    var countries = {}, years = d.map(function (g) { return +g.sort.slice(0, 4); });
    d.forEach(function (g) { g.pins.forEach(function (p) { if (p.kind !== 'guess') countries[p.country] = 1; }); });
    $('sigline').textContent = d.length + ' entries · ' + Object.keys(countries).length + ' countries · ' + Math.min.apply(0, years) + '–' + Math.max.apply(0, years);
    drawPins(); drawTrip();
    var saved = linkKey || store.get('gb-key');
    var ready = saved ? unlock(saved).catch(function () { if (!linkKey) store.del('gb-key'); }) : Promise.resolve();
    return ready.then(function () { if (hash && guest(hash)) show({ t: 'guest', id: hash }); });
  }).catch(function () { $('sigline').textContent = 'The guest list could not be loaded. Reload to try again.'; });

  fetch('data/airports.json').then(function (r) { return r.json(); }).then(function (a) { S.airports = a; rerender(); }).catch(function () {});
})();
