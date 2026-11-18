/* ============================================================================
 * EVENT ORDER AUTOMATION                           Example Hotel
 *
 * Three files make up the project in Apps Script:
 *   Settings.gs     your settings. Edit this one.
 *   Automation.gs   this file. Replace it whole when you get an update.
 *   Brand.gs        the logo, wordmark and banner photo. Replace it whole when you get an update.
 *
 * Every few minutes, with nobody watching, it:
 *   1. Looks at every order on the responses tab.
 *   2. New order       -> fills the Invoice Template, saves a PDF, emails the guest.
 *   3. Edited order    -> sends a revised invoice (or holds it if past the cutoff).
 *   4. Rebuilds the working tabs: Dashboard, Run Sheet, Clear Schedule, Kitchen Counts,
 *      Weekly Counts, Order Lines, Check These, Column Map.
 * From the Event Orders menu you can also create the delivery tickets for any day.
 *
 * SAFETY: if more than CONFIG.safetyLimit orders have no invoice on record, nothing is sent
 * and you get an alert instead. That is what stops a mistake from emailing every guest.
 * ========================================================================== */

/* ============================================================================
 * PART 1 OF 3: ORDER LOGIC
 * No Google calls in this part. It turns response rows into order lines,
 * tickets, clear times and counts.
 * ========================================================================== */


var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];

// Menu catalog. Change prices and ticket labels here. `match` is tested against the form's
// column header, `row` is the item's row on the Invoice Template.
var MENU = [
  { service: 'Breakfast', match: /^continental breakfast/i, label: 'Continental Breakfast', price: 110, row: 10 },
  { service: 'Breakfast', match: /^sliced fruit/i,          label: 'Sliced Fruit',          price: 95, row: 11 },
  { service: 'Breakfast', match: /^new york bagels/i,       label: 'NY Bagels',             price: 165, row: 12 },
  { service: 'Breakfast', match: /^assorted yogurts/i,      label: 'Assorted Yogurts',      price: 135, row: 13 },
  { service: 'Breakfast', match: /^breakfast breads/i,      label: 'Breakfast Breads',      price: 90, row: 14 },
  { service: 'Breakfast', match: /^avocado toast/i,         label: 'Avocado Toast',         price: 135, row: 15 },
  { service: 'Breaks',    match: /^the energizer/i,         label: 'The Energizer',         price: 130, row: 25 },
  { service: 'Breaks',    match: /^the health nut/i,        label: 'The Health Nut',        price: 130, row: 26 },
  { service: 'Breaks',    match: /^the sweet stuff/i,       label: 'The Sweet Stuff',       price: 130, row: 27 },
  { service: 'Breaks',    match: /^the tartine break/i,     label: 'The Tartine Break',     price: 145, row: 28 },
  { service: 'Boards',    match: /^cheese board/i,          label: 'Cheese Board',          price: 160, row: 30 },
  { service: 'Boards',    match: /^charcuterie board/i,     label: 'Charcuterie Board',     price: 160, row: 31 },
  { service: 'Lunch',     match: /^sandwich/i,              label: 'Sandwich',              price: 400, row: 33 },
  { service: 'Lunch',     match: /^grilled vegetables/i,    label: 'Grilled Veggies',       price: 20, row: 34 },
  { service: 'Lunch',     match: /^seasonal salads/i,       label: 'Seasonal Salads',       price: 25, row: 35 }
];
var BEVERAGES = [
  { match: /^(regular )?coffee/i, label: 'Coffee',     price: 95,  offset: 0 },
  { match: /decaf/i,              label: 'Decaf',      price: 95,  offset: 1 },
  { match: /^tea/i,               label: 'Tea',        price: 95,  offset: 2 },
  { match: /juice/i,              label: 'Juices',     price: 120, offset: 3 },
  { match: /soda/i,               label: 'Sodas',      price: 120, offset: 4 },
  { match: /water/i,              label: 'Water',      price: 120, offset: 5 },
  { match: /iced latte/i,         label: 'Iced Latte', price: 120, offset: 6 }
];
// Where things sit on the Invoice Template tab, once it has the Friday column (six day columns, C to H).
var INVOICE = {
  dayCol: { Sunday: 'C', Monday: 'D', Tuesday: 'E', Wednesday: 'F', Thursday: 'G', Friday: 'H' },
  quantityCol: 'I',
  beverageFirstRow: { 'Beverages': 17, 'Refresh 1': 37, 'Refresh 2': 45 },
  timeRow: { 'Breakfast': 9, 'Beverages': 16, 'Breaks': 24, 'Boards': 29, 'Lunch': 32, 'Refresh 1': 36, 'Refresh 2': 44 },
  deliverCol: 'K', clearCol: 'L',
  date: 'I2', confirmation: 'I3', room: 'I4', business: 'D3', guest: 'D4', email: 'D5'
};
// Order items print in on a ticket.
var SERVICE_ORDER = ['Breakfast', 'Beverages', 'Breaks', 'Boards', 'Lunch', 'Refresh 1', 'Refresh 2'];

function clean_(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }

/** Which service a piece of header text is about. Order matters: "breakfast" contains "break". */
function serviceFromText_(text) {
  var t = String(text).toLowerCase();
  if (/bev1|refresh\W*one|first\W+(beverage\W+)?refresh/.test(t)) return 'Refresh 1';
  if (/bev2|refresh\W*two|second\W+(beverage\W+)?refresh/.test(t)) return 'Refresh 2';
  if (/breakfast/.test(t)) return 'Breakfast';
  if (/beverage|\bbev\b/.test(t)) return 'Beverages';
  if (/break/.test(t)) return 'Breaks';
  if (/board/.test(t)) return 'Boards';
  if (/lunch/.test(t)) return 'Lunch';
  return null;
}
function dayFromText_(text) {
  var t = clean_(text).toLowerCase();
  return DAYS.filter(function (d) { return t.indexOf(d.toLowerCase()) === 0; })[0] || null;
}

/**
 * Classify one column header. Accepts the short headers used on the 2026 sheet
 * ("BEV1 - Coffee Service >> Monday", "Breakfast Delivery Time") and the long ones Jotform
 * writes by default ("Coffee Service >> Monday 3/15/27", "What time would you like your breakfast delivered?",
 * or "<question> >> <row> >> <day>"). Returns null for columns that are not part of the order grid.
 */
function classifyHeader(header) {
  var h = clean_(header);
  var parts = h.split('>>').map(clean_);
  var day = parts.length > 1 ? dayFromText_(parts[parts.length - 1]) : null;
  var label = day ? parts[parts.length - 2] : h;
  var context = day && parts.length > 2 ? parts.slice(0, parts.length - 2).join(' ') : '';

  if (/lunch serving style|how would you like your lunch served/i.test(h)) return { kind: 'lunchStyle' };

  if (/(deliv\w*|clear\w*)\s+time\b|what time would you like/i.test(label)) {
    var svc = serviceFromText_(label) || serviceFromText_(context);
    if (!svc) return { kind: 'unknown', header: h };
    return { kind: /clear/i.test(label) ? 'clear' : 'deliver', service: svc, day: day };
  }
  if (!day) return null;

  var prefix = label.match(/^(BEV1|BEV2|BEV)\s*-\s*(.+)$/i);
  var itemText = prefix ? prefix[2] : label;
  for (var j = 0; j < MENU.length; j++) {
    if (MENU[j].match.test(itemText)) {
      return { kind: 'qty', service: MENU[j].service, day: day, label: MENU[j].label, price: MENU[j].price,
               invoiceRow: MENU[j].row };
    }
  }
  for (var i = 0; i < BEVERAGES.length; i++) {
    if (BEVERAGES[i].match.test(itemText)) {
      var hint = prefix ? { bev: 'Beverages', bev1: 'Refresh 1', bev2: 'Refresh 2' }[prefix[1].toLowerCase()]
                        : (context ? serviceFromText_(context) : null);
      if (hint && !INVOICE.beverageFirstRow[hint]) hint = null;
      return { kind: 'qty', service: hint, day: day, label: BEVERAGES[i].label, price: BEVERAGES[i].price,
               offset: BEVERAGES[i].offset, invoiceRow: hint ? INVOICE.beverageFirstRow[hint] + BEVERAGES[i].offset : null };
    }
  }
  return { kind: 'unknown', header: h };
}

/**
 * Classify every header. The three beverage tables can arrive with identical headers
 * ("Coffee Service >> Monday" three times); those are told apart by the order they appear in:
 * first Beverages, then Refresh 1, then Refresh 2.
 */
function classifyHeaders(headers) {
  var seen = {}, order = ['Beverages', 'Refresh 1', 'Refresh 2'];
  return headers.map(function (h) {
    var m = classifyHeader(h);
    if (m && m.kind === 'qty' && !m.service) {
      var k = m.label + '|' + m.day, n = seen[k] || 0;
      seen[k] = n + 1;
      if (n >= order.length) return { kind: 'unknown', header: clean_(h) };
      m.service = order[n];
      m.invoiceRow = INVOICE.beverageFirstRow[m.service] + m.offset;
    }
    return m;
  });
}

/** Normalise "7:30 AM", "07:30am", "7 AM", "13:30" to minutes since midnight. Returns null if unreadable. */
function parseTime(v) {
  var s = clean_(v).toLowerCase();
  if (!s) return null;
  var m = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  if (!m) return null;
  var h = Number(m[1]), min = Number(m[2] || 0);
  if (m[3] === 'pm' && h < 12) h += 12;
  if (m[3] === 'am' && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}
function formatTime(mins) {
  if (mins == null) return '';
  var h = Math.floor(mins / 60), m = mins % 60, ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12; if (h === 0) h = 12;
  return h + ':' + (m < 10 ? '0' : '') + m + ' ' + ap;
}

/**
 * Wide responses -> order lines.
 * headers: array of header strings. rows: array of arrays (same width).
 * Per-day time columns ("Breakfast Delivery Time >> Tuesday") win over the weekly one.
 */
function buildOrderLines(headers, rows) {
  var col = {};
  headers.forEach(function (h, i) { col[clean_(h).toLowerCase()] = i; });
  var find = function (re) {
    for (var i = 0; i < headers.length; i++) if (re.test(clean_(headers[i]))) return i;
    return -1;
  };
  var cBiz = find(/^business name/i), cRoom = find(/^room #/i), cConf = find(/^confirmation/i),
      cNote = find(/please let us know|allerg|dietary/i), cSub = find(/^submission id/i),
      cFirst = find(/first name|name\s*>>\s*first/i), cLast = find(/last name|name\s*>>\s*last/i), cGuest = find(/^(guest )?name$/i), cEmail = find(/^email/i);
  var meta = classifyHeaders(headers);
  var problems = [];
  meta.forEach(function (m) { if (m && m.kind === 'unknown') problems.push('Unrecognised column: ' + m.header); });

  var lines = [];
  rows.forEach(function (r, rowIdx) {
    if (!r.some(function (c) { return clean_(c) !== ''; })) return;
    var room = clean_(r[cRoom]);
    var times = {}, lunchStyle = '';
    meta.forEach(function (m, i) {
      if (!m) return;
      if (m.kind === 'lunchStyle') { lunchStyle = clean_(r[i]); return; }
      if (m.kind !== 'deliver' && m.kind !== 'clear') return;
      var raw = clean_(r[i]);
      if (!raw) return;
      var mins = parseTime(raw);
      if (mins == null) { problems.push('Room ' + room + ': unreadable time "' + raw + '" in ' + clean_(headers[i])); return; }
      times[m.service + '|' + m.kind + '|' + (m.day || '*')] = mins;
    });
    var timeFor = function (service, kind, day) {
      var v = times[service + '|' + kind + '|' + day];
      return v != null ? v : (times[service + '|' + kind + '|*'] != null ? times[service + '|' + kind + '|*'] : null);
    };
    meta.forEach(function (m, i) {
      if (!m || m.kind !== 'qty') return;
      var raw = clean_(r[i]);
      if (!raw) return;
      var qty = Number(raw);
      if (isNaN(qty)) { problems.push('Room ' + room + ': quantity "' + raw + '" is not a number in ' + clean_(headers[i])); return; }
      if (qty <= 0) return;
      var deliver = timeFor(m.service, 'deliver', m.day);
      if (deliver == null) problems.push('Room ' + room + ': ' + m.service + ' ordered for ' + m.day + ' with no delivery time');
      lines.push({
        submissionId: cSub >= 0 ? clean_(r[cSub]) : '', row: rowIdx + 2,
        room: room, business: clean_(r[cBiz]), confirmation: clean_(r[cConf]),
        guest: clean_(clean_(r[cFirst]) + ' ' + clean_(r[cLast])) || clean_(r[cGuest]), email: cEmail >= 0 ? clean_(r[cEmail]) : '',
        day: m.day, service: m.service, item: m.label, qty: qty, price: m.price,
        deliver: deliver, clear: timeFor(m.service, 'clear', m.day),
        lunchStyle: m.service === 'Lunch' ? lunchStyle : '', note: cNote >= 0 ? String(r[cNote] || '').trim() : ''
      });
    });
  });
  return { lines: lines, problems: problems };
}

/**
 * Order lines for one day -> drops. One drop = everything going to one room at one time,
 * whatever category it was ordered under. Sorted by time, then room.
 */
function buildDrops(lines, day) {
  var map = {};
  lines.forEach(function (l) {
    if (l.day !== day) return;
    var key = l.room + '|' + l.deliver;
    var d = map[key] || (map[key] = { day: day, room: l.room, business: l.business, deliver: l.deliver,
                                       lunchStyle: '', note: l.note, items: [], services: {} });
    d.services[l.service] = true;
    if (l.lunchStyle) d.lunchStyle = l.lunchStyle;
    var isRefresh = /^Refresh/.test(l.service);
    var hit = d.items.filter(function (it) { return it.item === l.item && it.refresh === isRefresh; })[0];
    if (hit) hit.qty += l.qty;
    else d.items.push({ item: l.item, qty: l.qty, refresh: isRefresh, service: l.service });
  });
  var drops = Object.keys(map).map(function (k) { return map[k]; });
  drops.forEach(function (d) {
    d.items.sort(function (a, b) { return SERVICE_ORDER.indexOf(a.service) - SERVICE_ORDER.indexOf(b.service); });
    d.refreshOnly = d.items.every(function (it) { return it.refresh; });
    d.timeLabel = formatTime(d.deliver);
  });
  drops.sort(function (a, b) {
    return (a.deliver - b.deliver) || (Number(a.room) - Number(b.room)) || String(a.room).localeCompare(String(b.room));
  });
  return drops;
}

/** The lines printed on one ticket, in the same order as the hand-built Word pages. */
function ticketLines(drop) {
  var out = [];
  out.push((drop.refreshOnly ? 'Refresh Delivery Time: ' : 'Delivery Time: ') + drop.timeLabel);
  if (drop.lunchStyle) out.push('Lunch Serving Style: ' + drop.lunchStyle);
  out.push('Name: ' + drop.business);
  out.push('Room: ' + drop.room);
  drop.items.forEach(function (it) {
    var tag = (it.refresh && !drop.refreshOnly) ? ' (refresh)' : '';
    out.push(it.item + tag + ': ' + it.qty);
  });
  return out;
}

/** Ticket text for the guest's allergy / dietary field. Empty string when there is nothing to print. */
function ticketNote(drop) {
  var n = String(drop.note || '').replace(/\s*\n\s*/g, ' / ').trim();
  return n ? 'ALLERGIES / DIETARY: ' + n : '';
}

/**
 * Staff changes typed on the Changes tab. Each change: {room, day, service, item, change, value}.
 * change is one of: delivery time, clear time, quantity, cancel. Blank item = every item in that service.
 */
function applyChanges(lines, changes) {
  var problems = [];
  var out = lines.slice();
  changes.forEach(function (c, idx) {
    var where = 'Changes row ' + (idx + 2);
    var room = clean_(c.room), day = clean_(c.day).toLowerCase(), service = clean_(c.service).toLowerCase(),
        item = clean_(c.item).toLowerCase(), kind = clean_(c.change).toLowerCase();
    if (!room && !kind) return;
    var hit = function (l) {
      return l.room === room && (!day || l.day.toLowerCase() === day) &&
             (!service || l.service.toLowerCase() === service) && (!item || l.item.toLowerCase() === item);
    };
    var matches = out.filter(hit);
    if (!matches.length) { problems.push(where + ': no order found for room ' + room + ' ' + clean_(c.day) + ' ' + clean_(c.service) + ' ' + clean_(c.item)); return; }
    if (kind === 'cancel') { out = out.filter(function (l) { return !hit(l); }); return; }
    if (kind === 'delivery time' || kind === 'clear time') {
      var mins = parseTime(c.value);
      if (mins == null) { problems.push(where + ': unreadable time "' + clean_(c.value) + '"'); return; }
      matches.forEach(function (l) { var i = out.indexOf(l); out[i] = copy_(l); out[i][kind === 'clear time' ? 'clear' : 'deliver'] = mins; });
      return;
    }
    if (kind === 'quantity') {
      var q = Number(clean_(c.value));
      if (!item || isNaN(q)) { problems.push(where + ': quantity changes need an item and a number'); return; }
      if (q <= 0) { out = out.filter(function (l) { return !hit(l); }); return; }
      matches.forEach(function (l) { var i = out.indexOf(l); out[i] = copy_(l); out[i].qty = q; });
      return;
    }
    problems.push(where + ': change type "' + clean_(c.change) + '" not recognised');
  });
  return { lines: out, problems: problems };
}
function copy_(o) { var c = {}; Object.keys(o).forEach(function (k) { c[k] = o[k]; }); return c; }

/** One row per room + clear time for a day: what to clear and when. Sorted by time, then room. */
function buildClears(lines, day) {
  var map = {};
  lines.forEach(function (l) {
    if (l.day !== day) return;
    var key = l.room + '|' + l.clear;
    var c = map[key] || (map[key] = { day: day, room: l.room, business: l.business, clear: l.clear, services: [], note: l.note });
    if (c.services.indexOf(l.service) < 0) c.services.push(l.service);
  });
  var out = Object.keys(map).map(function (k) { return map[k]; });
  out.forEach(function (c) {
    c.services.sort(function (a, b) { return SERVICE_ORDER.indexOf(a) - SERVICE_ORDER.indexOf(b); });
    c.timeLabel = c.clear == null ? 'No clear time given' : formatTime(c.clear);
  });
  out.sort(function (a, b) {
    var ta = a.clear == null ? 99999 : a.clear, tb = b.clear == null ? 99999 : b.clear;
    return (ta - tb) || (Number(a.room) - Number(b.room));
  });
  return out;
}

/**
 * Kitchen counts for a day: item x hour of delivery, with wave totals.
 * Beverages, Refresh 1 and Refresh 2 are added together because the kitchen makes the same thing.
 * Sandwiches are split into boxed and platter.
 */
function kitchenCounts(lines, day, firstHour, lastHour, waveSplitHour) {
  firstHour = firstHour == null ? 6 : firstHour; lastHour = lastHour == null ? 17 : lastHour;
  waveSplitHour = waveSplitHour == null ? 11 : waveSplitHour;
  var dayLines = lines.filter(function (l) { return l.day === day && l.deliver != null; });
  dayLines.forEach(function (l) {
    var h = Math.floor(l.deliver / 60);
    if (h < firstHour) firstHour = h;
    if (h > lastHour) lastHour = h;
  });
  var hours = []; for (var h = firstHour; h <= lastHour; h++) hours.push(h);
  var sections = ['Breakfast', 'Breaks', 'Boards', 'Lunch', 'Beverages'];
  var rows = {}, order = [];
  var rowFor = function (section, label) {
    var k = section + '|' + label;
    if (!rows[k]) { rows[k] = { section: section, item: label, byHour: {}, wave1: 0, wave2: 0, total: 0 }; order.push(k); }
    return rows[k];
  };
  // fixed row order: every menu item appears even when nothing was ordered
  MENU.forEach(function (m) {
    if (m.label === 'Sandwich') { rowFor('Lunch', 'Sandwich (Boxed To-Go)'); rowFor('Lunch', 'Sandwich (Platter)'); }
    else rowFor(m.service, m.label);
  });
  BEVERAGES.forEach(function (b) { rowFor('Beverages', b.label); });
  dayLines.forEach(function (l) {
    var section = /^Refresh/.test(l.service) ? 'Beverages' : l.service;
    var label = l.item;
    if (l.item === 'Sandwich') label = /box/i.test(l.lunchStyle) ? 'Sandwich (Boxed To-Go)' : 'Sandwich (Platter)';
    var r = rowFor(section, label), hr = Math.floor(l.deliver / 60);
    r.byHour[hr] = (r.byHour[hr] || 0) + l.qty;
    if (hr < waveSplitHour) r.wave1 += l.qty; else r.wave2 += l.qty;
    r.total += l.qty;
  });
  order.sort(function (a, b) { return sections.indexOf(rows[a].section) - sections.indexOf(rows[b].section); });
  return { hours: hours, rows: order.map(function (k) { return rows[k]; }) };
}
function hourLabel(h) {
  var f = function (x) { var ap = x >= 12 ? 'PM' : 'AM'; x = x % 12; if (x === 0) x = 12; return x + ap; };
  return f(h) + '-' + f(h + 1);
}

/** Week totals per service and item, with sales. Same numbers as the old Item Counts tab. */
function weeklyCounts(lines) {
  var rows = {}, order = [];
  var add = function (service, item, price) {
    var k = service + '|' + item;
    if (!rows[k]) { rows[k] = { service: service, item: item, price: price, byDay: {}, total: 0, sales: 0 }; order.push(k); }
    return rows[k];
  };
  MENU.forEach(function (m) { add(m.service, m.label, m.price); });
  ['Beverages', 'Refresh 1', 'Refresh 2', 'All beverages'].forEach(function (s) {
    BEVERAGES.forEach(function (b) { add(s, b.label, b.price); });
  });
  lines.forEach(function (l) {
    var targets = [add(l.service, l.item, l.price)];
    if (/^(Beverages|Refresh)/.test(l.service)) targets.push(add('All beverages', l.item, l.price));
    targets.forEach(function (r) { r.byDay[l.day] = (r.byDay[l.day] || 0) + l.qty; r.total += l.qty; r.sales += l.qty * l.price; });
  });
  var subtotal = 0;
  lines.forEach(function (l) { subtotal += l.qty * l.price; });
  return { rows: order.map(function (k) { return rows[k]; }), subtotal: subtotal };
}

/** Rooms that appear on more than one submission. These can double-deliver, so they are flagged. */
function duplicateRooms(headers, rows) {
  var cRoom = -1, cBiz = -1;
  headers.forEach(function (h, i) { if (/^room #/i.test(clean_(h))) cRoom = i; if (/^business name/i.test(clean_(h))) cBiz = i; });
  var seen = {}, out = [];
  rows.forEach(function (r, i) {
    var room = clean_(r[cRoom]); if (!room) return;
    (seen[room] = seen[room] || []).push(i + 2);
  });
  Object.keys(seen).forEach(function (room) {
    if (seen[room].length > 1) out.push('Room ' + room + ' has ' + seen[room].length + ' orders (response rows ' + seen[room].join(', ') + '). Check they are not duplicates.');
  });
  return out;
}

/**
 * The cells to fill on a copy of the Invoice Template for one response row.
 * Returns [{a1, value}]. Blank cells are skipped because the template is already blank.
 */
function invoiceCells(headers, row) {
  var cells = [], times = {};
  var find = function (re) { for (var i = 0; i < headers.length; i++) if (re.test(clean_(headers[i]))) return i; return -1; };
  var val = function (re) { var i = find(re); return i < 0 ? '' : clean_(row[i]); };
  cells.push({ a1: INVOICE.confirmation, value: val(/^confirmation/i) });
  cells.push({ a1: INVOICE.room, value: val(/^room #/i) });
  cells.push({ a1: INVOICE.business, value: val(/^business name/i) });
  cells.push({ a1: INVOICE.guest, value: clean_(val(/first name|name\s*>>\s*first/i) + ' ' + val(/last name|name\s*>>\s*last/i)) || val(/^(guest )?name$/i) });
  cells.push({ a1: INVOICE.email, value: val(/^email/i) });
  var meta = classifyHeaders(headers);
  headers.forEach(function (h, i) {
    var m = meta[i], raw = clean_(row[i]);
    if (!m || !raw) return;
    if (m.kind === 'qty') {
      var q = Number(raw);
      if (!isNaN(q) && q > 0) cells.push({ a1: INVOICE.dayCol[m.day] + m.invoiceRow, value: q });
    } else if (m.kind === 'deliver' || m.kind === 'clear') {
      var mins = parseTime(raw);
      var key = m.service + '|' + m.kind;
      (times[key] = times[key] || []).push({ day: m.day, label: mins == null ? raw : formatTime(mins) });
    }
  });
  Object.keys(times).forEach(function (key) {
    var p = key.split('|'), list = times[key];
    var weekly = list.filter(function (t) { return !t.day; })[0];
    var perDay = list.filter(function (t) { return t.day && (!weekly || t.label !== weekly.label); });
    var text = weekly ? weekly.label : '';
    if (perDay.length) {
      var extra = perDay.map(function (t) { return t.day.slice(0, 3) + ' ' + t.label; }).join(', ');
      text = text ? text + ' (' + extra + ')' : extra;
    }
    cells.push({ a1: (p[1] === 'deliver' ? INVOICE.deliverCol : INVOICE.clearCol) + INVOICE.timeRow[p[0]], value: text });
  });
  return cells.filter(function (c) { return c.value !== ''; });
}

/** Text that changes whenever anything in the order changes. Used to spot edited submissions. */
function rowSignature(row) {
  return row.map(function (c) { return clean_(c); }).join('␟');
}

/** "2026-03-02 7:14:28", a sheet serial like 46095.47, or anything else -> a Date (today if unreadable). */
function parseSubmissionDate(v) {
  var s = clean_(v), m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2]));
  if (/^\d{5}(\.\d+)?$/.test(s)) { var d = new Date(1899, 11, 30); d.setDate(d.getDate() + Math.floor(Number(s))); return d; }
  return new Date();
}

/** Column letter for a 1-based column number. */
function colLetter(n) { var s = ''; while (n > 0) { var r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; }
/* ---------- Look and feel (no Google calls, so it can be previewed and tested) ---------- */

var LOOK = {
  gold: '#887B6B',        // the crown
  goldDark: '#6B5F50',
  goldLight: '#E9E3D9',
  cream: '#F7F4EE',
  black: '#1F1F1E',
  ink: '#2C2C2A',
  muted: '#77746C',
  rule: '#DDD7CC',
  red: '#A32D2D', redBg: '#FCEBEB',
  blueBg: '#E6F1FB', blue: '#0C447C',
  serif: "Georgia, 'Times New Roman', serif",
  sans: 'Arial, Helvetica, sans-serif'
};

var MONTHS_ = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "Monday" -> "Monday, March 15" using CONFIG.dayDates ("3/15/27"). Falls back to the day name. */
function prettyDay(day, dayDates, withYear) {
  var d = String((dayDates || {})[day] || '').match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/);
  if (!d) return day;
  var year = d[3] ? (d[3].length === 2 ? '20' + d[3] : d[3]) : '';
  return day + ', ' + MONTHS_[Number(d[1]) - 1] + ' ' + Number(d[2]) + (withYear && year ? ', ' + year : '');
}
/**
 * Google Sheets turns text that looks like a date ("SUNDAY, MARCH 14", "Sun 3/14") into a real date
 * in the current year, and then shows the wrong weekday. A leading apostrophe keeps it as text.
 */
function asText(s) { return "'" + s; }
function shortDay(day, dayDates) {
  var d = String((dayDates || {})[day] || '').match(/^(\d{1,2})\/(\d{1,2})/);
  return d ? day.slice(0, 3) + ' ' + Number(d[1]) + '/' + Number(d[2]) : day.slice(0, 3);
}

function esc_(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function qtyText_(q) { return (Math.round(q * 100) / 100).toString(); }

/** What the guest ordered, grouped for the email: [{day, label, drops: [{time, items: 'Coffee 2, Tea 1'}]}]. */
function guestSchedule(lines, dayDates) {
  var out = [];
  DAYS.forEach(function (day) {
    var drops = buildDrops(lines, day);
    if (!drops.length) return;
    out.push({
      day: day, label: prettyDay(day, dayDates),
      drops: drops.map(function (d) {
        return {
          time: d.timeLabel || 'Time to be confirmed',
          items: d.items.map(function (it) { return it.item + (it.refresh ? ' (refresh)' : '') + ' × ' + qtyText_(it.qty); }).join(', ')
        };
      })
    });
  });
  return out;
}

/**
 * The guest's invoice email. info: {firstName, business, room, confirmation, total, revision,
 * editUrl, cutoffText, replyTo, eventLongName, eventName, schedule, allergies, address, phone}
 * Images are referenced as cid:banner, cid:wordmark and cid:crown and sent as inline images.
 */
function buildGuestEmail(info) {
  var L = LOOK, revised = info.revision > 1;
  var p = function (html, extra) {
    return '<p style="margin:0 0 14px;font-family:' + L.sans + ';font-size:15px;line-height:1.6;color:' + L.ink + ';' + (extra || '') + '">' + html + '</p>';
  };
  var row = function (label, value, strong) {
    return '<tr><td style="padding:9px 0;border-top:1px solid ' + L.rule + ';font-family:' + L.sans + ';font-size:13px;color:' + L.muted + ';">' + label +
      '</td><td align="right" style="padding:9px 0;border-top:1px solid ' + L.rule + ';font-family:' + L.sans + ';font-size:' + (strong ? '16px' : '14px') +
      ';color:' + L.ink + ';' + (strong ? 'font-weight:bold;' : '') + '">' + value + '</td></tr>';
  };

  var schedule = (info.schedule || []).map(function (d) {
    var rows = d.drops.map(function (x) {
      return '<tr><td valign="top" style="padding:6px 12px 6px 0;width:92px;font-family:' + L.sans + ';font-size:13px;color:' + L.goldDark + ';white-space:nowrap;">' +
        esc_(x.time) + '</td><td style="padding:6px 0;font-family:' + L.sans + ';font-size:13px;line-height:1.5;color:' + L.ink + ';">' + esc_(x.items) + '</td></tr>';
    }).join('');
    return '<tr><td colspan="2" style="padding:16px 0 4px;font-family:' + L.serif + ';font-size:16px;color:' + L.black + ';border-bottom:1px solid ' + L.rule + ';">' +
      esc_(d.label) + '</td></tr>' + rows;
  }).join('');

  var button = info.editUrl
    ? '<table role="presentation" cellpadding="0" cellspacing="0" align="center" style="margin:26px auto 8px;"><tr><td bgcolor="' + L.gold + '" style="border-radius:3px;">' +
      '<a href="' + esc_(info.editUrl) + '" style="display:inline-block;padding:13px 34px;font-family:' + L.sans + ';font-size:14px;letter-spacing:1px;color:#ffffff;text-decoration:none;">Edit your order</a></td></tr></table>' +
      '<p style="margin:0 0 8px;text-align:center;font-family:' + L.sans + ';font-size:12px;color:' + L.muted + ';">' +
      (info.cutoffText ? 'Changes can be made until ' + esc_(info.cutoffText) + '. ' : '') + 'A revised invoice is sent automatically.</p>'
    : '';

  var allergies = info.allergies
    ? '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:18px;"><tr><td style="padding:12px 14px;background:' + L.cream +
      ';border-left:3px solid ' + L.gold + ';font-family:' + L.sans + ';font-size:13px;line-height:1.5;color:' + L.ink + ';"><span style="color:' + L.goldDark +
      ';letter-spacing:1px;font-size:11px;">ALLERGIES AND DIETARY NOTES</span><br>' + esc_(info.allergies).replace(/\n/g, '<br>') + '</td></tr></table>'
    : '';

  var html =
    '<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"></head>' +
    '<body style="margin:0;padding:0;background:#EFEBE4;">' +
    '<div style="display:none;max-height:0;overflow:hidden;">' + (revised ? 'Your revised invoice for ' : 'Your invoice for ') + esc_(info.eventLongName) + ' is attached.</div>' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#EFEBE4"><tr><td align="center" style="padding:24px 12px;">' +
    '<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;">' +
    // header: black band with the white wordmark
    '<tr><td align="center" bgcolor="' + L.black + '" style="padding:26px 24px 22px;"><img src="cid:wordmark" width="210" alt="Example Hotel" style="display:block;width:210px;max-width:60%;height:auto;border:0;"></td></tr>' +
    // the courtyard
    '<tr><td style="padding:0;line-height:0;"><img src="cid:banner" width="600" alt="Hotel courtyard" style="display:block;width:100%;height:auto;border:0;"></td></tr>' +
    '<tr><td bgcolor="' + L.gold + '" style="height:4px;line-height:4px;font-size:0;">&nbsp;</td></tr>' +
    // body
    '<tr><td style="padding:34px 40px 10px;">' +
    '<p style="margin:0 0 6px;font-family:' + L.sans + ';font-size:11px;letter-spacing:3px;color:' + L.gold + ';">' + (revised ? 'REVISED INVOICE' : 'FOOD AND BEVERAGE INVOICE') + '</p>' +
    '<h1 style="margin:0 0 20px;font-family:' + L.serif + ';font-weight:normal;font-size:26px;line-height:1.3;color:' + L.black + ';">' + esc_(info.eventLongName) + '</h1>' +
    p('Hello' + (info.firstName ? ' ' + esc_(info.firstName) : '') + ',') +
    (revised
      ? p('Your order has been updated. The revised invoice is attached and replaces the one we sent earlier.')
      : p('Thank you for your order. Your invoice is attached, and your delivery schedule is below. Please take a moment to check it.')) +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:8px;">' +
    row('Business', esc_(info.business)) + row('Room', esc_(info.room)) +
    (info.confirmation ? row('Confirmation', esc_(info.confirmation)) : '') +
    (info.total ? row('Total with service charge, tax and fees', esc_(info.total), true) : '') +
    '<tr><td colspan="2" style="border-top:1px solid ' + L.rule + ';font-size:0;line-height:0;">&nbsp;</td></tr></table>' +
    (schedule ? '<p style="margin:26px 0 0;font-family:' + L.sans + ';font-size:11px;letter-spacing:3px;color:' + L.gold + ';">YOUR DELIVERY SCHEDULE</p>' +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0">' + schedule + '</table>' : '') +
    allergies + button +
    '</td></tr>' +
    '<tr><td style="padding:18px 40px 34px;">' +
    p('Questions about your order? Reply to this email or write to <a href="mailto:' + esc_(info.replyTo) + '" style="color:' + L.goldDark + ';">' + esc_(info.replyTo) + '</a>.', 'font-size:13px;color:' + L.muted + ';') +
    p('Food and Beverage Team<br>Example Hotel', 'font-family:' + L.serif + ';font-size:15px;margin:0;') +
    '</td></tr>' +
    // footer
    '<tr><td align="center" bgcolor="' + L.black + '" style="padding:26px 24px;">' +
    '<img src="cid:crown" width="36" alt="" style="display:block;width:36px;height:auto;border:0;margin:0 auto 10px;">' +
    '<p style="margin:0;font-family:' + L.sans + ';font-size:11px;letter-spacing:1px;line-height:1.7;color:#B9B1A4;">' + esc_(info.address) + '<br>' + esc_(info.phone) + '</p>' +
    '</td></tr></table></td></tr></table></body></html>';

  var text = [
    (revised ? 'REVISED INVOICE' : 'FOOD AND BEVERAGE INVOICE') + ' | ' + info.eventLongName, '',
    'Hello' + (info.firstName ? ' ' + info.firstName : '') + ',', '',
    revised ? 'Your order has been updated. The revised invoice is attached and replaces the one we sent earlier.'
            : 'Thank you for your order. Your invoice is attached, and your delivery schedule is below.', '',
    'Business: ' + info.business, 'Room: ' + info.room,
    info.confirmation ? 'Confirmation: ' + info.confirmation : '', info.total ? 'Total with service charge, tax and fees: ' + info.total : '', ''
  ];
  (info.schedule || []).forEach(function (d) {
    text.push(d.label.toUpperCase());
    d.drops.forEach(function (x) { text.push('  ' + x.time + '  ' + x.items); });
    text.push('');
  });
  if (info.allergies) text.push('Allergies and dietary notes: ' + info.allergies, '');
  if (info.editUrl) text.push('Edit your order: ' + info.editUrl + (info.cutoffText ? ' (until ' + info.cutoffText + ')' : ''), '');
  text.push('Questions? Write to ' + info.replyTo, '', 'Food and Beverage Team', 'Example Hotel', info.address, info.phone);

  return {
    subject: (revised ? 'Revised invoice: ' : 'Your invoice: ') + info.eventName + ' food and beverage, room ' + info.room,
    html: html,
    text: text.filter(function (t, i, a) { return !(t === '' && a[i - 1] === ''); }).join('\n')
  };
}

/**
 * One ticket as a set of blocks, so the Google Doc and the preview draw the same thing.
 * kind: header | time | room | business | rule | item | style | allergy | footer
 */
function ticketBlocks(drop, index, count, dayDates, eventName) {
  var b = [];
  b.push({ kind: 'header', text: eventName + '  ·  ' + prettyDay(drop.day, dayDates) + (drop.refreshOnly ? '  ·  REFRESH' : '') });
  b.push({ kind: 'time', text: drop.timeLabel || 'NO TIME GIVEN' });
  b.push({ kind: 'room', text: 'Room ' + drop.room });
  b.push({ kind: 'business', text: drop.business });
  b.push({ kind: 'rule' });
  drop.items.forEach(function (it) {
    b.push({ kind: 'item', qty: qtyText_(it.qty), text: it.item + (it.refresh && !drop.refreshOnly ? '  (refresh)' : '') });
  });
  if (drop.lunchStyle) b.push({ kind: 'style', text: 'Lunch: ' + drop.lunchStyle });
  var note = String(drop.note || '').replace(/\s*\n\s*/g, ' / ').trim();
  if (note) b.push({ kind: 'allergy', text: note });
  b.push({ kind: 'footer', text: 'Ticket ' + (index + 1) + ' of ' + count });
  return b;
}

/**
 * How to style the Invoice Template, worked out from its own text so nothing depends on fixed cells.
 * grid: display values. Returns {lastCol, rules: [{row, col, rows, cols, style}]}, all 1-based.
 * Only formatting changes; no value is moved or rewritten.
 */
function invoiceStylePlan(grid) {
  var rules = [], lastCol = 0, lastRow = grid.length;
  grid.forEach(function (r) { for (var c = r.length - 1; c >= 0; c--) if (String(r[c]).trim() !== '') { if (c + 1 > lastCol) lastCol = c + 1; break; } });
  var add = function (row, col, rows, cols, style) { rules.push({ row: row, col: col, rows: rows, cols: cols, style: style }); };
  var cell = function (r, c) { return String((grid[r - 1] || [])[c - 1] == null ? '' : grid[r - 1][c - 1]).trim(); };
  add(1, 1, lastRow, lastCol, 'base');

  var totalsStart = null, section = null, sections = [];
  for (var row = 1; row <= lastRow; row++) {
    var b = cell(row, 2);
    if (!totalsStart) {
      for (var c0 = 1; c0 <= lastCol; c0++) if (/^food and beverage subtotal$/i.test(cell(row, c0))) totalsStart = row;
    }
    if (/\(each\)$/i.test(b) || /^lunch$/i.test(b) || /\(per /i.test(b) && false) { section = row; sections.push(row); continue; }
    if (section && !totalsStart && b && !/^\*/.test(b)) add(row, 2, 1, lastCol - 1, (row - section) % 2 ? 'item' : 'item alt');
    if (!b && section && !totalsStart) section = null;
  }
  // a section's last column is the "Total" heading in that row
  sections.forEach(function (row) {
    var end = 2; for (var c = 2; c <= lastCol; c++) if (cell(row, c)) end = c;
    add(row, 2, 1, end - 1, 'section');
    if (end < lastCol) add(row, end + 1, 1, lastCol - end, 'timecell');
  });
  for (var r = 1; r <= lastRow; r++) {
    for (var c = 1; c <= lastCol; c++) {
      var s = cell(r, c);
      if (!s) continue;
      if (/^example hotel$/i.test(s)) add(r, c, 1, 1, 'hotel');
      else if (/^(bill to|invoice date|invoice n[o0]\.?|room no\.?|for):?$/i.test(s)) add(r, c, 1, 1, 'label');
      else if (/food and beverage order$/i.test(s)) add(r, c, 1, 1, 'title');
      else if (/^(delivery|clear) time$/i.test(s)) add(r, c, 1, 1, 'timehead');
      else if (/^\*.*\*$/.test(s)) add(r, c, 1, 1, 'fine');
      else if (totalsStart && r >= totalsStart && /^total$/i.test(s)) add(r, c, 1, lastCol - c + 1, 'grandtotal');
    }
  }
  if (totalsStart) add(totalsStart, 1, lastRow - totalsStart + 1, lastCol, 'totals');
  // apply in this order so the specific styles win over the general ones
  var order = ['base', 'item', 'item alt', 'section', 'timecell', 'totals', 'hotel', 'label', 'title', 'timehead', 'fine', 'grandtotal'];
  rules.sort(function (x, y) { return order.indexOf(x.style) - order.indexOf(y.style); });
  return { lastCol: lastCol, rules: rules };
}

/**
 * Delivery and clear time per service and day, from the guest's own order (per-day changes included).
 * Returns {services: {Breakfast: {Monday: {deliver, clear}}, ...}, lunchStyle}
 */
function invoiceHeaderTimes(lines) {
  var services = {}, lunchStyle = '';
  lines.forEach(function (l) {
    var s = services[l.service] = services[l.service] || {};
    if (!s[l.day]) s[l.day] = { deliver: l.deliver, clear: l.clear };
    if (l.service === 'Lunch' && l.lunchStyle) lunchStyle = l.lunchStyle;
  });
  return { services: services, lunchStyle: lunchStyle };
}

/** Short delivery-to-clear text for the invoice: "7 – 9 AM", "11:30 AM – 2 PM", "9 AM" when there is no clear time. */
function timeRange(deliver, clear) {
  var part = function (m, withAp) {
    var h = Math.floor(m / 60), mm = m % 60, ap = h >= 12 ? 'PM' : 'AM', h12 = h % 12 || 12;
    return h12 + (mm ? ':' + (mm < 10 ? '0' : '') + mm : '') + (withAp ? ' ' + ap : '');
  };
  if (deliver == null) return 'Time needed';
  if (clear == null) return part(deliver, true);
  var same = (deliver >= 720) === (clear >= 720);
  return part(deliver, !same) + ' – ' + part(clear, true);
}

/** "9 AM", "11:30 AM", "12 PM": short enough to fit under a day heading. */
function shortTime(m) {
  var h = Math.floor(m / 60), mm = m % 60, ap = h >= 12 ? 'PM' : 'AM', h12 = h % 12 || 12;
  return h12 + (mm ? ':' + (mm < 10 ? '0' : '') + mm : '') + ' ' + ap;
}
/* ============================================================================
 * PART 2 OF 3: SPREADSHEET, DRIVE, DOCS AND EMAIL
 * Everything below talks to Google. The order logic itself is in Part 1.
 * ========================================================================== */

if (CONFIG.invoiceTimeBudgetSeconds == null) CONFIG.invoiceTimeBudgetSeconds = 210;   // stop starting new invoices after 3.5 minutes in one run

var TABS = {
  log: 'Invoice Log', lines: 'Order Lines', run: 'Run Sheet', clears: 'Clear Schedule',
  kitchen: 'Kitchen Counts', weekly: 'Weekly Counts', changes: 'Changes', check: 'Check These', columns: 'Column Map', dashboard: 'Dashboard',
  lastYear: 'Last Year'
};
var LOG_HEADERS = ['Submission', 'Room', 'Business', 'Email', 'Revision', 'Status', 'Updated', 'Invoice PDF',
                   'Message', 'Attempts', 'Hash', 'Held hash', 'Approved order (do not edit)'];
var CHANGE_HEADERS = ['Room', 'Day', 'Service', 'Item (blank = all)', 'Change', 'New value', 'Reason'];

/* ---------- Menu ---------- */

function onOpen() {
  var ui = SpreadsheetApp.getUi();
  ui.createMenu('Event Orders')
    .addItem('Check for new or changed orders now', 'menuCheckNow')
    .addItem('Rebuild all sheets', 'menuRebuild')
    .addSeparator()
    .addSubMenu(ui.createMenu('Create tickets')
      .addItem('Sunday', 'ticketsSunday').addItem('Monday', 'ticketsMonday').addItem('Tuesday', 'ticketsTuesday')
      .addItem('Wednesday', 'ticketsWednesday').addItem('Thursday', 'ticketsThursday').addItem('Friday', 'ticketsFriday'))
    .addSeparator()
    .addItem('Send invoices that are on hold', 'menuSendHeld')
    .addItem('Resend invoice for the selected response row', 'menuResendSelected')
    .addItem('Process a large batch that was paused', 'menuProcessPaused')
    .addSeparator()
    .addSubMenu(ui.createMenu('Setup')
      .addItem('1. Add Friday and this year\'s dates to the Invoice Template', 'menuPrepareTemplate')
      .addItem('2. Mark all current orders as already invoiced', 'menuBaseline')
      .addItem('3. Turn on automatic checking', 'installTimer')
      .addItem('4. Apply hotel styling to the Invoice Template', 'menuStyleTemplate')
      .addItem('Turn off automatic checking', 'removeTimer'))
    .addToUi();
}

function menuCheckNow() { toast_(summary_(runLocked_({}))); }
function menuRebuild() { var ss = SpreadsheetApp.getActiveSpreadsheet(); var r = rebuildOutputs_(ss); toast_('Rebuilt. ' + r.lines + ' order lines, ' + r.problems + ' item(s) to check.'); }
function menuSendHeld() { toast_(summary_(runLocked_({ sendHeld: true }))); }
function menuProcessPaused() {
  var ui = SpreadsheetApp.getUi();
  var ok = ui.alert('Process paused batch', 'This sends an invoice for EVERY order that has not been invoiced yet, ' +
    'up to ' + CONFIG.maxInvoicesPerRun + ' per run. Mode is ' + CONFIG.mode + '. Continue?', ui.ButtonSet.YES_NO);
  if (ok === ui.Button.YES) toast_(summary_(runLocked_({ ignoreSafety: true })));
}
function menuBaseline() {
  var ui = SpreadsheetApp.getUi();
  var ok = ui.alert('Mark all current orders as already invoiced', 'No emails will be sent. Every order now in "' +
    CONFIG.responsesSheet + '" is recorded as done, so only later orders and edits produce invoices. Continue?', ui.ButtonSet.YES_NO);
  if (ok === ui.Button.YES) toast_(summary_(runLocked_({ baseline: true })));
}
function menuResendSelected() {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), sheet = ss.getActiveSheet();
  if (sheet.getName() !== CONFIG.responsesSheet) { toast_('Select a row on "' + CONFIG.responsesSheet + '" first.'); return; }
  var rowNumber = sheet.getActiveRange().getRow();
  if (rowNumber < 2) { toast_('Select an order row, not the header.'); return; }
  toast_(summary_(runLocked_({ forceRow: rowNumber })));
}
function ticketsSunday() { createTickets_('Sunday'); }
function ticketsMonday() { createTickets_('Monday'); }
function ticketsTuesday() { createTickets_('Tuesday'); }
function ticketsWednesday() { createTickets_('Wednesday'); }
function ticketsThursday() { createTickets_('Thursday'); }
function ticketsFriday() { createTickets_('Friday'); }
function menuPrepareTemplate() {
  var ui = SpreadsheetApp.getUi();
  var ok = ui.alert('Prepare the Invoice Template', 'This adds a Friday column to "' + CONFIG.templateSheet +
    '" (if it is not there yet), sets the six day headings to this year\'s dates, and checks that the quantity and ' +
    'processing fee formulas count the new column. Run it on a copy of the workbook first. Continue?', ui.ButtonSet.YES_NO);
  if (ok !== ui.Button.YES) return;
  var report = prepareTemplate_(SpreadsheetApp.getActiveSpreadsheet());
  ui.alert('Invoice Template', report.join('\n'), ui.ButtonSet.OK);
}

/* ---------- Timer ---------- */

/** Runs every few minutes. This is the only function the timer calls. */
function checkForOrders() { runLocked_({}); }

function installTimer() {
  removeTimer();
  ScriptApp.newTrigger('checkForOrders').timeBased().everyMinutes(CONFIG.checkEveryMinutes).create();
  toast_('Automatic checking is on, every ' + CONFIG.checkEveryMinutes + ' minutes. Mode is ' + CONFIG.mode + '.');
}
function removeTimer() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
}

function runLocked_(opts) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(2000)) return { skipped: true };
  try { return processOrders_(SpreadsheetApp.getActiveSpreadsheet(), opts); }
  finally { lock.releaseLock(); }
}

/* ---------- Reading ---------- */

/** Display values only, so times and dates arrive exactly as they look in the sheet. */
function readResponses_(ss) {
  var sheet = ss.getSheetByName(CONFIG.responsesSheet);
  if (!sheet) throw new Error('Cannot find the tab "' + CONFIG.responsesSheet + '". Check CONFIG.responsesSheet.');
  var values = sheet.getDataRange().getDisplayValues();
  var headers = values[0], rows = [];
  for (var i = 1; i < values.length; i++) {
    if (values[i].some(function (c) { return String(c).trim() !== ''; })) rows.push({ rowNumber: i + 1, values: values[i] });
  }
  return { headers: headers, rows: rows };
}
function colIndex_(headers, re) { for (var i = 0; i < headers.length; i++) if (re.test(String(headers[i]).trim())) return i; return -1; }
function field_(headers, values, re) { var i = colIndex_(headers, re); return i < 0 ? '' : String(values[i]).trim(); }
function submissionKey_(headers, values) {
  var id = field_(headers, values, /^submission id/i);
  return id || ('ROOM ' + field_(headers, values, /^room #/i) + ' CONF ' + field_(headers, values, /^confirmation/i)).trim();
}
function md5_(text) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, text, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ((b + 256) % 256).toString(16).padStart(2, '0'); }).join('');
}

/* ---------- Invoice log ---------- */

function readLog_(ss) {
  var sheet = ss.getSheetByName(TABS.log) || ss.insertSheet(TABS.log);
  var values = sheet.getDataRange().getDisplayValues();
  var entries = [], byKey = {};
  for (var i = 1; i < values.length; i++) {
    var v = values[i]; if (!String(v[0]).trim()) continue;
    var e = { key: String(v[0]).trim(), room: v[1], business: v[2], email: v[3], revision: Number(v[4]) || 1, status: v[5],
              updated: v[6], pdf: v[7], message: v[8], attempts: Number(v[9]) || 0, hash: v[10], heldHash: v[11], snapshot: v[12] };
    entries.push(e); byKey[e.key] = e;
  }
  return { sheet: sheet, entries: entries, byKey: byKey };
}
function saveLog_(log) {
  var rows = [LOG_HEADERS].concat(log.entries.map(function (e) {
    return [e.key, e.room, e.business, e.email, e.revision, e.status, e.updated, e.pdf, e.message, e.attempts, e.hash, e.heldHash, e.snapshot];
  }));
  log.sheet.clearContents();
  // plain text format so long IDs and hashes are never turned into numbers
  log.sheet.getRange(1, 1, rows.length, LOG_HEADERS.length).setNumberFormat('@').setValues(rows);
  log.sheet.getRange(1, 1, 1, LOG_HEADERS.length).setFontWeight('bold');
  log.sheet.setFrozenRows(1);
}
function now_() { return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss'); }

/* ---------- The main loop ---------- */

/**
 * Finds orders that are new or have changed since their last invoice, and deals with them.
 * opts.baseline      record everything as done, send nothing
 * opts.sendHeld      send invoices that were held after the change cutoff
 * opts.ignoreSafety  go ahead even when a suspiciously large number of orders is waiting
 * opts.forceRow      re-send the invoice for one response row
 */
function processOrders_(ss, opts) {
  var started = new Date().getTime();
  var props = PropertiesService.getScriptProperties();
  var data = readResponses_(ss), log = readLog_(ss);
  var result = { sent: 0, held: 0, errors: 0, baselined: 0, waiting: 0, paused: false };
  var pending = [];

  data.rows.forEach(function (r) {
    var key = submissionKey_(data.headers, r.values), hash = md5_(rowSignature(r.values)), entry = log.byKey[key];
    if (opts.forceRow) {
      if (r.rowNumber === opts.forceRow) pending.push({ key: key, row: r, hash: hash, entry: entry, forced: true });
      return;
    }
    if (!entry) { pending.push({ key: key, row: r, hash: hash, entry: null }); return; }
    if (entry.status === 'FAILED') return;                      // gave up after repeated errors; fix and use Resend
    var unchanged = entry.hash === hash && entry.status !== 'ERROR';
    if (unchanged) {
      if (entry.status === 'HELD') { entry.status = 'SENT'; entry.heldHash = ''; entry.message = 'Guest changed the order back'; result.reverted = true; }
      return;
    }
    if (entry.status === 'HELD' && entry.heldHash === hash && !opts.sendHeld) return;   // already waiting for approval
    pending.push({ key: key, row: r, hash: hash, entry: entry });
  });
  // An edit = there is an approved version on record and the order no longer matches it.
  pending.forEach(function (p) { p.isEdit = !!(p.entry && p.entry.hash && p.entry.hash !== p.hash); });

  if (opts.baseline) {
    pending.forEach(function (p) {
      var e = p.entry || newEntry_(log, p.key);
      fillEntry_(e, data.headers, p.row.values);
      e.status = 'BASELINE'; e.hash = p.hash; e.heldHash = ''; e.snapshot = JSON.stringify(p.row.values);
      e.updated = now_(); e.message = 'Recorded without sending'; e.attempts = 0;
      result.baselined++;
    });
    saveLog_(log);
    rebuildOutputs_(ss, data, log);
    return result;
  }

  // Safety: a large backlog almost always means setup was skipped, not that 40 guests ordered at once.
  if (pending.length > CONFIG.safetyLimit && !opts.ignoreSafety) {
    result.paused = true; result.waiting = pending.length;
    alertOwner_('paused', CONFIG.eventName + ' invoices paused: ' + pending.length + ' orders waiting',
      pending.length + ' orders have no invoice on record. Nothing was sent.<br><br>' +
      'If these are old orders, use Event Orders > Setup > 2. Mark all current orders as already invoiced.<br>' +
      'If they are real, use Event Orders > Process a large batch that was paused.');
    return result;
  }

  var batch = pending.slice(0, CONFIG.maxInvoicesPerRun);
  result.waiting = pending.length - batch.length;
  if (batch.length) props.setProperty('outputs need rebuild', '1');   // cleared only after the tabs are rebuilt
  var done = 0;
  batch.forEach(function (p) {
    // Google stops a run at 6 minutes. Leave time to rebuild the tabs; the rest wait for the next check.
    if (new Date().getTime() - started > CONFIG.invoiceTimeBudgetSeconds * 1000) { result.waiting++; return; }
    done++;
    var e = p.entry || newEntry_(log, p.key);
    var guestEmail = field_(data.headers, p.row.values, /^email/i);
    fillEntry_(e, data.headers, p.row.values);

    var releasing = opts.sendHeld && p.entry && p.entry.status === 'HELD';
    if (p.isEdit && !p.forced && !releasing && afterCutoff_()) {
      e.status = 'HELD'; e.heldHash = p.hash; e.updated = now_();
      e.message = 'Changed after the cutoff. Kitchen numbers still show the approved order.';
      result.held++;
      alertOwner_('held ' + p.key + ' ' + p.hash, CONFIG.eventName + ': order change on hold, room ' + e.room,
        e.business + ' (room ' + e.room + ') changed their order after the cutoff.<br>' +
        'To accept it, use Event Orders > Send invoices that are on hold.<br>To refuse it, change the order back in the response row.');
      saveLog_(log);
      return;
    }

    var revision = !p.entry || !p.entry.hash ? 1 : (p.entry.revision || 1) + (p.isEdit ? 1 : 0);
    try {
      var inv = createInvoicePdf_(ss, data.headers, p.row.values, p.key, revision), pdf = inv.blob;
      // Saving a copy to Drive is useful but not essential: if it fails, the guest still gets the invoice.
      var file = null, driveError = '';
      try {
        if (!CONFIG.driveFolderId || /PASTE/i.test(CONFIG.driveFolderId)) throw new Error('driveFolderId is not set in Settings.gs');
        file = DriveApp.getFolderById(CONFIG.driveFolderId).createFile(pdf);
      }
      catch (de) { driveError = String(de && de.message ? de.message : de) + ' (running as ' + runningAs_() + ')'; }
      sendInvoiceEmail_(guestEmail, pdf, revision, p.key, data.headers, p.row.values, inv.total);
      e.revision = revision; e.status = CONFIG.mode === 'LIVE' ? 'SENT' : 'TEST SENT';
      e.hash = p.hash; e.heldHash = ''; e.snapshot = JSON.stringify(p.row.values);
      e.pdf = file ? file.getUrl() : ''; e.updated = now_(); e.attempts = 0;
      e.message = (revision > 1 ? 'Revised invoice ' + revision : 'Invoice sent') +
                  (driveError ? '. PDF NOT SAVED TO DRIVE: ' + driveError : '');
      result.sent++;
    } catch (err) {
      e.attempts = (e.attempts || 0) + 1;
      e.status = e.attempts >= 3 ? 'FAILED' : 'ERROR';
      e.updated = now_(); e.message = (String(err && err.message ? err.message : err) + ' (running as ' + runningAs_() + ')').slice(0, 300);
      result.errors++;
      if (e.status === 'FAILED') {
        alertOwner_('failed ' + p.key, CONFIG.eventName + ': invoice failed for room ' + e.room,
          'Three attempts failed for ' + e.business + ' (room ' + e.room + ').<br>Last error: ' + e.message +
          '<br>Fix the cause, select the response row, then use Event Orders > Resend invoice for the selected response row.');
      }
    }
    saveLog_(log);
  });

  // also rebuild when an earlier run sent invoices but ran out of time before updating the tabs
  if (done || result.reverted || opts.rebuild || props.getProperty('outputs need rebuild')) {
    saveLog_(log);
    rebuildOutputs_(ss, readResponses_(ss), log);
    props.deleteProperty('outputs need rebuild');
  }
  return result;
}

function newEntry_(log, key) {
  var e = { key: key, room: '', business: '', email: '', revision: 1, status: '', updated: '', pdf: '', message: '',
            attempts: 0, hash: '', heldHash: '', snapshot: '' };
  log.entries.push(e); log.byKey[key] = e; return e;
}
function fillEntry_(e, headers, values) {
  e.room = field_(headers, values, /^room #/i);
  e.business = field_(headers, values, /^business name/i);
  e.email = field_(headers, values, /^email/i);
}
function afterCutoff_() {
  if (!CONFIG.changeCutoff) return false;
  var p = String(CONFIG.changeCutoff).split('-');
  var cutoff = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]), 23, 59, 59);
  return new Date().getTime() > cutoff.getTime();
}
function summary_(r) {
  if (!r || r.skipped) return 'Another check is already running. Try again in a minute.';
  if (r.paused) return 'PAUSED: ' + r.waiting + ' orders are waiting and nothing was sent. See your email for what to do.';
  var parts = [];
  if (r.baselined) parts.push(r.baselined + ' recorded without sending');
  if (r.sent) parts.push(r.sent + ' invoice(s) sent' + (CONFIG.mode === 'LIVE' ? '' : ' to the test address'));
  if (r.held) parts.push(r.held + ' change(s) put on hold');
  if (r.errors) parts.push(r.errors + ' error(s), see ' + TABS.log);
  if (r.waiting) parts.push(r.waiting + ' more waiting for the next run');
  return parts.length ? parts.join('. ') + '.' : 'Nothing new.';
}
/** Guest name from "First Name"/"Last Name", "Guest Name >> First"/"Guest Name >> Last", or one "Guest Name" column. */
function guestName_(headers, values) {
  var first = field_(headers, values, /first name|name\s*>>\s*first/i), last = field_(headers, values, /last name|name\s*>>\s*last/i);
  return (first + ' ' + last).trim() || field_(headers, values, /^(guest )?name$/i);
}
function runningAs_() { try { return Session.getEffectiveUser().getEmail() || 'unknown account'; } catch (x) { return 'unknown account'; } }
function toast_(message) { SpreadsheetApp.getActiveSpreadsheet().toast(message, 'Event Orders', 10); }

/** Emails the person who owns the script. The same alert is not repeated within six hours. */
function alertOwner_(alertKey, subject, html) {
  var props = PropertiesService.getScriptProperties(), k = 'alert ' + alertKey, last = Number(props.getProperty(k) || 0);
  if (new Date().getTime() - last < 6 * 60 * 60 * 1000) return;
  props.setProperty(k, String(new Date().getTime()));
  MailApp.sendEmail({ to: CONFIG.ownerEmail || Session.getEffectiveUser().getEmail(), subject: subject, htmlBody: html });
}

/* ---------- Invoice ---------- */

function createInvoicePdf_(ss, headers, values, key, revision) {
  var template = ss.getSheetByName(CONFIG.templateSheet);
  if (!template) throw new Error('Cannot find the tab "' + CONFIG.templateSheet + '".');
  if (!templateReady_(template)) throw new Error('The Invoice Template has no Friday column yet. Run Event Orders > Setup > 1 first.');
  var tabName = ('INV ' + key).slice(0, 90);
  var old = ss.getSheetByName(tabName);
  if (old) ss.deleteSheet(old);
  // A straight copy of the template keeps every format, width, height and formula.
  var sheet = template.copyTo(ss).setName(tabName);
  try {
    sheet.getRange(INVOICE.date).setValue(parseSubmissionDate(field_(headers, values, /^submission date/i)));
    var timesInColumns = CONFIG.invoiceTimes === 'columns';
    invoiceCells(headers, values).forEach(function (c) {
      var col = c.a1.replace(/\d+/g, '');
      if (!timesInColumns && (col === INVOICE.deliverCol || col === INVOICE.clearCol)) return;   // times go in the schedule instead
      sheet.getRange(c.a1).setValue(c.value);
    });
    if (CONFIG.onePageInvoice !== false) enlargeInvoice_(sheet);
    if (!timesInColumns) addInvoiceTimes_(sheet, buildOrderLines(headers, [values]).lines);
    SpreadsheetApp.flush();
    waitForFormulas_(sheet);

    var url = 'https://docs.google.com/spreadsheets/d/' + ss.getId() + '/export?exportFormat=pdf&format=pdf' +
      '&size=letter&portrait=true' + (CONFIG.onePageInvoice === false ? '&fitw=true' : '&scale=4') +
      '&top_margin=0.4&bottom_margin=0.4&left_margin=0.4&right_margin=0.4' +
      '&sheetnames=false&printtitle=false&pagenumbers=false&gridlines=false' +
      '&gid=' + sheet.getSheetId();
    var resp = null;
    for (var attempt = 1; attempt <= 4; attempt++) {
      resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } });
      if (resp.getResponseCode() === 200) break;
      Utilities.sleep(3000 * attempt);
    }
    if (resp.getResponseCode() !== 200) throw new Error('PDF export failed with status ' + resp.getResponseCode());
    var total = invoiceTotal_(sheet);

    var name = [field_(headers, values, /^business name/i),
                guestName_(headers, values),
                'Room ' + field_(headers, values, /^room #/i),
                'Conf ' + field_(headers, values, /^confirmation/i)].join(' - ') + (revision > 1 ? ' - Revised ' + revision : '');
    return { blob: resp.getBlob().setName(name.replace(/[\\\/:*?"<>|_]+/g, ' ').replace(/\s+/g, ' ').trim() + '.pdf'), total: total };
  } finally {
    if (!CONFIG.keepInvoiceTabs) ss.deleteSheet(sheet);
  }
}

/**
 * Hotel styling for the Invoice Template: gold and black section bands, gold labels, a gold TOTAL bar
 * and the crown. Formatting only; no value or formula is changed. A hidden copy of the template as it
 * was is kept the first time, so the old look can be restored.
 */
function styleInvoiceTemplate_(ss) {
  var sheet = ss.getSheetByName(CONFIG.templateSheet), report = [];
  if (!sheet) throw new Error('Cannot find the tab "' + CONFIG.templateSheet + '".');
  var backupName = CONFIG.templateSheet + ' (original look)';
  if (!ss.getSheetByName(backupName)) {
    sheet.copyTo(ss).setName(backupName).hideSheet();
    report.push('Saved a hidden copy of the template as it was: "' + backupName + '".');
  }
  var plan = invoiceStylePlan(sheet.getDataRange().getDisplayValues());
  sheet.getImages().forEach(function (im) { im.remove(); });
  plan.rules.forEach(function (r) {
    var g = sheet.getRange(r.row, r.col, r.rows, r.cols);
    switch (r.style) {
      case 'base': g.setFontFamily('Arial').setFontColor(LOOK.ink).setVerticalAlignment('middle'); break;
      case 'item': g.setBackground('#FFFFFF').setBorder(null, null, true, null, null, null, LOOK.rule, SpreadsheetApp.BorderStyle.SOLID); break;
      case 'item alt': g.setBackground(LOOK.cream).setBorder(null, null, true, null, null, null, LOOK.rule, SpreadsheetApp.BorderStyle.SOLID); break;
      case 'section': g.setBackground(LOOK.black).setFontColor('#FFFFFF').setFontWeight('bold'); break;
      case 'timecell': g.setBackground(LOOK.goldLight).setFontColor(LOOK.black).setHorizontalAlignment('center'); break;
      case 'totals': break;
      case 'hotel': g.setFontFamily('Georgia').setFontSize(16).setFontColor(LOOK.black).setFontWeight('normal'); break;
      case 'label': g.setFontColor(LOOK.gold).setFontWeight('bold').setFontSize(9); break;
      case 'title': g.setFontFamily('Georgia').setFontSize(13).setFontColor(LOOK.black).setFontWeight('bold'); break;
      case 'timehead': g.setBackground(LOOK.gold).setFontColor('#FFFFFF').setFontWeight('bold').setHorizontalAlignment('center'); break;
      case 'fine': g.setFontStyle('italic').setFontSize(8).setFontColor(LOOK.muted); break;
      case 'grandtotal': g.setBackground(LOOK.gold).setFontColor('#FFFFFF').setFontWeight('bold').setFontSize(12); break;
    }
  });
  var hotel = plan.rules.filter(function (r) { return r.style === 'hotel'; })[0];
  if (hotel) {
    sheet.setColumnWidth(1, Math.max(sheet.getColumnWidth(1), 64));
    sheet.insertImage(brandBlob_('crownGold'), 1, hotel.row, 6, 0).setWidth(52).setHeight(43);
  }
  report.push('Applied the hotel styling: ' + plan.rules.filter(function (r) { return r.style === 'section'; }).length +
              ' section bands, gold labels, the TOTAL bar and the crown.');
  if (CONFIG.onePageInvoice !== false) {
    enlargeInvoice_(sheet);
    report.push('Set the larger type and row sizes the one-page PDF uses, so this tab looks like what guests receive.');
  }
  if (CONFIG.invoiceTimes !== 'columns') {
    var dc = colNumber_(INVOICE.deliverCol), cc = colNumber_(INVOICE.clearCol);
    sheet.hideColumns(Math.min(dc, cc), Math.abs(cc - dc) + 1);
    DAYS.forEach(function (d) {
      Object.keys(INVOICE.timeRow).forEach(function (svc) { sheet.getRange(INVOICE.dayCol[d] + INVOICE.timeRow[svc]).setValue(asText(shortDay(d, CONFIG.dayDates))); });
    });
    report.push('Hid the old Delivery Time and Clear Time columns. Times now appear under each day on the guest copy.');
  }
  return report;
}

function menuStyleTemplate() {
  var ui = SpreadsheetApp.getUi();
  var ok = ui.alert('Apply hotel styling to the Invoice Template',
    'This changes colors, fonts and borders on "' + CONFIG.templateSheet + '" and adds the crown. No numbers or formulas change, ' +
    'and a hidden copy of the current look is kept. Then the six-day check runs again. Continue?', ui.ButtonSet.YES_NO);
  if (ok !== ui.Button.YES) return;
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var report = styleInvoiceTemplate_(ss).concat(prepareTemplate_(ss));
  ui.alert('Invoice Template', report.join('\n'), ui.ButtonSet.OK);
}

/** True once the template has six day columns, with Friday in column H. */
function templateReady_(sheet) {
  return /^fri/i.test(String(sheet.getRange(INVOICE.dayCol.Friday + INVOICE.timeRow.Breakfast).getDisplayValue()).trim());
}

/**
 * One-time yearly setup of the Invoice Template:
 *  - inserts a blank day column between Wednesday and the old Thursday column, so every SUM range that
 *    spans the day columns stretches by itself, then relabels the headings so the last two read Thursday, Friday
 *  - writes this year's dates into the day headings and updates the event name
 *  - makes the processing fee formula count all six day columns
 *  - fills a throwaway copy with one item on every day and checks Quantity = 6 and the fee = $1,200
 * Returns a list of lines describing what happened.
 */
function prepareTemplate_(ss) {
  var sheet = ss.getSheetByName(CONFIG.templateSheet), report = [];
  if (!sheet) throw new Error('Cannot find the tab "' + CONFIG.templateSheet + '".');
  var firstRow = INVOICE.timeRow.Breakfast;

  if (!templateReady_(sheet)) {
    if (!/^thursday/i.test(String(sheet.getRange('G' + firstRow).getDisplayValue()).trim())) {
      throw new Error('This does not look like the five-day template (expected Thursday in G' + firstRow + '). Nothing was changed.');
    }
    sheet.insertColumnBefore(7);
    sheet.setColumnWidth(7, sheet.getColumnWidth(6));
    report.push('Added the sixth day column.');
  } else {
    report.push('Friday column already present.');
  }

  var labels = DAYS.map(function (d) { return CONFIG.invoiceTimes === 'columns' ? d + ' ' + (CONFIG.dayDates[d] || '') : asText(shortDay(d, CONFIG.dayDates)); });
  Object.keys(INVOICE.timeRow).forEach(function (svc) {
    sheet.getRange(INVOICE.timeRow[svc], 3, 1, DAYS.length).setValues([labels]);
  });
  report.push('Day headings set to ' + labels[0].replace(/^'/, '') + ' through ' + labels[labels.length - 1].replace(/^'/, '') + '.');

  var range = sheet.getDataRange(), formulas = range.getFormulas(), shown = range.getDisplayValues(), feeFixed = false;
  for (var r = 0; r < formulas.length; r++) {
    for (var c = 0; c < formulas[r].length; c++) {
      var f = formulas[r][c];
      if (!f) {
        if (/Expo 20\d\d/.test(shown[r][c]) && shown[r][c].indexOf(CONFIG.eventName) < 0) {
          sheet.getRange(r + 1, c + 1).setValue(shown[r][c].replace(/Expo 20\d\d/g, CONFIG.eventName));
        }
        continue;
      }
      var call = f.match(/CountColumnsWithNumericalValues\(([^)]*)\)/i);
      if (!call) continue;
      var rows = call[1].match(/\$?[A-Z]+\$?(\d+):\$?[A-Z]+\$?(\d+)/);
      if (!rows) continue;
      var args = DAYS.map(function (d) { var col = INVOICE.dayCol[d]; return col + rows[1] + ':' + col + rows[2]; }).join(',');
      sheet.getRange(r + 1, c + 1).setFormula(f.replace(call[0], 'CountColumnsWithNumericalValues(' + args + ')'));
      feeFixed = true;
    }
  }
  report.push(feeFixed ? 'Processing fee formula now counts all six days.'
                       : 'WARNING: could not find the processing fee formula. Check by hand that it counts columns C to H.');

  // Proof on a throwaway copy: one of the first item on each of the six days.
  SpreadsheetApp.flush();
  var probe = sheet.copyTo(ss).setName('TEMPLATE CHECK ' + new Date().getTime());
  try {
    var itemRow = firstRow + 1;
    probe.getRange(itemRow, 3, 1, DAYS.length).setValues([DAYS.map(function () { return 1; })]);
    SpreadsheetApp.flush();
    waitForFormulas_(probe);
    var num = function (v) { return Number(String(v).replace(/[$,]/g, '')); };
    var qty = num(probe.getRange(INVOICE.quantityCol + itemRow).getDisplayValue());
    report.push(qty === DAYS.length ? 'Check passed: Quantity adds up all six days.'
      : 'WARNING: Quantity shows "' + probe.getRange(INVOICE.quantityCol + itemRow).getDisplayValue() + '" where 6 was expected. ' +
        'Change the Quantity formulas in column ' + INVOICE.quantityCol + ' to sum columns C to H.');
    var grid = probe.getDataRange().getDisplayValues(), fee = null;
    grid.forEach(function (row) {
      row.forEach(function (cell, i) {
        if (/^Processing Fee \(/.test(String(cell).trim())) {
          for (var k = i + 1; k < row.length; k++) if (String(row[k]).trim() !== '') { fee = num(row[k]); break; }
        }
      });
    });
    report.push(fee === 200 * DAYS.length ? 'Check passed: processing fee is $1,200 for six days.'
      : 'WARNING: processing fee shows ' + fee + ' for six days of orders where 1200 was expected.');
  } finally {
    ss.deleteSheet(probe);
  }
  return report;
}

/**
 * Puts each delivery and clear time under its day heading, inside the section it belongs to:
 * "Monday 3/15/27" becomes "Monday 3/15/27 / 8:30 AM – 11:30 AM" on two lines in the same cell.
 * No rows are added, so the invoice stays one page. The section name gets a small "Delivery – clear" key.
 * The old Delivery Time / Clear Time columns are left empty and hidden on this guest's copy.
 * The Invoice Template itself is not changed.
 */
function addInvoiceTimes_(sheet, lines) {
  var plan = invoiceHeaderTimes(lines);
  Object.keys(INVOICE.timeRow).forEach(function (svc) {
    var row = INVOICE.timeRow[svc], ordered = plan.services[svc] || {};
    var dark = isDark_(sheet.getRange(row, 2).getBackground());
    var plain = SpreadsheetApp.newTextStyle().setBold(true).setItalic(false).setFontSize(15).setForegroundColor(dark ? '#FFFFFF' : LOOK.black).build();
    var soft = SpreadsheetApp.newTextStyle().setBold(false).setItalic(false).setFontSize(15).setForegroundColor(dark ? LOOK.goldLight : LOOK.goldDark).build();
    var warn = SpreadsheetApp.newTextStyle().setBold(true).setFontSize(15).setForegroundColor(dark ? '#F7C1C1' : LOOK.red).build();
    var anyOrdered = Object.keys(ordered).length > 0;
    if (anyOrdered) {
      // the labels on the left line up with the two time lines under each day
      var label = sheet.getRange(row, 2);
      var name = String(label.getDisplayValue()).split('\n')[0];
      if (svc === 'Lunch' && plan.lunchStyle) name += '  (' + plan.lunchStyle + ')';
      setLines_(label, [name, 'Delivery', 'Clear'], [null, soft, soft]);
      sheet.setRowHeight(row, 80);
    }
    DAYS.forEach(function (day) {
      var col = INVOICE.dayCol[day];
      if (!col) return;
      var cell = sheet.getRange(col + row), t = ordered[day];
      var heading = shortDay(day, CONFIG.dayDates);
      if (!t) { cell.setValue(asText(heading)); return; }
      var d = t.deliver == null ? 'Time needed' : shortTime(t.deliver);
      var c = t.clear == null ? '—' : shortTime(t.clear);
      setLines_(cell, [heading, d, c], [null, t.deliver == null ? warn : plain, soft]);
    });
  });
  var dc = colNumber_(INVOICE.deliverCol), cc = colNumber_(INVOICE.clearCol);
  sheet.hideColumns(Math.min(dc, cc), Math.abs(cc - dc) + 1);
  return plan;
}
/** Several lines in one cell; styles[i] (or null to keep the cell's own style) applies to line i. */
function setLines_(range, lines, styles) {
  var text = lines.join('\n'), b = SpreadsheetApp.newRichTextValue().setText(text), pos = 0;
  lines.forEach(function (ln, i) {
    if (styles[i] && ln.length) b.setTextStyle(pos, pos + ln.length, styles[i]);
    pos += ln.length + 1;
  });
  range.setRichTextValue(b.build()).setWrap(true).setVerticalAlignment('middle');
}
/**
 * Bigger type on the guest's copy. A one-page PDF of this sheet prints at about 42% of its on-screen
 * size, so the sheet itself needs large type for the paper to read well. Rows stay where they are.
 */
function enlargeInvoice_(sheet) {
  var plan = invoiceStylePlan(sheet.getDataRange().getDisplayValues());
  var lastCol = plan.lastCol, sections = {}, totalsTop = null, lastRow = sheet.getLastRow();
  plan.rules.forEach(function (r) {
    if (r.style === 'section') sections[r.row] = true;
    if (r.style === 'totals') totalsTop = r.row;
  });
  var rows = Object.keys(sections).map(Number);
  if (!rows.length) return;
  var firstSection = Math.min.apply(null, rows);
  // header block: hotel, bill to, invoice details. The top of the page has room, so this is large.
  sheet.getRange(1, 1, firstSection - 1, lastCol).setFontSize(20);
  sheet.getRange(2, 2, Math.max(1, firstSection - 3), 1).setFontSize(16);          // hotel address and phone
  plan.rules.forEach(function (r) {
    var g = sheet.getRange(r.row, r.col, r.rows, r.cols);
    if (r.style === 'hotel') g.setFontSize(32);
    if (r.style === 'label') g.setFontSize(16);
    if (r.style === 'title') { g.setFontSize(26); sheet.setRowHeight(r.row, 50); }
  });
  for (var hr = 2; hr < firstSection; hr++) if (sheet.getRowHeight(hr) < 48) sheet.setRowHeight(hr, 48);
  // let long values such as email addresses run across the empty cells beside them instead of wrapping
  sheet.getRange(1, 3, firstSection - 1, lastCol - 2).setWrapStrategy(SpreadsheetApp.WrapStrategy.OVERFLOW);
  // item rows and section rows
  for (var r = firstSection; r < (totalsTop || lastRow + 1); r++) {
    if (sections[r]) { sheet.getRange(r, 2, 1, lastCol - 1).setFontSize(15); sheet.setRowHeight(r, 80); }
    else sheet.getRange(r, 2, 1, lastCol - 1).setFontSize(20);
  }
  // totals and fine print
  if (totalsTop) {
    sheet.getRange(totalsTop, 1, lastRow - totalsTop + 1, lastCol).setFontSize(19);
    plan.rules.forEach(function (x) {
      if (x.style === 'fine') sheet.getRange(x.row, x.col, x.rows, x.cols).setFontSize(16);
      if (x.style === 'grandtotal') { sheet.getRange(x.row, x.col, x.rows, x.cols).setFontSize(26); sheet.setRowHeight(x.row, 52); }
    });
    // wider label and amount columns so "Processing Fee Tax (8.875%)" and the total stay on one line
    var labelCol = null, amountCol = colNumber_(INVOICE.quantityCol) + 1;      // the Total column (J)
    plan.rules.forEach(function (x) { if (x.style === 'grandtotal') labelCol = x.col; });
    if (labelCol && sheet.getColumnWidth(labelCol) < 210) sheet.setColumnWidth(labelCol, 210);
    if (sheet.getColumnWidth(amountCol) < 185) sheet.setColumnWidth(amountCol, 185);
  }
  // room for item names at the larger size
  if (sheet.getColumnWidth(2) < 490) sheet.setColumnWidth(2, 490);
  // two rows near the totals are extra tall; tightening them lets the one-page PDF print larger
  for (var t = (totalsTop || lastRow); t <= lastRow + 1; t++) if (sheet.getRowHeight(t) > 60) sheet.setRowHeight(t, t === lastRow + 1 ? 24 : 40);
  // section rows hold the day, the delivery time and the clear time on three lines
  rows.forEach(function (sr) { sheet.setRowHeight(sr, 80); });
}
function setTwoLines_(range, first, second, secondStyle) {
  var text = first + '\n' + second;
  range.setRichTextValue(SpreadsheetApp.newRichTextValue().setText(text)
    .setTextStyle(first.length + 1, text.length, secondStyle).build())
    .setWrap(true).setVerticalAlignment('middle');
}
function isDark_(hex) {
  var m = String(hex || '').match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return false;
  return (0.299 * parseInt(m[1], 16) + 0.587 * parseInt(m[2], 16) + 0.114 * parseInt(m[3], 16)) < 140;
}
function colNumber_(letters) { var n = 0; String(letters).toUpperCase().split('').forEach(function (ch) { n = n * 26 + ch.charCodeAt(0) - 64; }); return n; }

/** The processing fee uses a custom function, which can show "Loading..." for a moment. Wait for it. */
function waitForFormulas_(sheet) {
  for (var i = 0; i < 10; i++) {
    var busy = sheet.getDataRange().getDisplayValues().some(function (row) {
      return row.some(function (c) { return /^Loading/.test(c); });
    });
    if (!busy) return;
    Utilities.sleep(1500);
    SpreadsheetApp.flush();
  }
}

/** The amount next to "TOTAL" on a filled invoice, as shown (for example "$2,418.06"). Blank if not found. */
function invoiceTotal_(sheet) {
  var grid = sheet.getDataRange().getDisplayValues();
  for (var r = grid.length - 1; r >= 0; r--) {
    for (var c = 0; c < grid[r].length; c++) {
      if (String(grid[r][c]).trim().toUpperCase() !== 'TOTAL') continue;
      for (var k = c + 1; k < grid[r].length; k++) if (String(grid[r][k]).trim() !== '') return String(grid[r][k]).trim();
    }
  }
  return '';
}

function sendInvoiceEmail_(guestEmail, pdf, revision, key, headers, values, total) {
  var live = CONFIG.mode === 'LIVE';
  var to = live ? guestEmail : (CONFIG.testEmail || Session.getEffectiveUser().getEmail());
  if (!to) throw new Error('No email address on the order.');
  var lines = buildOrderLines(headers, [values]).lines;
  var noteCol = colIndex_(headers, /please let us know|allerg|dietary/i);
  var email = buildGuestEmail({
    firstName: field_(headers, values, /first name|name\s*>>\s*first/i) || guestName_(headers, values).split(' ')[0],
    business: field_(headers, values, /^business name/i), room: field_(headers, values, /^room\b/i),
    confirmation: field_(headers, values, /^confirmation/i), total: total, revision: revision,
    editUrl: CONFIG.editLinkBase && !/^ROOM /.test(key) ? CONFIG.editLinkBase + key : '',
    cutoffText: CONFIG.cutoffText, replyTo: CONFIG.replyTo, eventName: CONFIG.eventName, eventLongName: CONFIG.eventLongName,
    schedule: guestSchedule(lines, CONFIG.dayDates), allergies: noteCol < 0 ? '' : String(values[noteCol] || '').trim(),
    address: CONFIG.hotelAddress, phone: CONFIG.hotelPhone
  });
  MailApp.sendEmail({
    to: to,
    subject: (live ? '' : '[TEST, would go to ' + guestEmail + '] ') + email.subject,
    body: email.text,
    htmlBody: email.html,
    inlineImages: { banner: brandBlob_('banner'), wordmark: brandBlob_('wordmark'), crown: brandBlob_('crown') },
    name: CONFIG.senderName,
    attachments: [pdf],
    replyTo: CONFIG.replyTo
  });
}

/* ---------- Operations sheets ---------- */

/** Order lines the kitchen should work from: live orders, except held edits use the last approved version. */
function currentLines_(ss, data, log) {
  data = data || readResponses_(ss); log = log || readLog_(ss);
  var rows = data.rows.map(function (r) {
    var e = log.byKey[submissionKey_(data.headers, r.values)];
    if (e && e.status === 'HELD' && e.snapshot) {
      try { var snap = JSON.parse(e.snapshot); if (snap.length === r.values.length) return snap; } catch (err) {}
    }
    return r.values;
  });
  var built = buildOrderLines(data.headers, rows);
  var changed = applyChanges(built.lines, readChanges_(ss));
  var problems = built.problems.concat(changed.problems).concat(duplicateRooms(data.headers, rows));
  log.entries.forEach(function (e) {
    if (e.status === 'HELD') problems.push('Room ' + e.room + ' (' + e.business + '): change on hold since ' + e.updated);
    if (/PDF NOT SAVED/.test(e.message)) problems.push('Room ' + e.room + ' (' + e.business + '): invoice emailed, but ' + e.message.replace(/^.*PDF NOT SAVED TO DRIVE: /, 'the PDF copy was not saved to Drive: '));
    if (e.status === 'FAILED' || e.status === 'ERROR') problems.push('Room ' + e.room + ' (' + e.business + '): invoice ' + e.status.toLowerCase() + '. ' + e.message);
  });
  return { lines: changed.lines, problems: problems };
}

function readChanges_(ss) {
  var sheet = ss.getSheetByName(TABS.changes);
  if (!sheet) {
    sheet = ss.insertSheet(TABS.changes);
    sheet.getRange(1, 1, 1, CHANGE_HEADERS.length).setValues([CHANGE_HEADERS]).setFontWeight('bold');
    sheet.getRange(1, 9).setValue('Change must be one of: Delivery time, Clear time, Quantity, Cancel. ' +
      'Day and Service are optional filters. Example: 2001 | Monday | Beverages | | Delivery time | 10:00 AM');
    sheet.setFrozenRows(1);
    return [];
  }
  var values = sheet.getDataRange().getDisplayValues(), out = [];
  for (var i = 1; i < values.length; i++) {
    var v = values[i];
    out.push({ room: v[0], day: v[1], service: v[2], item: v[3], change: v[4], value: v[5] });
  }
  return out;
}

function rebuildOutputs_(ss, data, log) {
  data = data || readResponses_(ss); log = log || readLog_(ss);
  var cur = currentLines_(ss, data, log), lines = cur.lines;
  var dayIdx = function (d) { return DAYS.indexOf(d); };
  var t = function (m) { return m == null ? '' : formatTime(m); };
  var dayTitle = function (day, n, what) { return prettyDay(day, CONFIG.dayDates, true).toUpperCase() + '   ·   ' + n + ' ' + what + (n === 1 ? '' : 's'); };

  // Order Lines: one row per room, day and item
  var sorted = lines.slice().sort(function (a, b) {
    return (dayIdx(a.day) - dayIdx(b.day)) || ((a.deliver || 0) - (b.deliver || 0)) || (Number(a.room) - Number(b.room));
  });
  var linesSheet = writeTab_(ss, TABS.lines, [['Day', 'Delivery time', 'Clear time', 'Room', 'Business', 'Service', 'Item', 'Qty', 'Price',
    'Line total', 'Lunch style', 'Allergies / dietary', 'Confirmation', 'Guest']].concat(sorted.map(function (l) {
      return [l.day, t(l.deliver), t(l.clear), l.room, l.business, l.service, l.item, l.qty, l.price, l.qty * l.price,
              l.lunchStyle, l.note, l.confirmation, l.guest];
    })));
  styleListTab_(linesSheet, { widths: [90, 90, 90, 60, 190, 90, 150, 50, 70, 90, 110, 240, 110, 150], money: [9, 10], wrap: [12], allergyCol: 12 });

  // Run Sheet and Clear Schedule: one band per day, shading alternates by time slot
  var run = [['Day', 'Delivery time', 'Room', 'Business', 'Items', 'Lunch style', 'Allergies / dietary']], runKinds = ['header'];
  var clears = [['Day', 'Clear time', 'Room', 'Business', 'What to clear']], clearKinds = ['header'];
  var kitchen = [], kitchenKinds = [];
  var firstHour = 6, lastHour = 17;
  lines.forEach(function (l) { if (l.deliver != null) { var h = Math.floor(l.deliver / 60); if (h < firstHour) firstHour = h; if (h > lastHour) lastHour = h; } });
  DAYS.forEach(function (day) {
    var drops = buildDrops(lines, day), slot = -1, last = null;
    if (drops.length) { run.push([dayTitle(day, drops.length, 'delivery').replace('deliverys', 'deliveries')]); runKinds.push('day'); }
    drops.forEach(function (dr) {
      if (dr.deliver !== last) { slot++; last = dr.deliver; }
      run.push([day, dr.timeLabel, dr.room, dr.business,
        dr.items.map(function (it) { return it.item + (it.refresh && !dr.refreshOnly ? ' (refresh)' : '') + ' ' + qtyText_(it.qty); }).join(', ') +
        (dr.refreshOnly ? '  [refresh]' : ''), dr.lunchStyle, dr.note]);
      runKinds.push((slot % 2 ? 'odd' : 'even') + (dr.refreshOnly ? ' refresh' : ''));
    });
    var cl = buildClears(lines, day); slot = -1; last = null;
    if (cl.length) { clears.push([dayTitle(day, cl.length, 'clear')]); clearKinds.push('day'); }
    cl.forEach(function (c) {
      if (c.clear !== last) { slot++; last = c.clear; }
      clears.push([day, c.timeLabel, c.room, c.business, c.services.join(', ')]);
      clearKinds.push((slot % 2 ? 'odd' : 'even') + (c.clear == null ? ' missing' : ''));
    });
    var k = kitchenCounts(lines, day, firstHour, lastHour, CONFIG.waveTwoStartsAtHour);
    if (kitchen.length) { kitchen.push(['']); kitchenKinds.push('gap'); }
    kitchen.push([asText(prettyDay(day, CONFIG.dayDates, true).toUpperCase() + '   \u00b7   ' + lines.filter(function (l) { return l.day === day; }).length + ' order lines')]); kitchenKinds.push('day');
    kitchen.push(['Section', 'Item'].concat(k.hours.map(hourLabel)).concat(['Wave 1', 'Wave 2', 'Day total'])); kitchenKinds.push('sub');
    var prevSection = null;
    k.rows.forEach(function (r) {
      kitchen.push([r.section === prevSection ? '' : r.section, r.item].concat(k.hours.map(function (h) { return r.byHour[h] || ''; })).concat([r.wave1, r.wave2, r.total]));
      kitchenKinds.push(r.section === prevSection ? 'item' : 'item first');
      prevSection = r.section;
    });
  });
  styleBandTab_(writeTab_(ss, TABS.run, run), runKinds, { widths: [90, 95, 60, 190, 380, 110, 240], allergyCol: 7, wrap: [5, 7] });
  styleBandTab_(writeTab_(ss, TABS.clears, clears), clearKinds, { widths: [90, 95, 60, 220, 300] });
  styleKitchen_(writeTab_(ss, TABS.kitchen, kitchen, { noHeader: true }), kitchenKinds, lastHour - firstHour + 1);

  // Weekly Counts
  var wk = weeklyCounts(lines), lastYear = readLastYear_(ss);
  var weekly = [['Service', 'Item'].concat(DAYS).concat(['Week total', 'Price', 'Sales', 'Last year qty', 'Last year sales', 'Qty change', 'Sales change'])];
  var weeklyKinds = ['header'], prevService = null;
  wk.rows.forEach(function (r) {
    var ly = lastYear[(r.service + '|' + r.item).toLowerCase()];
    weekly.push([r.service, r.item].concat(DAYS.map(function (d) { return r.byDay[d] || 0; }))
      .concat([r.total, r.price, r.sales, ly ? ly.qty : '', ly ? ly.sales : '', ly ? r.total - ly.qty : '', ly ? r.sales - ly.sales : '']));
    weeklyKinds.push(r.service === prevService ? 'item' : 'item first'); prevService = r.service;
  });
  weekly.push(['']); weeklyKinds.push('gap');
  var subtotalRow = ['Food and beverage subtotal (All beverages rows not double counted)'];
  while (subtotalRow.length < DAYS.length + 4) subtotalRow.push('');
  subtotalRow.push(wk.subtotal);                       // lands under the Sales column
  weekly.push(subtotalRow); weeklyKinds.push('total');
  styleWeekly_(writeTab_(ss, TABS.weekly, weekly), weeklyKinds);

  // Check These
  var check = [['Needs your attention', 'Updated ' + now_()]].concat(cur.problems.length ? cur.problems.map(function (p) { return [p]; }) : [['Nothing to check.']]);
  styleListTab_(writeTab_(ss, TABS.check, check), { widths: [760, 200], wrap: [1], flagCol: cur.problems.length ? 1 : 0 });

  // How the script reads each response column. "IGNORED" is fine for name, email and similar columns.
  var meta = classifyHeaders(data.headers);
  var colRows = [['Column', 'Header', 'Read as', 'Service', 'Day', 'Item']].concat(data.headers.map(function (h, i) {
    var m = meta[i];
    return [colLetter(i + 1), h, !m ? 'IGNORED' : m.kind === 'qty' ? 'quantity' : m.kind === 'deliver' ? 'delivery time' :
            m.kind === 'clear' ? 'clear time' : m.kind === 'lunchStyle' ? 'lunch style' : 'UNRECOGNISED',
            m && m.service || '', m && m.day || '', m && m.label || ''];
  }));
  styleListTab_(writeTab_(ss, TABS.columns, colRows), { widths: [60, 420, 110, 90, 90, 140], wrap: [2], flagWord: { col: 3, word: 'UNRECOGNISED' } });

  buildDashboard_(ss, data, log, cur, wk, lastYear, firstHour, lastHour);
  return { lines: lines.length, problems: cur.problems.length };
}

/** Optional "Last Year" tab with columns: Service, Item, Quantity, Sales. */
function readLastYear_(ss) {
  var sheet = ss.getSheetByName(TABS.lastYear), out = {};
  if (!sheet) return out;
  var values = sheet.getDataRange().getDisplayValues();
  for (var i = 1; i < values.length; i++) {
    var num = function (s) { return Number(String(s).replace(/[$,]/g, '')) || 0; };
    out[(String(values[i][0]).trim() + '|' + String(values[i][1]).trim()).toLowerCase()] = { qty: num(values[i][2]), sales: num(values[i][3]) };
  }
  return out;
}

function writeTab_(ss, name, rows, opts) {
  var sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  var width = 1;
  rows.forEach(function (r) { if (r.length > width) width = r.length; });
  var padded = rows.map(function (r) { var x = r.slice(); while (x.length < width) x.push(''); return x; });
  resetSheet_(sheet);
  sheet.getRange(1, 1, padded.length, width).setValues(padded);
  if (!(opts && opts.noHeader)) sheet.setFrozenRows(1);
  sheet.tabRows = padded.length; sheet.tabCols = width;     // remembered for the styling step
  return sheet;
}

/* ---------- Styling for the working tabs ---------- */

/** Clears values, formats, merges, banding, conditional formats, images and charts left by the last rebuild. */
function resetSheet_(sheet) {
  sheet.setFrozenRows(0);
  sheet.setFrozenColumns(0);                         // unfreeze first, or breaking apart and merging can fail
  var max = sheet.getMaxRows(), cols = sheet.getMaxColumns();
  sheet.getRange(1, 1, max, cols).breakApart();
  sheet.getBandings().forEach(function (b) { b.remove(); });
  sheet.clearConditionalFormatRules();
  sheet.getImages().forEach(function (im) { im.remove(); });
  sheet.getCharts().forEach(function (c) { sheet.removeChart(c); });
  sheet.clear();
  sheet.setFrozenRows(0);
  sheet.setHiddenGridlines(true);
  sheet.setTabColor(LOOK.gold);
}

function grid_(rows, cols, value) {
  var g = []; for (var r = 0; r < rows; r++) { var row = []; for (var c = 0; c < cols; c++) row.push(value); g.push(row); } return g;
}
function headerRow_(sheet, cols, row) {
  sheet.getRange(row || 1, 1, 1, cols).setBackground(LOOK.black).setFontColor('#FFFFFF').setFontWeight('bold')
    .setFontSize(10).setVerticalAlignment('middle');
  sheet.setRowHeight(row || 1, 30);
}
function widths_(sheet, widths) { (widths || []).forEach(function (w, i) { sheet.setColumnWidth(i + 1, w); }); }

/** Plain lists: dark header, light row lines, optional money columns, wrapped text and flags. */
function styleListTab_(sheet, o) {
  var n = sheet.tabRows, cols = sheet.tabCols;
  var all = sheet.getRange(1, 1, n, cols);
  all.setFontFamily('Arial').setFontSize(10).setVerticalAlignment('middle').setFontColor(LOOK.ink);
  headerRow_(sheet, cols);
  widths_(sheet, o.widths);
  if (n > 1) {
    sheet.getRange(2, 1, n - 1, cols).setBorder(null, null, true, null, null, true, LOOK.rule, SpreadsheetApp.BorderStyle.SOLID);
    (o.money || []).forEach(function (c) { sheet.getRange(2, c, n - 1, 1).setNumberFormat('$#,##0.00'); });
    (o.wrap || []).forEach(function (c) { sheet.getRange(2, c, n - 1, 1).setWrap(true); });
    if (o.allergyCol) highlightFilled_(sheet, o.allergyCol, 2, n - 1);
    if (o.flagCol) sheet.getRange(2, o.flagCol, n - 1, 1).setFontColor(LOOK.red);
    if (o.flagWord) {
      sheet.setConditionalFormatRules([SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(o.flagWord.word)
        .setBackground(LOOK.redBg).setFontColor(LOOK.red).setBold(true)
        .setRanges([sheet.getRange(2, o.flagWord.col, n - 1, 1)]).build()]);
    }
  }
}

/** Red cell for anything filled in a column (allergies). */
function highlightFilled_(sheet, col, fromRow, count) {
  var rules = sheet.getConditionalFormatRules();
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenCellNotEmpty()
    .setBackground(LOOK.redBg).setFontColor(LOOK.red).setBold(true)
    .setRanges([sheet.getRange(fromRow, col, count, 1)]).build());
  sheet.setConditionalFormatRules(rules);
}

/** Run Sheet and Clear Schedule: a dark gold band per day, alternating shade per time slot. */
function styleBandTab_(sheet, kinds, o) {
  var n = sheet.tabRows, cols = sheet.tabCols;
  var bg = grid_(n, cols, '#FFFFFF'), fg = grid_(n, cols, LOOK.ink), wt = grid_(n, cols, 'normal'), sz = grid_(n, cols, 10);
  kinds.forEach(function (k, r) {
    if (k === 'header') return;
    if (k === 'day') {
      for (var c = 0; c < cols; c++) { bg[r][c] = LOOK.gold; fg[r][c] = '#FFFFFF'; wt[r][c] = 'bold'; sz[r][c] = 11; }
      return;
    }
    var shade = k.indexOf('odd') === 0 ? LOOK.cream : '#FFFFFF';
    for (var c2 = 0; c2 < cols; c2++) bg[r][c2] = shade;
    wt[r][1] = 'bold'; wt[r][2] = 'bold';
    if (k.indexOf('refresh') > 0) { bg[r][4] = LOOK.blueBg; fg[r][4] = LOOK.blue; }
    if (k.indexOf('missing') > 0) { fg[r][1] = LOOK.red; }
  });
  var all = sheet.getRange(1, 1, n, cols);
  all.setFontFamily('Arial').setVerticalAlignment('middle').setBackgrounds(bg).setFontColors(fg).setFontWeights(wt).setFontSizes(sz);
  headerRow_(sheet, cols);
  widths_(sheet, o.widths);
  if (n > 1) sheet.getRange(2, 1, n - 1, cols).setBorder(null, null, true, null, null, true, LOOK.rule, SpreadsheetApp.BorderStyle.SOLID);
  (o.wrap || []).forEach(function (c) { if (n > 1) sheet.getRange(2, c, n - 1, 1).setWrap(true); });
  kinds.forEach(function (k, r) {
    if (k !== 'day') return;
    sheet.getRange(r + 1, 1, 1, cols).merge();
    sheet.setRowHeight(r + 1, 28);
  });
  if (o.allergyCol && n > 1) highlightFilled_(sheet, o.allergyCol, 2, n - 1);
}

/** Kitchen Counts: a black title per day, gold sub-header, and heat shading so the busiest hours stand out. */
function styleKitchen_(sheet, kinds, hourCount) {
  var n = sheet.tabRows, cols = sheet.tabCols;
  if (!n) return;
  var bg = grid_(n, cols, '#FFFFFF'), fg = grid_(n, cols, LOOK.ink), wt = grid_(n, cols, 'normal');
  var heat = [];
  kinds.forEach(function (k, r) {
    if (k === 'day') { for (var c = 0; c < cols; c++) { bg[r][c] = LOOK.black; fg[r][c] = '#FFFFFF'; wt[r][c] = 'bold'; } }
    else if (k === 'sub') { for (var c2 = 0; c2 < cols; c2++) { bg[r][c2] = LOOK.goldLight; fg[r][c2] = LOOK.goldDark; wt[r][c2] = 'bold'; } }
    else if (k.indexOf('item') === 0) {
      wt[r][0] = 'bold'; fg[r][0] = LOOK.goldDark;
      for (var c3 = 2 + hourCount; c3 < cols; c3++) { bg[r][c3] = LOOK.cream; wt[r][c3] = 'bold'; }
      if (kinds[r - 1] === 'sub') heat.push({ start: r + 1, count: 0 });
      heat[heat.length - 1].count++;
    }
  });
  sheet.getRange(1, 1, n, cols).setFontFamily('Arial').setFontSize(10).setVerticalAlignment('middle')
    .setBackgrounds(bg).setFontColors(fg).setFontWeights(wt);
  sheet.getRange(1, 3, n, cols - 2).setHorizontalAlignment('center');
  sheet.setColumnWidth(1, 90); sheet.setColumnWidth(2, 170);
  for (var c4 = 3; c4 <= cols; c4++) sheet.setColumnWidth(c4, c4 > 2 + hourCount ? 78 : 70);
  kinds.forEach(function (k, r) {
    if (k === 'day') { sheet.getRange(r + 1, 1, 1, cols).merge(); sheet.setRowHeight(r + 1, 30); }
    if (k.indexOf('item first') === 0 && r > 0 && kinds[r - 1] !== 'sub') {
      sheet.getRange(r + 1, 1, 1, cols).setBorder(true, null, null, null, null, null, LOOK.rule, SpreadsheetApp.BorderStyle.SOLID);
    }
  });
  // no frozen columns here: the day titles are merged across the full width
  sheet.setConditionalFormatRules(heat.map(function (h) {
    return SpreadsheetApp.newConditionalFormatRule()
      .setGradientMinpointWithValue('#FFFFFF', SpreadsheetApp.InterpolationType.NUMBER, '0')
      .setGradientMaxpoint(LOOK.gold)
      .setRanges([sheet.getRange(h.start, 3, h.count, hourCount)]).build();
  }));
}

/** Weekly Counts: grouped by service, money formats, last-year changes in green or red. */
function styleWeekly_(sheet, kinds) {
  var n = sheet.tabRows, cols = sheet.tabCols, days = DAYS.length;
  var bg = grid_(n, cols, '#FFFFFF'), wt = grid_(n, cols, 'normal'), fg = grid_(n, cols, LOOK.ink);
  kinds.forEach(function (k, r) {
    if (k.indexOf('item') === 0) { wt[r][0] = 'bold'; fg[r][0] = LOOK.goldDark; bg[r][2 + days] = LOOK.cream; wt[r][2 + days] = 'bold'; }
    if (k === 'total') for (var c = 0; c < cols; c++) { bg[r][c] = LOOK.black; fg[r][c] = '#FFFFFF'; wt[r][c] = 'bold'; }
  });
  sheet.getRange(1, 1, n, cols).setFontFamily('Arial').setFontSize(10).setVerticalAlignment('middle')
    .setBackgrounds(bg).setFontWeights(wt).setFontColors(fg);
  headerRow_(sheet, cols);
  sheet.setColumnWidth(1, 120); sheet.setColumnWidth(2, 160);
  for (var c2 = 3; c2 <= cols; c2++) sheet.setColumnWidth(c2, 86);
  if (n > 1) {
    sheet.getRange(2, 3, n - 1, cols - 2).setHorizontalAlignment('right');
    sheet.getRange(2, 4 + days, n - 1, 2).setNumberFormat('$#,##0');          // Price, Sales
    sheet.getRange(2, 7 + days, n - 1, 1).setNumberFormat('$#,##0');          // Last year sales
    sheet.getRange(2, 8 + days, n - 1, 1).setNumberFormat('[Color10]+#,##0;[Red]-#,##0;0');
    sheet.getRange(2, 9 + days, n - 1, 1).setNumberFormat('[Color10]+$#,##0;[Red]-$#,##0;$0');
    kinds.forEach(function (k, r) {
      if (k === 'item first' && r > 1) sheet.getRange(r + 1, 1, 1, cols).setBorder(true, null, null, null, null, null, LOOK.rule, SpreadsheetApp.BorderStyle.SOLID);
    });
  }
  sheet.setFrozenColumns(2);
}

/* ---------- Dashboard ---------- */

/** One screen with the numbers that matter. Rebuilt with every other tab. */
function buildDashboard_(ss, data, log, cur, wk, lastYear, firstHour, lastHour) {
  var created = !ss.getSheetByName(TABS.dashboard);
  var sheet = ss.getSheetByName(TABS.dashboard) || ss.insertSheet(TABS.dashboard);
  resetSheet_(sheet);
  var lines = cur.lines;
  var rooms = {}, drops = 0, perDay = {}, salesDay = {};
  lines.forEach(function (l) { rooms[l.room] = true; salesDay[l.day] = (salesDay[l.day] || 0) + l.qty * l.price; });
  DAYS.forEach(function (d) { perDay[d] = buildDrops(lines, d); drops += perDay[d].length; });
  var lySubtotal = 0, hasLy = false;
  Object.keys(lastYear).forEach(function (k) { if (!/^all beverages\|/.test(k)) { lySubtotal += lastYear[k].sales; hasLy = true; } });
  var revised = log.entries.filter(function (e) { return e.revision > 1; }).length;
  var W = 2 + 14;                                          // label column + up to 14 hour columns
  var hours = []; for (var h = firstHour; h <= lastHour && hours.length < 14; h++) hours.push(h);

  var rows = [], put = function (r, c, v) { while (rows.length <= r) rows.push(grid_(1, W, '')[0]); rows[r][c] = v; };
  put(0, 1, CONFIG.eventName.toUpperCase() + '  DASHBOARD');
  put(1, 1, 'Example Hotel   ·   Updated ' + now_());
  var kpis = [['Orders', data.rows.length], ['Rooms', Object.keys(rooms).length], ['Deliveries', drops],
              ['Food and beverage', wk.subtotal], [hasLy ? 'Against last year' : 'Revised invoices', hasLy ? wk.subtotal - lySubtotal : revised],
              ['Needs attention', cur.problems.length]];
  kpis.forEach(function (k, i) { put(3, 1 + i * 2, k[0].toUpperCase()); put(4, 1 + i * 2, k[1]); });
  put(6, 0, 'DELIVERIES BY DAY AND HOUR');
  put(7, 0, 'Day'); hours.forEach(function (h, i) { put(7, 1 + i, hourLabel(h).replace(/-.*/, '')); }); put(7, 1 + hours.length, 'Total');
  DAYS.forEach(function (d, i) {
    put(8 + i, 0, asText(shortDay(d, CONFIG.dayDates)));
    hours.forEach(function (h, j) { put(8 + i, 1 + j, perDay[d].filter(function (x) { return Math.floor(x.deliver / 60) === h; }).length || ''); });
    put(8 + i, 1 + hours.length, perDay[d].length);
  });
  var salesTop = 9 + DAYS.length;
  put(salesTop, 0, 'SALES BY DAY (BEFORE SERVICE CHARGE AND TAX)');
  put(salesTop + 1, 0, 'Day'); put(salesTop + 1, 1, 'Sales');
  DAYS.forEach(function (d, i) { put(salesTop + 2 + i, 0, asText(shortDay(d, CONFIG.dayDates))); put(salesTop + 2 + i, 1, salesDay[d] || 0); });
  var attTop = salesTop + 3 + DAYS.length;
  put(attTop, 0, 'NEEDS YOUR ATTENTION');
  var att = cur.problems.length ? cur.problems.slice(0, 12) : ['Nothing to check.'];
  att.forEach(function (p, i) { put(attTop + 1 + i, 0, p); });
  if (cur.problems.length > 12) put(attTop + 13, 0, (cur.problems.length - 12) + ' more on the ' + TABS.check + ' tab');

  var n = rows.length;
  sheet.getRange(1, 1, n, W).setValues(rows);
  var all = sheet.getRange(1, 1, n, W);
  all.setFontFamily('Arial').setFontSize(10).setFontColor(LOOK.ink).setVerticalAlignment('middle');
  sheet.setColumnWidth(1, 120);
  for (var c = 2; c <= W; c++) sheet.setColumnWidth(c, 66);

  // title band with the crown
  sheet.getRange(1, 1, 3, W).setBackground(LOOK.black);
  sheet.getRange(1, 2, 1, 12).merge().setFontFamily('Georgia').setFontSize(20).setFontColor('#FFFFFF');
  sheet.getRange(2, 2, 1, 12).merge().setFontSize(10).setFontColor('#B9B1A4');
  sheet.setRowHeight(1, 44); sheet.setRowHeight(2, 22); sheet.setRowHeight(3, 10);
  sheet.insertImage(brandBlob_('crown'), 1, 1, 30, 8).setWidth(54).setHeight(45);

  // KPI cards
  kpis.forEach(function (k, i) {
    var col = 2 + i * 2;
    sheet.getRange(4, col, 1, 2).merge().setFontSize(9).setFontColor(LOOK.gold).setFontWeight('bold');
    var v = sheet.getRange(5, col, 1, 2).merge().setFontFamily('Georgia').setFontSize(22).setFontColor(LOOK.black);
    if (i === 3) v.setNumberFormat('$#,##0');
    if (i === 4 && hasLy) v.setNumberFormat('[Color10]+$#,##0;[Red]-$#,##0;$0');
    if (i === 5 && cur.problems.length) v.setFontColor(LOOK.red);
    sheet.getRange(4, col, 2, 2).setBackground(LOOK.cream).setBorder(true, true, true, true, null, null, LOOK.rule, SpreadsheetApp.BorderStyle.SOLID);
  });
  sheet.setRowHeight(4, 24); sheet.setRowHeight(5, 44);

  // section titles
  [7, salesTop + 1, attTop + 1].forEach(function (r) {
    sheet.getRange(r, 1, 1, W).setFontColor(LOOK.gold).setFontWeight('bold').setFontSize(9)
      .setBorder(null, null, true, null, null, null, LOOK.gold, SpreadsheetApp.BorderStyle.SOLID);
    sheet.setRowHeight(r, 30);
  });
  // deliveries grid
  headerRow_(sheet, hours.length + 2, 8);
  sheet.getRange(8, 2, DAYS.length + 1, hours.length + 1).setHorizontalAlignment('center');
  sheet.getRange(9, 1, DAYS.length, 1).setFontWeight('bold');
  sheet.getRange(9, hours.length + 2, DAYS.length, 1).setFontWeight('bold').setBackground(LOOK.cream);
  // sales table and chart
  headerRow_(sheet, 2, salesTop + 2);
  sheet.getRange(salesTop + 3, 2, DAYS.length, 1).setNumberFormat('$#,##0');
  sheet.getRange(salesTop + 3, 1, DAYS.length, 1).setFontWeight('bold');
  // needs attention
  sheet.getRange(attTop + 2, 1, Math.min(att.length + 1, 13), W).setFontColor(cur.problems.length ? LOOK.red : LOOK.muted);

  sheet.setConditionalFormatRules([SpreadsheetApp.newConditionalFormatRule()
    .setGradientMinpointWithValue('#FFFFFF', SpreadsheetApp.InterpolationType.NUMBER, '0').setGradientMaxpoint(LOOK.gold)
    .setRanges([sheet.getRange(9, 2, DAYS.length, hours.length)]).build()]);

  sheet.insertChart(sheet.newChart().setChartType(Charts.ChartType.COLUMN)
    .addRange(sheet.getRange(salesTop + 2, 1, DAYS.length + 1, 2))
    .setPosition(salesTop + 2, 4, 0, 0)
    .setOption('title', 'Sales by day').setOption('legend', { position: 'none' })
    .setOption('colors', [LOOK.gold]).setOption('width', 620).setOption('height', 230)
    .setOption('vAxis', { format: '$#,##0', gridlines: { color: '#EEEEEE' } })
    .build());

  if (created) { ss.setActiveSheet(sheet); ss.moveActiveSheet(1); }
}


/* ---------- Tickets ---------- */

/** One Google Doc and one PDF per day: one delivery per page, large type, sorted by time then room. */
function createTickets_(day) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var drops = buildDrops(currentLines_(ss).lines, day);
  if (!drops.length) { toast_('No deliveries on ' + day + '.'); return null; }
  var name = CONFIG.eventName + ' Tickets - ' + day;
  var folder = DriveApp.getFolderById(CONFIG.driveFolderId);
  [name, name + '.pdf'].forEach(function (n) {
    var it = folder.getFilesByName(n);
    while (it.hasNext()) it.next().setTrashed(true);
  });

  var doc = DocumentApp.create(name), body = doc.getBody();
  body.setMarginTop(54).setMarginBottom(40).setMarginLeft(64).setMarginRight(64);
  var crown = brandBlob_('crownGold');
  var fmt = function (p, o) {
    p.setSpacingBefore(o.before || 0).setSpacingAfter(o.after == null ? 6 : o.after).setLineSpacing(1);
    if (o.align) p.setAlignment(o.align);
    var t = p.editAsText();
    t.setFontFamily(o.font || 'Arial').setFontSize(o.size).setBold(!!o.bold).setForegroundColor(o.color || LOOK.ink);
    return p;
  };
  drops.forEach(function (d, i) {
    var blocks = ticketBlocks(d, i, drops.length, CONFIG.dayDates, CONFIG.eventName);
    var items = blocks.filter(function (x) { return x.kind === 'item'; }).length;
    var itemSize = items <= 8 ? 28 : (items <= 12 ? 22 : 17);      // long orders shrink to stay on one page
    blocks.forEach(function (blk, j) {
      var p;
      if (blk.kind === 'header') {
        p = i === 0 ? body.getChild(0).asParagraph() : body.appendPageBreak().getParent().asParagraph();
        p.appendInlineImage(crown.copyBlob()).setWidth(30).setHeight(25);
        p.appendText('   ' + blk.text.toUpperCase());
        fmt(p, { size: 11, color: LOOK.gold, after: 18 });
      } else if (blk.kind === 'time') {
        fmt(body.appendParagraph(blk.text), { font: 'Georgia', size: 60, bold: true, color: LOOK.black, after: 0 });
      } else if (blk.kind === 'room') {
        fmt(body.appendParagraph(blk.text), { font: 'Georgia', size: 40, bold: true, color: LOOK.black, after: 2 });
      } else if (blk.kind === 'business') {
        fmt(body.appendParagraph(blk.text), { size: 18, color: LOOK.muted, after: 10 });
      } else if (blk.kind === 'rule') {
        body.appendHorizontalRule();
      } else if (blk.kind === 'item') {
        p = body.appendParagraph(blk.qty + '\t' + blk.text);
        fmt(p, { size: itemSize, color: LOOK.ink, after: 4, before: 0 });
        p.editAsText().setBold(0, blk.qty.length - 1, true).setForegroundColor(0, blk.qty.length - 1, LOOK.goldDark);
      } else if (blk.kind === 'style') {
        fmt(body.appendParagraph(blk.text), { size: 18, bold: true, color: LOOK.black, before: 10 });
      } else if (blk.kind === 'allergy') {
        var table = body.appendTable([['ALLERGIES / DIETARY\n' + blk.text]]);
        table.setBorderColor(LOOK.red).setBorderWidth(2);
        var cell = table.getCell(0, 0);
        cell.setBackgroundColor(LOOK.redBg).setPaddingTop(8).setPaddingBottom(8).setPaddingLeft(12).setPaddingRight(12);
        var t = cell.editAsText();
        t.setFontFamily('Arial').setFontSize(16).setBold(false).setForegroundColor(LOOK.red);
        t.setBold(0, 'ALLERGIES / DIETARY'.length - 1, true).setFontSize(0, 'ALLERGIES / DIETARY'.length - 1, 11);
      } else if (blk.kind === 'footer') {
        fmt(body.appendParagraph(blk.text + '   ·   Room ' + d.room), { size: 9, color: LOOK.muted, before: 16 });
      }
    });
  });
  doc.saveAndClose();

  var file = DriveApp.getFileById(doc.getId());
  file.moveTo(folder);
  var pdf = folder.createFile(file.getAs('application/pdf')).setName(name + '.pdf');
  var html = '<p style="font-family:Arial">' + drops.length + ' tickets for ' + day + '.</p>' +
    '<p style="font-family:Arial"><a target="_blank" href="' + pdf.getUrl() + '">Open the PDF to print</a><br>' +
    '<a target="_blank" href="' + file.getUrl() + '">Open the editable Google Doc</a></p>';
  SpreadsheetApp.getUi().showModalDialog(HtmlService.createHtmlOutput(html).setWidth(360).setHeight(140), 'Tickets ready');
  return { doc: file.getUrl(), pdf: pdf.getUrl(), count: drops.length };
}

/* ============================================================================
 * PART 3 OF 3: PROCESSING FEE FUNCTION USED BY THE INVOICE TEMPLATE
 * Unchanged from the original. The Invoice Template calls it, so it must stay.
 * ========================================================================== */

/**
 * Custom function to count unique columns with numerical values in specified ranges, skipping specific rows.
 * @param {...range} ranges - Ranges to check, e.g., C10:C51, D10:D51, etc.
 * @return {number} The calculated result to display in the cell.
 * @customfunction
 */
function CountColumnsWithNumericalValues(...ranges) {
  const columnsWithValues = new Set();
  const excludedRows = new Set([16, 24, 29, 32, 36, 44]); // Rows to skip

  ranges.forEach((range, rangeIndex) => {
    if (Array.isArray(range) && range.length > 0) {
      let columnHasValue = false;
      for (let row = 0; row < range.length; row++) {
        const sheetRow = row + 10; // Adjust to match the sheet's row numbers (assuming ranges start at row 10)
        
        if (!excludedRows.has(sheetRow)) { // Skip excluded rows
          const cellValue = range[row][0]; // Since each range is a single column, use index 0
          
          // Check if the cell has a numerical value greater than zero
          if (!isNaN(cellValue) && cellValue > 0) {
            columnHasValue = true;
            break; // No need to check further in this range
          }
        }
      }
      if (columnHasValue) {
        columnsWithValues.add(rangeIndex); // Use rangeIndex as unique identifier for each column
      }
    } else {
      Logger.log("Invalid range provided.");
    }
  });

  // Calculate the final result by counting unique columns and multiplying by 200
  return columnsWithValues.size * 200;
}