import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fromPureUnits, grossFromPieces, outstandingPure, pureFromCash, pureFromGross, toPureUnits } from '../src/utils/silver.js';

describe('Silver calculation engine', () => {
  it('pure weight = gross x touch / 100 (2 kg at 85% = 1.700 kg)', () => {
    assert.equal(fromPureUnits(pureFromGross('2000', '85')), '1700.0000');
    assert.equal(fromPureUnits(pureFromGross('150', '85')), '127.5000');
    assert.equal(fromPureUnits(pureFromGross('12.345', '91.75')), '11.3265'); // 11.3265375 -> 11.3265
  });

  it('gross weight = pieces x weight per piece (10 x 15 g = 150 g)', () => {
    assert.equal(grossFromPieces(10, '15'), '150.000');
    assert.equal(grossFromPieces(3, '12.125'), '36.375');
  });

  it('pure silver equivalent = amount / rate (₹50,000 / ₹178.57 = 280.0022 g)', () => {
    assert.equal(fromPureUnits(pureFromCash('50000', '178.57')), '280.0022');
    assert.throws(() => pureFromCash('100', '0'));
  });

  it('outstanding: 4 kg - 0.280 kg (cash) - 1.700 kg (return) = 2.020 kg', () => {
    const debits = toPureUnits('4000');
    const credits = pureFromCash('50000', '178.57') + pureFromGross('2000', '85');
    assert.equal(fromPureUnits(outstandingPure(debits, credits)), '2019.9978');
  });

  it('round-trips grams with 4 decimals', () => {
    assert.equal(fromPureUnits(toPureUnits('0.0001')), '0.0001');
    assert.equal(fromPureUnits(toPureUnits('1700')), '1700.0000');
  });
});

describe('Silver return value (rate per kg)', () => {
  it('2 kg at 85% = 1.7 kg pure; at Rs 2,00,000 per kg it is worth Rs 3,40,000', async () => {
    const { pureFromGross, valueOfPure, ratePerGramFromKg, fromPureUnits } = await import('../src/utils/silver.js');
    const pure = pureFromGross('2000', '85');
    assert.equal(fromPureUnits(pure), '1700.0000');
    const perGram = ratePerGramFromKg('200000');
    assert.equal(perGram, '200.00000');
    assert.equal(valueOfPure(pure, perGram), 34_000_000n); // paise
    // A per-kg rate that is not a whole rupee per gram stays exact.
    assert.equal(ratePerGramFromKg('178575'), '178.57500');
    assert.equal(valueOfPure(pure, ratePerGramFromKg('178575')), 30_357_750n); // 1.7 kg x 1,78,575 = 3,03,577.50
  });
});
