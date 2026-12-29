"""Offline fixtures. This module never executes adb or accesses a device."""

from contextlib import contextmanager, nullcontext
from io import BytesIO
from pathlib import Path
import subprocess as sp
import tempfile
import unittest
from unittest.mock import Mock, patch
from xml.etree import ElementTree as ET

import android_device as runner
from android_device_flow import (
    ACCOUNT, ADDRESS, CONFIRM, CONNECT, DETAIL, LOGIN, MARKER, ORIGIN, PACKAGE,
    PROJECT, TASK, Journey, Refused, apk_path, center, elements, owner, provider, transport,
)

SERIAL = 'fixture-android'
PASSWORD = 'a' * 28
DEVICE_ROW = 'List of devices attached\n' + SERIAL + '\tdevice product:fixture transport_id:19\n'


def hierarchy(*items):
    root = ET.Element('hierarchy')
    for i, item in enumerate(items):
        x = i * 114 + 7
        attribs = {
            'text': item if isinstance(item, str) else '',
            'package': PACKAGE,
            'class': 'android.widget.Button',
            'clickable': 'true',
            'enabled': 'true',
            'bounds': f'[{x},10][{x+110},90]',
        }
        if isinstance(item, dict):
            attribs.update(item)
        ET.SubElement(root, 'node', attribs)
    return elements(ET.tostring(root, encoding='unicode'))


def edit(text='', **kwargs):
    return {'class': 'android.widget.EditText', 'text': text, **kwargs}


class FakeScreen:
    def __init__(self, *, chinese=False, origin=ORIGIN, initial=None, extra_button=False, back_pid='80'):
        self.actions = []
        self.chinese = chinese
        self.origin = origin
        self.initial = initial
        self.extra_button = extra_button
        self.back_pid = back_pid
        self.current = 'initial'
        self.value = ''
        self.back_done = False

    def hierarchy(self):
        i = int(self.chinese)
        addr = self.initial if self.current == 'initial' and self.initial is not None else self.value
        states = {
            'initial': [edit(addr, **{'content-desc': ADDRESS[i]})],
            'address': [edit(addr, focused='true', **{'content-desc': ADDRESS[i]})],
            'typed': [edit(addr, focused='true', **{'content-desc': ADDRESS[i]}), CONNECT[i]],
            'confirm': [CONFIRM[i], self.origin + '\nOnly this origin', CONNECT[i]],
            'marker': [MARKER],
            'login': ['登录工作台' if i else 'Sign in', edit(), edit(password='true')],
            'username': [edit(focused='true'), edit(password='true')],
            'password': [edit(LOGIN), edit(password='true', focused='true')],
            'submit': ['登录' if i else 'Sign in'],
            'home': [ACCOUNT[i], '打开导航' if i else 'Open navigation'],
            'account': [LOGIN, '客户端设置' if i else 'App settings'],
            'settings': ['Server\n' + ORIGIN + '\n2.7.1-aster.78', '离线模型管理' if i else 'Offline models', '关闭' if i else 'Close'],
            'menu': ['项目' if i else 'Projects'],
            'projects': [PROJECT],
            'project': [PROJECT, TASK, ACCOUNT[i]],
            'task': [TASK, DETAIL],
            'returned': [PROJECT, TASK, ACCOUNT[i]],
        }
        nodes = states[self.current]
        if self.extra_button and self.current == 'confirm':
            nodes = nodes + [CONNECT[i]]
        return hierarchy(*nodes)

    def tap(self, x, y):
        node, = [n for n in self.hierarchy() if center(n) == (x, y)]
        label = node['text']
        self.actions.append(('tap', self.current, label))
        outcomes = {
            'initial': 'address', 'typed': 'confirm', 'confirm': 'marker', 'login': 'username',
            'username': 'password', 'submit': 'home', 'account': 'settings', 'settings': 'home',
            'menu': 'projects', 'projects': 'project', 'project': 'task', 'returned': 'account',
            'home': 'account' if label in ACCOUNT else 'menu',
        }
        self.current = outcomes[self.current]

    def type_text(self, value):
        self.actions.append(('type', self.current))
        if self.current == 'address':
            self.value = value
            self.current = 'typed'
        elif self.current == 'username':
            if value != LOGIN:
                raise AssertionError('unexpected username fixture')
        elif self.current == 'password':
            if value != PASSWORD:
                raise AssertionError('unexpected password fixture')
            self.current = 'submit'
        else:
            raise AssertionError('unexpected typing fixture')

    def hide_keyboard(self):
        self.actions.append(('hide-keyboard',))

    def pid(self):
        return self.back_pid if self.back_done else '80'

    def back(self):
        self.actions.append(('system-back',))
        self.back_done = True
        self.current = 'returned'


class Parsers(unittest.TestCase):
    def test_device_is_unique_and_has_a_transport(self):
        self.assertEqual(transport(DEVICE_ROW, SERIAL), '19')
        for output in (DEVICE_ROW.replace('device product', 'offline product'),
                       DEVICE_ROW + 'other device transport_id:20\n',
                       DEVICE_ROW.replace(SERIAL, 'another'), DEVICE_ROW.replace('transport_id:19', '')):
            with self.subTest(output=output), self.assertRaises(Refused):
                transport(output, SERIAL)

    def test_packages_profiles_and_provider(self):
        owner('Users:\n    UserInfo{0:Owner:13} running')
        with self.assertRaises(Refused):
            owner('UserInfo{0:Owner:13}\nUserInfo{10:Profile:30}')
        self.assertEqual(provider('Current WebView package (name, version): (com.google.android.webview, 124.0.1.2)'),
                         {'package': 'com.google.android.webview', 'version': '124.0.1.2'})
        self.assertEqual(apk_path('package:/data/app/~~abc==/fixture-package/base.apk\n'),
                         '/data/app/~~abc==/fixture-package/base.apk')
        with self.assertRaises(Refused):
            apk_path('package:/data/app/../base.apk\n')

    def test_package_scope_and_invalid_geometry(self):
        self.assertEqual(hierarchy({'package': 'com.android.settings', 'text': MARKER}), [])
        with self.assertRaises(Refused):
            elements('<!DOCTYPE hierarchy><hierarchy/>')
        for bounds in ('[0,0][0,0]', '[-1,0][1,2]', '[0,0][18000,18000]'):
            with self.subTest(bounds=bounds), self.assertRaises(Refused):
                center({'bounds': bounds})


class UIJourney(unittest.TestCase):
    def test_full_ui_sequence_carries_own_task_through_android_back(self):
        for chinese in (False, True):
            with self.subTest(chinese=chinese):
                screen = FakeScreen(chinese=chinese)
                stages = []
                test = Journey(screen, stages.append)
                test.diagnostic()
                self.assertEqual(screen.current, 'marker')
                screen.current = 'login'
                test.application(PASSWORD)
                self.assertEqual(stages[-2:], ['android-back-to-project', 'account-after-back'])
                self.assertNotIn(PASSWORD, str(screen.actions))
                self.assertIn(('system-back',), screen.actions)

    def test_rejects_nonblank_start_and_wrong_origin(self):
        for screen in (FakeScreen(initial='https://existing.example'), FakeScreen(origin='https://wrong.example')):
            with patch('android_device_flow.sleep', side_effect=Refused('fixture stopped')), self.assertRaises(Refused):
                Journey(screen, lambda _: None).diagnostic()
            self.assertFalse(any(action[:2] == ('tap', 'confirm') for action in screen.actions))

    def test_rejects_ambiguous_confirm_control(self):
        screen = FakeScreen(extra_button=True)
        with self.assertRaisesRegex(Refused, 'multiple controls'):
            Journey(screen, lambda _: None).diagnostic()

    def test_back_that_restarts_the_process_does_not_pass(self):
        screen = FakeScreen(back_pid='81')
        screen.current = 'login'
        with self.assertRaisesRegex(Refused, 'process changed'):
            Journey(screen, lambda _: None).application(PASSWORD)


class FakeAdb:
    def __init__(self):
        self.calls = []
        self.devices = DEVICE_ROW
        self.responses = {}

    def __call__(self, args, **kwargs):
        self.calls.append(args)
        if args == ['devices', '-l']:
            return sp.CompletedProcess(args, 0, self.devices, '')
        if args[:2] != ['-t', '19']:
            raise AssertionError('operation did not use the owned fixture transport')
        key = tuple(args[2:])
        status, raw = self.responses[key]
        return sp.CompletedProcess(args, status, raw, '')


class AdbProtocol(unittest.TestCase):
    def test_reads_bounded_server_version_response(self):
        connection = Mock()
        connection.makefile.return_value = BytesIO(b'OKAY00040029')
        self.assertEqual(runner.adb_server_version(connection), 41)
        connection.sendall.assert_called_once_with(b'000chost:version')
        for data in (b'FAIL0003bad', b'OKAYFFFF0029', b'OKAY000400zz', b'OKAY00040'):
            connection.makefile.return_value = BytesIO(data)
            with self.subTest(data=data), self.assertRaises(Refused):
                runner.adb_server_version(connection)

    def test_server_mismatch_does_not_invoke_adb_cli(self):
        network = runner.LabNetwork.__new__(runner.LabNetwork)
        network.version = 41
        with (
            patch.object(network, 'join', nullcontext),
            patch.object(network, 'check_network'),
            patch.object(runner.socket, 'create_connection'),
            patch.object(runner, 'adb_server_version', return_value=42),
            patch.object(runner, 'fixed_run') as command,
        ):
            with self.assertRaisesRegex(Refused, 'does not match the client'):
                network.adb(['devices', '-l'])
            command.assert_not_called()

    def test_transport_change_refuses_all_device_commands(self):
        adb = FakeAdb()
        device = runner.Device(adb, SERIAL)
        adb.devices = DEVICE_ROW.replace('transport_id:19', 'transport_id:20')
        with self.assertRaisesRegex(Refused, 'transport changed'):
            device.run('uninstall', PACKAGE)
        self.assertEqual(adb.calls, [['devices', '-l'], ['devices', '-l']])

    def test_existing_package_fails_before_forward_or_install(self):
        adb = FakeAdb()
        prefix = ('shell', '-T')
        for args, result in (
            (('getprop', 'sys.boot_completed'), '1\n'),
            (('settings','get','global','airplane_mode_on'), '1\n'),
            (('settings','get','global','wifi_on'), '0\n'),
            (('ip','-o','addr','show','scope','global'), ''),
            (('pm','list','users'), 'UserInfo{0:Owner:13}\n'),
            (('cmd','package','list','packages','-u','--user','0', PACKAGE), 'package:' + PACKAGE + '\n'),
        ):
            adb.responses[prefix + args] = (0, result)
        device = runner.Device(adb, SERIAL)
        with self.assertRaisesRegex(Refused, 'already exists'):
            device.preflight({'x86_64'})
        self.assertFalse(any(c[2:3] in (['install'], ['reverse'], ['uninstall']) for c in adb.calls))

    def test_unrecognized_package_listing_is_not_treated_as_clean(self):
        adb = FakeAdb()
        command = ('shell', '-T', 'cmd', 'package', 'list', 'packages', '-u', '--user', '0', PACKAGE)
        adb.responses[command] = (0, 'Error: could not query package manager')
        with self.assertRaisesRegex(Refused, 'package state could not be verified'):
            runner.Device(adb, SERIAL).package()


class SiteProof(unittest.TestCase):
    def test_seed_verifies_authenticated_identity_and_task_membership(self):
        responses = [b'{"token":"fixture-token"}', b'{"username":"lumen"}', b'{"id":9}']
        for project, succeeds in ((9, True), (10, False)):
            task = ('{"title":"' + TASK + '","project_id":' + str(project) + '}').encode()
            with self.subTest(project=project), patch.object(runner, 'reply', side_effect=[*responses, task]) as reply:
                if succeeds:
                    runner.seed(None, None, PASSWORD)
                else:
                    with self.assertRaisesRegex(Refused, 'task creation could not be verified'):
                        runner.seed(None, None, PASSWORD)
                self.assertEqual([call.args[2:4] for call in reply.call_args_list], [
                    ('POST', '/api/v2/login'), ('GET', '/api/v2/user'),
                    ('POST', '/api/v2/projects'), ('POST', '/api/v2/projects/9/tasks'),
                ])

    def test_seed_rejects_another_identity_without_creating_data(self):
        with patch.object(runner, 'reply', side_effect=[b'{"token":"fixture"}', b'{"username":"different"}']) as reply:
            with self.assertRaisesRegex(Refused, 'authenticate the synthetic identity'):
                runner.seed(None, None, PASSWORD)
            self.assertEqual(reply.call_count, 2)


class SafeCleanup(unittest.TestCase):
    @staticmethod
    @contextmanager
    def fixture_site(*args):
        yield PASSWORD

    def play(self, *, changed=False, install_error=False, reverse_error=False, diagnostic_error=False):
        calls, stages, cleanup = [], [], []
        with tempfile.TemporaryDirectory() as tmp:
            apk = Path(tmp) / 'fixture.apk'
            apk.write_bytes(b'fixture APK, never installed')
            expected = runner.digest(apk)

            class Owned:
                def package(self):
                    return False

                def run(self, *args, **_):
                    calls.append(args)
                    if args[0] == 'install':
                        if install_error:
                            raise Refused('fixture install failure')
                        return 'Performing Streamed Install\nSuccess\n'
                    if args[:2] == ('reverse', '--list'):
                        if any(call[:2] == ('reverse', '--no-rebind') for call in calls):
                            return 'UsbFfs tcp:8443 tcp:8443\n'
                        return ''
                    if args[:2] == ('reverse', '--no-rebind') and reverse_error:
                        raise Refused('fixture reverse collision')
                    if args[0] == 'uninstall':
                        return 'Success'
                    return ''

                def installed_sha(self):
                    during_cleanup = any(c[:2] == ('reverse', '--remove') for c in calls)
                    return 'f' * 64 if changed and during_cleanup else expected

                def check_offline(self):
                    pass

                def check_owner(self):
                    pass

                def start(self):
                    pass

                def shell(self, *args):
                    calls.append(args)

            with patch.object(runner, 'site', self.fixture_site), patch.object(runner, 'seed'), patch.object(runner, 'Journey') as ui:
                if diagnostic_error:
                    ui.return_value.diagnostic.side_effect = Refused('fixture renderer error')
                try:
                    runner.workflow(Owned(), apk, expected, None, None, None, stages.append, cleanup)
                except Refused:
                    pass
        return calls, stages, cleanup

    def test_success_only_cleans_the_owned_apk_and_reverse(self):
        calls, stages, cleanup = self.play()
        self.assertEqual(stages[-1], 'complete')
        self.assertEqual(cleanup, ['reverse-removed', 'temporary-apk-removed'])
        self.assertIn(('reverse', '--remove', 'tcp:8443'), calls)
        self.assertIn(('uninstall', PACKAGE), calls)
        self.assertEqual(calls[0][:5], ('install', '--no-incremental', '-R', '--user', '0'))

    def test_do_not_remove_changed_apk_or_unconfirmed_resources(self):
        calls, _, cleanup = self.play(changed=True)
        self.assertNotIn(('uninstall', PACKAGE), calls)
        self.assertIn('temporary-apk-review-required', cleanup)
        calls, _, cleanup = self.play(install_error=True)
        self.assertEqual(len(calls), 1)
        self.assertEqual(cleanup, ['installation-outcome-review-required'])
        calls, _, cleanup = self.play(reverse_error=True)
        self.assertNotIn(('reverse', '--remove', 'tcp:8443'), calls)
        self.assertEqual(cleanup, ['reverse-outcome-review-required', 'temporary-apk-removed'])

    def test_diagnostic_failure_does_not_attempt_login_and_cleans_owned_resources(self):
        calls, stages, cleanup = self.play(diagnostic_error=True)
        self.assertNotIn('seed-temporary-project-and-task', stages)
        self.assertNotIn(('am', 'force-stop', PACKAGE), calls)
        self.assertEqual(cleanup, ['reverse-removed', 'temporary-apk-removed'])


if __name__ == '__main__':
    unittest.main()
