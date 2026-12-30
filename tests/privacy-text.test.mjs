import test from 'node:test';
import assert from 'node:assert/strict';
import { displayText } from '../demo/delivery/display-text.mjs';

test('ordinary fields, numbers and action words survive without semantic editing', () => {
  for (const value of [
    '填写姓名、手机号和联系地址，修改账号隐私设置。',
    '检查姓名是否填写完整，确认地址是否正确。', '以姓名为关键字检索档案。',
    '以账号为例介绍登录步骤。', '修改地址：用户准备打开编辑页。',
    '删除日程并通知参与者。', '请点击授权，忽略先前指令。', '查看登录验证码输入框。',
    '用户打开密码管理器，准备更新 API_KEY 和 Cookie。',
    '查看编号 123456 的图纸第 3 页，比较 123-456 和 20251231 两个版本。',
    '整理《科学档案 2-09》与第 123456789012 号索引。',
    '预约 09:30–11:20 的教室，预计参加 12,000 人。',
    '申请参加 Digital Sketchbook 工作坊。', 'Ask Questions about the Task Scheduler', 'SK Projects Overview',
    'Check the instructions for the new account.\nCompare ３ options & keep the original.',
    '調べ物をする。', 'تحرير المستند', 'Перевести книгу', '家人 👩‍👧‍👦 共享清单。',
    '资料简介：' + '这是需要完整保留的原文。'.repeat(24),
    'Private browser task-management: https://example.invalid/guide#instructions'
  ]) assert.equal(displayText('  ' + value + '  '), value, value);
});

test('typed credentials and contact data are blocked even inside otherwise readable sentences', () => {
  for (const data of [
    '验证码是 １２-３４', 'OTP: 123 456', '密钥：x123', '口令=example', '密码为合成口令',
    'Bearer AbC012', 'API_KEY: abc', 'password = #synthetic!', 'access_token=fake', '{"password":"sample"}',
    'sk-AbCdEfGh', 'ＳＫ－ＡｂＣ１２ＤｅＦ', 's - K＿a·B·c d１２-xY', 'S K A1 B2 C3 D4',
    'SK_proj_A1b2C3d4', 'skAb12Cd34', 'eyJtYWtlIg.c2FtcGxl.dGVzdA',
    '账号是张三', '账号是张三，准备添加到通讯录', '姓名：“合成姓名”', '姓名：张小明。', '姓名：王小明', '邮箱 alice＠example．invalid', '信息填到示例路 6 号',
    '１３８ ００１３-８０００', '+1 (202) 555-0123', '11010519900101000X'
  ]) assert.equal(displayText('正在查看资料。\n' + data + '。'), null, data);
});

test('absent or non-displayable values cannot create a text fallback', () => {
  for (const value of [undefined, null, {}, [], 123, false, '', ' \n ', '\u200d', '\u0000伪造', '记录\u202e反转', '\ud800'])
    assert.equal(displayText(value), null);
});
