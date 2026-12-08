"""Render the filled spreadsheet with its own print settings."""
import os
import shutil
import subprocess
import tempfile
from pathlib import Path


class PrintError(RuntimeError):
    pass


EXCEL_EXPORT = r"""
$ErrorActionPreference = 'Stop'
$excel = $null
$book = $null
try {
    $excel = New-Object -ComObject Excel.Application
    $excel.DisplayAlerts = $false
    $excel.AutomationSecurity = 3
    $book = $excel.Workbooks.Open($env:OK_PRINT_SOURCE, 0, $true)
    $book.ExportAsFixedFormat(0, $env:OK_PRINT_OUTPUT, 0, $true, $false)
} finally {
    if ($book) { $book.Close($false) }
    if ($excel) { $excel.Quit() }
}
"""


def libreoffice_path():
    configured = os.environ.get('JOURNAL_PDF_OFFICE')
    if configured:
        executable = shutil.which(configured)
        if not executable:
            raise PrintError('Проверьте путь к LibreOffice в JOURNAL_PDF_OFFICE.')
        return executable
    for name in ('soffice.com','soffice','libreoffice'):
        if executable := shutil.which(name):
            return executable
    if os.name == 'nt':
        for variable in ('ProgramFiles','ProgramFiles(x86)'):
            folder = os.environ.get(variable)
            if folder:
                executable = Path(folder)/'LibreOffice/program/soffice.com'
                if executable.is_file():
                    return str(executable)
    return None


def render_pdf(payload):
    with tempfile.TemporaryDirectory(prefix='ok-print-') as name:
        folder = Path(name)
        source = folder/'document.xlsx'
        output = folder/'document.pdf'
        source.write_bytes(payload)
        libreoffice = libreoffice_path()
        excel = shutil.which('powershell.exe') if os.name=='nt' else None
        attempts = []
        if excel and not os.environ.get('JOURNAL_PDF_OFFICE'):
            attempts.append(([excel,'-NoProfile','-NonInteractive','-Command',EXCEL_EXPORT],
                             {**os.environ,'OK_PRINT_SOURCE':str(source),'OK_PRINT_OUTPUT':str(output)}))
        if libreoffice:
            profile = (folder/'office-profile').as_uri()
            attempts.append(([libreoffice,f'-env:UserInstallation={profile}','--headless','--convert-to','pdf',
                              '--outdir',str(folder),str(source)],None))
        for command,env in attempts:
            output.unlink(missing_ok=True)
            try:
                result = subprocess.run(command,env=env,capture_output=True,timeout=60)
                if result.returncode==0 and output.is_file():
                    pdf = output.read_bytes()
                    if pdf.startswith(b'%PDF-'):
                        return pdf
            except (OSError,subprocess.TimeoutExpired):
                continue
        raise PrintError('PDF не сформирован. На компьютере, где запущен журнал, нужен Excel или LibreOffice. '
                         'Пока можно скачать Excel и распечатать его из табличного редактора.')
