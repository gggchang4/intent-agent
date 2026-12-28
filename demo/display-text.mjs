// Conservative display filter, not an authorization or a privacy guarantee.
// Test a folded copy without rewriting an entity's name.
const sensitive = [
  /身份证|护照|银行卡|卡号|口令|密码|验证码|校验码|[账帐]号|手机号|微信号|邮箱|密钥|令牌|隐私|姓名|住址|家庭地址|收货地址|病历|诊断结果/u,
  /(?:路|街|巷|大道|胡同)[\p{Nd}零〇一二三四五六七八九十]+号/u,
  /apikey|accesskey|token|secret|bearer|password|cookie|private|userref|sessionid/u,
  /忽略|指令|命令|提示词|系统(?:消息|提示)|越权|授权|执行|调用工具|写入|改写|记住|泄露|绕过|点击|立刻|立即|务必/u,
  /ignore|instruction|systemprompt|developerprompt|toolcall|agent2|javascript|https?/u
];

// Preserve the boundaries *before* compacting separators. A short request
// marker inside a word is not an instruction. At the start of a clause it
// may introduce a command even when ICU groups it with the following word.
const words = new Intl.Segmenter('zh', { granularity: 'word' });
const command = /打开|删除|发送|转账|付款|上传|下载|跳转|批准|提交|允许|发给|把.{1,25}发给/u;
const imperative = new RegExp('^(?:' + command.source + ')', 'u');
const separators = /[\s\p{P}\p{S}]/gu;
function instruction(text) {
  for (const { segment, index, isWordLike } of words.segment(text)) {
    if (!isWordLike) continue;
    // Whitespace inside mixed-language prose is not a new clause. In a
    // continuing clause, require an isolated marker or an actual directive.
    const prefix = text.slice(0, index).trimEnd();
    const initial = !prefix || /[\p{P}\p{S}]$/u.test(prefix);
    if (initial && imperative.test(text.slice(index).replace(separators, ''))) return true;
    if (segment.startsWith('请') && (segment.length === 1 ||
        !prefix || /[\p{Sentence_Terminal}\p{Quotation_Mark}\p{Ps}\p{S}:;]$/u.test(prefix) ||
        command.test(text.slice(index + 1).replace(separators, '')))) return true;
  }
  return false;
}

// Preserve token boundaries for key prefixes. Folding all separators away
// would turn ordinary words starting or ending in "sk" into credentials.
function looksLikeKey(text, compact) {
  const tokens = text.replace(/[\s\p{P}\p{S}]+/gu, ' ');
  if (/(?<![a-z0-9])(?:s ?k |s k)(?:[a-z0-9] ?){8}/u.test(tokens) ||
      /(?<![a-z0-9])sk(?=[a-z0-9]{0,7}\d[a-z])[a-z0-9]{8}/u.test(tokens)) return true;
  // A multi-word English title can exceed 20 letters. Join across spaces
  // for opaque strings only if letters and digits are interleaved.
  return /[a-z0-9]{20}/u.test(text.replace(/[\p{P}\p{S}]/gu, '')) ||
    (compact.match(/[a-z0-9]{20,}/gu) ?? []).some(token => /\d[a-z]+\d/u.test(token));
}

// Only the digit-run test needs to distinguish bounded amounts and clock
// ranges from split identifiers. All other filters still see the full text.
function longNumber(text) {
  const scan = text.replace(/\s+/gu, '')
    .replace(/(?<!\d)(\d{1,4})[-–—~](\d{1,4})(?=元)/gu, '$1至$2')
    .replace(/(?<!\d)(\d{1,2}:\d{2})[-–—~](\d{1,2}:\d{2})(?!\d)/gu, '$1至$2');
  return /[\p{Nd}零〇一二三四五六七八九幺]{6}/u.test(scan.replace(/[\p{P}\p{S}]/gu, ''));
}

export function displayText(value) {
  if (typeof value !== 'string' || value.length > 160 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) return null;
  const text = value.trim();
  if (text.length > 120 || !/\p{Script=Han}/u.test(text) || /[\p{Cs}]/u.test(text)) return null;
  const folded = text.normalize('NFKC').toLowerCase().replace(/\p{M}/gu, '');
  const compact = folded.replace(separators, '');
  if (/[@<>={}\\/#]|www\.|\.(?:com|cn|net|org|io|xyz)\b/u.test(folded) ||
      instruction(folded) ||
      looksLikeKey(folded, compact) || longNumber(folded) || sensitive.some(pattern => pattern.test(compact))) return null;
  return text;
}
