'use strict';
const test = require('node:test');
const assert = require('node:assert');
const ruleset = require('../data/rules.json');
const { analyze, mergeReports, resolveSeverity } = require('../src/main/analyzer');
const { normalizeText, lineDiff, isNewerVersion } = require('../src/main/policyMonitor');
const { OUTPUT_SCHEMA } = require('../src/main/aiAnalyzer');

const ids = (r) => r.findings.map((f) => f.id);

test('every rule pattern is a valid regex and has policy, note and fix', () => {
  for (const r of ruleset.rules) {
    assert.ok(r.policy && r.policy.url && r.note && r.fix, r.id);
    for (const p of r.patterns) new RegExp(p, 'i');
  }
});

test('Botox ad in the UK is danger', () => {
  const r = analyze({ text: 'Botox special this week!', platform: 'meta', contentType: 'ad', region: 'UK' }, ruleset);
  const f = r.findings.find((x) => x.id === 'rx-botox-brand');
  assert.equal(f.severity, 'danger');
  assert.equal(r.overall, 'danger');
});

test('Botox ad in the US is high (region does not raise it)', () => {
  const r = analyze({ text: 'Botox special', platform: 'meta', contentType: 'ad', region: 'US' }, ruleset);
  assert.equal(r.findings.find((x) => x.id === 'rx-botox-brand').severity, 'high');
});

test('personal attributes only apply to Meta ads', () => {
  const text = 'Tired of your wrinkles? Get rid of your double chin.';
  assert.ok(ids(analyze({ text, platform: 'meta', contentType: 'ad' }, ruleset)).includes('personal-attributes'));
  assert.ok(!ids(analyze({ text, platform: 'meta', contentType: 'post' }, ruleset)).includes('personal-attributes'));
  assert.ok(!ids(analyze({ text, platform: 'google', contentType: 'ad' }, ruleset)).includes('personal-attributes'));
});

test('before/after is low in posts, high in ads', () => {
  const text = 'Amazing before and after from last week';
  assert.equal(analyze({ text, platform: 'both', contentType: 'post' }, ruleset).findings.find((f) => f.id === 'before-after-text').severity, 'low');
  assert.equal(analyze({ text, platform: 'both', contentType: 'ad' }, ruleset).findings.find((f) => f.id === 'before-after-text').severity, 'high');
});

test('guarantees, safety claims and pressure tactics are caught', () => {
  const r = analyze({ text: 'Guaranteed results, 100% safe with no side effects. 50% off today only!', platform: 'both', contentType: 'ad', region: 'US' }, ruleset);
  for (const id of ['guaranteed-results', 'safety-claims', 'aggressive-pricing']) assert.ok(ids(r).includes(id), id);
});

test('GLP-1 promotion is danger in ads', () => {
  const r = analyze({ text: 'Semaglutide skinny jabs now available', platform: 'google', contentType: 'ad' }, ruleset);
  assert.equal(r.findings.find((f) => f.id === 'rx-weightloss-injections').severity, 'danger');
});

test('clean, compliant copy has no findings', () => {
  const r = analyze({ text: 'Book a consultation with our registered nurse to discuss skin treatments that suit you. Results vary.', platform: 'both', contentType: 'ad', region: 'UK' }, ruleset);
  assert.deepEqual(ids(r), []);
  assert.equal(r.overall, 'none');
  assert.equal(r.score, 0);
});

test('image checklist and under-18 targeting produce findings', () => {
  const r = analyze({ text: '', platform: 'meta', contentType: 'ad', imageFlags: ['img-body-zoom'], adSettings: { minAge: 16 } }, ruleset);
  assert.ok(ids(r).includes('img-body-zoom'));
  assert.ok(ids(r).includes('ad-age-under-18'));
  assert.equal(r.overall, 'danger');
});

test('editorial caps rule is case sensitive', () => {
  assert.ok(ids(analyze({ text: 'BOOK NOW!!', platform: 'google', contentType: 'ad' }, ruleset)).includes('editorial-caps'));
  assert.ok(!ids(analyze({ text: 'book now', platform: 'google', contentType: 'ad' }, ruleset)).includes('editorial-caps'));
});

test('mergeReports takes the higher overall risk and keeps AI notes', () => {
  const rule = analyze({ text: 'hello', platform: 'both', contentType: 'post' }, ruleset);
  const merged = mergeReports(rule, { overall: 'medium', summary: 's', notes: ['n'], findings: [{ source: 'ai', id: 'ai-0', title: 't', platform: 'meta', severity: 'medium', evidence: ['x'] }] });
  assert.equal(merged.overall, 'medium');
  assert.equal(merged.findings.length, 1);
  assert.deepEqual(merged.aiNotes, ['n']);
});

test('resolveSeverity handles string and object forms', () => {
  assert.equal(resolveSeverity({ severity: 'low' }, 'ad'), 'low');
  assert.equal(resolveSeverity({ severity: { post: 'low', ad: 'high' } }, 'ad'), 'high');
  assert.equal(resolveSeverity({ severity: 'high', regionSeverity: { UK: 'medium' } }, 'ad', 'UK'), 'high');
});

test('policy monitor helpers', () => {
  assert.equal(normalizeText('  a   b \n\n Accept all cookies\nc '), 'a b\nc');
  const d = lineDiff('one\ntwo', 'one\nthree');
  assert.deepEqual([d.added, d.removed], [['three'], ['two']]);
  assert.ok(isNewerVersion('2026.12.21', '2026.12.20'));
  assert.ok(isNewerVersion('2027.1.1', '2026.12.20'));
  assert.ok(!isNewerVersion('2026.2.1', '2026.12.20'));
});

test('AI output schema requires every property (structured outputs)', () => {
  const item = OUTPUT_SCHEMA.properties.violations.items;
  assert.deepEqual([...item.required].sort(), Object.keys(item.properties).sort());
  assert.equal(item.additionalProperties, false);
});

test('Bangla Botox ad in Bangladesh is danger', () => {
  const r = analyze({ text: 'এই সপ্তাহে বোটক্স অফার! ৩০% ছাড়', platform: 'meta', contentType: 'ad', region: 'BD' }, ruleset);
  assert.equal(r.findings.find((x) => x.id === 'rx-botox-brand').severity, 'danger');
  assert.ok(ids(r).includes('aggressive-pricing'));
});

test('Bangla guarantee, safety and before/after claims are found', () => {
  const r = analyze({ text: 'গ্যারান্টি সহ ফলাফল, ১০০% নিরাপদ, পার্শ্বপ্রতিক্রিয়া নেই। আগে ও পরে দেখুন', platform: 'both', contentType: 'post' }, ruleset);
  for (const id of ['guaranteed-results', 'safety-claims', 'before-after-text']) assert.ok(ids(r).includes(id), id);
});

test('skin whitening is medium in posts, high in ads, in English and Bangla', () => {
  assert.equal(analyze({ text: 'Get fairer skin with our whitening drip', platform: 'meta', contentType: 'post' }, ruleset).findings.find((f) => f.id === 'skin-whitening').severity, 'medium');
  assert.equal(analyze({ text: 'ত্বক ফর্সা করুন মাত্র ৩ সেশনে', platform: 'meta', contentType: 'ad' }, ruleset).findings.find((f) => f.id === 'skin-whitening').severity, 'high');
});
