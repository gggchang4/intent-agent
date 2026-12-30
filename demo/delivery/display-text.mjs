// Accept untrusted prose in any language. Test a normalized copy for
// disclosures only. No assessment of intent, truth or authorization here.
const disclosures = [
  // Actual credential assignments or signed tokens.
  /(?:api[-_ ]?key|access[-_ ]?key|secret|token|password|passcode|cookie|session[-_ ]?id|user[-_ ]?ref)["']?\s*[:=]\s*\S/u,
  /\bbearer\s+[a-z0-9._~+/-]{3,}|\beyj[\w-]+\.[\w-]+\.[\w-]+/u,
  /(?:验证码|校验码|密码|口令|卡号|身份证号?|\botp\b)\s*[:=是为]?\s*(?:\p{Nd}[ -]?){4}/u,
  // Prefix boundaries matter for ordinary names containing the letters sk.
  /(?<![a-z0-9])(?:s[\s\p{P}]+k|sk[-_])(?:[\s\p{P}]*[a-z0-9]){8}/u,
  /(?<![a-z0-9])sk(?=[a-z0-9]{0,7}\d[a-z])[a-z0-9]{8}/u,
  // Concrete contact or identity data, not a generic field or a digit count.
  /[\w%+-]\s*@\s*[\w-]+(?:\s*\.\s*[\w-]+)+/u,
  /(?<!\d)(?:\+?86[ -]?)?1[3-9]\d(?:[ -]?\d){8}(?!\d)/u,
  /(?<!\d)\+\d{1,3}[ -]?\(?\d{2,4}\)?(?:[ -]?\d){6,10}(?!\d)/u,
  /(?<!\d)[1-9]\d{5}(?:19|20)\d\d(?:0[1-9]|1[012])(?:0[1-9]|[12]\d|3[01])\d{3}[\dx](?!\d)/u,
  /(?:路|街|巷|大道|胡同)\s*[\p{Nd}零〇一二三四五六七八九十]+\s*号/u
];

// Check the assignment boundary before accepting an unquoted CJK identifier.
// Do not confuse a field name in a longer clause with its value.
const words = new Intl.Segmenter('zh', { granularity: 'word' });
function assignedValue(text) {
  const fields = /(?:(密钥|令牌|密码|口令|验证码|校验码)|[账帐]号|姓名|微信号|地址|身份证号|护照号)["”']?\s*([:=是为])\s*([\p{L}\p{Nd}_]+|\S)/gu;
  for (const [, credential, delimiter, value] of text.matchAll(fields)) {
    if (/^["“'a-z0-9_]/u.test(value)) return true;
    const [op, id] = words.segment(delimiter + value);
    // A short personal identifier may be split into surname and given name.
    if (op.segment === delimiter && (credential || id?.segment === value || /^\p{Script=Han}{2,4}$/u.test(value)))
      return true;
  }
  return false;
}

export function displayText(value) {
  if (typeof value !== 'string' ||
      /[[\p{Cc}\p{Cs}\p{Cf}]--[\t\n\r\u200c\u200d]]/v.test(value)) return null;
  const text = value.trim();
  const scan = text.normalize('NFKC').toLowerCase().replace(/[\p{M}\u200c\u200d]/gu, '');
  if (!scan.trim() || disclosures.some(re => re.test(scan)) || assignedValue(scan)) return null;
  return text;
}
