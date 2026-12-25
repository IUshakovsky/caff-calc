// Caffeine half-life calculator (task C14), /half-life/.
//
// Model: one-compartment pharmacokinetics with first-order absorption and
// elimination (the Bateman equation). The level in the system t hours after a
// dose is dose * ka/(ka-ke) * (e^(-ke*t) - e^(-ka*t)), so the curve rises for
// the first hour instead of assuming the drink is absorbed at once, then
// decays with the chosen half-life. The pure functions are exported for Node
// so scripts/check-half-life.js can verify the maths without a browser.
(function (root) {
  'use strict';

  // Single dose EFSA says may affect sleep in some adults close to bedtime:
  // 100 mg, "about 1.4 mg/kg bw" (efsa.europa.eu/en/topics/topic/caffeine)
  var SLEEP_MG_PER_KG = 1.4;
  var SLEEP_MG_DEFAULT = 100;
  // Drake et al. 2013: refrain from substantial caffeine for at least 6 h before bed
  var MIN_GAP_HOURS = 6;
  // First-order absorption rate constant, per hour. Oral caffeine absorbs fast:
  // plasma peaks land around 40-60 minutes across the half-life range with this
  // value, matching the 30-120 minute window pharmacokinetic studies report.
  var KA = 4.0;

  function eliminationKe(halfLife) {
    return Math.LN2 / halfLife;
  }

  // Hours after intake when the blood level crests, for this half-life.
  function absorptionPeakHours(halfLife) {
    var ke = eliminationKe(halfLife);
    return Math.log(KA / ke) / (KA - ke);
  }

  // Bateman equation: milligrams in the system hours after the dose. Zero at
  // intake, rising to the peak, then exponential decay with the half-life.
  function remaining(doseMg, hours, halfLife) {
    if (hours <= 0) return 0;
    var ke = eliminationKe(halfLife);
    return doseMg * (KA / (KA - ke)) * (Math.exp(-ke * hours) - Math.exp(-KA * hours));
  }

  // What a dose does to sleep is not the level at the bedtime instant: a drink
  // taken shortly before bed is still absorbing while its victim falls asleep,
  // so for gaps shorter than the absorption peak the peak level is what counts.
  function sleepLevel(doseMg, gapHours, halfLife) {
    return remaining(doseMg, Math.max(gapHours, absorptionPeakHours(halfLife)), halfLife);
  }

  // Minutes since midnight from "HH:MM"
  function toMinutes(hhmm) {
    var parts = String(hhmm).split(':');
    return Number(parts[0]) * 60 + Number(parts[1]);
  }

  // Hours from one clock time to the next occurrence of another (bedtime after
  // midnight counts as the next day)
  function hoursUntil(fromHHMM, toHHMM) {
    return (((toMinutes(toHHMM) - toMinutes(fromHHMM)) % 1440) + 1440) % 1440 / 60;
  }

  function sleepThreshold(weightKg) {
    return weightKg > 0 ? SLEEP_MG_PER_KG * weightKg : SLEEP_MG_DEFAULT;
  }

  // Hours after intake until the level drops back below the threshold on the
  // way down. No closed form exists for the descending limb of the Bateman
  // equation, so this inverts it by bisection. Zero when even the peak never
  // reaches the threshold - absorption spreads the dose, so a drink slightly
  // above the threshold on paper can genuinely stay under it in the blood.
  function hoursToFallBelow(doseMg, thresholdMg, halfLife) {
    if (doseMg <= 0) return 0;
    var peak = absorptionPeakHours(halfLife);
    if (remaining(doseMg, peak, halfLife) <= thresholdMg) return 0;
    var lo = peak, hi = Math.max(peak * 2, halfLife * 20);
    while (remaining(doseMg, hi, halfLife) > thresholdMg) hi *= 2;
    for (var i = 0; i < 80; i++) {
      var mid = (lo + hi) / 2;
      if (remaining(doseMg, mid, halfLife) > thresholdMg) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  }

  // Latest clock time (minutes since midnight) to have this dose before bed:
  // the earlier of Drake's 6-hour gap and the time the dose needs to fall below
  // the sleep threshold. Doses whose peak stays under the threshold get no cut-off.
  function cutoff(bedtimeHHMM, doseMg, thresholdMg, halfLife) {
    var decayHours = hoursToFallBelow(doseMg, thresholdMg, halfLife);
    if (decayHours <= 0) return null;
    var gapHours = Math.max(MIN_GAP_HOURS, decayHours);
    return {
      minutes: ((toMinutes(bedtimeHHMM) - Math.round(gapHours * 60)) % 1440 + 1440) % 1440,
      gapHours: gapHours,
      rule: decayHours > MIN_GAP_HOURS ? 'threshold' : 'six-hours'
    };
  }

  var model = {
    remaining: remaining,
    sleepLevel: sleepLevel,
    absorptionPeakHours: absorptionPeakHours,
    toMinutes: toMinutes,
    hoursUntil: hoursUntil,
    sleepThreshold: sleepThreshold,
    hoursToFallBelow: hoursToFallBelow,
    cutoff: cutoff,
    KA: KA,
    SLEEP_MG_DEFAULT: SLEEP_MG_DEFAULT,
    MIN_GAP_HOURS: MIN_GAP_HOURS
  };

  if (typeof module === 'object' && module.exports) module.exports = model;
  root.CaffHalfLife = model;
})(typeof window !== 'undefined' ? window : this);

// UI. The drink and size dropdowns are the main calculator's
// (renderBeverageOptions, renderSizeOptions and initSelectDropdown in script.js,
// which loads on every page and has run by DOMContentLoaded).
(function () {
  'use strict';
  if (typeof document === 'undefined') return;

  var M = window.CaffHalfLife;
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var PREFS_KEY = 'caffeineCalculatorPreferences';
  var beverages = {};
  // Modifier half-life is null when the slider applies
  var selected = { slug: null, size: 0, modifierHalfLife: null, weightUnit: 'kg' };
  var els = {};

  function $(id) { return document.getElementById(id); }

  function clock(minutes) {
    var m = ((Math.round(minutes) % 1440) + 1440) % 1440;
    var h = Math.floor(m / 60), mm = m % 60;
    return (h % 12 || 12) + ':' + (mm < 10 ? '0' : '') + mm + (h < 12 ? ' am' : ' pm');
  }

  function hoursText(h) {
    var whole = Math.floor(h), mins = Math.round((h - whole) * 60);
    if (mins === 60) { whole += 1; mins = 0; }
    return whole + ' h' + (mins ? ' ' + mins + ' min' : '');
  }

  function selectSize(index, text) {
    selected.size = index;
    els.sizeText.textContent = text;
    update();
  }

  // Picks the drink and its default size, as the tracker's dropdowns do
  function selectDrink(bev) {
    selected.slug = bev.slug;
    els.drinkText.textContent = bev.product;
    els.sizeOptions.textContent = '';
    renderSizeOptions(els.sizeOptions, bev, function (index, text) {
      userTouched = true;
      selectSize(index, text);
    });
    els.sizeButton.disabled = false;
    var index = Math.max(0, bev.servings.findIndex(function (s) { return s.default; }));
    selectSize(index, els.sizeOptions.children[index].dataset.short);
  }

  function selectModifier(option) {
    selected.modifierHalfLife = option.dataset.halfLife ? Number(option.dataset.halfLife) : null;
    els.modifierText.textContent = option.textContent;
    update();
  }

  // kg | lb toggle, as on the main calculator
  function setWeightUnit(unit) {
    selected.weightUnit = unit === 'lbs' ? 'lbs' : 'kg';
    els.unitButtons.forEach(function (b) {
      var on = b.dataset.hlUnit === selected.weightUnit;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function weightKg() {
    var w = parseFloat(els.weight.value);
    if (!(w > 0)) return 0;
    return selected.weightUnit === 'lbs' ? w * 0.453592 : w;
  }

  function halfLife() {
    return selected.modifierHalfLife || Number(els.halfLife.value);
  }

  function inputs() {
    var bev = beverages[selected.slug];
    var serving = bev.servings[selected.size];
    var qty = Math.max(1, Math.min(10, parseInt(els.qty.value, 10) || 1));
    return {
      bev: bev,
      serving: serving,
      ranged: serving.caffeine_mg == null,
      dose: servingCaffeine(serving) * qty,
      time: els.time.value || '15:00',
      bedtime: els.bedtime.value || '23:00',
      halfLife: halfLife(),
      weightKg: weightKg()
    };
  }

  // Analytics (docs/analytics-events.md). The tool computes live on load, so
  // results are only sent after the visitor has touched an input, debounced
  // to catch the settled state rather than every keystroke.
  var userTouched = false;
  var trackTimer;
  function scheduleTrack() {
    if (!userTouched) return;
    clearTimeout(trackTimer);
    trackTimer = setTimeout(function () {
      var i = inputs();
      var left = M.sleepLevel(i.dose, M.hoursUntil(i.time, i.bedtime), i.halfLife);
      var threshold = M.sleepThreshold(i.weightKg);
      if (typeof trackEvent === 'function') {
        trackEvent('hl_complete', {
          drink: selected.slug,
          dose_mg: Math.round(i.dose),
          bedtime_mg: Math.round(left),
          sleep_status: left >= threshold ? 'above' : 'below'
        });
      }
    }, 1200);
  }

  function update() {
    if (!selected.slug) return;
    var i = inputs();
    var hours = M.hoursUntil(i.time, i.bedtime);
    // Sleep-relevant level: for drinks taken within the absorption window the
    // peak is what the drinker falls asleep with, not the near-zero bedtime instant
    var left = M.sleepLevel(i.dose, hours, i.halfLife);
    var threshold = M.sleepThreshold(i.weightKg);
    var cut = M.cutoff(i.bedtime, i.dose, threshold, i.halfLife);
    var bedMinutes = M.toMinutes(i.bedtime);

    els.halfLife.disabled = !!selected.modifierHalfLife;
    els.halfLifeValue.textContent = i.halfLife + ' h';

    els.resultMg.textContent = Math.round(left) + ' mg';
    els.resultWhen.textContent = 'left at bedtime (' + clock(bedMinutes) + ')';
    els.resultDetail.textContent = i.dose === 0 ? 'This drink has no caffeine.' :
      Math.round(left / i.dose * 100) + '% of the ' + i.dose + ' mg you had at ' +
      clock(M.toMinutes(i.time)) + ', ' + hoursText(hours) + ' earlier, on ' + (/^8/.test(String(i.halfLife)) ? 'an ' : 'a ') +
      i.halfLife + '-hour half-life.' +
      (hours < M.absorptionPeakHours(i.halfLife) ? ' Still absorbing - that is the peak level you will be falling asleep with.' : '') +
      (i.ranged ? ' The dose counts the top of the published range.' : '');

    var basis = i.weightKg > 0
      ? Math.round(threshold) + ' mg (1.4 mg per kg at your weight)'
      : threshold + ' mg';
    els.resultSleep.textContent = (left >= threshold ? 'Above ' : 'Below ') + basis +
      ', the single dose EFSA says may affect sleep in some adults when taken close to bedtime.';

    if (cut) {
      els.resultCutoff.textContent = 'Latest time for this drink: ' + clock(cut.minutes) + '.';
      els.resultCutoffWhy.textContent = cut.rule === 'threshold'
        ? 'That is the ' + hoursText(cut.gapHours) + ' it takes ' + i.dose + ' mg to fall below ' + Math.round(threshold) +
          ' mg by bedtime, longer than the 6-hour gap Drake et al. recommend.'
        : 'That is the 6-hour gap Drake et al. recommend before bed; ' + i.dose + ' mg falls below ' +
          Math.round(threshold) + ' mg in ' + hoursText(M.hoursToFallBelow(i.dose, threshold, i.halfLife)) + '.';
      if (cut.gapHours >= 12) {
        els.resultCutoffWhy.textContent += ' A smaller size, or less of it, moves the cut-off later.';
      }
    } else if (i.dose === 0) {
      els.resultCutoff.textContent = 'No cut-off needed: this drink has no caffeine.';
      els.resultCutoffWhy.textContent = '';
    } else {
      els.resultCutoff.textContent = 'No cut-off needed for this drink.';
      els.resultCutoffWhy.textContent = 'At ' + i.dose + ' mg its peak stays below ' + Math.round(threshold) +
        ' mg, the dose EFSA flags for sleep. Sensitive sleepers may still want a gap.';
    }

    drawChart(i, hours, threshold);
    fillTable(i);
    scheduleTrack();
  }

  function svgEl(name, attrs, parent) {
    var el = document.createElementNS(SVG_NS, name);
    Object.keys(attrs).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    if (parent) parent.appendChild(el);
    return el;
  }

  function niceStep(max) {
    var steps = [10, 20, 25, 50, 100, 200, 250, 500];
    for (var s = 0; s < steps.length; s++) if (max / steps[s] <= 5) return steps[s];
    return 1000;
  }

  function drawChart(i, hoursToBed, threshold) {
    var svg = els.chart;
    svg.textContent = '';
    var W = svg.clientWidth || 640, H = 260;
    var pad = { l: 44, r: 16, t: 16, b: 32 };
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    var span = Math.min(24, Math.max(12, Math.ceil(hoursToBed + 3)));
    var step = niceStep(i.dose);
    var yMax = Math.max(step, Math.ceil(i.dose / step) * step);
    var x = function (h) { return pad.l + h / span * (W - pad.l - pad.r); };
    var y = function (mg) { return H - pad.b - mg / yMax * (H - pad.t - pad.b); };
    var start = M.toMinutes(i.time);

    var grid = svgEl('g', { class: 'hl-grid' }, svg);
    for (var v = 0; v <= yMax; v += step) {
      svgEl('line', { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v) }, grid);
      var t = svgEl('text', { x: pad.l - 6, y: y(v) + 4, 'text-anchor': 'end' }, grid);
      t.textContent = v;
    }
    var xStep = span > 16 ? 4 : 2;
    for (var h = 0; h <= span; h += xStep) {
      var xt = svgEl('text', { x: x(h), y: H - 10, 'text-anchor': 'middle' }, grid);
      xt.textContent = clock(start + h * 60).replace(':00', '');
    }

    if (threshold < yMax) {
      svgEl('line', { class: 'hl-threshold', x1: pad.l, x2: W - pad.r, y1: y(threshold), y2: y(threshold) }, svg);
      // Left end, clear of the bedtime line, which sits towards the right
      var tl = svgEl('text', { class: 'hl-ref-label', x: pad.l + 6, y: y(threshold) - 6 }, svg);
      tl.textContent = 'Sleep threshold ' + Math.round(threshold) + ' mg';
    }

    var pts = [], area = [];
    for (var m = 0; m <= span * 60; m += 5) {
      var hh = m / 60;
      pts.push(x(hh).toFixed(1) + ',' + y(M.remaining(i.dose, hh, i.halfLife)).toFixed(1));
    }
    area = ['M' + x(0) + ',' + y(0), 'L' + pts.join(' L'), 'L' + x(span) + ',' + y(0), 'Z'];
    svgEl('path', { class: 'hl-area', d: area.join(' ') }, svg);
    svgEl('polyline', { class: 'hl-line', points: pts.join(' ') }, svg);

    if (hoursToBed <= span) {
      var bx = x(hoursToBed), leftMg = M.remaining(i.dose, hoursToBed, i.halfLife);
      svgEl('line', { class: 'hl-bedtime', x1: bx, x2: bx, y1: pad.t, y2: H - pad.b }, svg);
      svgEl('circle', { class: 'hl-dot', cx: bx, cy: y(leftMg), r: 5 }, svg);
      var bl = svgEl('text', { class: 'hl-ref-label', x: bx + 8, y: pad.t + 12 }, svg);
      bl.textContent = 'Bedtime: ' + Math.round(leftMg) + ' mg';
      if (bx > W - 140) { bl.setAttribute('x', bx - 8); bl.setAttribute('text-anchor', 'end'); }
    }

    // Crosshair + tooltip, on pointer and keyboard
    var cross = svgEl('line', { class: 'hl-cross', y1: pad.t, y2: H - pad.b, visibility: 'hidden' }, svg);
    var marker = svgEl('circle', { class: 'hl-dot', r: 4, visibility: 'hidden' }, svg);
    var tip = els.tooltip;
    var current = null;

    function show(hh) {
      hh = Math.max(0, Math.min(span, Math.round(hh * 4) / 4));
      current = hh;
      var mg = M.remaining(i.dose, hh, i.halfLife);
      cross.setAttribute('x1', x(hh)); cross.setAttribute('x2', x(hh));
      cross.setAttribute('visibility', 'visible');
      marker.setAttribute('cx', x(hh)); marker.setAttribute('cy', y(mg));
      marker.setAttribute('visibility', 'visible');
      tip.querySelector('.hl-tip-value').textContent = Math.round(mg) + ' mg';
      tip.querySelector('.hl-tip-label').textContent = clock(start + hh * 60);
      tip.hidden = false;
      var rect = svg.getBoundingClientRect();
      var px = x(hh) / W * rect.width;
      tip.style.left = Math.min(Math.max(px, 40), rect.width - 40) + 'px';
    }
    function hide() {
      cross.setAttribute('visibility', 'hidden');
      marker.setAttribute('visibility', 'hidden');
      tip.hidden = true;
    }
    svg.onpointermove = function (e) {
      var rect = svg.getBoundingClientRect();
      var sx = (e.clientX - rect.left) / rect.width * W;
      show((sx - pad.l) / (W - pad.l - pad.r) * span);
    };
    svg.onpointerleave = hide;
    svg.onblur = hide;
    svg.onfocus = function () { show(current == null ? hoursToBed : current); };
    svg.onkeydown = function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      show((current == null ? 0 : current) + (e.key === 'ArrowRight' ? 0.25 : -0.25));
    };
    svg.setAttribute('aria-label', 'Caffeine remaining from ' + clock(start) + ': ' + i.dose + ' mg falling to ' +
      Math.round(M.remaining(i.dose, hoursToBed, i.halfLife)) + ' mg at bedtime, ' + clock(M.toMinutes(i.bedtime)) +
      '. Use the left and right arrow keys to read values.');
  }

  function fillTable(i) {
    var tbody = els.table;
    tbody.textContent = '';
    var start = M.toMinutes(i.time);
    for (var h = 0; h <= 24; h += 2) {
      var tr = document.createElement('tr');
      var td1 = document.createElement('td'), td2 = document.createElement('td');
      td1.textContent = clock(start + h * 60) + (h ? ' (+' + h + ' h)' : '');
      td2.textContent = Math.round(M.remaining(i.dose, h, i.halfLife)) + ' mg';
      tr.appendChild(td1); tr.appendChild(td2);
      tbody.appendChild(tr);
    }
  }

  function hashDrinkSlug() {
    var match = /^#drink=([A-Za-z0-9-]+)$/.exec(window.location.hash || '');
    return match ? match[1] : null;
  }

  // Prefill weight from the calculator's saved settings, if any
  function prefillWeight() {
    try {
      var prefs = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
      if (prefs && prefs.weight > 0 && !els.weight.value) {
        els.weight.value = prefs.weight;
        setWeightUnit(prefs.weightUnit);
      }
    } catch (e) { /* storage unavailable: leave the field empty */ }
  }

  async function init() {
    els = {
      drinkButton: $('hlDrinkButton'), drinkText: $('hlDrinkButtonText'), drinkOptions: $('hlDrinkOptions'),
      sizeButton: $('hlSizeButton'), sizeText: $('hlSizeButtonText'), sizeOptions: $('hlSizeOptions'),
      qty: $('hlQty'), time: $('hlTime'), bedtime: $('hlBedtime'),
      halfLife: $('hlHalfLife'), halfLifeValue: $('hlHalfLifeValue'),
      modifierButton: $('hlModifierButton'), modifierText: $('hlModifierButtonText'), modifierOptions: $('hlModifierOptions'),
      weight: $('hlWeight'), unitButtons: Array.prototype.slice.call(document.querySelectorAll('[data-hl-unit]')),
      resultMg: $('hlResultMg'), resultWhen: $('hlResultWhen'), resultDetail: $('hlResultDetail'),
      resultSleep: $('hlResultSleep'), resultCutoff: $('hlResultCutoff'), resultCutoffWhy: $('hlResultCutoffWhy'),
      chart: $('hlChart'), tooltip: $('hlTooltip'), table: $('hlTable')
    };
    if (!els.drinkButton) return;
    var list = [];
    var dataSelect = document.getElementById('beverageData');
    if (dataSelect) {
      Array.from(dataSelect.options).forEach(function (option) {
        if (!option.value || !option.dataset.bev) return;
        try {
          var b = JSON.parse(option.dataset.bev);
          list.push(b);
          beverages[b.slug] = b;
        } catch (e) {
          console.error('Invalid beverage JSON for', option.value, e);
        }
      });
    }
    if (!list.length) {
      els.drinkText.textContent = 'Could not load drinks';
      return;
    }

    renderBeverageOptions(els.drinkOptions, list, function (bev) {
      userTouched = true;
      selectDrink(bev);
    });
    if (window.renderIcons) window.renderIcons();
    initSelectDropdown(els.drinkButton.closest('.custom-select-container'));
    initSelectDropdown(els.sizeButton.closest('.custom-select-container'));
    initSelectDropdown(els.modifierButton.closest('.custom-select-container'));
    els.drinkButton.disabled = false;

    Array.prototype.forEach.call(els.modifierOptions.querySelectorAll('.custom-select-option'), function (option) {
      option.addEventListener('click', function () { userTouched = true; selectModifier(option); });
    });
    els.unitButtons.forEach(function (b) {
      b.addEventListener('click', function () { userTouched = true; setWeightUnit(b.dataset.hlUnit); update(); });
    });

    prefillWeight();
    ['qty', 'time', 'bedtime', 'halfLife', 'weight'].forEach(function (k) {
      var touched = function () { userTouched = true; update(); };
      els[k].addEventListener('input', touched);
      els[k].addEventListener('change', touched);
    });
    window.addEventListener('resize', update);
    selectDrink(beverages[hashDrinkSlug()] || beverages['brewed-coffee'] || list[0]);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
