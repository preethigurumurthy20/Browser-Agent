// Privacy gateway: redact sensitive values before they reach logs, the panel or any export.
const FIELD = /pass(word|wd)|\botp\b|one.?time|\bcvv\b|\bcvc\b|card.?(number|no)|cc-|\bupi\b|aadh?aar|\bpan\b|\bpin\b|account.?(number|no)|\be-?mail\b|\b(?:tele|cell)?phone\b|\bmobile\b|\bcontact\b/i;
const PATTERNS = [
  [/\b[\w.+-]+@[\w-]+\.[\w.]+\b/g, '[email]'],
  [/\b(?:\d[ -]?){13,19}\b/g, '[card]'],
  [/\b\d{4}[ -]?\d{4}[ -]?\d{4}\b/g, '[id-number]'],
  [/(?:\+91[ -]?)?\b[6-9]\d{9}\b/g, '[phone]'],
  [/\b[A-Z]{5}\d{4}[A-Z]\b/g, '[pan]']
];
export const redactText = s => PATTERNS.reduce((t, [re, tag]) => t.replace(re, tag), s || '');
export const isSensitive = el =>
  el.attrs?.inputType === 'password' ||
  FIELD.test([el.label, el.attrs?.name, el.attrs?.id, el.attrs?.autocomplete, el.attrs?.inputType, el.attrs?.placeholder].join(' '));

export function sanitize(elements) {
  return elements.map(e => {
    const sensitive = ['input', 'dropdown'].includes(e.type) && isSensitive(e);
    return {
      ...e, sensitive,
      value: sensitive && (e.value || e.filled) ? '••••' : redactText(e.value),
      label: redactText(e.label), ocrText: redactText(e.ocrText), context: redactText(e.context)
    };
  });
}
