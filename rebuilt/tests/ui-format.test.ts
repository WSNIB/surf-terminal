import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatAxisUsd,
  formatCompact,
  formatPrice,
  formatNumber,
  formatSignedNumber,
  formatSignedPercent,
  formatSignedUsd,
  formatUsd,
  formatUtcDateTime,
  toneOf,
} from '../src/lib/ui/format.ts';

test('tiny prices keep four significant digits, with 4+ leading zeros folded into a subscript', () => {
  assert.equal(formatPrice(0.000001547), '$0.0₅1547');
  assert.equal(formatPrice(0.00009637), '$0.0₄9637');
  assert.equal(formatPrice(0.0034731), '$0.003473');
  assert.equal(formatPrice(2.1234), '$2.12');
  assert.equal(formatPrice(0.08271), '$0.0827');
  assert.equal(formatPrice(46829.78), '$46,829.78');
  assert.equal(formatPrice(0), '$0.00');
  assert.equal(formatPrice(-1), '—');
});

test('amounts from one million up are abbreviated with two decimals, moving up a unit at 1000', () => {
  assert.equal(formatCompact(170_050_000), '170.05M');
  assert.equal(formatCompact(30e9), '30.00B');
  assert.equal(formatCompact(1.5e12), '1.50T');
  assert.equal(formatCompact(999_999_999), '1.00B');
  assert.equal(formatCompact(999_999.999), '1.00M');
  assert.equal(formatCompact(-2_500_000), '−2.50M');
});

test('amounts from a thousand trillion are written in scientific notation, never as 2.87e+22T', () => {
  assert.equal(formatCompact(999_999_999_999_999), '1000.00T');
  assert.equal(formatCompact(1e15), '1.00e15');
  assert.equal(formatCompact(28_748_291_755_390_282e18), '2.87e34');
  assert.equal(formatCompact(-4.2e20), '−4.20e20');
});

test('amounts below one million keep the portfolio balance rules: dust is never 0', () => {
  assert.equal(formatCompact(999_999), '999,999');
  assert.equal(formatCompact(700_008.5321), '700,008.53');
  assert.equal(formatCompact(12.345678), '12.3457');
  assert.equal(formatCompact(0.000000012345), '0.00000001235');
  assert.equal(formatCompact(0.001), '0.001');
  assert.equal(formatCompact(-0.0001), '−0.0001');
  assert.equal(formatCompact(0), '0');
});

test('signed values use U+2212 and no sign when the shown value rounds to zero', () => {
  assert.equal(formatSignedPercent(-1.7712), '−1.77%');
  assert.equal(formatSignedPercent(4.2), '+4.20%');
  assert.equal(formatSignedPercent(0), '0.00%');
  assert.equal(formatSignedPercent(0.001), '0.00%');
  assert.equal(formatSignedPercent(-0.001), '0.00%');
  assert.equal(formatSignedUsd(-844.131), '−$844.13');
  assert.equal(formatSignedNumber(-0.004), '0.00');
  assert.equal(formatUsd(-5), '−$5.00');
  assert.equal(formatUsd(-0.001), '$0.00');
  assert.equal(formatNumber(-1234.56), '−1,234.56');
  assert.equal(formatNumber(-0), '0.00');
  assert.equal(toneOf(-0.01), 'down');
  assert.equal(toneOf(0), 'flat');
  assert.equal(toneOf(null), null);
});

test('missing values render as a dash instead of NaN or $0', () => {
  for (const missing of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(formatUsd(missing), '—');
    assert.equal(formatPrice(missing), '—');
    assert.equal(formatSignedPercent(missing), '—');
    assert.equal(formatCompact(missing), '—');
  }
});

test('axis labels: whole dollars from 1,000, compact from 1M, sign before the dollar', () => {
  assert.equal(formatAxisUsd(65_000), '$65,000');
  assert.equal(formatAxisUsd(2_500_000), '$2.50M');
  assert.equal(formatAxisUsd(-2_500_000), '−$2.50M');
  assert.equal(formatAxisUsd(0.5), '$0.50');
  assert.equal(formatAxisUsd(0.0825), '$0.0825');
});

test('times are UTC regardless of the machine time zone', () => {
  // 2026-12-14T10:36:00Z
  assert.equal(formatUtcDateTime(Date.UTC(2026, 11, 14, 10, 36)), 'Dec 14 10:36 UTC');
  assert.equal(formatUtcDateTime(Date.UTC(2026, 0, 1, 0, 5)), 'Jan 1 00:05 UTC');
});
