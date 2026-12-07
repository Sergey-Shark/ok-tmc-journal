"""Verify the journal with synthetic data, independently of any working database."""

import io
import json
import os
import sys
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.request import Request, urlopen

import openpyxl

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'app'))
import server


class JournalSmokeTest(unittest.TestCase):
    def test_import_read_save_and_export(self):
        with tempfile.TemporaryDirectory() as temp:
            server.DB = Path(temp) / 'test.sqlite3'
            source = Path(temp) / 'sample.xlsx'
            book = openpyxl.Workbook()
            sheet = book.active
            sheet.title = 'Журнал ОК'
            headers = [f'Колонка {i}' for i in range(54)]
            headers[1], headers[20] = 'Дата контроля', 'Количество НП'
            sheet.append(headers)
            row = [''] * 54
            row[:3] = [1, '2026-01-12', 'Тестовое изделие']
            row[18:21] = [10, 4, 1]
            sheet.append(row)
            book.save(source)
            self.assertTrue(server.initialize(source))
            with ThreadingHTTPServer(('127.0.0.1', 0), server.Handler) as http:
                worker = threading.Thread(target=http.serve_forever)
                worker.start()
                base = 'http://127.0.0.1:' + str(http.server_address[1])
                try:
                    with urlopen(base + '/api/data', timeout=5) as response:
                        payload = json.load(response)
                    self.assertEqual(len(payload['records']), 1)
                    self.assertEqual(payload.get('version'), getattr(server, 'VERSION', {}).get('version'))
                    id_, *record = payload['records'][0]
                    record[2] = 'Проверено повторно'
                    request = Request(f'{base}/api/records/{id_}', data=json.dumps(record).encode())
                    with urlopen(request, timeout=5) as response:
                        self.assertTrue(json.load(response)['ok'])
                    export = Request(base + '/api/export', data=json.dumps({'ids': [id_]}).encode())
                    with urlopen(export, timeout=5) as response:
                        output = openpyxl.load_workbook(io.BytesIO(response.read()), read_only=True)
                    try:
                        rows = list(output['Журнал ОК'].values)
                        self.assertEqual(len(rows), 2)
                        self.assertEqual(rows[1][2], 'Проверено повторно')
                    finally:
                        output.close()
                finally:
                    http.shutdown()
                    worker.join()


if __name__ == '__main__':
    os.environ.pop('JOURNAL_REVIEW', None)
    unittest.main()
