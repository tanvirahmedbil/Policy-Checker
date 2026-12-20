'use strict';
// Optional AI review with Claude. Catches context the keyword rules miss and can read images.
const Anthropic = require('@anthropic-ai/sdk');

const SEVERITIES = ['low', 'medium', 'high', 'danger'];

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['overall_risk', 'summary', 'violations', 'notes'],
  properties: {
    overall_risk: { type: 'string', enum: ['none', ...SEVERITIES] },
    summary: { type: 'string' },
    violations: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'platform', 'severity', 'policy_name', 'policy_url', 'evidence', 'explanation', 'fix'],
        properties: {
          title: { type: 'string' },
          platform: { type: 'string', enum: ['meta', 'google', 'both'] },
          severity: { type: 'string', enum: SEVERITIES },
          policy_name: { type: 'string' },
          policy_url: { type: 'string' },
          evidence: { type: 'string' },
          explanation: { type: 'string' },
          fix: { type: 'string' },
        },
      },
    },
    notes: { type: 'array', items: { type: 'string' } },
  },
};

const SYSTEM_PROMPT = `You are a compliance reviewer for an aesthetic / cosmetic treatment clinic (injectables, fillers, skin, laser, body contouring, weight management). You check social media posts and paid ads against Meta (Facebook/Instagram) and Google (Google Ads, Google Business Profile, YouTube) policies.

Severity scale:
- low: unlikely to be rejected, but weakens delivery or is poor practice.
- medium: may be rejected, restricted or reported; should be fixed.
- high: likely to be rejected / removed, or may lead to account restrictions.
- danger: clear breach that risks account suspension or breaks the law in the clinic's region (e.g. promoting prescription-only medicines to the public, targeting minors).

Rules for your review:
- Organic posts are judged against Community Standards and local law; paid ads against the stricter Advertising Standards / Ads policies. Say which applies.
- Consider the clinic's region for local law (e.g. UK/EU/Australia ban advertising prescription-only medicines such as botulinum toxin to the public; in Bangladesh the Drugs and Cosmetics Act 2023 restricts medicine advertising without DGDA approval).
- Content may be in Bangla (Bengali), English or a mix. Review it in its own language, quote evidence in the original words, and write explanations and fixes in English (give a suggested rewrite in the same language as the post).
- Skin whitening / fairness claims count as negative self-perception and are a common issue in South Asia.
- Quote the exact words or describe the exact part of the image in "evidence".
- Only report real issues. If the content is fine, return an empty violations list and overall_risk "none".
- Give a concrete rewrite or fix for each violation.
- Use the official policy page URLs given in the reference material when one fits. Do not invent URLs; if unsure, use the closest official page from the list.
- "notes" are short extra tips (e.g. targeting settings to use, disclaimers to add, things to check on the landing page).`;

function buildReference(ruleset, policySnapshots) {
  const lines = ['# Built-in policy rules (summary)'];
  for (const r of ruleset.rules || []) {
    lines.push(`- ${r.title} [${(r.platforms || []).join('/')}] — ${r.policy ? r.policy.name + ' (' + r.policy.url + ')' : ''}: ${r.note}`);
  }
  if (policySnapshots && policySnapshots.length) {
    lines.push('', '# Latest downloaded official policy text');
    for (const s of policySnapshots) {
      lines.push('', `## ${s.name} — ${s.url} (downloaded ${s.fetchedAt})`, s.text);
    }
  }
  return lines.join('\n');
}

/**
 * @param {object} opts { apiKey, model, effort, input, ruleset, policySnapshots, images: [{mediaType, data}] }
 */
async function aiReview(opts) {
  const { apiKey, model, effort, input, ruleset, policySnapshots, images } = opts;
  const client = new Anthropic({ apiKey, timeout: 180000 });

  const content = [];
  for (const img of images || []) {
    content.push({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } });
  }
  const adSettings = input.contentType === 'ad' && input.adSettings
    ? `\nAd audience minimum age: ${input.adSettings.minAge || 'not set'}\nAudience uses health interests / remarketing: ${input.adSettings.healthAudience ? 'yes' : 'no'}`
    : '';
  content.push({
    type: 'text',
    text: `Review this ${input.contentType === 'ad' ? 'PAID AD' : 'ORGANIC POST'} for platform: ${input.platform === 'both' ? 'Meta and Google' : input.platform}.
Clinic region: ${input.region || 'not specified'}${adSettings}
Images attached: ${(images || []).length}

Content text:
"""
${input.text || '(no text)'}
"""`,
  });

  const response = await client.beta.messages.create({
    model: model || 'claude-opus-5-5',
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    thinking: { type: 'adaptive' },
    output_config: { effort: effort || 'medium', format: { type: 'json_schema', schema: OUTPUT_SCHEMA } },
    system: [
      { type: 'text', text: SYSTEM_PROMPT },
      // Reference material is stable between checks, so cache it.
      { type: 'text', text: buildReference(ruleset, policySnapshots), cache_control: { type: 'ephemeral' } },
    ],
    messages: [{ role: 'user', content }],
  });

  if (response.stop_reason === 'refusal') {
    throw new Error('The AI reviewer declined this request. The rule-based results are still shown.');
  }
  if (response.stop_reason === 'max_tokens') {
    throw new Error('The AI review was cut off before it finished. Try again, or lower the effort setting.');
  }
  const textBlock = response.content.find((b) => b.type === 'text');
  if (!textBlock) throw new Error('The AI reviewer returned no result.');
  const parsed = JSON.parse(textBlock.text);

  return {
    overall: parsed.overall_risk,
    summary: parsed.summary,
    notes: parsed.notes,
    model: response.model,
    findings: parsed.violations.map((v, i) => ({
      source: 'ai',
      id: `ai-${i}`,
      title: v.title,
      platform: v.platform,
      severity: v.severity,
      policyName: v.policy_name,
      policyUrl: v.policy_url,
      evidence: [v.evidence],
      matched: [],
      explanation: v.explanation,
      fix: v.fix,
    })),
  };
}

module.exports = { aiReview, OUTPUT_SCHEMA, buildReference };
