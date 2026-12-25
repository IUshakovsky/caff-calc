#!/usr/bin/env node
// Verify the pharmacokinetic maths behind /half-life/ against worked cases:
//
//     node scripts/check-half-life.js
//
// The model is one-compartment with first-order absorption (the Bateman
// equation): the blood level rises from zero to a peak around 45-60 minutes
// after the drink, then decays with the chosen half-life. Absorption spreads
// the dose, so a worked example: 200 mg at 3 pm on a 5-hour half-life peaks at
// ~177 mg just before 4 pm and leaves ~68 mg at 11 pm, not the ~66 mg the
// old instant-absorption model gave. The multi-drink planner and the
// what-can-i-drink fit maths are checked here as well.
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

// Absorption-aware decay (Bateman equation, ka = 4/h)
check('200 mg, 3 pm -> 11 pm, 5 h half-life', M.remaining(200, M.hoursUntil('15:00', '23:00'), 5), 68.34, 0.05);
check('200 mg, 3 pm -> 1 am, 5 h half-life', M.remaining(200, M.hoursUntil('15:00', '01:00'), 5), 51.8, 0.1);
check('nothing is in the system at the intake minute', M.remaining(95, 0, 5), 0, 0.001);
check('the level is zero before intake', M.remaining(95, -2, 5), 0, 0.001);
// The blood level crests 52 minutes after intake on a 5-hour half-life, at
// 88.6% of the dose - absorption spreads it, so it never all circulates at once
check('peak lands around 52 minutes on a 5 h half-life', M.absorptionPeakHours(5), 0.871, 0.01);
check('peak reaches 88.6% of the dose', M.remaining(100, M.absorptionPeakHours(5), 5), 88.63, 0.05);
check('level still rising 20 minutes in', M.remaining(100, 1 / 3, 5), 71.6, 0.2);
// Once absorption is over the tail is pure exponential decay: each half-life
// halves whatever is left, so the 10 h -> 15 h ratio is exactly 2
check('the long-tail decay ratio is one half per half-life', M.remaining(200, 10, 5) / M.remaining(200, 15, 5), 2, 0.001);
// At exactly one half-life elapsed slightly MORE than half remains, because
// the dose trickled in over the first hour instead of starting fully absorbed
check('one half-life in, a bit more than half remains', M.remaining(150, 4, 4), 78.4, 0.1);

// Sleep-relevant level: drinks taken within the absorption window count at
// their peak, since that is the level present while falling asleep
check('a drink at bedtime counts at its peak', M.sleepLevel(63, 0, 5), 63 * 0.8863, 0.1);
check('a drink 2 h before bed counts at its bedtime level', M.sleepLevel(100, 2, 5), M.remaining(100, 2, 5), 0.001);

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
check('390 mg: needs 10.07 h to reach 100 mg', pike.gapHours, 10.072, 0.01);
check('390 mg: threshold rule sets 12:56 pm', pike.minutes, 12 * 60 + 56, 0);
check('390 mg: rule', pike.rule, 'threshold');
check('80 mg: peak below threshold, no cut-off', M.cutoff('23:00', 80, 100, 5), null);
// Absorption spreads marginal doses: 105 mg peaks at 93 mg, under the 100 mg
// threshold, so it needs no cut-off even though the dose itself exceeds it
check('105 mg peaks below 100 mg, no cut-off', M.cutoff('23:00', 105, 100, 5), null);
check('113 mg crosses the threshold and gets the six-hour floor', M.cutoff('23:00', 113, 100, 5).rule, 'six-hours');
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
check('200 mg at 3 pm leaves ~68 mg at 11 pm', contrib[0], 68.34, 0.05);
check('95 mg at 8 am leaves ~12.3 mg at 11 pm', contrib[1], 12.3, 0.05);
check('total at bedtime sums the drinks', P.totalAtBedtime(twoDrinks, 1380, 5), contrib[0] + contrib[1], 0.01);
check('empty plan totals zero', P.totalAtBedtime([], 1380, 5), 0, 0.001);

// A drink in the future contributes nothing to an earlier moment, and at the
// intake minute itself nothing is absorbed yet
check('future drink contributes nothing yet', P.doseRemainingAt(200, 900, 600, 5), 0, 0.001);
check('nothing is absorbed at the intake minute', P.doseRemainingAt(200, 900, 900, 5), 0, 0.001);
// An espresso 30 minutes before bed is still absorbing during sleep onset, so
// it counts at its 55.8 mg peak rather than the 52 mg present at bedtime
check('late drink counts at its absorption peak', P.contributionsAtBedtime([{ doseMg: 63, minutes: 1350 }], 1380, 5)[0], 55.84, 0.1);

// Cut-off with residual: alone, 95 mg needs no cut-off under a 100 mg threshold,
// but once earlier drinks leave residue at bedtime the same cup gets one
check('single small drink keeps no cut-off', P.plannerCutoff([{ doseMg: 95, minutes: 900 }], 1380, 100, 5), null);
// 200 mg at noon leaves 45.1 mg at 11 pm, so the 95 mg cup at 3 pm must fit
// under 100 - 45.1 = 54.9 mg, and a cut-off appears
const lateCup = P.plannerCutoff([{ doseMg: 200, minutes: 720 }, { doseMg: 95, minutes: 900 }], 1380, 100, 5);
check('residue from earlier drinks is their decayed total', lateCup.residualMg, 45.09, 0.05);
check('a cup that needed no cut-off alone gets one with residue', lateCup !== null, true);
check('residual-adjusted cut-off time is 6 h before bed', lateCup.minutes, 17 * 60, 0);
// 460 mg at 1 pm leaves 119.1 mg at 11 pm: over the threshold by itself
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
// 5 h before bed on a 5 h half-life, each mg of the dose counts 0.518 mg at
// sleep onset, so the ceiling for a zero residual is 193 mg
check('ceiling 5 h before bed is ~193 mg', W.maxDose(100, 5, 5), 193.1, 0.1);
// 2 h before bed: each mg counts 0.785, ceiling is 100 / 0.785 = 127
check('ceiling 2 h before bed is ~127 mg', W.maxDose(100, 2, 5), 127.4, 0.2);
// 15 minutes before bed the drink is still absorbing during sleep onset, so
// each mg counts at its 0.886 peak: the ceiling is 113 mg, not a free pass
check('ceiling 15 min before bed is ~113 mg, peak rule', W.maxDose(100, 0.25, 5), 112.8, 0.2);
// residual shrinks the budget: 40 mg already at bedtime leaves room for 60 more
check('residual shrinks the ceiling', W.maxDose(100 - 40, 5, 5), 115.8, 0.1);
check('negative budget means nothing fits', W.maxDose(-10, 5, 5), 0, 0.001);
check('a 193 mg drink at the ceiling fits', W.fits(193, 5, 5, 0, 100), true);
check('one mg over the ceiling does not fit', W.fits(194.2, 5, 5, 0, 100), false);
check('residual tips a borderline drink over', W.fits(193, 5, 5, 1, 100), false);

console.log(failures ? `\n${failures} check(s) failed.` : '\nOK - decay, clock, cut-off and planner maths match the worked cases.');
process.exit(failures ? 1 : 0);
