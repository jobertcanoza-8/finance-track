function runFinanceTests() {
  const cases = [
    ['account balance includes income, expenses, transfers and payments', testAccountBalanceCalculation_],
    ['transfer accounting moves value between accounts only', testTransferAccounting_],
    ['card purchase and payment accounting stay distinct', testCardAccounting_],
    ['card history detects transaction mismatches', testCardActivityMatching_],
    ['unlinked card history matches transaction details for safe linking', testUnlinkedCardActivityMatching_],
    ['PHP amounts round and format consistently', testPhpFormatting_],
    ['weekly, monthly and yearly periods use local calendar dates', testBudgetPeriodBoundaries_],
    ['database setup is idempotent and preserves existing rows', testDatabaseSetupIsIdempotent_],
    ['database setup rejects incompatible headers without wiping rows', testHeaderMismatchProtection_],
    ['server validators reject invalid amounts, dates and sensitive data', testServerInputValidation_]
  ];
  const failures = [];
  cases.forEach(function (testCase) {
    try {
      testCase[1]();
      Logger.log('PASS ' + testCase[0]);
    } catch (error) {
      failures.push(testCase[0] + ': ' + error.message);
      Logger.log('FAIL ' + testCase[0] + ': ' + error.message);
    }
  });
  if (failures.length) throw new Error(failures.length + ' finance test(s) failed:\n' + failures.join('\n'));
  return { passed: cases.length, failed: 0 };
}

function testAccountBalanceCalculation_() {
  const account = { id: 'ACC_A', opening_balance: 1000 };
  const transactions = [
    { type: 'Income', account_id: 'ACC_A', amount: 500 },
    { type: 'Expense', account_id: 'ACC_A', amount: 100 },
    { type: 'Transfer', account_id: 'ACC_A', to_account_id: 'ACC_B', amount: 200 },
    { type: 'Card Purchase', card_id: 'CRD_A', amount: 80 },
    { type: 'Card Payment', account_id: 'ACC_A', card_id: 'CRD_A', amount: 50 }
  ];
  assertEqual_(calculateAccountBalance_(account, transactions), 1150);
}

function testTransferAccounting_() {
  const transactions = [{ type: 'Transfer', account_id: 'ACC_A', to_account_id: 'ACC_B', amount: 250 }];
  assertEqual_(calculateAccountBalance_({ id: 'ACC_A', opening_balance: 500 }, transactions), 250);
  assertEqual_(calculateAccountBalance_({ id: 'ACC_B', opening_balance: 20 }, transactions), 270);
}

function testCardAccounting_() {
  const card = { id: 'CRD_A', starting_balance_owed: 100 };
  const transactions = [
    { id: 'TXN_PURCHASE', type: 'Card Purchase', card_id: 'CRD_A', amount: 80, category: ' Food ', date: '2026-03-03' },
    { id: 'TXN_PAYMENT', type: 'Card Payment', card_id: 'CRD_A', account_id: 'ACC_A', amount: 30, category: ' Food ', date: '2026-03-04' }
  ];
  assertEqual_(calculateCardBalance_(card, transactions).balance, 150);
  assertEqual_(calculateAccountBalance_({ id: 'ACC_A', opening_balance: 200 }, transactions), 170);
  const budget = { category: 'food', period: 'Monthly', limit_amount: 500 };
  assertEqual_(budgetSpending_(budget, transactions, '2026-03-15').spent, 80);
}

function testCardActivityMatching_() {
  const transaction = {
    id: 'TXN_A', card_id: 'CRD_A', type: 'Card Purchase', amount: 25,
    date: '2026-03-03', account_id: '', description: 'Groceries', category: 'Food', note: ''
  };
  const activity = {
    transaction_id: 'TXN_A', card_id: 'CRD_A', type: 'Card Purchase', amount: 25,
    date: '2026-03-03', account_id: '', description: 'Groceries', category: 'Food', note: ''
  };
  assertEqual_(activityMatchesTransaction_(activity, transaction), true);
  activity.amount = 30;
  assertEqual_(activityMatchesTransaction_(activity, transaction), false);
}

function testUnlinkedCardActivityMatching_() {
  const transaction = {
    id: 'TXN_A', card_id: 'CRD_A', type: 'Card Purchase', amount: 25,
    date: '2026-03-03', account_id: '', description: 'Groceries', category: 'Food', note: ''
  };
  const activity = {
    transaction_id: '', card_id: 'CRD_A', type: 'Card Purchase', amount: 25,
    date: '2026-03-03', account_id: '', description: 'Groceries', category: 'Food', note: ''
  };
  assertEqual_(activityDetailsMatchTransaction_(activity, transaction), true);
  assertEqual_(activityMatchesTransaction_(activity, transaction), false);
}

function testPhpFormatting_() {
  assertEqual_(roundMoney_(1234.565), 1234.57);
  assertEqual_(formatPhp_(1234.5), '₱1,234.50');
  assertEqual_(formatPhp_(-9), '-₱9.00');
  assertEqual_(formatPhp_(0), '₱0.00');
}

function testBudgetPeriodBoundaries_() {
  assertDeepEqual_(periodBounds_('Weekly', '2026-12-13'), { start: '2026-12-07', end: '2026-12-13' });
  assertDeepEqual_(periodBounds_('Weekly', '2026-12-14'), { start: '2026-12-14', end: '2026-12-20' });
  assertDeepEqual_(periodBounds_('Monthly', '2024-02-29'), { start: '2024-02-01', end: '2024-02-29' });
  assertDeepEqual_(periodBounds_('Yearly', '2026-12-31'), { start: '2026-01-01', end: '2026-12-31' });
  assertThrows_(function () { periodBounds_('Monthly', '2026-02-30'); }, 'real calendar date');
}

function testDatabaseSetupIsIdempotent_() {
  const spreadsheet = new FakeSpreadsheet_();
  setupSheetsForSpreadsheet_(spreadsheet, 'Asia/Manila');
  const accounts = spreadsheet.getSheetByName('Accounts');
  accounts.rows.push(['ACC_KEEP', 'Wallet', 'Cash', 0, 'created', 'updated']);
  setupSheetsForSpreadsheet_(spreadsheet, 'Asia/Manila');
  assertEqual_(accounts.rows.length, 2);
  assertEqual_(accounts.rows[1][0], 'ACC_KEEP');
  assertEqual_(spreadsheet.getSpreadsheetTimeZone(), 'Asia/Manila');
  validateDatabaseSpreadsheet_(spreadsheet);
}

function testHeaderMismatchProtection_() {
  const spreadsheet = new FakeSpreadsheet_();
  const accountSheet = spreadsheet.insertSheet('Accounts');
  accountSheet.rows[0] = ['id', 'wrong_header', 'type', 'opening_balance', 'created_at', 'updated_at'];
  accountSheet.rows.push(['ACC_KEEP', 'My data', 'Cash', 10, 'created', 'updated']);
  assertThrows_(function () { setupSheetsForSpreadsheet_(spreadsheet, 'Asia/Manila'); }, 'Incompatible headers in "Accounts"');
  assertEqual_(accountSheet.rows[1][1], 'My data');
}

function testServerInputValidation_() {
  assertThrows_(function () { positiveMoney_(0, 'Amount'); }, 'greater than zero');
  assertThrows_(function () { positiveMoney_('not-money', 'Amount'); }, 'valid PHP amount');
  assertThrows_(function () { validDate_('2026-13-01'); }, 'real calendar date');
  assertThrows_(function () { enumValue_('Daily', BUDGET_PERIODS, 'Budget period'); }, 'valid budget period');
  assertThrows_(function () { rejectSensitiveData_({ note: 'CVV: 123' }); }, 'Do not enter CVV/CVC');
  assertThrows_(function () { rejectSensitiveData_({ note: 'My PIN is 1234' }); }, 'Do not enter CVV/CVC');
  assertThrows_(function () { rejectSensitiveData_({ card_number: '4111 1111 1111 1111' }); }, 'Full card numbers');
  assertThrows_(function () { rejectSensitiveData_({ pin: 1234 }); }, 'Do not enter CVV/CVC');
  assertThrows_(function () { rejectSensitiveData_({ description: 4111111111111111 }); }, 'Full card numbers');
  assertThrows_(function () { requiredText_('=IMPORTXML("https://example.invalid")', 'Description', 120); }, 'spreadsheet formula');
  assertThrows_(function () { positiveMoney_('0x10', 'Amount'); }, 'valid PHP amount');
  assertEqual_(validDate_('2026-12-13'), '2026-12-13');
  assertEqual_(positiveMoney_('10.239', 'Amount'), 10.24);
}

function assertEqual_(actual, expected) {
  if (actual !== expected) throw new Error('Expected ' + JSON.stringify(expected) + ', received ' + JSON.stringify(actual));
}

function assertDeepEqual_(actual, expected) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('Expected ' + JSON.stringify(expected) + ', received ' + JSON.stringify(actual));
}

function assertThrows_(callback, messageFragment) {
  try {
    callback();
  } catch (error) {
    if (error.message.indexOf(messageFragment) < 0) throw new Error('Expected error containing "' + messageFragment + '", received "' + error.message + '"');
    return;
  }
  throw new Error('Expected an error containing "' + messageFragment + '".');
}

function FakeSpreadsheet_() {
  this.sheets = {};
  this.timezone = 'UTC';
}

FakeSpreadsheet_.prototype.getSpreadsheetTimeZone = function () { return this.timezone; };
FakeSpreadsheet_.prototype.setSpreadsheetTimeZone = function (timezone) { this.timezone = timezone; };
FakeSpreadsheet_.prototype.getSheetByName = function (name) { return this.sheets[name] || null; };
FakeSpreadsheet_.prototype.insertSheet = function (name) {
  const sheet = new FakeSheet_();
  this.sheets[name] = sheet;
  return sheet;
};

function FakeSheet_() {
  this.rows = [[]];
  this.frozen = 0;
}

FakeSheet_.prototype.getLastColumn = function () { return this.rows[0].filter(function (value) { return value !== ''; }).length; };
FakeSheet_.prototype.getRange = function (row, column, rowCount, columnCount) {
  const sheet = this;
  return {
    getDisplayValues: function () {
      const output = [];
      for (let r = row - 1; r < row - 1 + rowCount; r++) {
        const values = sheet.rows[r] || [];
        output.push(Array.from({ length: columnCount }, function (_, c) { return values[column - 1 + c] || ''; }));
      }
      return output;
    },
    setValues: function (matrix) {
      matrix.forEach(function (values, r) {
        const index = row - 1 + r;
        if (!sheet.rows[index]) sheet.rows[index] = [];
        values.forEach(function (value, c) { sheet.rows[index][column - 1 + c] = value; });
      });
    }
  };
};
FakeSheet_.prototype.setFrozenRows = function (count) { this.frozen = count; };
