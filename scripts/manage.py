"""Review and install immutable snapshots from the private OK journal repository."""

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import zipfile
from contextlib import closing
from pathlib import Path

REPO = 'Sergey-Shark/ok-tmc-journal'
REMOTE = f'https://github.com/{REPO}.git'
MAIN = 'refs/remotes/origin/main'
BRANCHES = 'refs/remotes/origin/codex/'
FORM_TEMPLATES = {'app/forms/inspection-card.xlsx','app/forms/nonconformity-act.xlsx'}
PROGRAM_FILES = FORM_TEMPLATES | {'app/act_route.py','app/workflow.py','app/print_forms.py','app/forms/journal-headers.json','app/public/workflow.js','app/desktop.py', 'app/server.py', 'app/run.bat',
                 'app/public/index.html', 'app/public/app.js', 'app/public/reports.js',
                 'app/public/style.css', 'requirements.txt', 'requirements-desktop.txt',
                 'version.json', 'scripts/manage.py', 'scripts/smoke_test.py', 'scripts/maintenance.bat'}


def run(args, *, capture=False, cwd=None, env=None, timeout=None):
    if not shutil.which(str(args[0])):
        raise RuntimeError(f'Команда {args[0]} недоступна. Установите Git или GitHub CLI согласно README.')
    if capture:
        return subprocess.check_output(args, cwd=cwd, env=env, timeout=timeout, encoding='utf-8').strip()
    subprocess.run(args, cwd=cwd, env=env, timeout=timeout, check=True)


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8')) if path.is_file() else {}


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=path.parent, delete=False) as file:
        pending = Path(file.name)
        json.dump(value, file, ensure_ascii=False)
    try:
        pending.replace(path)
    finally:
        pending.unlink(missing_ok=True)


def next_version(current):
    major, minor, _ = map(int, current.split('.'))
    # Existing 0.11 and 0.12 installations also move to 1.0.
    if minor >= 10:
        return f'{major + 1}.0.0'
    return f'{major}.{minor + 1}.0'


def program_version(folder):
    version = read_json(folder / 'version.json')
    if not re.fullmatch(r'\d+\.\d+\.\d+', version.get('version', '')) or not version.get('notes'):
        raise RuntimeError('В version.json нужны номер X.Y.Z и описание версии.')
    display = version['version'].rsplit('.', 1)[0]
    if version.get('display_version', display) != display:
        raise RuntimeError('Отображаемый номер версии должен совпадать с первыми двумя частями номера выпуска.')
    return {**version, 'display_version': display}


def copy_database(source, destination):
    destination.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(source.resolve().as_uri() + '?mode=ro', uri=True)) as db:
        with closing(sqlite3.connect(destination)) as backup:
            db.backup(backup)
            if backup.execute('PRAGMA quick_check').fetchone() != ('ok',):
                raise RuntimeError(f'Не удалось проверить резервную копию: {destination}')


class Maintenance:
    def __init__(self, home):
        self.home = home.resolve()
        self.state = self.home / '.updates'
        self.repo = self.state / 'repo.git'
        self.active = self.state / 'active.json'
        self.checked = self.state / 'reviewed.json'
        self.db = Path(os.environ.get('JOURNAL_DB', self.home / 'app' / 'journal.sqlite3')).resolve()

    def git(self, *args, capture=True, **options):
        return run(['git', '--git-dir', str(self.repo), *args], capture=capture, **options)

    def sync(self):
        print('Подключаюсь к GitHub и загружаю список правок…', flush=True)
        if not (self.repo / 'HEAD').exists():
            run(['git', 'init', '--bare', str(self.repo)], timeout=15)
        env = {**os.environ, 'GIT_TERMINAL_PROMPT': '0', 'GCM_INTERACTIVE': 'never'}
        try:
            self.git('-c', 'http.lowSpeedLimit=1', '-c', 'http.lowSpeedTime=30',
                     'fetch', '--prune', '--no-tags', '--progress', REMOTE,
                     '+refs/heads/*:refs/remotes/origin/*', capture=False, env=env, timeout=120)
        except subprocess.TimeoutExpired as error:
            raise RuntimeError('GitHub не ответил за 2 минуты. Проверьте сеть и вход в GitHub, затем повторите запуск.') from error
        except subprocess.CalledProcessError as error:
            raise RuntimeError(
                'Не удалось скачать правки. В PowerShell проверьте gh auth status. '
                'Если вход уже выполнен, запустите gh auth setup-git и повторите проверку.'
            ) from error
        return self.git('rev-parse', MAIN)

    def snapshot_path(self, sha):
        if not re.fullmatch(r'[0-9a-f]{40}', sha):
            raise RuntimeError('Некорректный идентификатор версии.')
        return self.state / 'versions' / sha

    def package(self, sha, archive):
        files = self.git('-c', 'core.quotepath=false', 'ls-tree', '--name-only', sha).splitlines()
        selected = [name for name in ('app', 'scripts', 'README.md', 'version.json', 'requirements.txt',
                                      'requirements-desktop.txt') if name in files]
        selected.extend(name for name in files if name.endswith('.bat'))
        if not selected:
            raise RuntimeError('В выбранном коммите отсутствует программа.')
        self.git('archive', '--format=zip', f'--output={archive}', sha, '--', *selected, capture=False)
        with zipfile.ZipFile(archive) as source:
            names = set(source.namelist())
            missing = PROGRAM_FILES - names
            if missing:
                raise RuntimeError('В выбранном коммите отсутствуют файлы: ' + ', '.join(sorted(missing)))
            if any(name not in FORM_TEMPLATES and Path(name).suffix.lower() in {'.xlsx', '.xlsm', '.sqlite', '.sqlite3', '.db'} for name in names):
                raise RuntimeError('В архив программы попали файлы данных.')

    def snapshot(self, sha):
        target = self.snapshot_path(sha)
        if target.is_dir():
            return target
        target.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=target.parent) as temp:
            path = Path(temp)
            archive = path / 'source.zip'
            self.package(sha, archive)
            with zipfile.ZipFile(archive) as source:
                source.extractall(path / 'code')
            program_version(path / 'code')
            try:
                (path / 'code').replace(target)
            except OSError:
                if not target.is_dir():
                    raise
        return target

    def python(self, root, *, desktop=True):
        requirements = root / ('requirements-desktop.txt' if desktop else 'requirements.txt')
        digest = hashlib.sha256(requirements.read_bytes() + (root / 'requirements.txt').read_bytes() +
                                sys.version.encode()).hexdigest()[:16]
        folder = self.state / 'venvs' / digest
        executable = folder / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')
        ready = folder / 'installed'
        if not ready.is_file() or not executable.is_file():
            print('Готовлю окружение Python и устанавливаю зависимости…', flush=True)
            run([sys.executable, '-m', 'venv', str(folder)], timeout=90)
            run([str(executable), '-m', 'pip', 'install', '--disable-pip-version-check', '--timeout', '15',
                 '--retries', '2', '-r', str(requirements)], timeout=240)
            ready.touch()
        return executable

    def example_files(self, sha, directory):
        names = ('Журнал ОК ТМЦ.xlsx','Замечания по производству. Качество производства.xlsx')
        paths = []
        print('Готовлю исходные данные для примеров…', flush=True)
        for name in names:
            target = directory / name
            with target.open('wb') as stream:
                subprocess.run(['git','--git-dir',str(self.repo),'show',f'{sha}:reference/{name}'],
                               stdout=stream,check=True,timeout=60)
            paths.append(str(target))
        return paths

    def prepare_review(self, folder, executable, db, sha, *, examples=False):
        env = {**os.environ,'JOURNAL_DB':str(db),'JOURNAL_REVIEW':sha[:12],'PYTHONUTF8':'1'}
        files = self.example_files(sha,db.parent) if examples else []
        run([str(executable),str(folder/'app'/'server.py'),'--review-accounts',*files],cwd=folder,env=env)

    def start_window(self, folder, executable, db, *, review=None, wait=True, demo=False):
        env = {**os.environ, 'JOURNAL_DB': str(db), 'PYTHONUTF8': '1'}
        env.pop('JOURNAL_REVIEW', None)
        env.pop('JOURNAL_DEMO',None)
        if review:
            env['JOURNAL_REVIEW'] = review
        if demo:
            env['JOURNAL_DEMO'] = '1'
        args = [str(executable), str(folder / 'app' / 'desktop.py')]
        if wait:
            run(args, cwd=folder, env=env)
        else:
            if os.name == 'nt':
                args[0] = str(executable.with_name('pythonw.exe'))
            subprocess.Popen(args, cwd=folder, env=env)

    def review(self):
        main = self.sync()
        candidate = self.git('for-each-ref', '--no-merged', main, '--contains', main,
                             '--sort=-committerdate', '--count=1',
                             '--format=%(objectname) %(refname) %(subject)', BRANCHES)
        if not candidate:
            print('Нет новых веток для проверки на основе актуальной main.')
            return
        sha, ref, *subject = candidate.split(' ', 2)
        branch = 'codex/' + ref.removeprefix(BRANCHES)
        print(f"Автоматически выбрана ветка {branch} — {''.join(subject)}", flush=True)
        checked = {'sha': sha, 'main': main, 'branch': branch}
        folder = self.snapshot(sha)
        self.checked.unlink(missing_ok=True)
        with tempfile.TemporaryDirectory(prefix='review-', dir=self.state) as temp:
            db = Path(temp) / 'journal.sqlite3'
            if self.db.is_file():
                print(f'Копирую рабочую базу: {self.db}', flush=True)
                copy_database(self.db, db)
            else:
                print(f'Рабочая база не найдена: {self.db}. Открою примеры.', flush=True)
            print(f'Версия {program_version(folder)["version"]}, коммит {sha[:12]}.', flush=True)
            executable = self.python(folder)
            has_rows = False
            if db.is_file():
                with closing(sqlite3.connect(db)) as copy:
                    has_rows = copy.execute("SELECT 1 FROM sqlite_master WHERE name='records'").fetchone() is not None and copy.execute('SELECT 1 FROM records LIMIT 1').fetchone() is not None
                if not has_rows:
                    print('В копии рабочей базы нет записей ОК. Заполню её примерами.', flush=True)
            self.prepare_review(folder,executable,db,sha,examples=not has_rows)
            print('Открываю окно «ПРОВЕРКА ПРАВОК»…', flush=True)
            self.start_window(folder, executable, db, review=sha[:12])
        if input('Проверку завершили? Введите ДА, чтобы записать результат: ').strip().casefold() == 'да':
            write_json(self.checked, checked)
            print('Коммит отмечен как проверенный. Для слияния запустите «Принять правки».')
        else:
            print('Результат проверки не сохранён.')

    def installed_program(self):
        sha = read_json(self.active).get('sha')
        return (self.snapshot_path(sha) if sha else self.home), sha

    def demo(self):
        folder, sha = self.installed_program()
        saved = self.state / 'review-demo-saved'
        db = saved / 'journal.sqlite3'
        if (saved.resolve() != saved or db.resolve() == self.db or db.is_symlink()
                or (db.exists() and (db.stat().st_nlink != 1 or not db.is_file()))):
            raise RuntimeError('Для примеров требуется отдельная база.')
        executable = self.python(folder)
        if not saved.exists():
            if not sha:
                sha = self.sync()
            elif not (self.repo / 'HEAD').is_file():
                self.sync()
            # Publish only a fully seeded database, with its source books for offline reset.
            with tempfile.TemporaryDirectory(prefix='seed-', dir=self.state) as temp:
                stage = Path(temp) / 'review-demo-new'
                stage.mkdir()
                self.prepare_review(folder, executable, stage / db.name, sha, examples=True)
                write_json(stage / 'demo.json', {'source': sha})
                stage.rename(saved)
        source = read_json(saved / 'demo.json').get('source')
        if not db.is_file() or not re.fullmatch(r'[0-9a-f]{40}', source or ''):
            raise RuntimeError('Повреждена база с примерами. Сохранённые файлы оставлены без изменений.')
        revision = (sha or source)[:12]
        write_json(saved / 'review-window.json', dict(revision=revision, login='review-admin', db=str(db)))
        print(f"База с примерами · {program_version(folder)['display_version']}. Изменения сохраняются.", flush=True)
        self.start_window(folder, executable, db, review=revision, demo=True)

    def accept(self):
        checked = read_json(self.checked)
        if not checked:
            raise RuntimeError('Сначала запустите «Проверить правки» и подтвердите завершение проверки.')
        main = self.sync()
        branch = checked['branch']
        sha = checked['sha']
        if not branch.startswith('codex/') or main != checked['main'] or self.git(
                'rev-parse', 'refs/remotes/origin/' + branch) != sha:
            raise RuntimeError('Ветка или main изменились. Проверьте правку заново.')
        if input(f'Принять {branch} ({sha[:12]}) в main и выпустить версию? Введите ДА: ').strip().casefold() != 'да':
            print('Слияние отменено.')
            return
        gh = ['gh', 'pr']
        pulls = json.loads(run([*gh, 'list', '--repo', REPO, '--head', branch, '--base', 'main',
                                '--state', 'open', '--json', 'number,headRefOid'], capture=True))
        if pulls:
            if pulls[0]['headRefOid'] != sha:
                raise RuntimeError('Коммит PR отличается от проверенного.')
            pr = str(pulls[0]['number'])
        else:
            title = self.git('log', '-1', '--format=%s', sha)
            pr = run([*gh, 'create', '--repo', REPO, '--head', branch, '--base', 'main',
                      '--title', title, '--body', f'Версия проверена владельцем на копии базы. Коммит: {sha}.'],
                     capture=True)
        run([*gh, 'merge', pr, '--repo', REPO, '--merge', '--match-head-commit', sha])
        self.checked.unlink()
        print('Правки приняты. Проверяю сборку перед выпуском.')
        self.release(accepted=(main, sha))
        print('Версия опубликована. Теперь запустите «Обновить программу».')

    def update(self):
        sha = self.sync()
        folder = self.snapshot(sha)
        version = program_version(folder)['version']
        if read_json(self.active).get('sha') == sha:
            print(f'Версия {version} уже установлена.')
            return
        executable = self.python(folder)
        run([str(executable), str(folder / 'scripts' / 'smoke_test.py')], cwd=folder)
        if self.db.is_file():
            stamp = dt.datetime.now(dt.timezone.utc).strftime('%Y%m%d-%H%M%S-%f')
            backup = self.state / 'backups' / f'journal-{stamp}.sqlite3'
            copy_database(self.db, backup)
            print(f'Резервная копия: {backup}')
        write_json(self.active, {'sha': sha, 'version': version})
        print(f'Версия {version} установлена. Откройте «Запустить журнал».')

    def launch(self):
        folder, _ = self.installed_program()
        self.start_window(folder, self.python(folder), self.db, wait=False)

    def release(self, *, accepted=None):
        sha = self.sync()
        if accepted and self.git('rev-parse', sha+'^1', sha+'^2').splitlines() != list(accepted):
            raise RuntimeError('Состав main изменился. Автоматический выпуск остановлен.')
        folder = self.snapshot(sha)
        version = program_version(folder)
        tag = 'v' + version['version']
        run([str(self.python(folder, desktop=False)), str(folder / 'scripts' / 'smoke_test.py')], cwd=folder)
        tags = run(['git', 'ls-remote', '--tags', REMOTE, f'refs/tags/{tag}'], capture=True)
        if tags:
            raise RuntimeError(f'Тег {tag} уже существует. Следующий номер для новой правки: {next_version(version["version"]).removesuffix(".0")}.')
        if not accepted and input(f'Выпустить {tag} из main ({sha[:12]})? Введите ДА: ').strip().casefold() != 'да':
            print('Выпуск отменён.')
            return
        with tempfile.TemporaryDirectory(dir=self.state) as temp:
            package = Path(temp) / f'ok-tmc-journal-{tag}.zip'
            self.package(sha, package)
            run(['gh', 'release', 'create', tag, str(package), '--repo', REPO,
                 '--target', sha, '--title', f'Операционный контроль продукции {tag}', '--notes', version['notes']])

    def test(self):
        run([str(self.python(self.home, desktop=False)), str(self.home / 'scripts' / 'smoke_test.py')],
            cwd=self.home)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=('review', 'demo', 'accept', 'update', 'launch', 'release', 'test', 'prepare'))
    parser.add_argument('--notes', help='Описание нового выпуска для prepare')
    parser.add_argument('--home', type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument('--local', action='store_true', help=argparse.SUPPRESS)
    options = parser.parse_args()
    maintenance = Maintenance(options.home)
    try:
        if options.action == 'prepare':
            if not (options.notes or '').strip():
                parser.error('Для prepare укажите описание выпуска в --notes.')
            info = program_version(options.home)
            number = next_version(info['version'])
            info.update(version=number, display_version=number.rsplit('.', 1)[0], notes=options.notes.strip())
            write_json(options.home / 'version.json', info)
            print(f'Подготовлена версия {number}.')
            return
        installed = read_json(maintenance.active)
        # Keep branch selection in the launcher even when an older release is active.
        if installed and not options.local and options.action not in ('launch', 'review'):
            script = maintenance.snapshot_path(installed['sha']) / 'scripts' / 'manage.py'
            if script.is_file() and script != Path(__file__).resolve():
                run([sys.executable, str(script), options.action, '--home', str(maintenance.home), '--local'])
                return
        maintenance.state.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(maintenance.state / 'maintenance.sqlite3', timeout=0)) as lock, lock:
            try:
                lock.execute('BEGIN IMMEDIATE')
            except sqlite3.OperationalError as error:
                raise RuntimeError('Уже выполняется другая операция с версиями. Закройте её и попробуйте снова.') from error
            getattr(maintenance, options.action)()
    except (OSError, RuntimeError, sqlite3.Error, ValueError, subprocess.CalledProcessError, subprocess.TimeoutExpired, KeyboardInterrupt) as error:
        print(f'Действие остановлено: {error}', file=sys.stderr)
        raise SystemExit(1) from error


if __name__ == '__main__':
    main()
