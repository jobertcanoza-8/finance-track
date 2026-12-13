const SHEET_SCHEMAS = {
  Accounts: ['id', 'name', 'type', 'opening_balance', 'created_at', 'updated_at'],
  Transactions: ['id', 'type', 'description', 'amount', 'category', 'date', 'account_id', 'to_account_id', 'card_id', 'note', 'created_at', 'updated_at'],
  Budgets: ['id', 'name', 'category', 'period', 'limit_amount', 'created_at', 'updated_at'],
  CreditCards: ['id', 'nickname', 'issuer', 'last4', 'credit_limit', 'starting_balance_owed', 'created_at', 'updated_at'],
  CardActivities: ['id', 'type', 'card_id', 'account_id', 'transaction_id', 'description', 'category', 'amount', 'date', 'note', 'created_at', 'updated_at']
};
const SHEET_NAMES = Object.keys(SHEET_SCHEMAS);
const ACCOUNT_TYPES = ['Cash', 'Bank', 'E-wallet'];
const TRANSACTION_TYPES = ['Income', 'Expense', 'Transfer', 'Card Purchase', 'Card Payment'];
const BUDGET_PERIODS = ['Weekly', 'Monthly', 'Yearly'];
const MONEY_COLUMNS = ['opening_balance', 'amount', 'limit_amount', 'credit_limit', 'starting_balance_owed'];

function doGet() {
  return HtmlService.createTemplateFromFile('Index').evaluate()
    .setTitle('Pera — Personal Finance')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
}

function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

function setupDatabase() {
  return withLock_(function () {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    if (!ss) throw new Error('No bound spreadsheet found. Open Extensions → Apps Script from your finance spreadsheet.');
    const timezone = Session.getScriptTimeZone();
    setupSheetsForSpreadsheet_(ss, timezone);
    return { ok: true, timezone: timezone, message: 'Database is ready. Existing rows were preserved.' };
  });
}

function setupSheetsForSpreadsheet_(ss, timezone) {
  if (ss.getSpreadsheetTimeZone() !== timezone) ss.setSpreadsheetTimeZone(timezone);
  SHEET_NAMES.forEach(function (name) {
      let sheet = ss.getSheetByName(name);
      if (!sheet) sheet = ss.insertSheet(name);
      const expected = SHEET_SCHEMAS[name];
      const width = Math.max(sheet.getLastColumn(), expected.length);
      const actual = sheet.getRange(1, 1, 1, width).getDisplayValues()[0];
      const hasAnyHeader = actual.some(function (cell) { return String(cell).trim() !== ''; });
      if (hasAnyHeader) {
        const existing = actual.slice(0, expected.length).map(function (cell) { return String(cell).trim(); });
        const extra = actual.slice(expected.length).some(function (cell) { return String(cell).trim() !== ''; });
        if (extra || JSON.stringify(existing) !== JSON.stringify(expected)) {
          throw new Error('Incompatible headers in "' + name + '". Expected exactly: ' + expected.join(', ') + '. Existing rows were preserved. Back up the sheet, then correct its row 1 headers before running setup again.');
        }
      } else {
        sheet.getRange(1, 1, 1, expected.length).setValues([expected]);
        sheet.setFrozenRows(1);
      }
  });
}

function api(action, payload) {
  try {
    if (action === 'getData') return withLock_(function () { return { ok: true, data: getAppData_() }; });
    if (action === 'setupDatabase') return setupDatabase();
    return withLock_(function () {
      const input = payload || {};
      rejectSensitiveData_(input);
      const result = dispatchMutation_(action, input);
      return { ok: true, data: result, snapshot: getAppData_() };
    });
  } catch (error) {
    return { ok: false, error: error && error.message ? error.message : String(error) };
  }
}

function withLock_(callback) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    return callback();
  } finally {
    lock.releaseLock();
  }
}

function dispatchMutation_(action, input) {
  ensureDatabase_();
  switch (action) {
    case 'saveAccount': return saveAccount_(input);
    case 'deleteAccount': return deleteAccount_(input);
    case 'saveTransaction': return saveTransaction_(input);
    case 'deleteTransaction': return deleteTransaction_(input);
    case 'syncCardActivities': return syncCardActivities_(input);
    case 'saveBudget': return saveBudget_(input);
    case 'deleteBudget': return deleteRowById_('Budgets', input.id, 'budget');
    case 'saveCard': return saveCard_(input);
    case 'deleteCard': return deleteCard_(input);
    default: throw new Error('Unknown action: ' + String(action));
  }
}

function ensureDatabase_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('No bound spreadsheet found. Bind this script to your finance spreadsheet first.');
  validateDatabaseSpreadsheet_(ss);
}

function validateDatabaseSpreadsheet_(ss) {
  SHEET_NAMES.forEach(function (name) {
    const sheet = ss.getSheetByName(name);
    if (!sheet) throw new Error('Database is not initialized. Run setupDatabase() to create the "' + name + '" tab.');
    const expected = SHEET_SCHEMAS[name];
    const actual = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), expected.length)).getDisplayValues()[0];
    if (JSON.stringify(actual.slice(0, expected.length).map(function (x) { return String(x).trim(); })) !== JSON.stringify(expected) ||
        actual.slice(expected.length).some(function (x) { return String(x).trim() !== ''; })) {
      throw new Error('Incompatible headers in "' + name + '". Expected exactly: ' + expected.join(', ') + '. Correct row 1 before continuing.');
    }
  });
}

function getAppData_() {
  ensureDatabase_();
  const accounts = readRows_('Accounts');
  const transactions = readRows_('Transactions');
  const budgets = readRows_('Budgets');
  const cards = readRows_('CreditCards');
  const activities = readRows_('CardActivities');
  accounts.forEach(function (account) { account.balance = calculateAccountBalance_(account, transactions); });
  cards.forEach(function (card) {
    const summary = calculateCardBalance_(card, transactions);
    card.balance_owed = summary.balance;
    card.available_credit = roundMoney_(Number(card.credit_limit) - summary.balance);
    card.utilization = Number(card.credit_limit) > 0 ? summary.balance / Number(card.credit_limit) * 100 : 0;
    card.unlinked_activity_count = activities.filter(function (activity) {
      return activity.card_id === card.id && !transactions.some(function (transaction) {
        return activityMatchesTransaction_(activity, transaction);
      });
    }).length;
  });
  return {
    accounts: accounts,
    transactions: transactions.sort(function (a, b) { return b.date.localeCompare(a.date) || b.created_at.localeCompare(a.created_at); }),
    budgets: budgets,
    cards: cards,
    activities: activities.sort(function (a, b) { return b.date.localeCompare(a.date) || b.created_at.localeCompare(a.created_at); }),
    timezone: Session.getScriptTimeZone(),
    today: Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd')
  };
}

function readRows_(sheetName) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
  if (!sheet || sheet.getLastRow() < 2) return [];
  const headers = SHEET_SCHEMAS[sheetName];
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, headers.length).getValues()
    .filter(function (row) { return row[0] !== '' && row[0] !== null; })
    .map(function (row) {
      const obj = {};
      headers.forEach(function (key, index) {
        let value = row[index];
        if (value instanceof Date && key === 'date') value = Utilities.formatDate(value, Session.getScriptTimeZone(), 'yyyy-MM-dd');
        obj[key] = value;
      });
      return obj;
    });
}

function writeRow_(sheetName, headers, id, fields, existing) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
  const now = new Date().toISOString();
  const record = {};
  headers.forEach(function (key) { record[key] = existing && existing[key] !== undefined ? existing[key] : ''; });
  Object.keys(fields).forEach(function (key) { if (headers.indexOf(key) >= 0) record[key] = fields[key]; });
  if (!existing) {
    record.id = id;
    record.created_at = now;
  }
  record.updated_at = now;
  const values = headers.map(function (key) { return record[key]; });
  let rowIndex;
  if (existing) {
    rowIndex = findRowIndex_(sheetName, id);
    if (rowIndex < 2) throw new Error('The requested record no longer exists. Refresh and try again.');
  } else {
    rowIndex = sheet.getLastRow() + 1;
  }
  const range = sheet.getRange(rowIndex, 1, 1, headers.length);
  range.setNumberFormats([headers.map(function (key) { return MONEY_COLUMNS.indexOf(key) >= 0 ? '#,##0.00' : '@'; })]);
  range.setValues([values]);
  return record;
}

function findRowIndex_(sheetName, id) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
  if (!id || sheet.getLastRow() < 2) return -1;
  const found = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).createTextFinder(String(id)).matchEntireCell(true).findNext();
  return found ? found.getRow() : -1;
}

function removeRecord_(sheetName, id) {
  const row = findRowIndex_(sheetName, id);
  if (row < 2) throw new Error('Record not found. Refresh the app and try again.');
  SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName).deleteRow(row);
}

function newId_(prefix) {
  return prefix + '_' + Utilities.getUuid().replace(/-/g, '').slice(0, 20).toUpperCase();
}

function saveAccount_(input) {
  const existing = input.id ? getById_('Accounts', input.id) : null;
  if (input.id && !existing) throw new Error('Account not found. Refresh the app and try again.');
  const name = requiredText_(input.name, 'Account name', 60);
  const type = enumValue_(input.type, ACCOUNT_TYPES, 'Account type');
  const opening = nonNegativeMoney_(input.opening_balance, 'Opening balance');
  const duplicate = readRows_('Accounts').some(function (a) { return a.id !== input.id && a.name.trim().toLowerCase() === name.toLowerCase(); });
  if (duplicate) throw new Error('An account with that name already exists.');
  return writeRow_('Accounts', SHEET_SCHEMAS.Accounts, input.id || newId_('ACC'), {
    name: name, type: type, opening_balance: opening
  }, existing);
}

function deleteAccount_(input) {
  const account = getById_('Accounts', input.id);
  if (!account) throw new Error('Account not found. Refresh the app and try again.');
  const referenced = readRows_('Transactions').some(function (t) { return t.account_id === input.id || t.to_account_id === input.id; });
  if (referenced) throw new Error('This account has movement or card-payment history. Delete or reassign those records first to preserve the ledger.');
  removeRecord_('Accounts', input.id);
  return { id: input.id };
}

function saveTransaction_(input) {
  const existing = input.id ? getById_('Transactions', input.id) : null;
  if (input.id && !existing) throw new Error('Movement not found. Refresh the app and try again.');
  const type = enumValue_(input.type, TRANSACTION_TYPES, 'Movement type');
  const description = requiredText_(input.description, 'Description', 120);
  const amount = positiveMoney_(input.amount, 'Amount');
  const category = requiredText_(input.category, 'Category', 60);
  const date = validDate_(input.date);
  const note = optionalText_(input.note, 'Note', 500);
  let accountId = '', toAccountId = '', cardId = '';
  if (type === 'Income' || type === 'Expense') {
    accountId = validAccount_(input.account_id).id;
  } else if (type === 'Transfer') {
    accountId = validAccount_(input.account_id).id;
    toAccountId = validAccount_(input.to_account_id).id;
    if (accountId === toAccountId) throw new Error('Choose two different accounts for a transfer.');
  } else if (type === 'Card Purchase') {
    cardId = validCard_(input.card_id).id;
  } else if (type === 'Card Payment') {
    cardId = validCard_(input.card_id).id;
    accountId = validAccount_(input.account_id).id;
  }
  const fields = {
    type: type, description: description, amount: amount, category: category, date: date,
    account_id: accountId, to_account_id: toAccountId, card_id: cardId, note: note
  };
  if (type === 'Card Payment') {
    const card = validCard_(cardId);
    const previousTransactions = readRows_('Transactions').filter(function (transaction) { return transaction.id !== input.id; });
    const owedAfterPayment = calculateCardBalance_(card, previousTransactions).balance - amount;
    if (roundMoney_(owedAfterPayment) < 0) throw new Error('Payment cannot exceed the card balance currently owed.');
  }
  const transactionId = input.id || newId_('TXN');
  const previousActivity = findActivityForTransaction_(transactionId);
  try {
    const record = writeRow_('Transactions', SHEET_SCHEMAS.Transactions, transactionId, fields, existing);
    syncActivity_(record);
    return record;
  } catch (error) {
    rollbackTransactionMutation_(transactionId, existing, previousActivity, error, 'save');
  }
}

function deleteTransaction_(input) {
  const transaction = getById_('Transactions', input.id);
  if (!transaction) throw new Error('Movement not found. Refresh the app and try again.');
  const activity = findActivityForTransaction_(input.id);
  try {
    removeRecord_('Transactions', input.id);
    if (activity) removeRecord_('CardActivities', activity.id);
    return { id: input.id };
  } catch (error) {
    rollbackTransactionMutation_(input.id, transaction, activity, error, 'delete');
  }
}

function findActivityForTransaction_(transactionId) {
  return readRows_('CardActivities').filter(function (item) { return item.transaction_id === transactionId; })[0] || null;
}

function activityMatchesTransaction_(activity, transaction) {
  return transaction.id === activity.transaction_id && activityDetailsMatchTransaction_(activity, transaction);
}

function activityDetailsMatchTransaction_(activity, transaction) {
  return transaction.card_id === activity.card_id &&
    transaction.type === activity.type &&
    roundMoney_(transaction.amount) === roundMoney_(activity.amount) &&
    transaction.date === activity.date &&
    transaction.account_id === activity.account_id &&
    transaction.description === activity.description &&
    transaction.category === activity.category &&
    transaction.note === activity.note;
}

function syncActivity_(transaction) {
  const activity = findActivityForTransaction_(transaction.id);
  const cardType = transaction.type === 'Card Purchase' || transaction.type === 'Card Payment';
  if (!cardType) {
    if (activity) removeRecord_('CardActivities', activity.id);
    return;
  }
  const fields = {
    type: transaction.type, card_id: transaction.card_id, account_id: transaction.account_id,
    transaction_id: transaction.id, description: transaction.description, category: transaction.category,
    amount: transaction.amount, date: transaction.date, note: transaction.note
  };
  if (activity) writeRow_('CardActivities', SHEET_SCHEMAS.CardActivities, activity.id, fields, activity);
  else writeRow_('CardActivities', SHEET_SCHEMAS.CardActivities, newId_('ACT'), fields, null);
}

function syncCardActivities_(input) {
  const card = validCard_(input.card_id);
  const transactions = readRows_('Transactions');
  const activities = readRows_('CardActivities').filter(function (activity) { return activity.card_id === card.id; });
  const plans = [];
  const reservedTransactionIds = {};
  activities.forEach(function (activity) {
    if (activity.transaction_id && transactions.some(function (transaction) {
      return transaction.id === activity.transaction_id;
    })) reservedTransactionIds[activity.transaction_id] = true;
  });
  activities.forEach(function (activity) {
    const referenced = activity.transaction_id && transactions.filter(function (transaction) {
      return transaction.id === activity.transaction_id;
    })[0];
    if (referenced) {
      if (!activityMatchesTransaction_(activity, referenced)) {
        throw new Error('Card activity ' + activity.id + ' links to a transaction with different details. Correct the existing Transactions row or its linked history first; nothing was changed.');
      }
      return;
    }
    const matches = transactions.filter(function (transaction) {
      return activityDetailsMatchTransaction_(activity, transaction);
    });
    if (matches.length > 1 || (matches.length === 1 && reservedTransactionIds[matches[0].id])) {
      throw new Error('Card activity ' + activity.id + ' has ambiguous matching transaction history. Make each row uniquely identifiable or link it by transaction ID; nothing was changed.');
    }
    const matching = matches[0];
    if (matching) {
      reservedTransactionIds[matching.id] = true;
      plans.push({ activity: activity, transactionId: matching.id, createTransaction: false });
      return;
    }
    if (activity.type !== 'Card Purchase' && activity.type !== 'Card Payment') {
      throw new Error('Card activity ' + activity.id + ' must have type Card Purchase or Card Payment. Nothing was changed.');
    }
    if (!activity.description || !activity.category || !activity.date || !activity.amount) {
      throw new Error('Card activity ' + activity.id + ' is missing a description, category, amount, or date. Nothing was changed.');
    }
    const fields = {
      type: activity.type,
      description: requiredText_(String(activity.description), 'Card activity description', 120),
      amount: positiveMoney_(activity.amount, 'Card activity amount'),
      category: requiredText_(String(activity.category), 'Card activity category', 60),
      date: validDate_(activity.date),
      account_id: activity.type === 'Card Payment' ? validAccount_(activity.account_id).id : '',
      to_account_id: '',
      card_id: card.id,
      note: optionalText_(String(activity.note || ''), 'Card activity note', 500)
    };
    plans.push({ activity: activity, fields: fields, createTransaction: true });
  });

  const newTransactions = plans.filter(function (plan) { return plan.createTransaction; }).map(function (plan) {
    return {
      id: newId_('TXN'),
      type: plan.fields.type,
      card_id: plan.fields.card_id,
      amount: plan.fields.amount
    };
  });
  if (calculateCardBalance_(card, transactions.concat(newTransactions)).balance < 0) {
    throw new Error('These card activities would make the card balance owed negative. Review payments before syncing. Nothing was changed.');
  }

  const createdTransactionIds = [];
  const updatedActivities = [];
  let linked = 0;
  let imported = 0;
  try {
    plans.forEach(function (plan) {
      let transactionId = plan.transactionId;
      if (plan.createTransaction) {
        transactionId = newTransactions[imported].id;
        writeRow_('Transactions', SHEET_SCHEMAS.Transactions, transactionId, plan.fields, null);
        createdTransactionIds.push(transactionId);
        imported += 1;
      }
      if (!plan.activity.transaction_id || plan.activity.transaction_id !== transactionId) {
        updatedActivities.push(plan.activity);
        writeRow_('CardActivities', SHEET_SCHEMAS.CardActivities, plan.activity.id, {
          transaction_id: transactionId
        }, plan.activity);
        linked += 1;
      }
    });
  } catch (error) {
    const rollbackErrors = [];
    createdTransactionIds.forEach(function (id) {
      try {
        removeRecord_('Transactions', id);
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError.message);
      }
    });
    updatedActivities.forEach(function (activity) {
      try {
        restoreRow_('CardActivities', activity.id, activity);
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError.message);
      }
    });
    if (rollbackErrors.length) {
      throw new Error('Could not sync card activity: ' + error.message + '. Rollback also failed: ' + rollbackErrors.join('; ') + '. Inspect Transactions and CardActivities before retrying.');
    }
    throw new Error('Could not sync card activity: ' + error.message + '. Changes were rolled back.');
  }
  return { linked: linked, imported: imported };
}

function rollbackTransactionMutation_(transactionId, previousTransaction, previousActivity, cause, operation) {
  const rollbackErrors = [];
  try {
    restoreRow_('Transactions', transactionId, previousTransaction);
  } catch (error) {
    rollbackErrors.push('transaction: ' + error.message);
  }
  try {
    const currentActivities = readRows_('CardActivities').filter(function (activity) { return activity.transaction_id === transactionId; });
    currentActivities.forEach(function (activity) { removeRecord_('CardActivities', activity.id); });
    if (previousActivity) restoreRow_('CardActivities', previousActivity.id, previousActivity);
  } catch (error) {
    rollbackErrors.push('card activity: ' + error.message);
  }
  const message = 'Could not ' + operation + ' the movement and its card activity: ' + cause.message;
  if (rollbackErrors.length) throw new Error(message + ' Rollback also failed (' + rollbackErrors.join('; ') + '). Inspect the Transactions and CardActivities tabs before retrying.');
  throw new Error(message + ' The original data was restored; refresh before retrying.');
}

function restoreRow_(sheetName, id, previous) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
  const rowIndex = findRowIndex_(sheetName, id);
  if (!previous) {
    if (rowIndex >= 2) sheet.deleteRow(rowIndex);
    return;
  }
  const values = SHEET_SCHEMAS[sheetName].map(function (key) { return previous[key] === undefined ? '' : previous[key]; });
  const targetRow = rowIndex >= 2 ? rowIndex : sheet.getLastRow() + 1;
  const range = sheet.getRange(targetRow, 1, 1, values.length);
  range.setNumberFormats([SHEET_SCHEMAS[sheetName].map(function (key) { return MONEY_COLUMNS.indexOf(key) >= 0 ? '#,##0.00' : '@'; })]);
  range.setValues([values]);
}

function saveBudget_(input) {
  const existing = input.id ? getById_('Budgets', input.id) : null;
  if (input.id && !existing) throw new Error('Budget not found. Refresh the app and try again.');
  const name = requiredText_(input.name, 'Budget name', 60);
  const category = requiredText_(input.category, 'Expense category', 60);
  const period = enumValue_(input.period, BUDGET_PERIODS, 'Budget period');
  const limit = positiveMoney_(input.limit_amount, 'Budget limit');
  const duplicate = readRows_('Budgets').some(function (budget) {
    return budget.id !== input.id && budget.name.trim().toLowerCase() === name.toLowerCase();
  });
  if (duplicate) throw new Error('A budget with that name already exists.');
  return writeRow_('Budgets', SHEET_SCHEMAS.Budgets, input.id || newId_('BDG'), {
    name: name, category: category, period: period, limit_amount: limit
  }, existing);
}

function saveCard_(input) {
  const existing = input.id ? getById_('CreditCards', input.id) : null;
  if (input.id && !existing) throw new Error('Credit card not found. Refresh the app and try again.');
  const nickname = requiredText_(input.nickname, 'Card nickname', 60);
  const issuer = requiredText_(input.issuer, 'Card issuer', 60);
  const last4 = String(input.last4 == null ? '' : input.last4).trim();
  if (!/^\d{4}$/.test(last4)) throw new Error('Last 4 digits must contain exactly four digits.');
  const creditLimit = positiveMoney_(input.credit_limit, 'Credit limit');
  const starting = nonNegativeMoney_(input.starting_balance_owed === undefined || input.starting_balance_owed === '' ? 0 : input.starting_balance_owed, 'Starting balance owed');
  const duplicate = readRows_('CreditCards').some(function (card) { return card.id !== input.id && card.nickname.trim().toLowerCase() === nickname.toLowerCase(); });
  if (duplicate) throw new Error('A card with that nickname already exists.');
  const saved = writeRow_('CreditCards', SHEET_SCHEMAS.CreditCards, input.id || newId_('CRD'), {
    nickname: nickname, issuer: issuer, last4: last4, credit_limit: creditLimit, starting_balance_owed: starting
  }, existing);
  return saved;
}

function deleteCard_(input) {
  const card = getById_('CreditCards', input.id);
  if (!card) throw new Error('Credit card not found. Refresh the app and try again.');
  const referenced = readRows_('Transactions').some(function (t) { return t.card_id === input.id; });
  if (referenced) throw new Error('This card has activity history. Delete or reassign its movements first to preserve the ledger.');
  removeRecord_('CreditCards', input.id);
  return { id: input.id };
}

function deleteRowById_(sheetName, id, label) {
  if (!getById_(sheetName, id)) throw new Error(label + ' not found. Refresh the app and try again.');
  removeRecord_(sheetName, id);
  return { id: id };
}

function getById_(sheetName, id) {
  if (!id) return null;
  return readRows_(sheetName).filter(function (row) { return row.id === String(id); })[0] || null;
}

function validAccount_(id) {
  const account = getById_('Accounts', id);
  if (!account) throw new Error('Select a valid cash, bank, or e-wallet account.');
  return account;
}

function validCard_(id) {
  const card = getById_('CreditCards', id);
  if (!card) throw new Error('Select a valid credit card.');
  return card;
}

function calculateAccountBalance_(account, transactions) {
  let balance = Number(account.opening_balance) || 0;
  transactions.forEach(function (t) {
    const amount = Number(t.amount) || 0;
    if ((t.type === 'Income' && t.account_id === account.id) ||
        (t.type === 'Transfer' && t.to_account_id === account.id)) balance += amount;
    if (((t.type === 'Expense' || t.type === 'Card Payment') && t.account_id === account.id) ||
        (t.type === 'Transfer' && t.account_id === account.id)) balance -= amount;
  });
  return roundMoney_(balance);
}

function calculateCardBalance_(card, transactions) {
  let balance = Number(card.starting_balance_owed) || 0;
  transactions.forEach(function (transaction) {
    if (transaction.card_id !== card.id) return;
    if (transaction.type === 'Card Purchase') balance += Number(transaction.amount) || 0;
    if (transaction.type === 'Card Payment') balance -= Number(transaction.amount) || 0;
  });
  return { balance: roundMoney_(balance) };
}

function roundMoney_(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function formatPhp_(value) {
  const amount = roundMoney_(value);
  const fixed = Math.abs(amount).toFixed(2).split('.');
  fixed[0] = fixed[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (amount < 0 ? '-₱' : '₱') + fixed.join('.');
}

function positiveMoney_(value, label) {
  const amount = parseMoney_(value, label);
  if (amount <= 0) throw new Error(label + ' must be greater than zero.');
  return amount;
}

function nonNegativeMoney_(value, label) {
  const amount = parseMoney_(value, label);
  if (amount < 0) throw new Error(label + ' cannot be negative.');
  return amount;
}

function parseMoney_(value, label) {
  if (value === null || value === undefined || typeof value === 'boolean' || (typeof value !== 'number' && typeof value !== 'string')) {
    throw new Error(label + ' must be a valid PHP amount.');
  }
  if (typeof value === 'string' && !/^-?(?:\d+\.?\d*|\.\d+)$/.test(value.trim())) throw new Error(label + ' must be a valid PHP amount.');
  const amount = Number(value);
  if (!isFinite(amount) || amount > 999999999999 || amount < -999999999999) throw new Error(label + ' must be a valid PHP amount.');
  return roundMoney_(amount);
}

function requiredText_(value, label, maxLength) {
  if (typeof value !== 'string') throw new Error(label + ' must be text.');
  const text = value.trim();
  if (!text) throw new Error(label + ' is required.');
  if (text.length > maxLength) throw new Error(label + ' must be ' + maxLength + ' characters or fewer.');
  if (/^=/.test(text)) throw new Error(label + ' cannot begin with a spreadsheet formula character.');
  return text;
}

function optionalText_(value, label, maxLength) {
  if (value == null) return '';
  if (typeof value !== 'string') throw new Error(label + ' must be text.');
  const text = value.trim();
  if (text.length > maxLength) throw new Error(label + ' must be ' + maxLength + ' characters or fewer.');
  if (/^=/.test(text)) throw new Error(label + ' cannot begin with a spreadsheet formula character.');
  return text;
}

function enumValue_(value, allowed, label) {
  if (allowed.indexOf(value) < 0) throw new Error('Choose a valid ' + label.toLowerCase() + '.');
  return value;
}

function validDate_(value) {
  const date = String(value == null ? '' : value).trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new Error('Date must be in YYYY-MM-DD format.');
  const parsed = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (parsed.getUTCFullYear() !== Number(match[1]) || parsed.getUTCMonth() !== Number(match[2]) - 1 || parsed.getUTCDate() !== Number(match[3])) {
    throw new Error('Enter a real calendar date.');
  }
  return date;
}

function periodBounds_(period, dateString) {
  const date = validDate_(dateString);
  const parts = date.split('-').map(Number);
  const utc = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  if (period === 'Weekly') {
    const day = (utc.getUTCDay() + 6) % 7;
    utc.setUTCDate(utc.getUTCDate() - day);
    const start = utc.toISOString().slice(0, 10);
    utc.setUTCDate(utc.getUTCDate() + 6);
    return { start: start, end: utc.toISOString().slice(0, 10) };
  }
  if (period === 'Monthly') return {
    start: parts[0] + '-' + pad2_(parts[1]) + '-01',
    end: parts[0] + '-' + pad2_(parts[1]) + '-' + pad2_(new Date(Date.UTC(parts[0], parts[1], 0)).getUTCDate())
  };
  if (period === 'Yearly') return { start: parts[0] + '-01-01', end: parts[0] + '-12-31' };
  throw new Error('Unsupported budget period.');
}

function pad2_(value) {
  return value < 10 ? '0' + value : String(value);
}

function budgetSpending_(budget, transactions, dateString) {
  const bounds = periodBounds_(budget.period, dateString);
  const category = String(budget.category).trim().toLowerCase();
  const spent = transactions.reduce(function (total, transaction) {
    if (transaction.type === 'Expense' || transaction.type === 'Card Purchase') {
      if (String(transaction.category).trim().toLowerCase() === category &&
          transaction.date >= bounds.start && transaction.date <= bounds.end) total += Number(transaction.amount) || 0;
    }
    return total;
  }, 0);
  return { start: bounds.start, end: bounds.end, spent: roundMoney_(spent), remaining: roundMoney_(Number(budget.limit_amount) - spent) };
}

function rejectSensitiveData_(value, path) {
  path = path || '';
  if (value && typeof value === 'object') {
    Object.keys(value).forEach(function (key) {
      if (/(full.?card.?number|card.?number|card.?no)/i.test(key)) {
        throw new Error('Full card numbers are not allowed. Store only the card’s last 4 digits.');
      }
      if (/(cvv|cvc|security.?code|pin|password|passcode|credential|bank.?(login|user.?name|account))/i.test(key)) {
        throw new Error('Do not enter CVV/CVC codes, PINs, passwords, or bank credentials. This app never stores them.');
      }
      if ((key === 'id' || /_id$/i.test(key)) && isGeneratedId_(value[key])) return;
      rejectSensitiveData_(value[key], path + '.' + key);
    });
    return;
  }

  function isGeneratedId_(value) {
    return typeof value === 'string' && /^(ACC|TXN|BDG|CRD|ACT)_[0-9A-F]{20}$/i.test(value);
  }
  if (typeof value === 'number' && Number.isInteger(value) && Math.abs(value) >= 1e13 && Math.abs(value) < 1e19) {
    throw new Error('Full card numbers are not allowed. Store only the card’s last 4 digits.');
  }
  if (typeof value !== 'string') return;
  if (/\b(cvv|cvc|security\s*code|pin|password|passcode|credentials?|bank\s*(login|user.?name|credentials?))\b/i.test(value)) {
    throw new Error('Do not enter CVV/CVC codes, PINs, passwords, or bank credentials. This app never stores them.');
  }
  const digitRuns = value.match(/(?:\d[\s-]*){13,19}/g) || [];
  if (digitRuns.some(function (run) { return run.replace(/\D/g, '').length >= 13; })) {
    throw new Error('Full card numbers are not allowed. Store only the card’s last 4 digits.');
  }
  if (/(cvv|cvc|security.?code|pin|password|passcode|credential)/i.test(path)) {
    throw new Error('Do not enter CVV/CVC codes, PINs, passwords, or bank credentials. This app never stores them.');
  }
}
