// Tests for Part 1 of Automation.gs (the order logic). Part 1 makes no Google calls,
// so it runs in plain Node. Run with:  node --test tests/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
const ctx = vm.createContext({});
vm.runInContext(src('Settings.gs') + '\n' + src('Automation.gs'), ctx);

// tiny CSV reader for the sample file (no quoted commas in it)
const csv = fs.readFileSync(path.join(__dirname, '..', 'sample-data', 'sample-responses.csv'), 'utf8')
  .trim().split('\n').map((l) => l.split(','));
const headers = csv[0], rows = csv.slice(1);

test('parseTime reads common time formats', () => {
  assert.strictEqual(ctx.parseTime('7:30 AM'), 450);
  assert.strictEqual(ctx.parseTime('07:30am'), 450);
  assert.strictEqual(ctx.parseTime('12 PM'), 720);
  assert.strictEqual(ctx.parseTime('13:30'), 810);
  assert.strictEqual(ctx.parseTime('not a time'), null);
});

test('classifyHeader maps form columns to menu items', () => {
  const m = ctx.classifyHeader('Continental Breakfast >> Monday');
  assert.strictEqual(m.kind, 'qty');
  assert.strictEqual(m.service, 'Breakfast');
  assert.strictEqual(m.day, 'Monday');
  const bev1 = ctx.classifyHeader('BEV1 - Coffee Service >> Monday');
  assert.strictEqual(bev1.service, 'Refresh 1');
  assert.strictEqual(ctx.classifyHeader('Breakfast Delivery Time').kind, 'deliver');
});

test('buildOrderLines turns wide responses into order lines', () => {
  const { lines, problems } = ctx.buildOrderLines(headers, rows);
  assert.strictEqual(problems.length, 0);
  const room1204 = lines.filter((l) => l.room === '1204');
  assert.strictEqual(room1204.length, 5);
  const breakfast = room1204.find((l) => l.item === 'Continental Breakfast');
  assert.strictEqual(breakfast.qty, 2);
  assert.strictEqual(breakfast.deliver, 450);
});

test('buildDrops stacks tickets by delivery time, then room', () => {
  const { lines } = ctx.buildOrderLines(headers, rows);
  const drops = ctx.buildDrops(lines, 'Monday');
  const order = Array.from(drops).map((d) => d.timeLabel + ' ' + d.room);
  assert.deepStrictEqual([...order], ['7:30 AM 915', '7:30 AM 1204', '8:00 AM 1530', '10:30 AM 1204', '11:30 AM 915', '12:00 PM 1204', '2:00 PM 1530']);
});

test('tickets carry allergy notes, and only when there is one', () => {
  const { lines } = ctx.buildOrderLines(headers, rows);
  const drops = ctx.buildDrops(lines, 'Monday');
  assert.strictEqual(ctx.ticketNote(drops.find((d) => d.room === '1530')), 'ALLERGIES / DIETARY: Nut allergy');
  assert.strictEqual(ctx.ticketNote(drops.find((d) => d.room === '1204')), '');
});

test('kitchenCounts splits sandwiches by serving style and sums beverages', () => {
  const { lines } = ctx.buildOrderLines(headers, rows);
  const k = ctx.kitchenCounts(lines, 'Monday');
  const get = (item) => k.rows.find((r) => r.item === item);
  assert.strictEqual(get('Sandwich (Boxed To-Go)').total, 1);
  assert.strictEqual(get('Sandwich (Platter)').total, 2);
  assert.strictEqual(get('Coffee').total, 3 + 2 + 2 + 4 + 4);
});

test('applyChanges handles staff edits and cancellations', () => {
  const { lines } = ctx.buildOrderLines(headers, rows);
  const r = ctx.applyChanges(lines, [
    { room: '915', day: 'Monday', service: 'Breakfast', item: '', change: 'delivery time', value: '8:15 AM' },
    { room: '1530', day: 'Monday', service: 'Lunch', item: '', change: 'cancel', value: '' }
  ]);
  assert.ok(r.problems.length === 1, 'cancelling a service with no order is reported');
  assert.ok(r.lines.filter((l) => l.room === '915' && l.service === 'Breakfast').every((l) => l.deliver === 495));
});

test('weeklyCounts totals sales', () => {
  const { lines } = ctx.buildOrderLines(headers, rows);
  const w = ctx.weeklyCounts(lines);
  const expected = lines.reduce((s, l) => s + l.qty * l.price, 0);
  assert.strictEqual(w.subtotal, expected);
  assert.ok(w.subtotal > 0);
});
