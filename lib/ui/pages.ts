// One name for every page. The menu, the page heading and the browser tab all read it from here, so they can't
// drift apart. Page names and tab names use Title Case; everything else uses sentence case.
export const PAGE = {
  home: 'Home',
  dashboard: 'Dashboard',
  borrowers: 'Borrowers',
  borrowerView: 'Borrower View',
  loans: 'Loans',
  loanAccount: 'Loan Account',
  payments: 'Payments',
  myPayments: 'My Payments',
  myLoan: 'My Loan',
  calculator: 'Loan Calculator',
  audit: 'Audit',
  simulator: 'Simulator',
  settings: 'Settings',
  signIn: 'Sign In',
  apply: 'Apply for a Loan',
  record: 'Repayment Record',
} as const;

export const DASHBOARD_TABS = { queue: 'Review Queue', pay: 'Transactions', set: 'Settlements', jrn: 'Journal', intake: 'Add Payments' } as const;
export const LOAN_TABS = { portfolio: 'Portfolio', issue: 'Issue a Loan', products: 'Loan Products' } as const;
export const PAYMENT_TABS = { history: 'History', overdue: 'Overdue', refunds: 'Refunds', fees: 'Late Fees', reminders: 'Reminders' } as const;
