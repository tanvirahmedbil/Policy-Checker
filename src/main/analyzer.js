'use strict';
// Rule-based checker. Works offline. Pure functions so it can be unit-tested without Electron.

const SEVERITY_ORDER = ['none', 'low', 'medium', 'high', 'danger'];
const SEVERITY_POINTS = { low: 1, medium: 3, high: 6, danger: 10 };

function severityRank(s) {
  const i = SEVERITY_ORDER.indexOf(s);
  return i < 0 ? 0 : i;
}

function maxSeverity(list) {
  return list.reduce((acc, s) => (severityRank(s) > severityRank(acc) ? s : acc), 'none');
}

// Severity may be a string or { post, ad }. Region overrides only ever raise it.
function resolveSeverity(rule, contentType, region) {
  let sev = typeof rule.severity === 'string' ? rule.severity : (rule.severity && rule.severity[contentType]) || 'low';
  const regional = rule.regionSeverity && region && rule.regionSeverity[region];
  if (regional && severityRank(regional) > severityRank(sev)) sev = regional;
  return sev;
}

function appliesTo(rule, platform, contentType) {
  const platformOk = platform === 'both' || !rule.platforms || rule.platforms.includes(platform);
  const typeOk = !rule.contentTypes || rule.contentTypes.includes(contentType);
  return platformOk && typeOk;
}

function snippetAround(text, index, length) {
  const start = Math.max(0, index - 40);
  const end = Math.min(text.length, index + length + 40);
  return (start > 0 ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ').trim() + (end < text.length ? '…' : '');
}

function findMatches(rule, text) {
  const flags = rule.caseSensitive ? 'g' : 'gi';
  const matches = [];
  const seen = new Set();
  for (const pattern of rule.patterns || []) {
    let re;
    try {
      re = new RegExp(pattern, flags);
    } catch {
      continue; // a bad remote rule must never crash a check
    }
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m[0].length === 0) { re.lastIndex++; continue; }
      const key = m[0].toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        matches.push({ text: m[0], snippet: snippetAround(text, m.index, m[0].length) });
      }
      if (matches.length >= 8) return matches;
    }
  }
  return matches;
}

function platformLabel(platforms, selected) {
  if (selected !== 'both') return selected;
  if (!platforms || platforms.length !== 1) return 'both';
  return platforms[0];
}

/**
 * @param {object} input { text, platform: 'meta'|'google'|'both', contentType: 'post'|'ad', region, imageFlags: string[], adSettings: {minAge, healthAudience} }
 * @param {object} ruleset parsed rules.json
 */
function analyze(input, ruleset) {
  const text = String(input.text || '');
  const platform = input.platform || 'both';
  const contentType = input.contentType || 'post';
  const region = input.region || 'OTHER';
  const findings = [];
  const ruleById = Object.fromEntries((ruleset.rules || []).map((r) => [r.id, r]));

  for (const rule of ruleset.rules || []) {
    if (!appliesTo(rule, platform, contentType)) continue;
    const matches = findMatches(rule, text);
    if (!matches.length) continue;
    findings.push({
      source: 'rule',
      id: rule.id,
      title: rule.title,
      platform: platformLabel(rule.platforms, platform),
      severity: resolveSeverity(rule, contentType, region),
      policyName: rule.policy && rule.policy.name,
      policyUrl: rule.policy && rule.policy.url,
      evidence: matches.map((m) => m.snippet),
      matched: matches.map((m) => m.text),
      explanation: rule.note,
      fix: rule.fix,
    });
  }

  for (const flagId of input.imageFlags || []) {
    const check = (ruleset.imageChecks || []).find((c) => c.id === flagId);
    if (!check || !appliesTo(check, platform, contentType)) continue;
    const ref = check.ruleRef ? ruleById[check.ruleRef] : null;
    findings.push({
      source: 'image-checklist',
      id: check.id,
      title: check.title || (ref ? ref.title + ' (image)' : check.label),
      platform: platformLabel(check.platforms, platform),
      severity: resolveSeverity({ severity: check.severity, regionSeverity: ref && ref.regionSeverity }, contentType, region),
      policyName: (check.policy || (ref && ref.policy) || {}).name,
      policyUrl: (check.policy || (ref && ref.policy) || {}).url,
      evidence: [check.label],
      matched: [],
      explanation: check.note || (ref && ref.note),
      fix: check.fix || (ref && ref.fix),
    });
  }

  if (contentType === 'ad' && input.adSettings) {
    const checks = Object.fromEntries((ruleset.adSettingChecks || []).map((c) => [c.id, c]));
    const flagged = [];
    const minAge = Number(input.adSettings.minAge);
    if (Number.isFinite(minAge) && minAge > 0 && minAge < 18) flagged.push(['ad-age-under-18', `Minimum audience age is ${minAge}`]);
    if (input.adSettings.healthAudience) flagged.push(['ad-health-remarketing', 'Audience uses health-based interests or remarketing']);
    for (const [id, evidence] of flagged) {
      const c = checks[id];
      if (!c || !appliesTo(c, platform, contentType)) continue;
      findings.push({
        source: 'ad-settings', id: c.id, title: c.title, platform: platformLabel(c.platforms, platform),
        severity: c.severity, policyName: c.policy.name, policyUrl: c.policy.url,
        evidence: [evidence], matched: [], explanation: c.note, fix: c.fix,
      });
    }
  }

  findings.sort((a, b) => severityRank(b.severity) - severityRank(a.severity));
  return { findings, ...summarize(findings) };
}

function summarize(findings) {
  const counts = { low: 0, medium: 0, high: 0, danger: 0 };
  let points = 0;
  for (const f of findings) {
    if (counts[f.severity] !== undefined) counts[f.severity]++;
    points += SEVERITY_POINTS[f.severity] || 0;
  }
  const overall = maxSeverity(findings.map((f) => f.severity));
  const score = Math.min(100, points * 5); // 0 = clean, 100 = very risky
  return { overall, counts, score };
}

// Combine rule findings with AI findings into one report.
function mergeReports(ruleReport, aiReport) {
  if (!aiReport) return ruleReport;
  const findings = [...ruleReport.findings, ...aiReport.findings];
  findings.sort((a, b) => severityRank(b.severity) - severityRank(a.severity));
  const s = summarize(findings);
  if (aiReport.overall && severityRank(aiReport.overall) > severityRank(s.overall)) s.overall = aiReport.overall;
  return { findings, ...s, aiSummary: aiReport.summary, aiNotes: aiReport.notes || [] };
}

module.exports = { analyze, mergeReports, summarize, resolveSeverity, severityRank, maxSeverity, SEVERITY_ORDER };
