import sys
from openpyxl import Workbook

# The workbook the attachment tests read: a sheet with shared strings, booleans, a gap and a far column, and a hidden sheet.
wb = Workbook()
ws = wb.active
ws.title = 'Invoices'
ws.append(['Invoice', 'Customer', 'Amount', 'Paid'])
ws.append([1001, 'Acme & Sons <Ltd>', 1250.5, True])
ws.append([1002, 'Beta "Co"', 99, False])
ws['A5'] = 1004
ws['F5'] = 'far column'
rates = wb.create_sheet('Rates')
rates.append(['Tax', 'rounded half up'])
rates.sheet_state = 'hidden'
wb.save(sys.argv[1])
print('written')
