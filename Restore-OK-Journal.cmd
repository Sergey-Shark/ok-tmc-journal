@echo off
setlocal
chcp 65001 >nul
set "PYTHONUTF8=1"
where py >nul 2>nul
if errorlevel 1 (
    set "PYTHON=python"
) else (
    set "PYTHON=py -3"
)
%PYTHON% -c "import pathlib,sys; p=pathlib.Path(sys.argv[1]); payload=p.read_text(encoding='utf-8').split(chr(10)+'# --- PYTHON ---'+chr(10),1)[1]; exec(compile(payload,str(p),'exec'))" "%~f0"
set "RESULT=%ERRORLEVEL%"
if not "%RESULT%"=="0" echo Repair did not complete. Copy the message above for support.
pause
exit /b %RESULT%
# --- PYTHON ---
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from contextlib import closing
from datetime import datetime

REMOTE = 'https://github.com/Sergey-Shark/ok-tmc-journal.git'
ACCEPTED_04 = '731f259a9d6bd850818f55f68bc33c835ca94b03'
MAIN = 'refs/remotes/origin/main'
LAUNCHERS = (
    'Запустить журнал.bat',
    'Обновить программу.bat',
    'Открыть базу с примерами.bat',
    'app/run.bat',
    'scripts/manage.py',
    'scripts/maintenance.bat',
)


def show(message):
    print(message, flush=True)


def run(*arguments, **kwargs):
    return subprocess.run(arguments, check=True, **kwargs)


def replace_file(source, destination):
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as stream:
        pending = Path(stream.name)
    try:
        shutil.copyfile(source, pending)
        pending.replace(destination)
    finally:
        pending.unlink(missing_ok=True)


def count_records(db):
    if not db.is_file():
        return 'файл ещё не создан'
    try:
        with closing(sqlite3.connect(db.resolve().as_uri() + '?mode=ro', uri=True, timeout=1)) as connection:
            if connection.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='records'").fetchone():
                return f'{connection.execute("SELECT COUNT(*) FROM records").fetchone()[0]} записей'
    except sqlite3.Error:
        return 'число записей сейчас недоступно'
    return 'таблица журнала отсутствует'


def restore(home, *, start=True):
    if not (home / 'app/desktop.py').is_file() or not (home / 'version.json').is_file():
        raise RuntimeError('Положите Restore-OK-Journal.cmd в существующую папку журнала рядом с BAT-файлами.')
    state = home / '.updates'
    state.mkdir(exist_ok=True)
    database = Path(os.environ.get('JOURNAL_DB', home / 'app/journal.sqlite3')).resolve()
    show(f'Папка запуска: {home}')
    show(f'База: {database} ({count_records(database)})')
    workplace = database.with_name('workplace.json')
    if workplace.is_file():
        show('Найдена настройка общего сервера. Подключение будет сохранено.')

    repo = state / 'repo.git'
    if not (repo / 'HEAD').is_file():
        run('git', 'init', '--bare', str(repo), timeout=20)
    git = ('git', '--git-dir', str(repo))
    env = {**os.environ, 'GIT_TERMINAL_PROMPT': '0', 'GCM_INTERACTIVE': 'never'}
    show('Загружаю принятую основную ветку с GitHub…')
    run(*git, 'fetch', '--no-tags', REMOTE, '+refs/heads/main:' + MAIN, env=env, timeout=120)
    run(*git, 'merge-base', '--is-ancestor', ACCEPTED_04, MAIN, timeout=10)
    payload = run(*git, 'show', ACCEPTED_04 + ':scripts/manage.py', stdout=subprocess.PIPE, timeout=10).stdout

    with tempfile.TemporaryDirectory(prefix='repair-', dir=state) as temp:
        manager = Path(temp) / 'manage.py'
        manager.write_bytes(payload)
        run(sys.executable, str(manager), 'update', '--home', str(home), '--local', timeout=600)

    active = json.loads((state / 'active.json').read_text(encoding='utf-8'))
    sha = active['sha']
    main = run(*git, 'rev-parse', MAIN, stdout=subprocess.PIPE, text=True, timeout=10).stdout.strip()
    if sha != main:
        raise RuntimeError('После обновления активный снимок отличается от основной ветки. Запуск не переключён.')
    run(*git, 'merge-base', '--is-ancestor', ACCEPTED_04, sha, timeout=10)
    version_folder = state / 'versions' / sha
    metadata = json.loads((version_folder / 'version.json').read_text(encoding='utf-8'))
    if not (version_folder / 'app/public/control-registers.js').is_file():
        raise RuntimeError('В установленном снимке отсутствует раздел операционного контроля.')
    for name in LAUNCHERS:
        if not (version_folder / name).is_file():
            raise RuntimeError(f'В принятой версии отсутствует {name}.')

    stamp = datetime.now().strftime('%Y%m%d-%H%M%S-%f')
    backup = state / 'launcher-backups' / stamp
    for name in LAUNCHERS:
        destination = home / name
        if destination.is_file():
            copy = backup / name
            copy.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(destination, copy)
    for name in LAUNCHERS:
        replace_file(version_folder / name, home / name)
    show(f'Команды запуска восстановлены. Резервные копии: {backup}')
    show(f'Активная версия {metadata.get("display_version") or metadata["version"]} · {sha[:12]}.')
    if start:
        run(sys.executable, str(version_folder / 'scripts/manage.py'), 'launch',
            '--home', str(home), '--local', timeout=300)


if __name__ == '__main__':
    try:
        restore(Path(sys.argv[1]).resolve().parent)
    except (OSError, RuntimeError, subprocess.SubprocessError, ValueError, KeyError) as error:
        show(f'Восстановление остановлено: {error}')
        raise SystemExit(1) from error
