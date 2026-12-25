// Caffeine curfew calculator: reverse half-life logic. Given bedtime and dose,
// when is the latest you can finish the drink. The maths comes from the shared
// absorption-aware model in half-life.js (window.CaffHalfLife, loaded ahead of
// this file); the dropdown helpers come from script.js
// (renderSizeOptions, renderBeverageOptions, initSelectDropdown).
(function () {
  'use strict';
  if (typeof document === 'undefined') return;

  var M = window.CaffHalfLife;
  var SLEEP_MG_DEFAULT = 100;
  var SLEEP_MG_PER_KG = 1.4;
  var MIN_GAP_HOURS = 6;

  var selected = { slug: null, size: 0, dose: 0, weightUnit: 'kg' };
  var beveragesBySlug = {};
  var userTouched = false;
  var els = {};
  function $(id) { return document.getElementById(id); }

  function clock(minutes) {
    var m = ((Math.round(minutes) % 1440) + 1440) % 1440;
    var h = Math.floor(m / 60), mm = m % 60;
    return (h % 12 || 12) + ':' + (mm < 10 ? '0' : '') + mm + (h < 12 ? ' am' : ' pm');
  }

  function parseHHMM(v) {
    var p = (v || '23:00').split(':');
    return Number(p[0]) * 60 + Number(p[1]);
  }

  function currentDose() {
    return selected.dose * (Number(els.qty.value) || 1);
  }

  function thresholdMg() {
    var w = parseFloat(els.weight.value);
    if (!(w > 0)) return SLEEP_MG_DEFAULT;
    var kg = selected.weightUnit === 'lbs' ? w * 0.453592 : w;
    return Math.max(20, SLEEP_MG_PER_KG * kg);
  }

  function update() {
    var dose = currentDose();
    if (!selected.slug || !(dose > 0)) {
      els.result.classList.add('d-none');
      return;
    }
    var hl = Number(els.halfLife.value);
    var threshold = thresholdMg();
    var bedtime = parseHHMM(els.bedtime.value);
    var decay = M.hoursToFallBelow(dose, threshold, hl);
    if (decay <= 0) {
      // Even at its absorption peak this dose stays under the threshold
      els.cutoffTime.textContent = 'any time';
      els.bedtimeEcho.textContent = clock(bedtime);
      els.detail.textContent = 'At ' + Math.round(dose) + ' mg the dose peaks below ' + Math.round(threshold) + ' mg in your system, under the level EFSA links to sleep disturbance - no cut-off needed. The six-hour habit is still a reasonable buffer if sleep matters tonight.';
      els.result.classList.remove('d-none');
      scheduleTrack(dose, 'no-cutoff');
      return;
    }
    var gap = Math.max(MIN_GAP_HOURS, decay);
    var rule = decay > MIN_GAP_HOURS ? 'threshold' : 'six-hours';
    var cutoffMin = bedtime - gap * 60;

    els.cutoffTime.textContent = clock(cutoffMin);
    els.bedtimeEcho.textContent = clock(bedtime);

    var remainingAtBed = M.remaining(dose, Math.max(0, (bedtime - cutoffMin) / 60), hl);
    els.detail.textContent = rule === 'six-hours'
      ? 'The six-hour rule governs here: at ' + Math.round(dose) + ' mg the dose is modest enough that the Drake et al. six-hour minimum is what matters. About ' + Math.round(remainingAtBed) + ' mg would still be circulating at bedtime.'
      : 'Your dose needs ' + gap.toFixed(1).replace('.0', '') + ' hours to fall below ' + Math.round(threshold) + ' mg, the level EFSA links to sleep disturbance. Finish by ' + clock(cutoffMin) + ' and about ' + Math.round(threshold) + ' mg remains at bedtime.';
    els.result.classList.remove('d-none');
    scheduleTrack(dose, rule);
  }

  // A drink preselected from a #drink=<slug> link renders the result without
  // counting as a completion; the first real input does. The debounce collapses
  // rapid input changes into one event.
  var trackTimer;
  function scheduleTrack(dose, rule) {
    if (!userTouched) return;
    clearTimeout(trackTimer);
    trackTimer = setTimeout(function () {
      if (typeof trackEvent === 'function') {
        trackEvent('curfew_complete', {
          drink: selected.slug,
          dose_mg: Math.round(dose),
          gap_rule: rule
        });
      }
    }, 1200);
  }

  function selectSize(index, text, doseMg) {
    selected.size = index;
    selected.dose = doseMg;
    els.sizeText.textContent = text;
    update();
  }

  function selectDrink(bev) {
    selected.slug = bev.slug;
    els.drinkText.textContent = bev.product;
    els.sizeOptions.textContent = '';
    renderSizeOptions(els.sizeOptions, bev, function (index, text) {
      userTouched = true;
      var s = bev.servings[index];
      var dose = s.caffeine_mg != null ? s.caffeine_mg : Math.round((s.caffeine_mg_low + s.caffeine_mg_high) / 2);
      selectSize(index, text, dose);
    });
    els.sizeButton.disabled = false;
    var index = Math.max(0, bev.servings.findIndex(function (s) { return s.default; }));
    var s = bev.servings[index];
    var dose = s.caffeine_mg != null ? s.caffeine_mg : Math.round((s.caffeine_mg_low + s.caffeine_mg_high) / 2);
    selectSize(index, els.sizeOptions.children[index].dataset.short, dose);
  }

  function hashDrinkSlug() {
    var match = /^#drink=([A-Za-z0-9-]+)$/.exec(window.location.hash || '');
    return match ? match[1] : null;
  }

  document.addEventListener('DOMContentLoaded', function () {
    if (!$('ccDrinkButton')) return;
    els = {
      drinkButton: $('ccDrinkButton'), drinkText: $('ccDrinkButtonText'),
      drinkOptions: $('ccDrinkOptions'), sizeButton: $('ccSizeButton'),
      sizeText: $('ccSizeButtonText'), sizeOptions: $('ccSizeOptions'),
      qty: $('ccQty'), bedtime: $('ccBedtime'), weight: $('ccWeight'),
      halfLife: $('ccHalfLife'), halfLifeValue: $('ccHalfLifeValue'),
      result: $('ccResult'), cutoffTime: $('ccCutoffTime'),
      bedtimeEcho: $('ccBedtimeEcho'), detail: $('ccDetail')
    };

    var dataSelect = $('beverageData');
    if (!dataSelect) return;
    var beverages = [];
    for (var i = 0; i < dataSelect.options.length; i++) {
      try {
        var bev = JSON.parse(dataSelect.options[i].dataset.bev);
        beverages.push(bev);
        beveragesBySlug[bev.slug] = bev;
      } catch (e) { }
    }

    renderBeverageOptions(els.drinkOptions, beverages, function (bev) {
      userTouched = true;
      selectDrink(bev);
    });
    els.drinkButton.disabled = false;
    els.drinkText.textContent = 'Select drink';

    if (typeof initSelectDropdown === 'function') {
      initSelectDropdown(els.drinkButton.closest('.custom-select-container'));
      initSelectDropdown(els.sizeButton.closest('.custom-select-container'));
    }
    if (window.renderIcons) window.renderIcons();

    els.halfLife.addEventListener('input', function () {
      userTouched = true;
      els.halfLifeValue.textContent = els.halfLife.value.replace('.5', '.5') + ' h';
      update();
    });
    ['qty', 'bedtime', 'weight'].forEach(function (k) {
      var touched = function () { userTouched = true; update(); };
      els[k].addEventListener('input', touched);
      els[k].addEventListener('change', touched);
    });
    document.querySelectorAll('[data-cc-unit]').forEach(function (b) {
      b.addEventListener('click', function () {
        userTouched = true;
        selected.weightUnit = b.dataset.ccUnit;
        document.querySelectorAll('[data-cc-unit]').forEach(function (x) {
          var on = x === b;
          x.classList.toggle('active', on);
          x.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        update();
      });
    });

    var linkedDrink = beveragesBySlug[hashDrinkSlug()];
    if (linkedDrink) selectDrink(linkedDrink);
  });
})();
