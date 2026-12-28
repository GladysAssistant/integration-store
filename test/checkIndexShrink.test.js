import { expect } from 'chai';

import { EMPTY_BLOCKLIST } from '../src/blocklist.js';
import { checkIndexShrink } from '../src/checkIndexShrink.js';

/**
 * Build an index holding `count` integrations of one owner.
 * @param {number} count - Number of integrations.
 * @param {string} [owner] - Owner login.
 * @returns {{integrations: object[]}} Index.
 */
function indexOf(count, owner = 'john') {
  return { integrations: Array.from({ length: count }, (_, i) => ({ store_slug: `${owner}/repo-${i}` })) };
}

describe('checkIndexShrink', () => {
  it('should accept the first index of a fresh store', () => {
    checkIndexShrink({ index: indexOf(0), previousIndex: null, blocklist: EMPTY_BLOCKLIST });
  });

  it('should accept a loss of up to 10% of the integrations', () => {
    checkIndexShrink({ index: indexOf(90), previousIndex: indexOf(100), blocklist: EMPTY_BLOCKLIST });
  });

  it('should refuse a bigger loss', () => {
    expect(() =>
      checkIndexShrink({ index: indexOf(89), previousIndex: indexOf(100), blocklist: EMPTY_BLOCKLIST }),
    ).to.throw('11 of the 100 previously published integrations are missing from the new index');
  });

  it('should count the lost integrations even when new ones make up for them', () => {
    const index = { integrations: [...indexOf(50).integrations, ...indexOf(50, 'jane').integrations] };
    expect(() => checkIndexShrink({ index, previousIndex: indexOf(100), blocklist: EMPTY_BLOCKLIST })).to.throw(
      '50 of the 100',
    );
  });

  it('should not count the integrations removed by the blocklist', () => {
    const previousIndex = { integrations: [...indexOf(50).integrations, ...indexOf(50, 'mallory').integrations] };
    const blocklist = { repositories: {}, owners: { Mallory: {} } };
    checkIndexShrink({ index: indexOf(50), previousIndex, blocklist });
  });
});
