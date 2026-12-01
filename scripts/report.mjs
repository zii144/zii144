#!/usr/bin/env node
// Pairs AI message volume against GitHub contributions, week by week.
//
//   AI_USAGE_JSON=/tmp/viz.json node scripts/generate-ai-usage.mjs
//   AI_USAGE_JSON=/tmp/viz.json node scripts/report.mjs
//
// Nothing here is committed or rendered — it only prints. It exists because the
// interesting question is not how much either number moved but whether they
// moved together, and that comparison was being re-derived by hand every time,
// slightly differently each time.
//
// Two guards, both learned by getting it wrong:
//
//   The ratio is suppressed below MIN_MSGS messages in a window. Contributions
//   per thousand messages is meaningless when the denominator is small: a
//   two-day window with 270 messages produced "111 per 1k", and a window later
//   revised upward produced "4.8". Both were noise reported as signal.
//
//   A window ending within SETTLE_DAYS is marked provisional. GitHub credits a
//   commit on its authored date but only once it is pushed, so recent days keep
//   rising: one window read 212, then 289, then settled at 289. Revisions of
//   30-270% were seen inside the first few days and roughly 5-7% after five.

import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const JSON_PATH = process.env.AI_USAGE_JSON;
const MIN_MSGS = Number(process.env.REPORT_MIN_MSGS || 5000);
const SETTLE_DAYS = Number(process.env.REPORT_SETTLE_DAYS || 5);
const WEEKS = Number(process.env.REPORT_WEEKS || 8);

if (!JSON_PATH) {
  console.error(
    "Set AI_USAGE_JSON to the file generate-ai-usage.mjs wrote, e.g.\n" +
      "  AI_USAGE_JSON=/tmp/viz.json node scripts/generate-ai-usage.mjs\n" +
      "  AI_USAGE_JSON=/tmp/viz.json node scripts/report.mjs"
  );
  process.exit(1);
}

// Same approach as generate-stats.mjs: prefer an explicit token, else borrow
// the gh CLI's login. Never print it.
function resolveToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN.trim();
  try {
    return execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim();
  } catch {
    console.error(
      "No token. Either set GITHUB_TOKEN, or sign in once with: gh auth login"
    );
    process.exit(1);
  }
}

async function contributions() {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `bearer ${resolveToken()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      query: `query {
        viewer { contributionsCollection { contributionCalendar {
          weeks { contributionDays { date contributionCount } } } } }
      }`,
    }),
  });
  if (!res.ok) {
    console.error(`GitHub returned ${res.status}`);
    process.exit(1);
  }
  const body = await res.json();
  if (body.errors) {
    console.error(body.errors.map((e) => e.message).join("; "));
    process.exit(1);
  }
  const out = new Map();
  for (const w of body.data.viewer.contributionsCollection.contributionCalendar
    .weeks)
    for (const d of w.contributionDays) out.set(d.date, d.contributionCount);
  return out;
}

const localDay = (d) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
const TODAY = localDay(new Date());

// Monday-start windows, so a week reads as a working week rather than as
// whatever seven days happen to end today.
function mondays(n) {
  const d = new Date(TODAY + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); // back to Monday
  const out = [];
  for (let i = 0; i < n; i++) {
    const start = new Date(d);
    start.setUTCDate(start.getUTCDate() - 7 * (n - 1 - i));
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 6);
    out.push([localDay(start), localDay(end)]);
  }
  return out;
}

const daysBetween = (a, b) =>
  Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5);

const viz = JSON.parse(readFileSync(JSON_PATH, "utf8"));
const ai = viz.combined.counts;
const gh = await contributions();

const sum = (counts, a, b) => {
  let n = 0;
  for (const [k, v] of Object.entries(counts ?? {})) if (k >= a && k <= b) n += v;
  return n;
};
const sumMap = (map, a, b) => {
  let n = 0;
  for (const [k, v] of map) if (k >= a && k <= b) n += v;
  return n;
};

const nf = (n) => n.toLocaleString("en-US");
const pad = (s, w) => String(s).padStart(w);

console.log(
  `AI usage vs GitHub contributions · Monday weeks · through ${TODAY}\n`
);
console.log("week                      AI msgs  AI/day     GH  GH/day   GH per 1k");

for (const [a, b] of mondays(WEEKS)) {
  const msgs = sum(ai, a, b);
  const cont = sumMap(gh, a, b);
  const span = Math.min(7, daysBetween(a, TODAY) + 1); // a part-week divides by its own length
  if (span <= 0) continue;

  // Suppressed rather than printed-and-disclaimed: a number on the page gets
  // quoted later, however it was captioned.
  const ratio =
    msgs >= MIN_MSGS ? pad((cont / (msgs / 1000)).toFixed(1), 11) : pad("—", 11);

  const settling = daysBetween(b, TODAY) < SETTLE_DAYS;
  const mark = settling ? "  (provisional)" : "";
  const label = span < 7 ? `${a} – ${TODAY}` : `${a} – ${b}`;

  console.log(
    `${label.padEnd(24)} ${pad(nf(msgs), 8)} ${pad(Math.round(msgs / span), 7)} ` +
      `${pad(nf(cont), 6)} ${pad((cont / span).toFixed(1), 7)} ${ratio}${mark}`
  );
}

console.log(
  `\nRatio shown only at ≥ ${nf(MIN_MSGS)} messages in the window; ` +
    `windows ending within ${SETTLE_DAYS} days still rise as commits are pushed.`
);
