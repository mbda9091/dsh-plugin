"""V3: run after initialization with .security/.venv/bin/python test/security-boundary.py."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]


class CommitBoundary(unittest.TestCase):
    def test_staged_scan(self):
        tmp = ROOT / '.tmp'
        self.assertFalse(tmp.is_symlink())
        tmp.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=tmp, prefix='security-test-') as work:
            self.exercise(Path(work))

    def exercise(self, work):
        repo = work / 'checkout'
        repo.mkdir()
        external = work / 'outside'
        external.mkdir()
        events = work / 'events'
        # Observe actual creation and child environments even after the scan has cleaned up.
        (work / 'sitecustomize.py').write_text('''
import json, os, sys

def observe(event, args):
    if event == 'tempfile.mkdtemp':
        data = ['directory', args[0]]
    elif event == 'subprocess.Popen' and os.path.basename(args[0]) in ('gitleaks', 'semgrep'):
        data = [os.path.basename(args[0]), *[args[3][k] for k in ('TMPDIR', 'TMP', 'TEMP')]]
    else:
        return
    with open(os.environ['DIRECTORY_EVENTS'], 'a') as output:
        print(json.dumps(data), file=output)

sys.addaudithook(observe)
''')
        env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
        env.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull,
                   PYTHONPATH=str(work), PYTHONDONTWRITEBYTECODE='1', DIRECTORY_EVENTS=str(events),
                   TMPDIR=str(external), TMP=str(external), TEMP=str(external))

        def git(*args, success=True):
            result = subprocess.run(['git', '-C', str(repo), *args], cwd=work, env=env,
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            self.assertEqual(result.returncode == 0, success, result.stdout)
            return result.stdout

        git('init', '-q')
        git('config', 'user.name', 'Security fixture')
        git('config', 'user.email', 'fixture@example.invalid')
        # Reuse the installed, verified tools and manifest, never forge a ready installation.
        manifest = '.security/install-manifest.json'
        record = json.loads((ROOT / manifest).read_text())
        for name in [*record['files'], manifest, '.security/bin/gitleaks']:
            if name.startswith('.security/'):
                (repo / name).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(ROOT / name, repo / name)
        (repo / '.security/.venv').symlink_to(ROOT / '.security/.venv', target_is_directory=True)
        for hook in record['native_hooks']:
            for key in ('event', 'command'):
                git('config', f"hook.{hook['name']}.{key}", hook[key])
        sample = repo / 'sample.py'
        sample.write_text("print('ok')\n")
        git('add', 'sample.py')
        self.assertIn('PASS: 1 unique snapshots', git('commit', '-qm', 'safe'))
        sample.write_text('result = ' + 'eval(' + 'user_input)\n')
        git('add', 'sample.py')
        sample.write_text("print('unstaged')\n")
        rejected = git('commit', '-qm', 'blocked', success=False)
        self.assertIn('Semgrep:', rejected)
        self.assertIn('BLOCKED:', rejected)
        observations = [json.loads(line) for line in events.read_text().splitlines()]
        for tool in ('gitleaks', 'semgrep'):
            self.assertEqual(sum(row[0] == tool for row in observations), 2)
        for _, *paths in observations:
            for path in paths:
                self.assertTrue(Path(path).is_relative_to(repo / '.tmp/security'), path)
                self.assertFalse(Path(path).exists(), path)
        self.assertEqual(list(external.iterdir()), [])
        (repo / '.tmp/security').rmdir()
        (repo / '.tmp/security').symlink_to(external, target_is_directory=True)
        self.assertIn('BLOCKED:', git('commit', '-qm', 'linked', success=False))
        self.assertEqual(list(external.iterdir()), [])
        (repo / '.tmp/security').unlink()
        (repo / manifest).unlink()
        self.assertIn('not ready', git('commit', '-qm', 'unready', success=False))
        self.assertEqual(git('rev-list', '--count', 'HEAD').strip(), '1')
        self.assertEqual(len(events.read_text().splitlines()), len(observations))


if __name__ == '__main__':
    unittest.main()
