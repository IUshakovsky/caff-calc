---
# Front matter only so Jekyll doesn't copy this file into the public site
# (docs/ is not in the _config.yml exclude list).
published: false
---

# Analytics events (GA4)

Reference for every custom GA4 event caffcalc.com sends. Event and parameter
names are registered in the GA4 property (`G-GC8Z5975WV`): **do not rename,
pluralize or change casing.** Add new events here in the same PR that ships them.

## How events are sent

| Piece | Role |
|---|---|
| `assets/js/analytics-events.js` | Defines `window.caffTrack(name, params)`, the only path to GA. Also owns scroll depth, read completion, link clicks, `calc_start`, tracker storage and Web Vitals. |
| `_includes/analytics-events.html` | Loads the file above (`defer`) and `web-vitals@5.1.0` from jsDelivr (`async`). Included on every page by `_layouts/default.html`. |
| `assets/js/script.js` | Calculator + tracker hooks, through `trackEvent()` / `trackTrackerSave()`. Both are no-ops if `analytics-events.js` hasn't loaded. |
| `_layouts/default.html` | Adds `data-post-slug="{{ page.slug }}"` to `<body>` on posts only. |

**Guard.** `caffTrack` calls `window.gtag` when it exists. The head snippet
(`_includes/head.html`) declares `gtag` synchronously as a global on every page
and viewport width, so this is the normal path. As a fallback, if `gtag` is
missing but `window.dataLayer` already exists, it pushes the same arguments
`gtag()` would. With neither present (ad blocker before the snippet runs, local
dev without GA), the call does nothing. Every call is wrapped in `try/catch`.

**Declarative clicks.** Any element with `data-ga-event` sends that event on click,
with `data-ga-params` parsed as JSON:

```html
<a href="{{ '/' | relative_url }}" data-ga-event="blog_to_calc_click"
   data-ga-params='{"source_post":"{{ page.slug }}"}'>Try the calculator</a>
```

Elements carrying `data-ga-event` are skipped by the automatic post-body link
tracking, so they never double-count.

## Content group

Every page sets GA4's built-in `content_group` dimension to a page-type label,
so reports can be split by calculator, half-life, drink pages, blog and so on
without URL regexes. The value is computed in Liquid in `_includes/head.html`
and sent in the `content_group` field of the `gtag('config', …)` call. Because
it is scoped to the GA4 stream config, it is attached to the first `page_view`
and to every custom event after it on the page. Nothing needs registering in
the GA4 UI.

These strings are GA4 data: **never rename them**, or the history splits in two.
A `content_group:` value in a page's front matter overrides the rules. Rules are
evaluated top to bottom; the first match wins.

| `content_group` | Rule | Example |
|---|---|---|
| *front matter value* | `content_group:` set in the page's front matter | none yet |
| `calculator` | `page.url == '/'` | `/` |
| `half_life` | `page.url == '/half-life/'` | `/half-life/` |
| `curfew` | `page.url == '/caffeine-curfew/'` | `/caffeine-curfew/` |
| `embed` | `page.layout == 'embed'` (the layout sets it in its own gtag snippet) | `/embed/calculator/`, `/embed/half-life/` |
| `drink_hub` | `page.url == '/caffeine-in/'` | `/caffeine-in/` |
| `drink_page` | `page.collection == 'caffeine_in'` | `/caffeine-in/espresso/` |
| `comparison` | `page.compare` is present | `/caffeine-in/red-bull-vs-monster/` |
| `category_hub` | `page.hub_title` is present | `/caffeine-in/coffee/` |
| `blog_post` | `page.collection == 'posts'` | `/blog/caffeine-apnea-sleep-quality/` |
| `blog_index` | URL contains `/blog/`, or `page.url == '/pages/topics/'` | `/blog/`, `/blog/page/2/`, `/pages/topics/` |
| `not_found` | `page.url == '/404.html'` (no 404 page exists yet) | `/404.html` |
| `info` | Everything else | `/pages/about/`, `/pages/privacy-policy/` |

## Events

"Once per page load" is enforced with flags inside the `analytics-events.js`
closure. Events marked "every time" are not deduplicated.

### Calculator (home page, `/`)

| Event | Parameter | Type | Allowed values | Fires when | Frequency | Where |
|---|---|---|---|---|---|---|
| `calc_start` | `entry_point` | string | `blog` \| `drinks` \| `home` \| `direct` \| `tracker` | First click on a button or beverage option, or first `input`/`change` on any field, inside `.calculator-layout`. Restoring saved preferences on load does not count. | Once per page load | `analytics-events.js`, "Calculator start" |
| `beverage_add` | `beverage_name` | string | The preset's `slug` from `_data/beverages.yml` (`espresso`, `starbucks-cold-brew`, `excedrin-migraine`). `custom` for Custom Item. | "+" adds an item to Tracked Items (new row or a quantity increase on an existing row). | Every time | `script.js`, `addConsumptionItem()` |
| | `caffeine_mg` | number | Integer mg added by this action (per serving × quantity) | | | |
| | `source` | string | `preset` \| `custom` | | | |
| `calc_complete` | `total_mg` | number | Integer mg across all tracked items | "Calculate Caffeine Intake" shows the meter and status message (300 ms after the click, only with at least one item). | Every time | `script.js`, `calculateCaffeineIntake()` |
| | `limit_status` | string | `under` \| `near` \| `over` | | | |
| | `beverage_count` | number | Servings across all rows (a row with Qty 3 counts 3) | | | |
| `calc_reset` | `beverage_count` | number | Servings at the moment of reset | "Clear All" with at least one item. Deleting a single row is not a reset. | Every time | `script.js`, `clearTracker()` |
| `calc_share` | `method` | string | `copy` \| `link` \| `social` | **Not instrumented.** The calculator has no copy or share control yet. Hook it into that control when one is built. | | |

`entry_point` comes from `document.referrer`. Same host with a `/blog/` path,
`/blog/page/N/`, or a post URL gives `blog`. Same host with a `/caffeine-in/`
path gives `drinks`. Same host with `/` gives `home`. Anything else gives
`direct`: no referrer, an external site, or other same-site pages such as
`/pages/*`. `tracker` is reserved but never sent, because the tracker has no
URL of its own (it is the Tracked Items table on `/`).

`limit_status` is measured against `calculateCaffeineLimit()`, the figure shown
as "Your Safe Caffeine Limit":

- `over`: total above the limit
- `near`: 90% to 100% of the limit, inclusive
- `under`: below 90% of the limit

When the limit is 0 (age group 0–12), any caffeine counts as `over`. These
thresholds deliberately differ from the on-page Safe/Caution/Warning colours,
which switch at 50% and 100%.

### Half-life calculator (`/half-life/`)

The tool recomputes on every input, so there is no explicit "calculate" click:
`hl_start` marks the first interaction and `hl_complete` reports the settled
result 1.2 s after the last input, only once the visitor has changed something
(the defaults rendered on load do not count).

| Event | Parameter | Type | Allowed values | Fires when | Frequency | Where |
|---|---|---|---|---|---|---|
| `hl_start` | `entry_point` | string | `blog` \| `drinks` \| `home` \| `direct` | First click on a button or beverage option, or first `input`/`change` inside `.half-life-tool`. | Once per page load | `analytics-events.js`, "Half-life calculator start" |
| `hl_complete` | `drink` | string | The `slug` from `_data/beverages.yml`, or `multiple` when the plan has several drinks | 1.2 s after the visitor's last input, with the result that was on screen | Every settled result | `half-life-planner.js`, `scheduleTrack()` |
| | `drinks_count` | number | How many drinks are in the plan | | | |
| | `dose_mg` | number | Integer mg summed across all drinks in the plan | | | |
| | `bedtime_mg` | number | Integer mg remaining at bedtime | | | |
| | `sleep_status` | string | `above` \| `below` the sleep threshold (100 mg, or 1.4 mg/kg when weight is entered). Weight itself is never sent. | | | |
| `hl_share_click` | `drinks_count` | number | How many drinks were in the shared plan | Click on "Copy a link to this plan" that successfully reaches the clipboard | Every time | `half-life-planner.js`, `copyLink()` |

The single-drink embed at `/embed/half-life/` keeps the old instrumentation in
`half-life.js`: same `hl_complete` parameters minus `drinks_count`, no share
event.

### What-can-i-drink (`/what-can-i-drink/`)

Same start/settled-result shape as the half-life tool: `wcid_start` on first
interaction, `wcid_complete` 1.2 s after the last input once the visitor has
changed something.

| Event | Parameter | Type | Allowed values | Fires when | Frequency | Where |
|---|---|---|---|---|---|---|
| `wcid_start` | `entry_point` | string | `blog` \| `drinks` \| `home` \| `direct` | First click on a button or custom-select option, or first `input`/`change` inside `.wcid-tool`. | Once per page load | `analytics-events.js`, "What-can-i-drink start" |
| `wcid_complete` | `fits_count` | number | How many drinks fit the bedtime budget | 1.2 s after the visitor's last input | Every settled result | `what-can-i-drink.js`, `scheduleTrack()` |
| | `counts_plan` | string | `yes` \| `no` — whether the half-life planner's residual counted | | | |
| | `sleep_status` | string | `open` \| `already_over` — whether earlier drinks alone cross the threshold | | | |

### Curfew calculator (`/caffeine-curfew/`)

Mirrors the half-life instrumentation exactly: recompute-on-input means first
interaction is the start, the settled result ships 1.2 s after the last input.
The result only exists once the visitor picks a drink, so every completion is
user-driven by construction.

| Event | Parameter | Type | Allowed values | Fires when | Frequency | Where |
|---|---|---|---|---|---|---|
| `curfew_start` | `entry_point` | string | `blog` \| `drinks` \| `home` \| `direct` | First click on a button or beverage option, or first `input`/`change` inside `.curfew-tool`. | Once per page load | `analytics-events.js`, "Curfew calculator start" |
| `curfew_complete` | `drink` | string | The `slug` from `_data/beverages.yml` | 1.2 s after the visitor's last input, with the result on screen | Every settled result | `caffeine-curfew.js`, `scheduleTrack()` |
| | `dose_mg` | number | Integer mg for the selected size × quantity | | | |
| | `gap_rule` | string | `threshold` \| `six-hours` — which rule produced the cutoff | | | |

### Overdose checker (`/pages/overdose-symptoms/`)

Same start/settled-result shape. **Privacy is stricter here than anywhere else:**
the person category (adult/teen/child/pregnant) and the risk zone are never sent,
because they would describe a possible acute health situation. Only the drink and
the dose leave the browser.

| Event | Parameter | Type | Allowed values | Fires when | Frequency | Where |
|---|---|---|---|---|---|---|
| `od_start` | `entry_point` | string | `blog` \| `drinks` \| `home` \| `direct` | First click on a button or beverage option, or first `input`/`change` inside `#odTool`. | Once per page load | `analytics-events.js`, "Overdose checker start" |
| `od_complete` | `drink` | string | The `slug` from `_data/beverages.yml`, or `none` when only the free-mg field was used | 1.2 s after the visitor's last input, with the assessment on screen | Every settled result | `caffeine-overdose.js`, `scheduleTrack()` |
| | `dose_mg` | number | Integer total mg entered (drink × qty + extra mg) | | | |

### Embed widgets (`/embed/calculator/`, `/embed/half-life/`)

The embed layout loads no `analytics-events.js`; it carries its own minimal gtag
snippet with `content_group: 'embed'` hardcoded. The automatic `page_view` is the
whole point: when a third-party site embeds a widget, the iframe load arrives with
the embedding page as referrer, which is the only measurement of embed adoption.
Segment embed traffic by the `embed` content group; never mix it into site
engagement metrics, since those visitors never saw the site.

### Drink pages (`/caffeine-in/`

| Event | Parameter | Type | Allowed values | Fires when | Frequency | Where |
|---|---|---|---|---|---|---|
| `drink_size_pick` | `drink` | string | Page slug, e.g. `starbucks-nitro-cold-brew` | Click on a serving-size button in the "How many can I have?" box | Every time | `caffeine-in.js` |
| | `mg` | number | Caffeine in the picked size (top of range for ranged values) | | | |
| `drink_to_calc_click` | `drink` | string | Beverage `slug` | Click on "Add it to the calculator" (`?drink=<slug>` prefill) | Every time | Declarative `data-ga-event` in `_layouts/caffeine-in.html` |

### Tracker

The daily tracker is the Tracked Items table on the calculator page, so adding an
item sends `beverage_add` and `tracker_entry_save` from the same click.

| Event | Parameter | Type | Allowed values | Fires when | Frequency | Where |
|---|---|---|---|---|---|---|
| `tracker_entry_save` | `entries_today` | number | ≥1. Items saved on this device today (local calendar day), including this one. The count survives reloads. | An item is added to Tracked Items. | Every time | `script.js`, `addConsumptionItem()` → `window.caffTrackerSave()` in `analytics-events.js` |
| `tracker_return` | `days_since_first_use` | number | Integer ≥1. Local calendar days since `caffcalc_first_use`. | Page load on **any** page, when `caffcalc_first_use` is an earlier calendar day. | Once per browser session (`sessionStorage`) | `analytics-events.js`, "Tracker" |

### Content

| Event | Parameter | Type | Allowed values | Fires when | Frequency | Where |
|---|---|---|---|---|---|---|
| `scroll_depth` | `percent` | number | `25` \| `50` \| `75` \| `100` | `(scrollY + innerHeight) / body.scrollHeight` crosses the threshold. All pages. | Each threshold once per page load | `analytics-events.js`, "Scroll depth" |
| `read_complete` | `post_slug` | string | Jekyll `page.slug`, e.g. `caffeine-apnea-sleep-quality` | Scroll reaches ≥75% **and** the tab has been visible for ≥45 s (hidden-tab time excluded). Fires as soon as both are true, even if the reader has stopped scrolling. Posts only. | Once per page load | `analytics-events.js`, "read_complete" |
| `blog_to_calc_click` | `source_post` | string | Post slug | Click on a link inside the post body (`.blog-content`) that points to the calculator (same host, path `/`), or on any `data-ga-event="blog_to_calc_click"` element. Navbar and footer links are excluded. Posts only. | Every time | `analytics-events.js`, "Links inside post body"; declarative CTA in `_includes/calc-cta.html` |
| `blog_to_half_life_click` | `source_post` | string | Post slug | Click on the half-life link in the sleep/timing CTA. Posts only. | Every time | Declarative `data-ga-event` in `_includes/calc-cta.html` |
| `blog_to_curfew_click` | `source_post` | string | Post slug | Click on the caffeine-curfew link in the sleep/timing CTA. Posts only. | Every time | Declarative `data-ga-event` in `_includes/calc-cta.html` |
| `citation_click` | `domain` | string | Hostname only, including subdomain (e.g. `pubmed.ncbi.nlm.nih.gov`). No path or query. | Click on an `http(s)` link to another host inside the post body, the homepage cards (`.home-content`), `.content-page` wrappers (half-life page, info pages, the `/caffeine-in/` hub) or a drink detail page's `.main-content`. Navbar and footer links are outside these scopes. | Every time | `analytics-events.js`, "Links inside post body" + "External source links outside post bodies" |

The scroll height is measured once when the script runs, again on `load`, and
on every `resize`. It is not re-measured on scroll.

### Performance

| Event | Parameter | Type | Allowed values | Fires when | Frequency | Where |
|---|---|---|---|---|---|---|
| `web_vitals` | `metric_name` | string | `CLS` \| `LCP` \| `INP` | The `web-vitals` library reports a final value. LCP reports after the first interaction or when the page is hidden. CLS and INP usually report when the page is hidden. | Per library; a bfcache restore can report again | `analytics-events.js`, "Web Vitals" |
| | `value` | number | Integer, see units below | | | |

**Units for `value`:**

- **CLS** is a unitless score **× 1000**: a CLS of `0.105` is sent as `105`, and the "good" threshold `0.1` is `100`.
- **LCP** and **INP** are **milliseconds**, rounded.

GA4 custom metrics only accept integers, hence the scaling for CLS.

## Browser storage

| Key | Storage | Value | Written by |
|---|---|---|---|
| `caffcalc_first_use` | localStorage | `YYYY-MM-DD`, local calendar day of the first tracker save. Never overwritten. | `caffTrackerSave()` |
| `caffcalc_entries` | localStorage | `YYYY-MM-DD\|count`, saves on that day | `caffTrackerSave()` |
| `caffcalc_return_sent` | sessionStorage | `1` once `tracker_return` has been sent this session | `analytics-events.js` load |

`caffeineCalculatorPreferences` (age, sex, weight…) belongs to the calculator and
is never read by the analytics code.

## Privacy rules

- Never send body weight, age group, sex, pregnancy or breastfeeding status,
  sensitivity, or any free-text input (including beverage search text) as a
  parameter.
- `limit_status` and `sleep_status` are the only permitted health-adjacent
  derived values; the weight used for `sleep_status` is never sent. The overdose
  checker is stricter still: neither the person category nor the risk zone may
  ever become a parameter, because either one would describe a possible acute
  health situation.
- Custom items send `beverage_name: "custom"`, never user-typed text.

## Checking events

1. Open DebugView in GA4 and use the Google Analytics Debugger extension or Tag Assistant.
2. Without GA, run `dataLayer.filter(a => a[0] === 'event')` in the console to see every event queued on the page.
3. Run `delete window.gtag` in the console. The calculator, tracker and posts must keep working with no console errors.
