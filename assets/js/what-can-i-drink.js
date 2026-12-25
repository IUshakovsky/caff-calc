// "What can I drink now?" on /what-can-i-drink/ — the reverse of the half-life
// planner: instead of adding drinks and checking the bedtime total, start from
// the bedtime budget and list the drinks that still fit. When the visitor has
// a half-life plan saved, the drinks already in it count toward the total,
// which is the piece the competitors' version of this tool does not have.
//
// Fit rule, straight from the absorption-aware model: a dose taken gap hours
// before bed counts against the threshold at its sleep-relevant level - the
// bedtime level, or the absorption peak for drinks taken so late that they are
// still rising while their drinker falls asleep. It fits when that plus the
// residual from earlier drinks stays under the sleep threshold.
(function (root) {
  'use strict';

  var M = typeof module === 'object' && module.exports
    ? require('./half-life.js')
    : root.CaffHalfLife;

  // Milligrams a dose counts for at sleep onset when taken gapHours before bed.
  function bedtimeLeft(doseMg, gapHours, halfLife) {
    return M.sleepLevel(doseMg, gapHours, halfLife);
  }

  // The largest dose that keeps residual + remainder at or under the threshold.
  // The sleep level is linear in the dose, so the inversion stays a division.
  function maxDose(budgetMg, gapHours, halfLife) {
    if (budgetMg <= 0) return 0;
    return budgetMg / M.sleepLevel(1, gapHours, halfLife);
  }

  function fits(doseMg, gapHours, halfLife, residualMg, thresholdMg) {
    return bedtimeLeft(doseMg, gapHours, halfLife) + residualMg <= thresholdMg;
  }

  var api = {
    bedtimeLeft: bedtimeLeft,
    maxDose: maxDose,
    fits: fits
  };

  if (typeof module === 'object' && module.exports) module.exports = api;
  root.CaffWhatCanIDrink = api;
})(typeof window !== 'undefined' ? window : this);

// --- UI ----------------------------------------------------------------------
(function () {
  'use strict';
  if (typeof document === 'undefined') return;

  var M = window.CaffHalfLife;
  var P = window.CaffHalfLifePlanner;
  var W = window.CaffWhatCanIDrink;
  var PREFS_KEY = 'caffeineCalculatorPreferences';
  var PLANNER_KEY = 'caffHalfLifePlanner';

  var beverages = {};
  var els = {};
  var userTouched = false;
  var inputs = {
    bedtime: 1380,
    drinkTime: 900,
    weight: 0,
    weightUnit: 'kg',
    halfLife: 5,
    modifier: '',
    countPlan: true
  };

  function $(id) { return document.getElementById(id); }

  function clock(minutes) {
    var m = ((Math.round(minutes) % 1440) + 1440) % 1440;
    var h = Math.floor(m / 60), mm = m % 60;
    return (h % 12 || 12) + ':' + (mm < 10 ? '0' : '') + mm + (h < 12 ? ' am' : ' pm');
  }

  function nowMinutes() {
    var d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  }

  function effectiveHalfLife() {
    if (inputs.modifier) {
      var option = els.modifierOptions.querySelector('[data-value="' + inputs.modifier + '"]');
      if (option && option.dataset.halfLife) return Number(option.dataset.halfLife);
    }
    return inputs.halfLife;
  }

  function weightKg() {
    if (!(inputs.weight > 0)) return 0;
    return inputs.weightUnit === 'lbs' ? inputs.weight * 0.453592 : inputs.weight;
  }

  // Drinks saved in the half-life planner, mapped to doses, so their bedtime
  // residual can count against the budget
  function plannerEntries() {
    try {
      var saved = JSON.parse(localStorage.getItem(PLANNER_KEY) || 'null');
      if (!saved || !Array.isArray(saved.drinks)) return [];
      return saved.drinks.map(function (d) {
        var bev = beverages[d.slug];
        if (!bev || !bev.servings[d.size]) return null;
        return { doseMg: servingCaffeine(bev.servings[d.size]) * d.qty, minutes: d.minutes };
      }).filter(Boolean);
    } catch (e) {
      return [];
    }
  }

  function gapHours() {
    return P.minutesUntil(inputs.drinkTime, inputs.bedtime) / 60;
  }

  function residualAtBedtime() {
    if (!inputs.countPlan) return 0;
    return P.totalAtBedtime(plannerEntries(), inputs.bedtime, effectiveHalfLife());
  }

  function update() {
    var hl = effectiveHalfLife();
    els.halfLife.disabled = !!inputs.modifier;
    els.halfLifeValue.textContent = hl + ' h';

    var threshold = M.sleepThreshold(weightKg());
    var residual = residualAtBedtime();
    var gap = gapHours();
    var budget = threshold - residual;
    var maxDose = W.maxDose(budget, gap, hl);

    // Fit list over each drink's default serving
    // Medicines are caffeine sources but not something you drink for the
    // caffeine, so they stay out of the suggestions
    var rows = Object.keys(beverages).filter(function (slug) {
      return beverages[slug].category !== 'medicine';
    }).map(function (slug) {
      var bev = beverages[slug];
      var serving = bev.servings[Math.max(0, bev.servings.findIndex(function (s) { return s.default; }))] || bev.servings[0];
      var dose = servingCaffeine(serving);
      return {
        bev: bev,
        serving: serving,
        dose: dose,
        left: W.bedtimeLeft(dose, gap, hl)
      };
    });
    rows.sort(function (a, b) { return b.dose - a.dose; });
    // Caffeine-free drinks always fit: they cannot add to the bedtime total,
    // even when earlier drinks already crossed it
    var fitting = rows.filter(function (r) {
      return r.dose === 0 || W.fits(r.dose, gap, hl, residual, threshold);
    });

    renderSummary(threshold, residual, budget, maxDose, gap, hl);
    renderList(fitting, rows.length);
    scheduleTrack(fitting.length, threshold, residual);
  }

  function renderSummary(threshold, residual, budget, maxDose, gap, hl) {
    if (budget <= 0) {
      els.resultMax.textContent = '0 mg';
      els.resultExplain.textContent = 'The drinks already in your half-life plan leave about ' + Math.round(residual) +
        ' mg at bedtime on their own — over the ' + Math.round(threshold) + ' mg sleep mark before anything new. ' +
        'Only caffeine-free drinks fit; the bigger win is moving today\'s caffeine earlier.';
    } else {
      els.resultMax.textContent = Math.floor(maxDose) + ' mg';
      els.resultExplain.textContent = 'A drink at ' + clock(inputs.drinkTime) + ' can be at most this strong and still leave you under ' +
        Math.round(threshold) + ' mg at ' + clock(inputs.bedtime) + ', on a ' + hl + '-hour half-life' +
        (residual >= 1 ? ', counting the ' + Math.round(residual) + ' mg your plan already has at bedtime' : '') + '.';
    }
  }

  function renderList(fitting, total) {
    els.list.textContent = '';
    els.count.textContent = '— ' + fitting.length + ' of ' + total;
    fitting.slice(0, 30).forEach(function (row) {
      var li = document.createElement('li');
      li.className = 'wcid-item';
      var link = document.createElement('a');
      link.href = '/caffeine-in/' + row.bev.slug + '/';
      link.textContent = row.bev.product;
      li.appendChild(link);
      var detail = document.createElement('span');
      detail.className = 'wcid-item-detail';
      var sizeText = row.serving.label || (row.serving.size_oz ? row.serving.size_oz + ' fl oz' : '');
      detail.textContent = sizeText + ' · ' + Math.round(row.dose) + ' mg — leaves ' + Math.round(row.left) + ' mg at bedtime';
      li.appendChild(detail);
      els.list.appendChild(li);
    });
    els.moreNote.hidden = fitting.length <= 30;
    if (fitting.length > 30) {
      els.moreNote.textContent = '…and ' + (fitting.length - 30) + ' lighter options after these.';
    }
  }

  var trackTimer;
  function scheduleTrack(fitsCount, threshold, residual) {
    if (!userTouched) return;
    clearTimeout(trackTimer);
    trackTimer = setTimeout(function () {
      if (typeof trackEvent === 'function') {
        trackEvent('wcid_complete', {
          fits_count: fitsCount,
          counts_plan: residual >= 1 ? 'yes' : 'no',
          sleep_status: residual >= threshold ? 'already_over' : 'open'
        });
      }
    }, 1200);
  }

  function setWeightUnit(unit) {
    inputs.weightUnit = unit === 'lbs' ? 'lbs' : 'kg';
    els.unitButtons.forEach(function (b) {
      var on = b.dataset.hlUnit === inputs.weightUnit;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function init() {
    els = {
      time: $('wcTime'), bedtime: $('wcBedtime'), weight: $('wcWeight'),
      halfLife: $('wcHalfLife'), halfLifeValue: $('wcHalfLifeValue'),
      modifierButton: $('wcModifierButton'), modifierText: $('wcModifierButtonText'), modifierOptions: $('wcModifierOptions'),
      unitButtons: Array.prototype.slice.call(document.querySelectorAll('[data-hl-unit]')),
      planRow: $('wcPlanRow'), planToggle: $('wcPlanToggle'), planNote: $('wcPlanNote'),
      resultMax: $('wcResultMax'), resultExplain: $('wcResultExplain'),
      count: $('wcCount'), list: $('wcList'), moreNote: $('wcMoreNote')
    };
    if (!els.time) return;

    var dataSelect = document.getElementById('beverageData');
    if (dataSelect) {
      Array.from(dataSelect.options).forEach(function (option) {
        if (!option.value || !option.dataset.bev) return;
        try {
          var b = JSON.parse(option.dataset.bev);
          beverages[b.slug] = b;
        } catch (e) {
          console.error('Invalid beverage JSON for', option.value, e);
        }
      });
    }
    if (!Object.keys(beverages).length) return;

    // Prefill from the planner first, the calculator's saved settings second
    try {
      var saved = JSON.parse(localStorage.getItem(PLANNER_KEY) || 'null');
      if (saved) {
        if (saved.bedtime != null) inputs.bedtime = saved.bedtime;
        if (saved.halfLife) inputs.halfLife = saved.halfLife;
        if (saved.modifier) inputs.modifier = saved.modifier;
        if (saved.weight > 0) {
          inputs.weight = saved.weight;
          inputs.weightUnit = saved.weightUnit === 'lbs' ? 'lbs' : 'kg';
        }
      }
    } catch (e) { /* storage unavailable: defaults stand */ }
    if (!(inputs.weight > 0)) {
      try {
        var prefs = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
        if (prefs && prefs.weight > 0) {
          inputs.weight = prefs.weight;
          inputs.weightUnit = prefs.weightUnit === 'lbs' ? 'lbs' : 'kg';
        }
      } catch (e) { /* leave empty */ }
    }
    var now = nowMinutes();
    inputs.drinkTime = now - now % 5;

    // Reflect everything into the inputs
    els.time.value = P.minutesToHHMM(inputs.drinkTime);
    els.bedtime.value = P.minutesToHHMM(inputs.bedtime);
    els.halfLife.value = inputs.halfLife;
    if (inputs.weight > 0) els.weight.value = inputs.weight;
    setWeightUnit(inputs.weightUnit);
    var modOption = els.modifierOptions.querySelector('[data-value="' + inputs.modifier + '"]') ||
      els.modifierOptions.querySelector('[data-value=""]');
    if (inputs.modifier && !modOption.dataset.halfLife) inputs.modifier = '';
    els.modifierText.textContent = modOption.textContent;

    // The plan row only exists when there is a plan to count
    var entries = plannerEntries();
    els.planRow.hidden = !entries.length;
    if (entries.length) {
      els.planNote.textContent = entries.length + (entries.length === 1 ? ' drink' : ' drinks') + ' in your half-life plan';
    }

    initSelectDropdown(els.modifierButton.closest('.custom-select-container'));

    els.time.addEventListener('change', function () {
      userTouched = true;
      inputs.drinkTime = M.toMinutes(els.time.value || '15:00');
      update();
    });
    els.bedtime.addEventListener('change', function () {
      userTouched = true;
      inputs.bedtime = M.toMinutes(els.bedtime.value || '23:00');
      update();
    });
    els.weight.addEventListener('input', function () {
      userTouched = true;
      inputs.weight = parseFloat(els.weight.value) || 0;
      update();
    });
    els.halfLife.addEventListener('input', function () {
      userTouched = true;
      inputs.halfLife = Number(els.halfLife.value);
      update();
    });
    els.unitButtons.forEach(function (b) {
      b.addEventListener('click', function () { userTouched = true; setWeightUnit(b.dataset.hlUnit); update(); });
    });
    Array.prototype.forEach.call(els.modifierOptions.querySelectorAll('.custom-select-option'), function (option) {
      option.addEventListener('click', function () {
        userTouched = true;
        inputs.modifier = option.dataset.value || '';
        els.modifierText.textContent = option.textContent;
        update();
      });
    });
    if (els.planToggle) {
      els.planToggle.addEventListener('change', function () {
        userTouched = true;
        inputs.countPlan = els.planToggle.checked;
        update();
      });
    }

    if (window.renderIcons) window.renderIcons();
    update();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
