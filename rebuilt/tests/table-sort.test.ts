import assert from 'node:assert/strict';
import test from 'node:test';
import { nextSort, sortRows } from '../src/lib/ui/table-sort.ts';

const rows = [
  { name: 'eth', volume: 20 },
  { name: 'BTC', volume: null },
  { name: 'sol', volume: 50 },
  { name: 'Ada', volume: Number.NaN },
  { name: 'doge', volume: 20 },
];

test('rows without a value sort last in both directions', () => {
  const byVolume = (dir: 'asc' | 'desc') => sortRows(rows, (r) => r.volume, dir).map((r) => r.name);
  assert.deepEqual(byVolume('desc'), ['sol', 'eth', 'doge', 'BTC', 'Ada']);
  assert.deepEqual(byVolume('asc'), ['eth', 'doge', 'sol', 'BTC', 'Ada']);
});

test('strings compare case-insensitively and ties keep their order', () => {
  assert.deepEqual(
    sortRows(rows, (r) => r.name, 'asc').map((r) => r.name),
    ['Ada', 'BTC', 'doge', 'eth', 'sol'],
  );
});

test('sorting does not mutate the input', () => {
  const copy = rows.slice();
  sortRows(rows, (r) => r.volume, 'asc');
  assert.deepEqual(rows, copy);
});

test('clicking the sorted column flips it; another column starts at its first direction', () => {
  assert.deepEqual(nextSort(null, 'value'), { key: 'value', direction: 'desc' });
  assert.deepEqual(nextSort({ key: 'value', direction: 'desc' }, 'value'), { key: 'value', direction: 'asc' });
  assert.deepEqual(nextSort({ key: 'value', direction: 'asc' }, 'name', 'asc'), { key: 'name', direction: 'asc' });
});
