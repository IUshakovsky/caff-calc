// Multi-drink half-life planner on /half-life/ — the day-planner evolution of
// the original single-drink tool (task C14). The decay maths itself lives in
// half-life.js (window.CaffHalfLife); this file adds the planner model on top:
// several drinks on one linear timeline, summed at bedtime.
//
// Time model: drink times are minutes since midnight on the plan day. Bedtime
// is the first occurrence at or after the last drink, so a bedtime earlier
// than the evening's last drink rolls into the next day — the same wrap the
// single-drink tool always applied per drink. "In your body now" uses the
// real clock with no wrap: a drink later today simply contributes nothing yet.
//
// The pure functions are exported for Node so scripts/check-half-life.js can
// verify the maths without a browser. The single-drink embed keeps using
// half-life.js alone; this file's UI part only runs where its markup exists.
(function (root) {
  'use strict';

  var M = typeof module === 'object' && module.exports
    ? require('./half-life.js')
    : root.CaffHalfLife;

  function minutesUntil(fromMinutes, toMinutes) {
    return (((toMinutes - fromMinutes) % 1440) + 1440) % 1440;
  }

  function minutesToHHMM(minutes) {
    var m = ((Math.round(minutes) % 1440) + 1440) % 1440;
    var h = Math.floor(m / 60), mm = m % 60;
    return (h < 10 ? '0' : '') + h + ':' + (mm < 10 ? '0' : '') + mm;
  }

  // Linear positions for a set of drink times (minutes since midnight) and a
  // bedtime. Drinks keep their raw clock positions; bedtime wraps a day forward
  // when it is earlier than the last drink.
  function positions(drinkMinutesList, bedtimeMinutes) {
    var anchor = Math.min.apply(null, drinkMinutesList);
    var last = Math.max.apply(null, drinkMinutesList);
    var bedPos = bedtimeMinutes;
    if (bedPos < last) bedPos += 1440;
    return { anchor: anchor, bedPos: bedPos };
  }

  // entries: [{ doseMg, minutes }]. Milligrams of one drink in the system when
  // the clock shows atMinutes on the linear timeline (a position from
  // positions()). At the intake minute itself this is zero - the drink is
  // still being absorbed, which the curve in the chart shows honestly.
  function doseRemainingAt(doseMg, intakeMinutes, atMinutes, halfLife) {
    var elapsed = (atMinutes - intakeMinutes) / 60;
    if (elapsed <= 0) return 0;
    return M.remaining(doseMg, elapsed, halfLife);
  }

  // Per-drink contributions at bedtime, same order as entries. These use the
  // sleep-relevant level: a drink taken shortly before bed is still absorbing
  // during sleep onset, so its peak - not its near-zero bedtime level - is
  // what counts against the threshold.
  function contributionsAtBedtime(entries, bedtimeMinutes, halfLife) {
    if (!entries.length) return [];
    var pos = positions(entries.map(function (e) { return e.minutes; }), bedtimeMinutes);
    return entries.map(function (e) {
      var gapHours = (pos.bedPos - e.minutes) / 60;
      if (gapHours < 0) return 0;
      return M.sleepLevel(e.doseMg, gapHours, halfLife);
    });
  }

  function totalAtBedtime(entries, bedtimeMinutes, halfLife) {
    return contributionsAtBedtime(entries, bedtimeMinutes, halfLife)
      .reduce(function (sum, mg) { return sum + mg; }, 0);
  }

  // Total in the body at an arbitrary linear-timeline position.
  function totalAt(entries, atMinutes, halfLife) {
    return entries.reduce(function (sum, e) {
      return sum + doseRemainingAt(e.doseMg, e.minutes, atMinutes, halfLife);
    }, 0);
  }

  // Cut-off for the chronologically last drink, given what the others still
  // contribute at bedtime. Returns null when the last drink needs no cut-off,
  // otherwise { minutes, gapHours, rule, residualMg, impossible }. When the
  // earlier drinks alone cross the threshold, no time can save the last drink
  // and impossible is set.
  function plannerCutoff(entries, bedtimeMinutes, threshold, halfLife) {
    if (!entries.length) return null;
    var lastIndex = 0;
    entries.forEach(function (e, i) {
      if (e.minutes >= entries[lastIndex].minutes) lastIndex = i;
    });
    var last = entries[lastIndex];
    var others = entries.filter(function (_, i) { return i !== lastIndex; });
    var residual = others.length ? totalAtBedtime(others, bedtimeMinutes, halfLife) : 0;
    var effective = threshold - residual;
    if (effective <= 0) {
      return { minutes: null, gapHours: 0, rule: 'impossible', residualMg: residual, impossible: true };
    }
    var cut = M.cutoff(minutesToHHMM(bedtimeMinutes), last.doseMg, effective, halfLife);
    if (!cut) return null;
    return {
      minutes: cut.minutes,
      gapHours: cut.gapHours,
      rule: cut.rule,
      residualMg: residual,
      impossible: false
    };
  }

  // --- Share-link codec -----------------------------------------------------
  // Hash form: #d=slug.size.qty.mins,slug.size.qty.mins&bt=1380&hl=5&mod=pregnancy&w=70&wu=lbs
  // Defaults are omitted: bt 1380 (11 pm), hl 5, no modifier, no weight.
  // size is the serving index, mins the intake time in minutes since midnight.

  var DEFAULTS = { bedtime: 1380, halfLife: 5, modifier: '', weight: 0, weightUnit: 'kg' };

  function encodeState(state) {
    var parts = [];
    if (state.drinks.length) {
      parts.push('d=' + state.drinks.map(function (d) {
        return [d.slug, d.size, d.qty, d.minutes].join('.');
      }).join(','));
    }
    if (state.bedtime !== DEFAULTS.bedtime) parts.push('bt=' + state.bedtime);
    if (state.modifier) {
      parts.push('mod=' + state.modifier);
    } else if (state.halfLife !== DEFAULTS.halfLife) {
      parts.push('hl=' + state.halfLife);
    }
    if (state.weight > 0) {
      parts.push('w=' + state.weight);
      if (state.weightUnit !== DEFAULTS.weightUnit) parts.push('wu=' + state.weightUnit);
    }
    return parts.join('&');
  }

  function clampInt(value, min, max, fallback) {
    var n = parseInt(value, 10);
    if (!isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  }

  // Parses both the full planner format and the legacy #drink=slug links used
  // by every drink page. Returns null when the hash is neither.
  function decodeState(hash) {
    var raw = String(hash || '').replace(/^#/, '');
    if (!raw) return null;
    var legacy = /^drink=([A-Za-z0-9-]+)$/.exec(raw);
    if (legacy) {
      return { legacyDrink: legacy[1] };
    }
    var params = {};
    raw.split('&').forEach(function (pair) {
      var kv = pair.split('=');
      if (kv.length === 2) params[kv[0]] = kv[1];
    });
    if (!params.d && !params.bt && !params.hl && !params.mod && !params.w) return null;
    var state = {
      drinks: [],
      bedtime: clampInt(params.bt, 0, 1439, DEFAULTS.bedtime),
      halfLife: DEFAULTS.halfLife,
      modifier: '',
      weight: 0,
      weightUnit: DEFAULTS.weightUnit
    };
    if (params.hl) {
      var hl = parseFloat(params.hl);
      if (isFinite(hl)) state.halfLife = Math.max(2, Math.min(10, hl));
    }
    if (params.mod && /^[a-z-]+$/.test(params.mod)) state.modifier = params.mod;
    if (params.w) {
      var w = parseFloat(params.w);
      if (isFinite(w) && w > 0) state.weight = Math.min(300, w);
    }
    if (params.wu === 'lbs') state.weightUnit = 'lbs';
    if (params.d) {
      params.d.split(',').forEach(function (entry) {
        var f = entry.split('.');
        if (f.length !== 4 || !/^[a-z0-9-]+$/.test(f[0])) return;
        state.drinks.push({
          slug: f[0],
          size: clampInt(f[1], 0, 20, 0),
          qty: clampInt(f[2], 1, 10, 1),
          minutes: clampInt(f[3], 0, 1439, 900)
        });
      });
    }
    return state;
  }

  var planner = {
    minutesUntil: minutesUntil,
    minutesToHHMM: minutesToHHMM,
    positions: positions,
    doseRemainingAt: doseRemainingAt,
    contributionsAtBedtime: contributionsAtBedtime,
    totalAtBedtime: totalAtBedtime,
    totalAt: totalAt,
    plannerCutoff: plannerCutoff,
    encodeState: encodeState,
    decodeState: decodeState,
    DEFAULTS: DEFAULTS
  };

  if (typeof module === 'object' && module.exports) module.exports = planner;
  root.CaffHalfLifePlanner = planner;
})(typeof window !== 'undefined' ? window : this);

// --- UI ---------------------------------------------------------------------
// Runs only on /half-life/ where the planner markup exists; the embed widget
// keeps the single-drink UI from half-life.js. The drink and size dropdowns
// are the main calculator's (renderBeverageOptions, renderSizeOptions and
// initSelectDropdown in script.js, which loads on every page).
(function () {
  'use strict';
  if (typeof document === 'undefined') return;

  var M = window.CaffHalfLife;
  var P = window.CaffHalfLifePlanner;
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var PREFS_KEY = 'caffeineCalculatorPreferences';
  var STATE_KEY = 'caffHalfLifePlanner';
  // Categorical palette for the per-drink curves; the bold total line keeps
  // the brand colour so it always stands out.
  var PALETTE = ['#3a6ea5', '#4f8c5a', '#8a5a9e', '#b0762a', '#4e8d8d', '#a8434e', '#7a6a53', '#c2a832'];

  var beverages = {};
  var els = {};
  var state = null;
  // The drink currently picked in the add-row, before it joins the list
  var pending = { slug: null, size: 0 };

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

  function nowMinutes() {
    var d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  }

  // --- state ----------------------------------------------------------------

  function defaultState() {
    return {
      drinks: [],
      bedtime: P.DEFAULTS.bedtime,
      halfLife: P.DEFAULTS.halfLife,
      modifier: '',
      weight: 0,
      weightUnit: 'kg'
    };
  }

  // Drops drinks whose slug or serving index the current database no longer
  // has — a shared link can outlive the exact menu it was built with.
  function validateState(s) {
    s.drinks = s.drinks.filter(function (d) {
      var bev = beverages[d.slug];
      if (!bev) return false;
      if (d.size >= bev.servings.length) d.size = 0;
      return true;
    });
    return s;
  }

  function loadSaved() {
    try {
      var saved = JSON.parse(localStorage.getItem(STATE_KEY) || 'null');
      if (saved && Array.isArray(saved.drinks)) {
        return validateState(Object.assign(defaultState(), saved));
      }
    } catch (e) { /* storage unavailable or corrupt: fall through to defaults */ }
    return null;
  }

  function persist() {
    try {
      localStorage.setItem(STATE_KEY, JSON.stringify(state));
    } catch (e) { /* storage unavailable: the plan just does not survive a reload */ }
  }

  function syncHash() {
    var encoded = P.encodeState(state);
    if (window.location.hash === '#' + encoded) return;
    // A fragment-only URL keeps the current path; no fragment clears the hash
    history.replaceState(null, '', encoded ? '#' + encoded : window.location.pathname + window.location.search);
  }

  function sortDrinks() {
    state.drinks.sort(function (a, b) { return a.minutes - b.minutes; });
  }

  function commit() {
    sortDrinks();
    persist();
    syncHash();
    render();
  }

  function drinkDose(d) {
    var serving = beverages[d.slug].servings[d.size];
    return servingCaffeine(serving) * d.qty;
  }

  function entries() {
    return state.drinks.map(function (d) {
      return { doseMg: drinkDose(d), minutes: d.minutes };
    });
  }

  function effectiveHalfLife() {
    if (state.modifier) {
      var option = els.modifierOptions.querySelector('[data-value="' + state.modifier + '"]');
      if (option && option.dataset.halfLife) return Number(option.dataset.halfLife);
    }
    return state.halfLife;
  }

  function weightKg() {
    if (!(state.weight > 0)) return 0;
    return state.weightUnit === 'lbs' ? state.weight * 0.453592 : state.weight;
  }

  // --- rendering ------------------------------------------------------------

  function render() {
    renderList();
    renderResults();
  }

  function renderList() {
    els.list.textContent = '';
    els.empty.hidden = state.drinks.length > 0;
    state.drinks.forEach(function (d, index) {
      var bev = beverages[d.slug];
      var serving = bev.servings[d.size];
      var row = document.createElement('div');
      row.className = 'hlp-item';

      var dot = document.createElement('span');
      dot.className = 'hlp-dot';
      dot.style.background = PALETTE[index % PALETTE.length];
      row.appendChild(dot);

      var name = document.createElement('div');
      name.className = 'hlp-item-name';
      name.textContent = bev.product;
      var detail = document.createElement('span');
      detail.className = 'hlp-item-detail';
      var sizeText = serving.label || (serving.size_oz ? serving.size_oz + ' fl oz' : '');
      detail.textContent = (d.qty > 1 ? d.qty + ' × ' : '') + sizeText + ' · ' + Math.round(drinkDose(d)) + ' mg';
      name.appendChild(detail);
      row.appendChild(name);

      var time = document.createElement('input');
      time.type = 'time';
      time.className = 'form-control form-control-sm hlp-item-time';
      time.value = P.minutesToHHMM(d.minutes);
      time.setAttribute('aria-label', 'Time you had ' + bev.product);
      (function (i) {
        time.addEventListener('change', function () {
          userTouched = true;
          state.drinks[i].minutes = M.toMinutes(time.value || '00:00');
          commit();
        });
      })(index);
      row.appendChild(time);

      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'hlp-remove';
      remove.setAttribute('aria-label', 'Remove ' + bev.product);
      remove.innerHTML = '<i data-lucide="x" aria-hidden="true"></i>';
      (function (i) {
        remove.addEventListener('click', function () {
          userTouched = true;
          state.drinks.splice(i, 1);
          commit();
        });
      })(index);
      row.appendChild(remove);

      els.list.appendChild(row);
    });
    if (window.renderIcons) window.renderIcons();
  }

  function renderResults() {
    var hl = effectiveHalfLife();
    els.halfLife.disabled = !!state.modifier;
    els.halfLifeValue.textContent = hl + ' h';

    if (!state.drinks.length) {
      els.resultMg.textContent = '–';
      els.resultWhen.textContent = '';
      els.resultDetail.textContent = '';
      els.resultSleep.textContent = '';
      els.resultCutoff.textContent = '';
      els.resultCutoffWhy.textContent = '';
      els.nowMg.textContent = '–';
      els.totalMg.textContent = '–';
      els.contrib.textContent = '';
      els.chart.textContent = '';
      els.table.textContent = '';
      return;
    }

    var ents = entries();
    var totalIntake = ents.reduce(function (sum, e) { return sum + e.doseMg; }, 0);
    var threshold = M.sleepThreshold(weightKg());
    var bedMinutes = state.bedtime;
    var totalAtBed = P.totalAtBedtime(ents, bedMinutes, hl);
    var contribs = P.contributionsAtBedtime(ents, bedMinutes, hl);
    var nowTotal = P.totalAt(ents, nowMinutes(), hl);

    els.resultMg.textContent = Math.round(totalAtBed) + ' mg';
    els.resultWhen.textContent = 'left at bedtime (' + clock(bedMinutes) + ')';
    var pct = totalIntake > 0 ? Math.round(totalAtBed / totalIntake * 100) : 0;
    var ranged = state.drinks.some(function (d) {
      return beverages[d.slug].servings[d.size].caffeine_mg == null;
    });
    els.resultDetail.textContent = totalIntake === 0 ? 'Your drinks have no caffeine.' :
      pct + '% of the ' + Math.round(totalIntake) + ' mg across your ' +
      (state.drinks.length === 1 ? 'drink' : state.drinks.length + ' drinks') + ', on ' +
      (/^8/.test(String(hl)) ? 'an ' : 'a ') + hl + '-hour half-life.' +
      (ranged ? ' Ranged figures count the top of the published range.' : '');

    els.nowMg.textContent = Math.round(nowTotal) + ' mg';
    els.totalMg.textContent = Math.round(totalIntake) + ' mg';

    var basis = weightKg() > 0
      ? Math.round(threshold) + ' mg (1.4 mg per kg at your weight)'
      : threshold + ' mg';
    els.resultSleep.textContent = (totalAtBed >= threshold ? 'Above ' : 'Below ') + basis +
      ', the single dose EFSA says may affect sleep in some adults when taken close to bedtime.';

    renderCutoff(ents, threshold, hl);
    renderContribs(contribs);
    drawChart(ents, hl, threshold);
    fillTable(ents, hl);
    scheduleTrack(totalIntake, totalAtBed, threshold);
  }

  function renderCutoff(ents, threshold, hl) {
    var cut = P.plannerCutoff(ents, state.bedtime, threshold, hl);
    var lastDrink = state.drinks[state.drinks.length - 1];
    var multi = state.drinks.length > 1;
    var dose = drinkDose(lastDrink);
    var product = beverages[lastDrink.slug].product;

    if (cut && cut.impossible) {
      els.resultCutoff.textContent = 'Your earlier drinks already leave ' + Math.round(cut.residualMg) +
        ' mg at bedtime — over the ' + Math.round(threshold) + ' mg sleep mark on their own.';
      els.resultCutoffWhy.textContent = 'Cutting the last drink will not be enough; the caffeine timing that matters most sits earlier in your day.';
      return;
    }
    if (!cut) {
      if (dose === 0) {
        els.resultCutoff.textContent = 'No cut-off needed: your last drink has no caffeine.';
        els.resultCutoffWhy.textContent = '';
      } else {
        els.resultCutoff.textContent = multi
          ? 'No cut-off needed for your last drink, even counting what the others leave behind.'
          : 'No cut-off needed for this drink.';
        els.resultCutoffWhy.textContent = 'At ' + Math.round(dose) + ' mg it already lands below ' +
          Math.round(threshold) + ' mg, the dose EFSA flags for sleep. Sensitive sleepers may still want a gap.';
      }
      return;
    }
    els.resultCutoff.textContent = 'Latest time for your ' + product + ': ' + clock(cut.minutes) + '.';
    var why = cut.rule === 'threshold'
      ? 'That is the ' + hoursText(cut.gapHours) + ' it takes ' + Math.round(dose) + ' mg to fall below ' +
        Math.round(threshold - cut.residualMg) + ' mg by bedtime'
      : 'That is the 6-hour gap Drake et al. recommend before bed';
    if (multi && cut.residualMg >= 1) {
      why += ', after setting aside the ' + Math.round(cut.residualMg) + ' mg your other ' +
        (state.drinks.length === 2 ? 'drink still has' : 'drinks still have') + ' in your system then';
    }
    why += '.';
    if (!multi && cut.rule === 'six-hours') {
      why = 'That is the 6-hour gap Drake et al. recommend before bed; ' + Math.round(dose) + ' mg falls below ' +
        Math.round(threshold) + ' mg in ' + hoursText(M.hoursToFallBelow(dose, threshold, hl)) + '.';
    }
    if (cut.gapHours >= 12) {
      why += ' A smaller size, or less of it, moves the cut-off later.';
    }
    els.resultCutoffWhy.textContent = why;
  }

  function renderContribs(contribs) {
    els.contrib.textContent = '';
    if (!state.drinks.length) return;
    var rows = state.drinks.map(function (d, i) {
      return { drink: d, mg: contribs[i], index: i };
    }).sort(function (a, b) { return b.mg - a.mg; });
    var max = rows.length ? rows[0].mg : 0;
    rows.forEach(function (row) {
      var li = document.createElement('li');
      var dot = document.createElement('span');
      dot.className = 'hlp-dot';
      dot.style.background = PALETTE[row.index % PALETTE.length];
      li.appendChild(dot);
      var text = document.createElement('span');
      var bev = beverages[row.drink.slug];
      text.innerHTML = '';
      var strong = document.createElement('strong');
      strong.textContent = Math.round(row.mg) + ' mg';
      text.appendChild(strong);
      text.appendChild(document.createTextNode(' at bedtime from ' + bev.product +
        ' (' + clock(row.drink.minutes) + ')' + (row.mg === max && row.mg >= 1 && rows.length > 1 ? ' — biggest contributor' : '')));
      li.appendChild(text);
      els.contrib.appendChild(li);
    });
  }

  // --- chart ----------------------------------------------------------------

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

  function drawChart(ents, hl, threshold) {
    var svg = els.chart;
    svg.textContent = '';
    var W = svg.clientWidth || 640, H = 260;
    var pad = { l: 44, r: 16, t: 16, b: 32 };
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);

    var minutes = ents.map(function (e) { return e.minutes; });
    var pos = P.positions(minutes, state.bedtime);
    var span = Math.min(24, Math.max(12, Math.ceil((pos.bedPos - pos.anchor) / 60 + 2)));

    // Peak of the summed curve sets the scale: totals can far exceed any dose
    var peak = 0;
    for (var pm = 0; pm <= span * 60; pm += 10) {
      peak = Math.max(peak, P.totalAt(ents, pos.anchor + pm, hl));
    }
    var step = niceStep(peak || 100);
    var yMax = Math.max(step, Math.ceil((peak || step) / step) * step);
    var x = function (mins) { return pad.l + (mins - pos.anchor) / 60 / span * (W - pad.l - pad.r); };
    var y = function (mg) { return H - pad.b - mg / yMax * (H - pad.t - pad.b); };

    var grid = svgEl('g', { class: 'hl-grid' }, svg);
    for (var v = 0; v <= yMax; v += step) {
      svgEl('line', { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v) }, grid);
      var t = svgEl('text', { x: pad.l - 6, y: y(v) + 4, 'text-anchor': 'end' }, grid);
      t.textContent = v;
    }
    var xStep = span > 16 ? 4 : 2;
    for (var hh = 0; hh <= span; hh += xStep) {
      var xt = svgEl('text', { x: x(pos.anchor + hh * 60), y: H - 10, 'text-anchor': 'middle' }, grid);
      xt.textContent = clock(pos.anchor + hh * 60).replace(':00', '');
    }

    if (threshold < yMax) {
      svgEl('line', { class: 'hl-threshold', x1: pad.l, x2: W - pad.r, y1: y(threshold), y2: y(threshold) }, svg);
      var tl = svgEl('text', { class: 'hl-ref-label', x: pad.l + 6, y: y(threshold) - 6 }, svg);
      tl.textContent = 'Sleep threshold ' + Math.round(threshold) + ' mg';
    }

    // Per-drink curves, thin, from each drink's intake time onwards
    if (state.drinks.length > 1) {
      ents.forEach(function (e, i) {
        var pts = [];
        for (var m = 0; m <= span * 60; m += 5) {
          var at = pos.anchor + m;
          if (at < e.minutes) continue;
          pts.push(x(at).toFixed(1) + ',' + y(P.doseRemainingAt(e.doseMg, e.minutes, at, hl)).toFixed(1));
        }
        svgEl('polyline', {
          class: 'hl-line-part',
          points: pts.join(' '),
          stroke: PALETTE[i % PALETTE.length]
        }, svg);
      });
    }

    // Total curve with area fill
    var pts = [];
    for (var tm = 0; tm <= span * 60; tm += 5) {
      var atM = pos.anchor + tm;
      pts.push(x(atM).toFixed(1) + ',' + y(P.totalAt(ents, atM, hl)).toFixed(1));
    }
    var area = ['M' + x(pos.anchor) + ',' + y(0), 'L' + pts.join(' L'), 'L' + x(pos.anchor + span * 60) + ',' + y(0), 'Z'];
    svgEl('path', { class: 'hl-area', d: area.join(' ') }, svg);
    svgEl('polyline', { class: 'hl-line', points: pts.join(' ') }, svg);

    // A dot where each drink enters
    state.drinks.forEach(function (d, i) {
      var e = ents[i];
      svgEl('circle', {
        class: 'hl-dot-intake',
        cx: x(e.minutes), cy: y(e.doseMg), r: 4,
        fill: PALETTE[i % PALETTE.length]
      }, svg);
    });

    // Bedtime line + total marker
    var bedTotal = P.totalAt(ents, pos.bedPos, hl);
    if (pos.bedPos - pos.anchor <= span * 60) {
      var bx = x(pos.bedPos);
      svgEl('line', { class: 'hl-bedtime', x1: bx, x2: bx, y1: pad.t, y2: H - pad.b }, svg);
      svgEl('circle', { class: 'hl-dot', cx: bx, cy: y(bedTotal), r: 5 }, svg);
      var bl = svgEl('text', { class: 'hl-ref-label', x: bx + 8, y: pad.t + 12 }, svg);
      bl.textContent = 'Bedtime: ' + Math.round(bedTotal) + ' mg';
      if (bx > W - 140) { bl.setAttribute('x', bx - 8); bl.setAttribute('text-anchor', 'end'); }
    }

    // "Now" line, only when it falls inside the plan's span
    var now = nowMinutes();
    if (now >= pos.anchor && now <= pos.anchor + span * 60) {
      var nx = x(now);
      svgEl('line', { class: 'hl-now', x1: nx, x2: nx, y1: pad.t, y2: H - pad.b }, svg);
      var nl = svgEl('text', { class: 'hl-ref-label hl-now-label', x: nx + 5, y: H - pad.b - 6 }, svg);
      nl.textContent = 'now';
    }

    // Crosshair + tooltip, on pointer and keyboard
    var cross = svgEl('line', { class: 'hl-cross', y1: pad.t, y2: H - pad.b, visibility: 'hidden' }, svg);
    var marker = svgEl('circle', { class: 'hl-dot', r: 4, visibility: 'hidden' }, svg);
    var tip = els.tooltip;
    var current = null;

    function show(atMinute) {
      var rel = Math.max(0, Math.min(span * 60, Math.round((atMinute - pos.anchor) / 15) * 15));
      var at = pos.anchor + rel;
      current = at;
      var mg = P.totalAt(ents, at, hl);
      cross.setAttribute('x1', x(at)); cross.setAttribute('x2', x(at));
      cross.setAttribute('visibility', 'visible');
      marker.setAttribute('cx', x(at)); marker.setAttribute('cy', y(mg));
      marker.setAttribute('visibility', 'visible');
      tip.querySelector('.hl-tip-value').textContent = Math.round(mg) + ' mg';
      tip.querySelector('.hl-tip-label').textContent = clock(at);
      tip.hidden = false;
      var rect = svg.getBoundingClientRect();
      var px = x(at) / W * rect.width;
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
      show(pos.anchor + (sx - pad.l) / (W - pad.l - pad.r) * span * 60);
    };
    svg.onpointerleave = hide;
    svg.onblur = hide;
    svg.onfocus = function () { show(current == null ? pos.bedPos : current); };
    svg.onkeydown = function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      show((current == null ? pos.anchor : current) + (e.key === 'ArrowRight' ? 15 : -15));
    };
    svg.setAttribute('aria-label', 'Caffeine in your system across the day: ' + Math.round(bedTotal) +
      ' mg left at bedtime, ' + clock(state.bedtime) + '. Use the left and right arrow keys to read values.');
  }

  function fillTable(ents, hl) {
    var tbody = els.table;
    tbody.textContent = '';
    var minutes = ents.map(function (e) { return e.minutes; });
    var pos = P.positions(minutes, state.bedtime);
    for (var h = 0; h <= 24; h += 2) {
      var at = pos.anchor + h * 60;
      var tr = document.createElement('tr');
      var td1 = document.createElement('td'), td2 = document.createElement('td');
      td1.textContent = clock(at) + (h ? ' (+' + h + ' h)' : '');
      td2.textContent = Math.round(P.totalAt(ents, at, hl)) + ' mg';
      tr.appendChild(td1); tr.appendChild(td2);
      tbody.appendChild(tr);
    }
  }

  // --- analytics (docs/analytics-events.md) ----------------------------------
  // Results are only sent after the visitor has touched an input, debounced to
  // catch the settled state rather than every keystroke.
  var userTouched = false;
  var trackTimer;
  function scheduleTrack(totalIntake, totalAtBed, threshold) {
    if (!userTouched) return;
    clearTimeout(trackTimer);
    trackTimer = setTimeout(function () {
      if (typeof trackEvent === 'function') {
        trackEvent('hl_complete', {
          drink: state.drinks.length === 1 ? state.drinks[0].slug : 'multiple',
          drinks_count: state.drinks.length,
          dose_mg: Math.round(totalIntake),
          bedtime_mg: Math.round(totalAtBed),
          sleep_status: totalAtBed >= threshold ? 'above' : 'below'
        });
      }
    }, 1200);
  }

  // --- inputs ----------------------------------------------------------------

  function selectPendingDrink(bev) {
    pending.slug = bev.slug;
    els.drinkText.textContent = bev.product;
    els.sizeOptions.textContent = '';
    renderSizeOptions(els.sizeOptions, bev, function (index, text) {
      pending.size = index;
      els.sizeText.textContent = text;
    });
    els.sizeButton.disabled = false;
    var index = Math.max(0, bev.servings.findIndex(function (s) { return s.default; }));
    pending.size = index;
    els.sizeText.textContent = els.sizeOptions.children[index].dataset.short;
  }

  function addDrink() {
    if (!pending.slug) return;
    userTouched = true;
    state.drinks.push({
      slug: pending.slug,
      size: pending.size,
      qty: Math.max(1, Math.min(10, parseInt(els.qty.value, 10) || 1)),
      minutes: M.toMinutes(els.time.value || '15:00')
    });
    // Next drink probably happens later: jump the time input to now
    var now = nowMinutes();
    els.time.value = P.minutesToHHMM(now - now % 5);
    commit();
  }

  function setModifier(option) {
    state.modifier = option.dataset.value || '';
    els.modifierText.textContent = option.textContent;
    commit();
  }

  function setWeightUnit(unit) {
    state.weightUnit = unit === 'lbs' ? 'lbs' : 'kg';
    els.unitButtons.forEach(function (b) {
      var on = b.dataset.hlUnit === state.weightUnit;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function copyLink() {
    var url = window.location.origin + window.location.pathname + '#' + P.encodeState(state);
    function done(ok) {
      els.shareText.textContent = ok ? 'Link copied' : 'Copy failed — copy the address bar instead';
      setTimeout(function () { els.shareText.textContent = 'Copy a link to this plan'; }, 2500);
      if (ok && typeof trackEvent === 'function') {
        trackEvent('hl_share_click', { drinks_count: state.drinks.length });
      }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(function () { done(true); }, function () { done(false); });
    } else {
      var area = document.createElement('textarea');
      area.value = url;
      document.body.appendChild(area);
      area.select();
      try {
        done(document.execCommand('copy'));
      } catch (e) {
        done(false);
      }
      document.body.removeChild(area);
    }
  }

  // --- init -------------------------------------------------------------------

  function initialState() {
    var decoded = P.decodeState(window.location.hash);
    if (decoded && decoded.legacyDrink) {
      // Drink pages deep-link here with #drink=<slug>: add that drink to the
      // saved plan (or a fresh one), skipping exact duplicates
      var base = loadSaved() || defaultState();
      if (beverages[decoded.legacyDrink] && !base.drinks.some(function (d) { return d.slug === decoded.legacyDrink; })) {
        var bev = beverages[decoded.legacyDrink];
        base.drinks.push({
          slug: bev.slug,
          size: Math.max(0, bev.servings.findIndex(function (s) { return s.default; })),
          qty: 1,
          minutes: 900
        });
      }
      return base;
    }
    if (decoded) return validateState(decoded);
    var saved = loadSaved();
    if (saved) return saved;
    var fresh = defaultState();
    var fallback = beverages['brewed-coffee'];
    if (fallback) {
      fresh.drinks.push({
        slug: fallback.slug,
        size: Math.max(0, fallback.servings.findIndex(function (s) { return s.default; })),
        qty: 1,
        minutes: 900
      });
    }
    return fresh;
  }

  function applyStateToInputs() {
    els.bedtime.value = P.minutesToHHMM(state.bedtime);
    els.halfLife.value = state.halfLife;
    if (state.weight > 0) els.weight.value = state.weight;
    setWeightUnit(state.weightUnit);
    var option = els.modifierOptions.querySelector('[data-value="' + state.modifier + '"]') ||
      els.modifierOptions.querySelector('[data-value=""]');
    els.modifierText.textContent = option.textContent;
    if (state.modifier && !option.dataset.halfLife) state.modifier = '';
  }

  function init() {
    els = {
      drinkButton: $('hlpDrinkButton'), drinkText: $('hlpDrinkButtonText'), drinkOptions: $('hlpDrinkOptions'),
      sizeButton: $('hlpSizeButton'), sizeText: $('hlpSizeButtonText'), sizeOptions: $('hlpSizeOptions'),
      qty: $('hlpQty'), time: $('hlpTime'), add: $('hlpAdd'),
      list: $('hlpList'), empty: $('hlpEmpty'),
      bedtime: $('hlBedtime'), weight: $('hlWeight'),
      halfLife: $('hlHalfLife'), halfLifeValue: $('hlHalfLifeValue'),
      modifierButton: $('hlModifierButton'), modifierText: $('hlModifierButtonText'), modifierOptions: $('hlModifierOptions'),
      unitButtons: Array.prototype.slice.call(document.querySelectorAll('[data-hl-unit]')),
      resultMg: $('hlResultMg'), resultWhen: $('hlResultWhen'), resultDetail: $('hlResultDetail'),
      resultSleep: $('hlResultSleep'), resultCutoff: $('hlResultCutoff'), resultCutoffWhy: $('hlResultCutoffWhy'),
      nowMg: $('hlpNowMg'), totalMg: $('hlpTotalMg'), contrib: $('hlpContrib'),
      chart: $('hlChart'), tooltip: $('hlTooltip'), table: $('hlTable'),
      share: $('hlpShare'), shareText: $('hlpShareText')
    };
    if (!els.drinkButton) return;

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
    if (!Object.keys(beverages).length) {
      els.drinkText.textContent = 'Could not load drinks';
      return;
    }

    renderBeverageOptions(els.drinkOptions, Object.keys(beverages).map(function (k) { return beverages[k]; }), function (bev) {
      selectPendingDrink(bev);
    });
    initSelectDropdown(els.drinkButton.closest('.custom-select-container'));
    initSelectDropdown(els.sizeButton.closest('.custom-select-container'));
    initSelectDropdown(els.modifierButton.closest('.custom-select-container'));
    els.drinkButton.disabled = false;

    state = initialState();

    // Prefill weight from the calculator's saved settings when the plan has none
    if (!(state.weight > 0)) {
      try {
        var prefs = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
        if (prefs && prefs.weight > 0) {
          state.weight = prefs.weight;
          state.weightUnit = prefs.weightUnit === 'lbs' ? 'lbs' : 'kg';
        }
      } catch (e) { /* storage unavailable: leave the field empty */ }
    }

    applyStateToInputs();

    // The add-row starts on the default drink too, time set to now
    selectPendingDrink(beverages['brewed-coffee'] || beverages[Object.keys(beverages)[0]]);
    var now = nowMinutes();
    els.time.value = P.minutesToHHMM(now - now % 5);

    els.add.addEventListener('click', addDrink);
    els.share.addEventListener('click', copyLink);

    Array.prototype.forEach.call(els.modifierOptions.querySelectorAll('.custom-select-option'), function (option) {
      option.addEventListener('click', function () { userTouched = true; setModifier(option); });
    });
    els.unitButtons.forEach(function (b) {
      b.addEventListener('click', function () { userTouched = true; setWeightUnit(b.dataset.hlUnit); commit(); });
    });

    els.bedtime.addEventListener('change', function () {
      userTouched = true;
      state.bedtime = M.toMinutes(els.bedtime.value || '23:00');
      commit();
    });
    els.halfLife.addEventListener('input', function () {
      userTouched = true;
      state.halfLife = Number(els.halfLife.value);
      commit();
    });
    els.weight.addEventListener('input', function () {
      userTouched = true;
      state.weight = parseFloat(els.weight.value) || 0;
      commit();
    });

    // A shared or hand-edited hash wins over the restored state
    window.addEventListener('hashchange', function () {
      var decoded = P.decodeState(window.location.hash);
      if (decoded && !decoded.legacyDrink) {
        state = validateState(decoded);
        applyStateToInputs();
        commit();
      }
    });

    var lastWidth = window.innerWidth;
    window.addEventListener('resize', function () {
      if (window.innerWidth === lastWidth) return;
      lastWidth = window.innerWidth;
      renderResults();
    });
    if (window.renderIcons) window.renderIcons();
    commit();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
