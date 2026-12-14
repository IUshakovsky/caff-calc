// Overdose situation checker: acute single-episode risk assessment.
// Harm-reduction design: risk zones + actions, never lethal-dose numbers,
// poison control contact always visible. Answers "I just had X - am I in
// danger?", not "how much is safe per day" (that is the main calculator).
// Uses shared custom-dropdown helpers from script.js.
(function () {
  'use strict';
  if (typeof document === 'undefined') return;

  var selected = { slug: null, dose: 0, weightUnit: 'kg', person: 'adult' };
  var els = {};
  function $(id) { return document.getElementById(id); }

  var DEFAULT_WEIGHT = { adult: 70, teen: 50, child: 30, pregnant: 70 };

  // Acute single-episode bands in mg/kg, per group. Derived from EFSA
  // single-dose guidance (~3 mg/kg for a 70 kg adult), FDA daily guidance,
  // and toxicology literature where serious effects become more likely in the
  // 15+ mg/kg acute range. Children shifted down; total-mg caps reflect
  // group-specific daily guidance (AAP teens 100 mg, ACOG pregnancy 200 mg).
  function assess(total, kg, person) {
    var mgKg = total / kg;
    var greenCap = { adult: 400, teen: 100, child: 45, pregnant: 200 }[person];

    if (person === 'child') {
      if (total >= 300 || mgKg >= 5) return 'red';
      if (mgKg >= 2.5) return 'orange';
      if (mgKg >= 1 || total > greenCap) return 'yellow';
      return 'green';
    }
    if (total >= 1200 || mgKg >= 15) return 'red';
    if (mgKg >= 6) return 'orange';
    if (mgKg >= 3 || total > greenCap) return 'yellow';
    return 'green';
  }

  var COPY = {
    green: {
      title: 'Unlikely to be dangerous',
      cls: 'success',
      icon: 'circle-check'
    },
    yellow: {
      title: 'Above single-dose guidance',
      cls: 'warning',
      icon: 'triangle-alert'
    },
    orange: {
      title: 'A heavy dose - call Poison Control for guidance',
      cls: 'danger-soft',
      icon: 'phone'
    },
    red: {
      title: 'Potentially dangerous - call Poison Control now',
      cls: 'danger',
      icon: 'phone'
    }
  };

  function actions(zone, person, total, extraMg) {
    var lines = [];
    if (zone === 'green') {
      lines.push('For most healthy people this amount passes without more than mild jitters. Skip further caffeine today, drink water, and eat something if your stomach feels off.');
      if (person === 'child') lines.push('Caffeine is not recommended for children under 12, but small accidental amounts like this are common and almost always harmless. Watch for unusual restlessness over the next few hours.');
      if (person === 'pregnant') lines.push('A single episode within this range is not considered an emergency in pregnancy. Mention it at your next appointment if you are unsure.');
      if (person === 'teen') lines.push('This is within a tolerable range, though regular daily amounts this size are above what pediatric guidance recommends for teens.');
    }
    if (zone === 'yellow') {
      lines.push('Expect possible restlessness, pounding heart, anxiety or stomach upset over the next 1-4 hours. These are unpleasant but usually not dangerous for healthy people.');
      lines.push('What helps: no more caffeine today, water, bland food, slow breathing, rest in a quiet place. Symptoms typically peak within 1-2 hours and ease over 4-6 hours.');
      if (person === 'child') lines.push('If the child becomes hyperactive, vomits, or complains of a racing heart, call Poison Control for guidance - it is free and confidential.');
    }
    if (zone === 'orange') {
      lines.push('This is a heavy dose even if you feel fine right now - caffeine peaks 1-2 hours after drinking, so the full effect may not have arrived yet.');
      lines.push('Call Poison Control at 1-800-222-1222 (US) or use webpoisoncontrol.org. It is free, confidential, staffed around the clock, and most caffeine cases are safely managed at home with their guidance. They are not law enforcement and nobody gets in trouble for calling.');
      lines.push('Meanwhile: no more caffeine, do not drive, have someone stay with you, sip water.');
    }
    if (zone === 'red') {
      lines.push('This dose reaches the range documented in serious toxicity cases. Call Poison Control at 1-800-222-1222 (US) now, even if you feel fine - peak effect may still be 1-2 hours away, and they will tell you whether you need to be seen.');
      lines.push('Do not wait for symptoms to decide. Do not drive yourself anywhere.');
      if (extraMg >= 200) lines.push('Concentrated caffeine (pills or powder) is involved in most severe overdose cases - mention exactly what it was when you call.');
    }
    return lines;
  }

  var RED_FLAGS = 'At any dose: chest pain, an irregular or racing heartbeat that does not settle, confusion, hallucinations, seizures, difficulty breathing, or uncontrollable vomiting mean emergency services (911 in the US) - not a calculator, not poison control, now.';

  function currentTotal() {
    var qty = Number(els.qty.value) || 1;
    var extra = Number(els.extra.value) || 0;
    return selected.dose * qty + Math.max(0, extra);
  }

  function weightKg() {
    var w = parseFloat(els.weight.value);
    if (!(w > 0)) return DEFAULT_WEIGHT[selected.person];
    return selected.weightUnit === 'lbs' ? w * 0.453592 : w;
  }

  function update() {
    var total = currentTotal();
    if (!selected.slug && total <= 0) {
      els.result.classList.add('d-none');
      return;
    }
    if (!(total > 0)) {
      els.result.classList.add('d-none');
      return;
    }
    var kg = weightKg();
    var zone = assess(total, kg, selected.person);
    var copy = COPY[zone];
    var mgKg = total / kg;
    var extraMg = Number(els.extra.value) || 0;
    var assumed = !(parseFloat(els.weight.value) > 0);

    els.zoneBanner.className = 'od-zone alert alert-' + copy.cls;
    els.zoneBanner.innerHTML = '<i data-lucide="' + copy.icon + '" class="me-2" aria-hidden="true"></i><strong>' + copy.title + '</strong>';
    els.zoneNumbers.textContent = Math.round(total) + ' mg total · ' + mgKg.toFixed(1).replace('.0', '') + ' mg per kg of body weight' + (assumed ? ' (typical weight of ' + kg + ' kg assumed - enter yours above for a precise figure)' : '');

    var list = actions(zone, selected.person, total, extraMg);
    els.zoneActions.innerHTML = list.map(function (t) { return '<li>' + t + '</li>'; }).join('');
    els.redFlags.textContent = RED_FLAGS;
    els.result.classList.remove('d-none');
    if (window.renderIcons) window.renderIcons();
    scheduleTrack(total);
  }

  // Result only exists after the visitor enters a dose, so every completion is
  // user-driven. Privacy: the person category and the risk zone are deliberately
  // NOT sent - they are health-adjacent (docs/analytics-events.md).
  var trackTimer;
  function scheduleTrack(total) {
    clearTimeout(trackTimer);
    trackTimer = setTimeout(function () {
      if (typeof trackEvent === 'function') {
        trackEvent('od_complete', {
          drink: selected.slug || 'none',
          dose_mg: Math.round(total)
        });
      }
    }, 1200);
  }

  function selectSize(index, text, doseMg) {
    selected.dose = doseMg;
    els.sizeText.textContent = text;
    update();
  }

  function selectDrink(bev) {
    selected.slug = bev.slug;
    els.drinkText.textContent = bev.product;
    els.sizeOptions.textContent = '';
    renderSizeOptions(els.sizeOptions, bev, function (index, text) {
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

  document.addEventListener('DOMContentLoaded', function () {
    if (!$('odDrinkButton')) return;
    els = {
      drinkButton: $('odDrinkButton'), drinkText: $('odDrinkButtonText'),
      drinkOptions: $('odDrinkOptions'), sizeButton: $('odSizeButton'),
      sizeText: $('odSizeButtonText'), sizeOptions: $('odSizeOptions'),
      qty: $('odQty'), extra: $('odExtra'), weight: $('odWeight'),
      result: $('odResult'), zoneBanner: $('odZoneBanner'),
      zoneNumbers: $('odZoneNumbers'), zoneActions: $('odZoneActions'),
      redFlags: $('odRedFlags')
    };

    var dataSelect = $('beverageData');
    if (!dataSelect) return;

    var beverages = Array.prototype.map.call(dataSelect.options, function (opt) {
      return JSON.parse(opt.dataset.bev);
    });
    renderBeverageOptions(els.drinkOptions, beverages, selectDrink);
    document.querySelectorAll('#odTool .custom-select-container').forEach(initSelectDropdown);
    els.drinkButton.disabled = false;
    els.drinkText.textContent = 'Choose a drink';
    if (window.renderIcons) window.renderIcons();

    els.qty.addEventListener('input', update);
    els.extra.addEventListener('input', update);
    els.weight.addEventListener('input', update);

    document.querySelectorAll('[data-od-person]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        document.querySelectorAll('[data-od-person]').forEach(function (b) { b.classList.remove('active'); });
        btn.classList.add('active');
        selected.person = btn.dataset.odPerson;
        update();
      });
    });
    document.querySelectorAll('[data-od-unit]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        document.querySelectorAll('[data-od-unit]').forEach(function (b) { b.classList.remove('active'); });
        btn.classList.add('active');
        selected.weightUnit = btn.dataset.odUnit;
        update();
      });
    });
  });
})();
