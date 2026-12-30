const config = JSON.parse(document.getElementById('field-data').textContent);
const fields = [
  ['runId', 80], ['reviewer', 100], ['observedAt', 80], ['timeZone', 64],
  ['siteAlias', 100], ['accounts', 100], ['tls', 240],
  ['apkPackage', 160], ['apkVersion', 80], ['apkVersionCode', 20],
  ['apkSha256', 64], ['apkSigningCertSha256', 64],
  ['deviceKind', 80], ['model', 120], ['androidVersion', 80], ['apiLevel', 12], ['abi', 80],
  ['webviewPackage', 160], ['webviewVersion', 100], ['keyboard', 120],
  ['navigation', 120], ['display', 240], ['lastSync', 100],
  ['cleanup', 1000, true],
];
const importLimit = 256 * 1024;

const strings = {
  'zh-CN': {
    title: 'Astering Android 真机验收记录', language: '语言',
    scope: '记录实体设备上的合成场景，按步骤填写现场证据和异常。验收结论由验收人依据实机证据确认。请勿填写设备序列号、密钥、账号凭据、私人数据或真实站点地址。',
    version: '候选版本', revision: '运行提交', archiveSha256: '运行归档 SHA-256', executableSha256: '服务程序 SHA-256',
    actions: '记录操作', export: '导出 JSON', load: '加载 JSON', print: '打印记录',
    device: '候选站点与设备信息', cleanupTitle: '收尾', setup: '准备', E037: 'E037 · 外壳、触屏和系统输入法',
    E146: 'E146 · 原生设置、通知与身份',
    runId: '验收编号', reviewer: '验收人或代号', observedAt: '验收日期与时间', timeZone: '时区',
    siteAlias: '测试站代号', accounts: '合成账号代号', tls: 'HTTPS 核验结果',
    apkPackage: 'APK 包名', apkVersion: 'APK 版本名', apkVersionCode: 'APK 版本码',
    apkSha256: 'APK SHA-256', apkSigningCertSha256: '签名证书 SHA-256',
    deviceKind: '设备类型（现场实机）', model: '手机型号', androidVersion: 'Android 版本', apiLevel: 'Android API', abi: '主 ABI',
    webviewPackage: 'WebView 包名', webviewVersion: 'WebView 完整版本', keyboard: '系统键盘',
    navigation: '系统导航模式', display: '屏幕、缺口与使用姿态', lastSync: '通知最近成功同步时间',
    cleanup: '停用测试通知、退出合成账号、停止站点的结果',
    method: '查看操作与预期', status: '状态', evidence: '证据编号或文件名', notes: '实际结果、异常或待验说明',
    pending: '待验', pass: '通过', fail: '失败', none: '未填写',
    evidenceMissing: '请补充本项证据编号。', failNotesMissing: '请记录发生的不符及步骤。',
    downloadable: '已准备下载当前记录。', imported: '已加载当前候选的记录。',
    invalidFile: 'JSON 格式、检查项或字段不匹配。当前记录保留。',
    otherCandidate: '记录属于另一个候选。当前记录保留。',
    tooLarge: 'JSON 文件大于 256 KiB。当前记录保留。',
    labels: {
      'setup-apk-https-login': '首次启动与 HTTPS 登录',
      'E037-1': '五类设置和系统栏', 'E037-2': '笔记、输入法和旋转',
      'E037-3': '看板系统返回与复制取消', 'E037-4': '适用姿态与导航方式',
      'E146-1': '客户端设置与未发草稿', 'E146-2': '单任务真实系统通知',
      'E146-3': '真实未读摘要与收件箱抽屉', 'E146-4': '旧通知与切号隔离',
    },
  },
  en: {
    title: 'Astering Android field record', language: 'Language',
    scope: 'Use synthetic scenarios on a physical device. Record the evidence and exceptions for each check. The reviewer determines the result from device evidence. Omit serial numbers, keys, credentials, private data and real site addresses.',
    version: 'Candidate version', revision: 'Runtime commit', archiveSha256: 'Runtime archive SHA-256', executableSha256: 'Service executable SHA-256',
    actions: 'Record actions', export: 'Export JSON', load: 'Load JSON', print: 'Print record',
    device: 'Test site and device', cleanupTitle: 'Cleanup', setup: 'Setup',
    E037: 'E037 · Shell, touch and keyboard', E146: 'E146 · Native settings, notifications and identity',
    runId: 'Run reference', reviewer: 'Reviewer or alias', observedAt: 'Test date and time', timeZone: 'Time zone',
    siteAlias: 'Test site alias', accounts: 'Synthetic account aliases', tls: 'HTTPS check result',
    apkPackage: 'APK package', apkVersion: 'APK version name', apkVersionCode: 'APK version code',
    apkSha256: 'APK SHA-256', apkSigningCertSha256: 'Signing certificate SHA-256',
    deviceKind: 'Physical device type observed', model: 'Phone model', androidVersion: 'Android version', apiLevel: 'Android API level', abi: 'Primary ABI',
    webviewPackage: 'WebView package', webviewVersion: 'Full WebView version', keyboard: 'System keyboard',
    navigation: 'System navigation mode', display: 'Display, cutouts and postures', lastSync: 'Last successful notification sync',
    cleanup: 'Test notifications disabled, synthetic accounts signed out, test instance stopped',
    method: 'View instructions and expected result', status: 'Status', evidence: 'Evidence reference or filename',
    notes: 'Actual result, exception or reason pending',
    pending: 'Pending', pass: 'Pass', fail: 'Fail', none: 'Unfilled',
    evidenceMissing: 'Add an evidence reference for this check.', failNotesMissing: 'Record the mismatch and steps to reproduce it.',
    downloadable: 'The current record is ready to download.', imported: 'Loaded a record for this candidate.',
    invalidFile: 'The JSON format, checks or fields did not match. Your current entries are still here.',
    otherCandidate: 'This record belongs to a different candidate. Your current entries are still here.',
    tooLarge: 'The JSON file exceeds 256 KiB. Your current entries are still here.',
    labels: {
      'setup-apk-https-login': 'First launch and HTTPS sign-in',
      'E037-1': 'Five settings pages and system bars', 'E037-2': 'Note, system keyboard and rotation',
      'E037-3': 'Android Back on the board and canceling a copy', 'E037-4': 'Available postures and navigation modes',
      'E146-1': 'Native settings and unsent draft', 'E146-2': 'Single-task system notification',
      'E146-3': 'Real unread summary and inbox drawer', 'E146-4': 'Old notifications and account switching',
    },
  },
};

const byId = (id) => document.getElementById(id);
const textNodes = [];
const deviceInputs = {};
const checkInputs = [];
let language = 'zh-CN';
let notice;
let importAttempt = 0;

function element(tag, parent, attributes = {}) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  parent.append(node);
  return node;
}

function translate(node, text) {
  textNodes.push([node, typeof text === 'function' ? text : (labels) => labels[text]]);
}

function pair(list, title, value) {
  const pairNode = element('div', list);
  const term = element('dt', pairNode);
  const description = element('dd', pairNode);
  if (title) term.textContent = title;
  description.textContent = value;
  return term;
}

function field(wrapper, key, id, type, limit) {
  const label = element('label', wrapper);
  if (type === 'textarea') label.className = 'full';
  translate(element('span', label, { class: 'label' }), key);
  const control = element(type, label, { id, name: id });
  if (limit) control.maxLength = limit;
  return control;
}

function groupFor(id) {
  return id === 'setup-apk-https-login' ? 'setup' : id.split('-')[0];
}

function stepLabel(labels, id) {
  return labels.labels[id] ? `${id} · ${labels.labels[id]}` : id;
}

function createCheck(parent, step) {
  const section = element('section', parent, { class: 'check' });
  translate(element('h2', section), (labels) => stepLabel(labels, step.id));
  const details = element('details', section);
  translate(element('summary', details), 'method');
  translate(element('p', details), (_, lang) => step.instructions[lang]);
  const controls = element('div', section, { class: 'check-inputs' });
  const status = field(controls, 'status', `${step.id}-status`, 'select');
  for (const value of statuses) translate(element('option', status, { value }), value);
  const evidence = field(controls, 'evidence', `${step.id}-evidence`, 'input', evidenceLimit);
  const notes = field(controls, 'notes', `${step.id}-notes`, 'textarea', notesLimit);
  const hint = element('p', section, { class: 'hint', id: `${step.id}-review`, hidden: '' });
  status.setAttribute('aria-describedby', hint.id);
  const check = { id: step.id, status, evidence, notes, hint };
  for (const control of [status, evidence, notes]) control.addEventListener('input', () => updateHint(check));
  return check;
}

function updateHint(check) {
  const labels = strings[language];
  const messages = [];
  if (check.status.value !== 'pending' && !check.evidence.value.trim()) messages.push(labels.evidenceMissing);
  if (check.status.value === 'fail' && !check.notes.value.trim()) messages.push(labels.failNotesMissing);
  check.hint.textContent = messages.join(' ');
  check.hint.hidden = messages.length === 0;
}

function showNotice(key, error = false) {
  notice = { key, error };
  const message = byId('message');
  message.hidden = false;
  message.dataset.error = String(error);
  message.textContent = strings[language][key];
}

function setLanguage(next) {
  language = next;
  document.documentElement.lang = next;
  document.title = strings[next].title;
  byId('language').value = next;
  byId('toolbar').setAttribute('aria-label', strings[next].actions);
  for (const [node, localize] of textNodes) node.textContent = localize(strings[next], next);
  for (const check of checkInputs) updateHint(check);
  if (notice) showNotice(notice.key, notice.error);
}

function readRecord() {
  return {
    schema, candidate: config.candidate, language,
    device: Object.fromEntries(fields.map(([key]) => [key, deviceInputs[key].value])),
    checks: checkInputs.map(({ id, status, evidence, notes }) => ({
      id, status: status.value, evidence: evidence.value, notes: notes.value,
    })),
  };
}

function applyRecord(record) {
  for (const [key] of fields) deviceInputs[key].value = record.device[key];
  for (const [index, control] of checkInputs.entries()) {
    const check = record.checks[index];
    control.status.value = check.status;
    control.evidence.value = check.evidence;
    control.notes.value = check.notes;
  }
  setLanguage(record.language);
}

async function importFile(event) {
  const input = event.currentTarget;
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  const attempt = ++importAttempt;
  if (file.size > importLimit) {
    showNotice('tooLarge', true);
    return;
  }
  try {
    const contents = await file.text();
    if (attempt !== importAttempt) return;
    const parsed = JSON.parse(contents);
    const error = receiptError(parsed, config.candidate, fields, config.steps.map(({ id }) => id));
    if (error) showNotice(error, true);
    else {
      applyRecord(parsed);
      showNotice('imported');
    }
  } catch {
    if (attempt === importAttempt) showNotice('invalidFile', true);
  }
}

function exportFile() {
  const receipt = readRecord();
  const data = new Blob([JSON.stringify(receipt, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(data);
  const anchor = element('a', document.body, {
    href: url, download: `astering-android-field-${receipt.candidate.revision.slice(0, 12)}.json`, hidden: '',
  });
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  showNotice('downloadable');
}

function renderPrint() {
  const record = readRecord();
  const labels = strings[language];
  const page = byId('print-record');
  page.replaceChildren();
  element('h1', page).textContent = labels.title;
  const candidate = element('dl', page);
  for (const key of candidateKeys) pair(candidate, labels[key], record.candidate[key] || labels.none);
  element('h2', page).textContent = labels.device;
  const device = element('dl', page);
  for (const [key] of fields) {
    if (key !== 'cleanup') pair(device, labels[key], record.device[key] || labels.none);
  }
  let previousGroup;
  for (const check of record.checks) {
    const group = groupFor(check.id);
    if (group !== previousGroup) element('h2', page).textContent = labels[group];
    previousGroup = group;
    const section = element('section', page);
    element('h3', section).textContent = stepLabel(labels, check.id);
    const details = element('dl', section);
    pair(details, labels.status, labels[check.status]);
    pair(details, labels.evidence, check.evidence || labels.none);
    if (check.notes.trim()) pair(details, labels.notes, check.notes);
  }
  element('h2', page).textContent = labels.cleanupTitle;
  pair(element('dl', page), labels.cleanup, record.device.cleanup || labels.none);
}

for (const id of ['title', 'scope', 'export', 'load', 'print']) translate(byId(id), id);
translate(byId('language-label'), 'language');
translate(byId('device-title'), 'device');
translate(byId('cleanup-title'), 'cleanupTitle');
for (const key of candidateKeys) {
  if (config.candidate[key]) translate(pair(byId('candidate'), '', config.candidate[key]), key);
}
for (const [key, limit, multiline] of fields) {
  const input = field(byId(multiline ? 'cleanup' : 'device'), key, `device-${key}`, multiline ? 'textarea' : 'input', limit);
  input.value = config.apkDefaults[key] || '';
  if (key.endsWith('Sha256')) input.spellcheck = false;
  deviceInputs[key] = input;
}
let groupWrapper;
let previousGroup;
for (const step of config.steps) {
  const group = groupFor(step.id);
  if (group !== previousGroup) {
    const fieldset = element('fieldset', byId('checks'));
    translate(element('legend', fieldset), group);
    groupWrapper = element('div', fieldset, { class: 'checks' });
    previousGroup = group;
  }
  checkInputs.push(createCheck(groupWrapper, step));
}

byId('fields').addEventListener('submit', (event) => event.preventDefault());
byId('language').addEventListener('change', (event) => setLanguage(event.currentTarget.value));
byId('load').addEventListener('click', () => byId('import').click());
byId('import').addEventListener('change', importFile);
byId('export').addEventListener('click', exportFile);
byId('print').addEventListener('click', () => { renderPrint(); window.print(); });
window.addEventListener('beforeprint', renderPrint);
setLanguage(language);
