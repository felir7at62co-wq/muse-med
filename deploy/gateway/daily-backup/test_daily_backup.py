"""Behaviour of daily_backup.py on synthetic files. Run: python3 -m unittest discover deploy/gateway/daily-backup"""
import contextlib
import datetime
import io
import json
import sqlite3
import subprocess
import sys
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

    def args(self):
        return daily_backup.parser().parse_args(['--ledger', str(self.ledger), '--generations', str(self.generations), '--accounts', str(self.accounts),
                                                 '--dest', str(self.dest), '--user', '', '--min-free-gb', '0'])

    def run_day(self, day):
        with contextlib.redirect_stdout(io.StringIO()):
            return daily_backup.run_backup(self.args(), today=day)

    def test_a_run_leaves_checked_copies_that_restore(self):
        manifest = self.run_day('2027-02-01')
        made = self.dest / '2027-02-01'
        self.assertEqual(sorted(p.name for p in made.iterdir()), ['accounts.json', 'credit.sqlite.zst', 'generations.sqlite.zst', 'manifest.json'])
        self.assertEqual(manifest['files']['credit.sqlite.zst']['rows'], {'wallets': 1, 'charges': 2, 'transfers': 0})
        self.assertEqual(manifest['files']['accounts.json']['accounts'], 20)
        restored = Path(self.folder.name) / 'restored.sqlite'
        subprocess.run(['zstd', '-q', '-d', str(made / 'credit.sqlite.zst'), '-o', str(restored)], check=True)
        check = sqlite3.connect(restored)
        self.assertEqual(check.execute('SELECT count(*) FROM charges').fetchone()[0], 2)
        check.close()
        self.assertEqual((made / 'accounts.json').read_bytes(), self.accounts.read_bytes())

    def test_the_same_day_is_replaced(self):
        self.run_day('2027-02-01')
        self.run_day('2027-02-01')
        self.assertEqual([p.name for p in self.dest.iterdir()], ['2027-02-01'])

    def test_a_damaged_account_file_fails_and_leaves_nothing(self):
        self.accounts.write_text('{"accounts": [')
        errors = io.StringIO()
        with contextlib.redirect_stderr(errors), contextlib.redirect_stdout(io.StringIO()):
            code = daily_backup.main(['--ledger', str(self.ledger), '--generations', str(self.generations), '--accounts', str(self.accounts),
                                      '--dest', str(self.dest), '--user', '', '--min-free-gb', '0'])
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
