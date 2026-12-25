#!/usr/bin/env node
// Verify the decay maths behind /half-life/ (task C14 in
// docs/archive/caffcalc-implementation-brief.md) against worked cases:
//
//     node scripts/check-half-life.js
//
// Note on the brief's own example: 200 mg at 3 pm with a 5-hour half-life is
// 8 hours, or 1.6 half-lives, before 11 pm, so about 66 mg remains, not ~50 mg.
// 50 mg is reached two half-lives later, at 1 am. Both are checked here, along
// with the multi-drink planner maths from half-life-planner.js.
'use strict';
const path = require('path');
const M = require(path.join(__dirname, '..', 'assets', 'js', 'half-life.js'));
const P = require(path.join(__dirname, '..', 'assets', 'js', 'half-life-planner.js'));
const W = require(path.join(__dirname, '..', 'assets', 'js', 'what-can-i-drink.js'));

let failures = 0;
function check(name, actual, expected, tolerance = 0.5) {
  const ok = typeof expected === 'number' ? Math.abs(actual - expected) <= tolerance : actual === expected;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}: ${JSON.stringify(actual)}${ok ? '' : ` (expected ${JSON.stringify(expected)})`}`);
  if (!ok) failures++;
}

// Decay
check('200 mg, 3 pm -> 11 pm, 5 h half-life', M.remaining(200, M.hoursUntil('15:00', '23:00'), 5), 65.98, 0.05);
check('200 mg, 3 pm -> 1 am, 5 h half-life', M.remaining(200, M.hoursUntil('15:00', '01:00'), 5), 50, 0.001);
check('one half-life halves the dose', M.remaining(150, 4, 4), 75, 0.001);
check('no time elapsed keeps the dose', M.remaining(95, 0, 5), 95, 0.001);

// Clock arithmetic
check('bedtime after midnight is the next day', M.hoursUntil('23:30', '01:00'), 1.5, 0.001);
check('same clock time is zero hours', M.hoursUntil('22:00', '22:00'), 0, 0.001);

// Sleep threshold: EFSA 100 mg, or 1.4 mg/kg when weight is given
check('threshold without weight', M.sleepThreshold(0), 100, 0.001);
check('threshold at 70 kg', M.sleepThreshold(70), 98, 0.001);

// Cut-off: the earlier of 6 h before bed and the time to fall below the threshold
const coffee = M.cutoff('23:00', 200, 100, 5);
check('200 mg: six-hour rule sets 5:00 pm', coffee.minutes, 17 * 60, 0);
check('200 mg: rule', coffee.rule, 'six-hours');
const pike = M.cutoff('23:00', 390, 100, 5);
check('390 mg: needs 5 * log2(3.9) h to reach 100 mg', pike.gapHours, 9.818, 0.001);
check('390 mg: threshold rule sets 1:11 pm', pike.minutes, 13 * 60 + 11, 0);
check('390 mg: rule', pike.rule, 'threshold');
check('80 mg: below threshold, no cut-off', M.cutoff('23:00', 80, 100, 5), null);
check('cut-off wraps past midnight', M.cutoff('02:00', 200, 100, 5).minutes, 20 * 60, 0);


// --- Multi-drink planner maths (assets/js/half-life-planner.js) -------------

// Timeline positions: bedtime wraps a day forward when earlier than the last drink
const pos1 = P.positions([900], 1380);           // 3 pm drink, 11 pm bed
check('same-day bedtime does not wrap', pos1.bedPos, 1380, 0);
const pos2 = P.positions([900], 60);             // 3 pm drink, 1 am bed
check('bedtime after midnight wraps forward', pos2.bedPos, 1500, 0);
const pos3 = P.positions([1380, 60], 120);       // drinks 11 pm + 1 am, bed 2 am
check('bedtime before last drink wraps a full day', pos3.bedPos, 1560, 0);

// Summed decay: 200 mg at 3 pm (900) + 95 mg at 8 am (480), bedtime 11 pm, 5 h
const twoDrinks = [{ doseMg: 200, minutes: 900 }, { doseMg: 95, minutes: 480 }];
const contrib = P.contributionsAtBedtime(twoDrinks, 1380, 5);
check('200 mg at 3 pm leaves ~66 mg at 11 pm', contrib[0], 65.98, 0.05);
check('95 mg at 8 am leaves ~11.9 mg at 11 pm', contrib[1], 95 * Math.pow(0.5, 3), 0.05);
check('total at bedtime sums the drinks', P.totalAtBedtime(twoDrinks, 1380, 5), contrib[0] + contrib[1], 0.01);
check('empty plan totals zero', P.totalAtBedtime([], 1380, 5), 0, 0.001);

// A drink in the future contributes nothing to an earlier moment
check('future drink contributes nothing yet', P.doseRemainingAt(200, 900, 600, 5), 0, 0.001);
check('drink contributes its dose at intake time', P.doseRemainingAt(200, 900, 900, 5), 200, 0.001);

// Cut-off with residual: alone, 95 mg needs no cut-off under a 100 mg threshold,
// but once earlier drinks leave residue at bedtime the same cup gets one
check('single small drink keeps no cut-off', P.plannerCutoff([{ doseMg: 95, minutes: 900 }], 1380, 100, 5), null);
// 200 mg at noon leaves 200 * 0.5^2.2 = 43.5 mg at 11 pm, so the 95 mg cup at
// 3 pm must fit under 100 - 43.5 = 56.5 mg, and a cut-off appears
const lateCup = P.plannerCutoff([{ doseMg: 200, minutes: 720 }, { doseMg: 95, minutes: 900 }], 1380, 100, 5);
check('residue from earlier drinks is their decayed total', lateCup.residualMg, 200 * Math.pow(0.5, 2.2), 0.05);
check('a cup that needed no cut-off alone gets one with residue', lateCup !== null, true);
check('residual-adjusted cut-off time is 6 h before bed', lateCup.minutes, 17 * 60, 0);
// 460 mg at 1 pm leaves 460 * 0.5^2 = 115 mg at 11 pm: over the threshold by itself
const impossible = P.plannerCutoff([{ doseMg: 460, minutes: 780 }, { doseMg: 95, minutes: 900 }], 1380, 100, 5);
check('earlier drinks alone over the threshold make it impossible', impossible.impossible, true);

// Share-link codec round-trips, omitting defaults
const state = {
  drinks: [
    { slug: 'brewed-coffee', size: 0, qty: 1, minutes: 480 },
    { slug: 'espresso', size: 1, qty: 2, minutes: 900 }
  ],
  bedtime: 1410, halfLife: 6, modifier: '', weight: 70, weightUnit: 'kg'
};
const encoded = P.encodeState(state);
check('codec omits nothing essential', encoded, 'd=brewed-coffee.0.1.480,espresso.1.2.900&bt=1410&hl=6&w=70');
const decoded = P.decodeState('#' + encoded);
check('codec round-trips the drinks', JSON.stringify(decoded.drinks), JSON.stringify(state.drinks));
check('codec round-trips bedtime', decoded.bedtime, 1410);
check('codec round-trips half-life', decoded.halfLife, 6);
check('codec round-trips weight', decoded.weight, 70);
const minimal = P.decodeState('#d=espresso.0.1.480');
check('codec fills default bedtime', minimal.bedtime, 1380);
check('codec fills default half-life', minimal.halfLife, 5);
check('modifier suppresses the slider in the encoding', P.encodeState({ drinks: [], bedtime: 1380, halfLife: 7, modifier: 'pregnancy', weight: 0, weightUnit: 'kg' }), 'mod=pregnancy');
check('legacy drink links decode', JSON.stringify(P.decodeState('#drink=espresso')), JSON.stringify({ legacyDrink: 'espresso' }));
check('unrelated hashes are ignored', P.decodeState('#xyzzy'), null);
check('empty hash is ignored', P.decodeState(''), null);
check('junk entries are dropped', P.decodeState('#d=broken').drinks.length, 0);

// --- What-can-i-drink fit maths (assets/js/what-can-i-drink.js) -------------
// 5 h before bed on a 5 h half-life halves the dose once: a 200 mg drink leaves
// 100 mg, exactly the threshold, so the ceiling for a zero residual is 200 mg
check('ceiling 5 h before bed is 200 mg', Math.floor(W.maxDose(100, 5, 5)), 200, 0.01);
// 2 h before bed: dose * 0.5^0.4 = dose * 0.758, ceiling is 100 / 0.758 = 132
check('ceiling 2 h before bed is ~132 mg', W.maxDose(100, 2, 5), 132, 1);
// residual shrinks the budget: 40 mg already at bedtime leaves room for 60 more
check('residual shrinks the ceiling', Math.floor(W.maxDose(100 - 40, 5, 5)), 120, 0.01);
check('negative budget means nothing fits', W.maxDose(-10, 5, 5), 0, 0.001);
check('a 200 mg drink at the ceiling fits', W.fits(200, 5, 5, 0, 100), true);
check('one mg over the ceiling does not fit', W.fits(201, 5, 5, 0, 100), false);
check('residual tips a borderline drink over', W.fits(200, 5, 5, 1, 100), false);

console.log(failures ? `\n${failures} check(s) failed.` : '\nOK - decay, clock, cut-off and planner maths match the worked cases.');
process.exit(failures ? 1 : 0);
