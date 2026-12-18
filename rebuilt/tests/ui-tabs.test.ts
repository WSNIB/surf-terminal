import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveActiveTab, tabKeyTarget } from '../src/lib/ui/tabs.ts';

test('arrow keys move between tabs and wrap; Home/End jump to the ends', () => {
  assert.equal(tabKeyTarget(0, 'ArrowRight', 2), 1);
  assert.equal(tabKeyTarget(1, 'ArrowRight', 2), 0);
  assert.equal(tabKeyTarget(0, 'ArrowLeft', 3), 2);
  assert.equal(tabKeyTarget(2, 'Home', 3), 0);
  assert.equal(tabKeyTarget(0, 'End', 3), 2);
  assert.equal(tabKeyTarget(0, 'Enter', 3), undefined);
  assert.equal(tabKeyTarget(0, 'ArrowRight', 0), undefined);
});

test('the shown tab is the wanted one when it exists, else the first', () => {
  assert.equal(resolveActiveTab(['trending', 'kols'], 'kols'), 'kols');
  assert.equal(resolveActiveTab(['trending', 'kols'], 'gone'), 'trending');
  assert.equal(resolveActiveTab(['trending', 'kols'], undefined), 'trending');
  assert.equal(resolveActiveTab([], 'kols'), undefined);
});
