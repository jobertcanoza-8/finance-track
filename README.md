# Pera — Personal Finance Tracker

A private, responsive PHP finance tracker built with Google Apps Script and a bound Google Sheet. Google Sheets is the app's only database. The app records cash, bank and e-wallet accounts; income, expenses and transfers; weekly, monthly and yearly budgets; and credit-card purchases and payments.

The app's **Cash Flow** section combines account management with the full movement ledger. The separate **Income** section records any user-named income source (for example 13th month, bonus, project incentive, or business income), deposits it to an account, and summarizes income by source and reporting period.

## What it tracks

- **PHP only:** amounts use Philippine Peso (`₱`) and `en-PH` formatting. The Apps Script manifest defaults to `Asia/Manila`; database setup synchronizes the spreadsheet timezone with the script timezone, and all reporting periods use that timezone's local calendar date.
- **Cash Flow:** multiple uniquely named cash, bank and e-wallet accounts, non-negative opening balances, searchable and editable movements, and balances derived from the transaction ledger.
- **Income:** customizable source names, income details, amount, date received, deposit account and optional note, with totals by week, month, year or all time and a source breakdown.
- **Budgets:** user-defined category budgets, case-insensitive trimmed category matching, weekly (Monday–Sunday), monthly, and yearly periods. Cash expenses and card purchases count as spending; card payments do not.
- **Credit cards:** nickname, issuer and last four digits only; credit limits, starting owed balances, available credit, utilization and complete card-activity history. A purchase increases card debt and expenses without changing cash. A payment reduces card debt and the selected account balance without creating another expense.
- **Private by default:** the manifest sets web-app access to **Only myself** and execution to **Me**. Never share a deployed URL or change its access setting unless you intentionally want to share your financial data.

## Requirements

- A Google account and a Google Sheet you own.
- A modern browser. iPhone Safari and iOS Home Screen standalone mode are supported.
- Optional deployment tooling: Node.js/npm and [`@google/clasp`](https://github.com/google/clasp). A Mac or external backend is not required.

## Create and bind the spreadsheet

1. Create a new Google Sheet for this app. Keep it private.
2. In the sheet, open **File → Settings → General → Time zone** and choose **(GMT+08:00) Manila**.
3. Open **Extensions → Apps Script** from that sheet. This creates a *bound* script that uses the sheet as its database.
4. In Apps Script **Project Settings**, set the time zone to **(GMT+08:00) Manila**. Keep the project's time zone and the spreadsheet time zone aligned.
5. Add the files in this repository to the Apps Script project, preserving names and case:
   - `Code.gs`
   - `Tests.gs`
   - `Index.html`
   - `Stylesheet.html`
   - `JavaScript.html`
   - `appsscript.json` (enable **Show "appsscript.json" manifest file in editor settings** before adding or editing it)
6. Save the project. Run `setupDatabase` from the Apps Script editor once and approve the requested Google Sheets permissions. Setup creates the five tabs (`Accounts`, `Transactions`, `Budgets`, `CreditCards`, `CardActivities`) and their exact headers. Running it again is safe: existing rows are retained. If a tab has incompatible headers, setup reports the expected schema and stops rather than replacing data. Back up the sheet and fix row 1 before retrying.
7. Optionally run `runFinanceTests` in the Apps Script editor. It runs the included backend unit and in-memory database setup tests; see [Testing](#testing-and-runtime-limitations).

## Deploy privately as a Web App

1. In Apps Script, select **Deploy → New deployment**.
2. Choose **Web app**.
3. Set **Execute as** to **Me** and **Who has access** to **Only myself**.
4. Select **Deploy**, complete any authorization prompt, and open the resulting `/exec` URL. If the spreadsheet has not been initialized yet, use the app's **Initialize spreadsheet** prompt or run `setupDatabase` from the Apps Script editor.
5. On subsequent code changes, create a new version and edit the existing deployment to point to that version. A development `/dev` URL is available to script editors but is not the production URL.

The app's privacy depends on the deployment access setting and the Google account protections on the script and sheet. No app can guarantee confidentiality if you publish its web deployment or share the underlying spreadsheet.

## Optional `clasp` workflow

The repository includes `.clasp.json.example` with `rootDir: "."`, matching the Apps Script files at this repository's root. It deliberately contains no real script ID. Do not commit credentials or personal financial exports.

1. Install clasp: `npm install -g @google/clasp`.
2. Sign in: `clasp login`.
3. Either copy this project into the directory used by an existing script, or clone a script created from the bound spreadsheet:

   ```sh
   clasp clone YOUR_APPS_SCRIPT_ID
   ```

   Run `clasp clone` in the directory where you want the Apps Script files. It creates `.clasp.json`; confirm its `rootDir` points to the directory containing `Code.gs` and the HTML files. Alternatively, copy `.clasp.json.example` to `.clasp.json` and replace the placeholder `scriptId` with the ID from the bound Apps Script URL. Do not commit the active `.clasp.json` if your workflow treats the script ID as private.

4. Push project files:

   ```sh
   clasp push
   ```

5. Create or update a deployment:

   ```sh
   clasp deploy --description "Pera finance tracker"
   ```

   For an existing deployment, create a version with `clasp version "Pera update"` and deploy it using `clasp deploy --deploymentId YOUR_DEPLOYMENT_ID --description "Pera update"`. Configure **Execute as: Me** and **Who has access: Only myself** in the Apps Script deployment settings. Verify those settings in the Google interface; this README does not perform Google-account actions.

Keep `.clasprc.json` and any OAuth/token files private. `.gitignore` excludes common clasp credentials, token files and finance-export formats. Check `git status --ignored` before sharing a clone, archive or backup.

## iPhone Safari and Home Screen

1. Open the private deployed `/exec` URL in Safari on the iPhone, signed in to the Google account that owns the deployment.
2. Allow the page to finish loading and verify that the spreadsheet initialized.
3. Tap **Share** → **Add to Home Screen** → **Add**.
4. Launch **Pera** from the Home Screen. It uses iOS standalone web-app metadata, safe-area padding and mobile-sized controls. Keep the device signed in to the owning Google account.

## Data model and safety

All five tabs use the exact column order defined in `Code.gs`. IDs are stable prefixed IDs (`ACC_`, `TXN_`, `BDG_`, `CRD_`, `ACT_`); records contain ISO timestamps, and transaction/card-activity dates use `YYYY-MM-DD`. An income source's custom name is stored in the transaction category field, so it uses the existing ledger and does not require another sheet.

Every mutating backend request takes the Apps Script script lock. Account and card balances are calculated from opening/starting balances and `Transactions`; `CardActivities` is the linked activity-history mirror. For accurate balances, expenses and budgets, use the app forms or make manual edits in `Transactions`. If you manually enter card history, the Cards page offers **Sync history** to validate and link/import those rows into `Transactions` (card payments require a valid source account); conflicting linked rows stop without changes. Direct sheet edits refresh in the app on return to the tab or within about 30 seconds, except while an add/edit form is open. An account with linked movements or a card with activity cannot be deleted until its history is removed or reassigned. This safeguard preserves ledger references.

The server validates all submitted data regardless of browser validation. Full card numbers and fields that identify CVV/CVC, PIN, password or bank credentials are rejected. Only the last four digits are stored. Do not enter sensitive payment credentials in free-text fields.

## Testing and runtime limitations

`Tests.gs` includes coverage for account and transfer balances, card purchase/payment accounting, PHP rounding/formatting, week/month/year boundaries, repeatable database setup, header mismatch protection and server-side validation. Run `runFinanceTests` in the Apps Script editor after adding the project files. The in-memory setup tests do not alter your live sheet.

This repository does not include Node/npm build tooling. Apps Script services (`SpreadsheetApp`, `LockService`, `Session`, `Utilities`, `HtmlService`, and `google.script.run`) require Google's runtime and an authorized bound spreadsheet, so their live integration, deployment authorization and Safari session must be verified in your own Google account. A local syntax check cannot replace that live verification.

## Troubleshooting

- **“No bound spreadsheet found”**: open Apps Script through **Extensions → Apps Script** in the target spreadsheet. Do not use an unrelated standalone project.
- **Initialization reports incompatible headers**: compare row 1 with the exact ordered schema in `Code.gs`; make a backup before manually correcting a header. Setup never wipes existing rows.
- **The app cannot reach Apps Script**: save the project, authorize it, deploy a new version, and revisit the deployment's `/exec` URL. Confirm the deployment remains private and executes as you.
- **Dates or budget periods appear shifted**: set both the spreadsheet and script time zones to `Asia/Manila`; setup aligns the sheet time zone to the script setting.
- **Card payment is rejected**: a payment cannot exceed the card's current owed balance. Record an opening owed balance when you begin tracking an existing card.
- **Account/card deletion is blocked**: linked ledger history is retained for data integrity. Delete or edit the linked movements first if you intentionally need to remove that record.
