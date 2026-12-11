"""Behaviour of daily_backup.py on synthetic files. Run: python3 -m unittest discover deploy/gateway/daily-backup"""
import contextlib
import datetime
import io
import json
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import daily_backup  # noqa: E402


def days(count, last='2027-02-28'):
    end = datetime.date.fromisoformat(last)
    return [(end - datetime.timedelta(days=n)).isoformat() for n in range(count)]


class Retention(unittest.TestCase):
    def test_keeps_everything_within_seven(self):
        self.assertEqual(daily_backup.to_remove(days(7)), [])

    def test_keeps_seven_days_and_four_weekly_copies(self):
        names = days(60)
        kept = sorted(set(names) - set(daily_backup.to_remove(names)), reverse=True)
        self.assertEqual(kept[:7], names[:7])
        weekly = kept[7:]
        self.assertEqual(len(weekly), 4)
        # 2027-02-28 is a Sunday, so the week before the seven days starts on Monday 02-15.
        self.assertEqual(weekly, ['2027-02-15', '2027-02-08', '2027-02-01', '2027-01-25'])

    def test_a_week_keeps_its_earliest_copy_as_its_days_age_out(self):
        names = ['2027-02-%02d' % n for n in range(1, 11)]
        self.assertEqual(sorted(daily_backup.to_remove(names)), ['2027-02-02', '2027-02-03'])


class Run(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        root = Path(self.folder.name)
        self.ledger, self.generations, self.accounts, self.dest = root / 'credit.sqlite', root / 'generations.sqlite', root / 'accounts.json', root / 'out'
        self.video_projects, self.console = root / 'video-projects.sqlite', root / 'console'
        db = sqlite3.connect(self.ledger)
        db.executescript('PRAGMA journal_mode=WAL; CREATE TABLE wallets(id); CREATE TABLE charges(key); CREATE TABLE transfers(seq);'
                         "INSERT INTO wallets VALUES(1); INSERT INTO charges VALUES('a'),('b');")
        db.commit()
        self.addCleanup(db.close)
        self.addCleanup(self.folder.cleanup)
        other = sqlite3.connect(self.generations)
        other.executescript('CREATE TABLE generations(id); INSERT INTO generations VALUES(1);')
        other.commit()
        other.close()
        self.accounts.write_text(json.dumps({'version': 2, 'accounts': [{'id': str(n)} for n in range(20)]}))
        projects = sqlite3.connect(self.video_projects)
        projects.executescript("PRAGMA journal_mode=WAL; CREATE TABLE projects(id); INSERT INTO projects VALUES('p1'),('p2');")
        projects.commit()
        self.addCleanup(projects.close)
        for folder in ('state', 'access', 'quota', 'exam-guard'):
            (self.console / folder).mkdir(parents=True)
        state = sqlite3.connect(self.console / 'state' / 'state.sqlite')
        state.executescript("PRAGMA journal_mode=WAL; CREATE TABLE reviews(id); INSERT INTO reviews VALUES('r1');")
        state.commit()
        self.addCleanup(state.close)
        self.console_files = {'state/organization.json': b'{"departments": []}', 'access/viewers.json': b'{"viewers": {}}',
                              'access/exams.json': b'{"exams": []}', 'quota/blocked.json': b'{"blocked": []}',
                              'exam-guard/fingerprints.json': b'{"fingerprints": []}'}
        for name, raw in self.console_files.items():
            (self.console / name).write_bytes(raw)
        (self.console / 'access' / 'notes.txt').write_text('not a JSON file')

    def argv(self):
        return ['--ledger', str(self.ledger), '--generations', str(self.generations), '--video-projects', str(self.video_projects),
                '--accounts', str(self.accounts), '--console-state', str(self.console / 'state' / 'state.sqlite'), '--console-root', str(self.console),
                '--dest', str(self.dest), '--user', '', '--console-user', '', '--min-free-gb', '0']

    def args(self):
        return daily_backup.parser().parse_args(self.argv())

    def packed_console_files(self, day):
        with tarfile.open(self.dest / day / 'console-json.tar.gz', 'r:gz') as tar:
            return {member.name: tar.extractfile(member).read() for member in tar.getmembers()}

    def run_day(self, day):
        with contextlib.redirect_stdout(io.StringIO()):
            return daily_backup.run_backup(self.args(), today=day)

    def test_a_run_leaves_checked_copies_that_restore(self):
        manifest = self.run_day('2027-02-01')
        made = self.dest / '2027-02-01'
        self.assertEqual(sorted(p.name for p in made.iterdir()), ['accounts.json', 'console-json.tar.gz', 'console-state.sqlite.zst', 'credit.sqlite.zst',
                                                                  'generations.sqlite.zst', 'manifest.json', 'video-projects.sqlite.zst'])
        self.assertEqual(manifest['files']['credit.sqlite.zst']['rows'], {'wallets': 1, 'charges': 2, 'transfers': 0})
        self.assertEqual(manifest['files']['video-projects.sqlite.zst']['rows'], {'projects': 2})
        self.assertEqual(manifest['files']['accounts.json']['accounts'], 20)
        self.assertEqual(manifest['warnings'], [])
        for packed, table, count in (('credit.sqlite.zst', 'charges', 2), ('console-state.sqlite.zst', 'reviews', 1), ('video-projects.sqlite.zst', 'projects', 2)):
            restored = Path(self.folder.name) / ('restored-' + packed[:-4])
            subprocess.run(['zstd', '-q', '-d', str(made / packed), '-o', str(restored)], check=True)
            check = sqlite3.connect(restored)
            self.assertEqual(check.execute(f'SELECT count(*) FROM {table}').fetchone()[0], count, packed)
            check.close()
        self.assertEqual((made / 'accounts.json').read_bytes(), self.accounts.read_bytes())
        self.assertEqual(self.packed_console_files('2027-02-01'), self.console_files)
        self.assertEqual(sorted(manifest['files']['console-json.tar.gz']['files']), sorted(self.console_files))

    def test_a_console_file_that_does_not_parse_is_packed_and_warned(self):
        (self.console / 'quota' / 'blocked.json').write_bytes(b'{"blocked": [')
        manifest = self.run_day('2027-02-01')
        self.assertEqual(manifest['warnings'], ['console quota/blocked.json does not parse as JSON; packed as found'])
        self.assertEqual(self.packed_console_files('2027-02-01')['quota/blocked.json'], b'{"blocked": [')
        self.assertTrue((self.dest / '2027-02-01' / 'credit.sqlite.zst').is_file())

    def test_a_missing_console_file_fails_and_leaves_nothing(self):
        (self.console / 'quota' / 'blocked.json').unlink()
        errors = io.StringIO()
        with contextlib.redirect_stderr(errors), contextlib.redirect_stdout(io.StringIO()):
            code = daily_backup.main(self.argv())
        self.assertEqual(code, 1)
        self.assertIn('blocked.json is missing', errors.getvalue())
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_the_same_day_is_replaced(self):
        self.run_day('2027-02-01')
        self.run_day('2027-02-01')
        self.assertEqual([p.name for p in self.dest.iterdir()], ['2027-02-01'])

    def test_a_damaged_account_file_fails_and_leaves_nothing(self):
        self.accounts.write_text('{"accounts": [')
        errors = io.StringIO()
        with contextlib.redirect_stderr(errors), contextlib.redirect_stdout(io.StringIO()):
            code = daily_backup.main(self.argv())
        self.assertEqual(code, 1)
        self.assertIn('FAILED', errors.getvalue())
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_many_fewer_accounts_than_yesterday_is_warned(self):
        self.run_day('2027-02-01')
        self.accounts.write_text(json.dumps({'version': 2, 'accounts': [{'id': 'only'}]}))
        self.assertEqual(self.run_day('2027-02-02')['warnings'], ['1 accounts, 20 in 2027-02-01'])

    def test_folders_it_did_not_make_are_left_alone(self):
        (self.dest / '2020-01-01').mkdir(parents=True)
        for n in range(1, 21):
            self.run_day('2027-02-%02d' % n)
        self.assertTrue((self.dest / '2020-01-01').is_dir())
        # 02-14..20 are the seven days; the two weeks before them keep their Mondays.
        self.assertEqual(sorted(daily_backup.day_folders(self.dest)), ['2027-02-01', '2027-02-08', *('2027-02-%02d' % n for n in range(14, 21))])


if __name__ == '__main__':
    unittest.main()
