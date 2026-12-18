import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isNonCacheableAuthOrQuotaError,
  mapUpstreamError,
} from '../src/lib/server/error-map.ts';

test('mapUpstreamError differentiates 402 FREE_QUOTA_EXHAUSTED vs PAID_BALANCE_ZERO vs generic 402', () => {
  const freeQuotaErr = Object.assign(new Error('raw upstream detail'), {
    status: 402,
    code: 'FREE_QUOTA_EXHAUSTED',
  });
  const mappedFree = mapUpstreamError(freeQuotaErr);
  assert.equal(mappedFree.status, 402);
  assert.equal(mappedFree.code, 'FREE_QUOTA_EXHAUSTED');
  assert.equal(mappedFree.autoRetry, false);
  assert.equal(mappedFree.retryable, false);
  assert.match(mappedFree.title, /daily free quota/i);
  assert.match(mappedFree.message, /daily free/i);
  assert.doesNotMatch(mappedFree.message, /account balance/i);
  assert.equal(isNonCacheableAuthOrQuotaError(mappedFree), true);

  const paidZeroErr = Object.assign(new Error('raw upstream detail'), {
    status: 402,
    code: 'PAID_BALANCE_ZERO',
  });
  const mappedPaid = mapUpstreamError(paidZeroErr);
  assert.equal(mappedPaid.status, 402);
  assert.equal(mappedPaid.code, 'PAID_BALANCE_ZERO');
  assert.equal(mappedPaid.autoRetry, false);
  assert.equal(mappedPaid.retryable, false);
  assert.match(mappedPaid.title, /paid/i);
  assert.match(mappedPaid.message, /paid credit balance/i);
  assert.equal(isNonCacheableAuthOrQuotaError(mappedPaid), true);

  const generic402 = Object.assign(new Error('raw upstream detail'), {
    status: 402,
  });
  const mappedGeneric = mapUpstreamError(generic402);
  assert.equal(mappedGeneric.status, 402);
  assert.equal(mappedGeneric.code, 'QUOTA_EXCEEDED');
  assert.equal(mappedGeneric.autoRetry, false);
});

test('mapUpstreamError maps SDK CONFIG_ERROR to general CONFIG_ERROR rather than blindly reporting conflict', () => {
  const configErr = Object.assign(new Error('Auth mode must be auto or anonymous'), {
    status: 500,
    code: 'CONFIG_ERROR',
  });
  const mapped = mapUpstreamError(configErr);
  assert.equal(mapped.status, 400);
  assert.equal(mapped.code, 'CONFIG_ERROR');
  assert.equal(mapped.autoRetry, false);
  assert.doesNotMatch(mapped.title, /conflict/i);
  assert.equal(isNonCacheableAuthOrQuotaError(mapped), true);
});
