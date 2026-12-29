"""Parse narrowly scoped Android evidence and run the .78 UI acceptance sequence."""

import re
from time import monotonic, sleep
from xml.etree import ElementTree

PACKAGE = 'space.tcymc.astering'
ORIGIN = 'https://127.0.0.1:8443'
MARKER = 'Astering lab / HTTPS ready'
LOGIN = 'lumen'
PROJECT = 'Device acceptance project'
TASK = 'Device acceptance task'
DETAIL = 'Acceptance note visible only in this task'
CONNECT = ('Confirm and connect', '确认并连接')
ADDRESS = ('Astering server address', 'Astering 服务器地址')
CONFIRM = ('Trust and connect to this server?', '信任并连接此服务器？')
ERROR = ('Could not open Astering. Check your connection and try again.', '暂时无法打开 Astering，请检查网络后重试。')
ACCOUNT = ('Account and display', '账户与显示')


class Refused(Exception):
    """Fixed, redactable error. Never initialize with process output."""


def transport(output, expected):
    rows = [r.split() for r in output.splitlines() if r.strip() and r != 'List of devices attached']
    if len(rows) != 1 or len(rows[0]) < 3 or rows[0][:2] != [expected, 'device']:
        raise Refused('expected exactly one authorized and online device')
    ids = [r.partition(':')[2] for r in rows[0][2:] if re.fullmatch(r'transport_id:[1-9]\d*', r)]
    if len(ids) != 1:
        raise Refused('device transport cannot be verified')
    return ids[0]


def owner(output):
    if re.findall(r'UserInfo\{(\d+):', output) != ['0']:
        raise Refused('device must contain only the owner user')


def provider(output):
    values = re.findall(r'Current WebView package \(name, version\):\s*\(([\w.]+), ([\d.]+)\)', output)
    if len(values) != 1:
        raise Refused('system WebView package or version unavailable')
    return dict(zip(('package', 'version'), values[0]))


def activity_pid(output):
    if not re.fullmatch(r'[1-9]\d*\s*', output):
        raise Refused('cannot establish a single foreground app process')
    return output.strip()


def apk_path(output):
    if not re.fullmatch(r'package:/data/app/[\w./=~+-]+/base\.apk\s*', output):
        raise Refused('installed APK path did not identify a single base APK')
    path = output.strip().removeprefix('package:')
    if any(part in ('', '.', '..') for part in path.split('/')[1:]):
        raise Refused('installed APK path is invalid')
    return path


def elements(xml):
    if len(xml) > 1024 * 1024 or '<!DOCTYPE' in xml or '<!ENTITY' in xml:
        raise Refused('unexpected UI hierarchy format')
    try:
        hierarchy = ElementTree.fromstring(xml)
    except ElementTree.ParseError:
        raise Refused('UI hierarchy not readable') from None
    if hierarchy.tag != 'hierarchy':
        raise Refused('expected Android UI hierarchy')
    return [dict(n.attrib) for n in hierarchy.iter('node') if n.get('package') == PACKAGE]


def text_is(*choices):
    return lambda n: n.get('text') in choices or n.get('content-desc') in choices


def contains(*parts):
    return lambda n: all(part in n.get('text', '') for part in parts)


def editable(node):
    return node.get('class') == 'android.widget.EditText' and node.get('enabled') == 'true'


def clickable(node):
    return node.get('clickable') == 'true' and node.get('enabled') == 'true'


def center(node):
    bound = re.fullmatch(r'\[(\d+),(\d+)\]\[(\d+),(\d+)\]', node.get('bounds', ''))
    if not bound:
        raise Refused('control bounds unavailable')
    x1, y1, x2, y2 = map(int, bound.groups())
    if not (x1 < x2 <= 16384 and y1 < y2 <= 16384):
        raise Refused('control is outside the visible display')
    return (x1 + x2) // 2, (y1 + y2) // 2


class Journey:
    def __init__(self, device, stage, timeout=30):
        self.device = device
        self.stage = stage
        self.timeout = timeout

    def find(self, predicate, *, action=False, absent=False):
        until = monotonic() + self.timeout
        while monotonic() <= until:
            nodes = self.device.hierarchy()
            if any(text_is(*ERROR)(n) for n in nodes):
                raise Refused('native site error appeared')
            matches = [n for n in nodes if predicate(n) and (not action or clickable(n) or editable(n))]
            if absent and not matches:
                if not nodes:
                    raise Refused('expected foreground app hierarchy after Android Back')
                return None
            if matches and not absent and (not action or len(matches) == 1):
                return matches[0]
            if len(matches) > 1 and action:
                raise Refused('multiple controls matched the intended action')
            sleep(0.35)
        raise Refused('expected UI checkpoint unavailable')

    def tap(self, predicate):
        self.device.tap(*center(self.find(predicate, action=True)))

    def diagnostic(self):
        self.stage('blank-native-address')
        address = self.find(lambda n: editable(n) and n.get('content-desc') in ADDRESS, action=True)
        if address.get('text', '') not in ('', 'https://your-server.example', 'https://你的服务器域名'):
            raise Refused('native server input was already populated')
        self.device.tap(*center(address))
        self.find(lambda n: editable(n) and n.get('content-desc') in ADDRESS and n.get('focused') == 'true')
        self.device.type_text(ORIGIN)
        self.device.hide_keyboard()
        self.find(lambda n: editable(n) and n.get('text') == ORIGIN)
        self.tap(text_is(*CONNECT))
        self.stage('exact-origin-confirmation')
        self.find(text_is(*CONFIRM))
        self.find(lambda n: n.get('text', '').splitlines()[:1] == [ORIGIN])
        self.tap(text_is(*CONNECT))
        self.stage('visible-diagnostic-marker')
        self.find(text_is(MARKER))

    def application(self, password):
        self.stage('candidate-sign-in')
        self.find(text_is('Sign in', '登录工作台'))
        username = lambda n: editable(n) and n.get('password') != 'true'
        secret = lambda n: editable(n) and n.get('password') == 'true'
        self.tap(username)
        self.find(lambda n: username(n) and n.get('focused') == 'true')
        self.device.type_text(LOGIN)
        self.tap(secret)
        self.find(lambda n: secret(n) and n.get('focused') == 'true')
        self.device.type_text(password)
        self.device.hide_keyboard()
        self.tap(text_is('Sign in', '登录'))
        self.stage('verified-account-and-native-settings')
        self.tap(text_is(*ACCOUNT))
        self.find(text_is(LOGIN))
        self.tap(text_is('App settings', '客户端设置'))
        self.find(contains(ORIGIN, '2.7.1-aster.78'))
        self.find(lambda n: n.get('class') == 'android.widget.Button' and text_is('Offline models', '离线模型管理')(n))
        self.tap(lambda n: n.get('class') == 'android.widget.Button' and text_is('Close', '关闭')(n))
        self.stage('authorized-project-and-task')
        self.tap(text_is('Open navigation', '打开导航'))
        self.tap(text_is('Projects', '项目'))
        self.tap(text_is(PROJECT))
        self.tap(text_is(TASK))
        self.find(text_is(DETAIL))
        pid = self.device.pid()
        self.stage('android-back-to-project')
        self.device.back()
        self.find(text_is(DETAIL), absent=True)
        self.find(text_is(TASK))
        self.find(text_is(PROJECT))
        if self.device.pid() != pid:
            raise Refused('Android app process changed after Back')
        self.stage('account-after-back')
        self.tap(text_is(*ACCOUNT))
        self.find(text_is(LOGIN))
