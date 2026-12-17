#!/usr/bin/env python3
"""Test unsupported/revoked blur without a live GTK window or Wayland socket."""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
from types import SimpleNamespace
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('glass_host', ROOT / 'native/linux/host.py')
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)


class Bridge:
    def __init__(self, available=False, updates=True):
        self.available = available
        self.updates = updates
        self.created = 0
        self.destroyed = []

    def glass_blur_create(self, _display, _surface, error, _length):
        self.created += 1
        if self.available:
            return 123
        error.value = b'The compositor does not advertise ext-background-effect-v1.'
        return None

    def glass_blur_update(self, *_):
        return int(self.updates)

    def glass_blur_destroy(self, pointer):
        self.destroyed.append(pointer)

    def glass_blur_commit(self, _pointer):
        return 1


class BlurFallbackTests(unittest.TestCase):
    def app(self, **options):
        app = SimpleNamespace(blur=None, blur_reason=None, no_blur=False, require_blur=False,
                              failure=None, bridge=Bridge(), config={'mascotSprite': 'missing.png'}, replies=[],
                              reported_regions=False, renders=[], phases=[],
                              view=SimpleNamespace(get_uri=lambda: host.ENTRY))
        app.__dict__.update(options)
        app.window = SimpleNamespace(get_surface=lambda: SimpleNamespace(queue_render=lambda: app.renders.append(True)))
        app.blur_frame_clock = SimpleNamespace(request_phase=lambda phase: app.phases.append(phase))
        app.fail = lambda message: setattr(app, 'failure', message)
        app.reply = lambda value: app.replies.append(value)
        return app

    def request(self, app, action, value=None):
        message = SimpleNamespace(to_string=lambda: json.dumps({'id': 1, 'action': action, 'value': value}))
        host.Glass.message(app, None, message)
        return app.replies[-1]

    def test_unavailable_blur_continues_and_region_updates_are_noops(self):
        app = self.app()
        with contextlib.redirect_stderr(io.StringIO()) as output:
            self.assertTrue(host.Glass.configure_blur(app, 1, 2))
        self.assertIsNone(app.failure)
        self.assertIn('Opening with desktop transparency', output.getvalue())
        result = self.request(app, 'config:read')['result']
        self.assertFalse(result['nativeBlur'])
        self.assertIn('does not advertise', result['nativeBlurReason'])
        self.assertEqual(self.request(app, 'blur:regions', [])['result'], {'enabled': False})

    def test_strict_mode_still_fails_when_blur_is_missing(self):
        app = self.app(require_blur=True)
        self.assertFalse(host.Glass.configure_blur(app, 1, 2))
        self.assertIn('does not advertise', app.failure)

    def test_supported_blur_stays_enabled(self):
        app = self.app(bridge=Bridge(available=True))
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertTrue(host.Glass.configure_blur(app, 1, 2))
        self.assertEqual(app.blur, 123)
        self.assertIsNone(app.failure)

    def test_explicit_transparency_skips_negotiation(self):
        app = self.app(no_blur=True)
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertTrue(host.Glass.configure_blur(app, 1, 2))
        self.assertEqual(app.bridge.created, 0)

    def test_region_update_schedules_native_render_and_after_paint(self):
        app = self.app(blur=123, bridge=Bridge(available=True))
        with contextlib.redirect_stderr(io.StringIO()):
            reply = self.request(app, 'blur:regions', [dict(x=0, y=0, width=1440, height=900, radius=0)])
        self.assertNotIn('error', reply)
        self.assertEqual(app.renders, [True])
        self.assertEqual(app.phases, [host.Gdk.FrameClockPhase.AFTER_PAINT])

    def test_connection_failure_during_commit_is_reported(self):
        app = self.app(blur=123)
        app.bridge.glass_blur_commit = lambda _pointer: 0
        host.Glass.commit_blur(app, None)
        self.assertIn('committing window blur', app.failure)

    def test_revoked_blur_continues_or_fails_according_to_policy(self):
        for strict in (False, True):
            app = self.app(blur=123, require_blur=strict, bridge=Bridge(available=True, updates=False))
            with contextlib.redirect_stderr(io.StringIO()):
                if strict:
                    message = SimpleNamespace(to_string=lambda: json.dumps({'id': 1, 'action': 'blur:regions', 'value': []}))
                    host.Glass.message(app, None, message)
                    self.assertIn('no longer provides', app.failure)
                else:
                    self.assertEqual(self.request(app, 'blur:regions', [])['result'], {'enabled': False})
                    self.assertIsNone(app.failure)
            self.assertIsNone(app.blur)
            self.assertEqual(app.bridge.destroyed, [123])


if __name__ == '__main__':
    unittest.main(verbosity=2)
