import { getMonthlySummary } from '../income/income.service.js';
import { getMonthlyTotal } from '../fixedExpenses/fixedExpense.service.js';
import { getMonthlyTransactions } from '../transactions/transaction.service.js';
import { getFunds, getTotalSavings } from '../funds/fund.service.js';
import { getDebtSummary } from '../debts/debt.service.js';

export async function getMoneyOverview(userId, month) {
  const [income, fixedExpensesTotal, transactions, savingsTotal, debts, emergencyFunds] = await Promise.all([
    getMonthlySummary(userId, month), getMonthlyTotal(userId), getMonthlyTransactions(userId, month),
    getTotalSavings(userId), getDebtSummary(userId), getFunds(userId, { type: 'emergency' })
  ]);
  const totalIncome = income.total || 0;
  const spentSoFar = transactions.totalExpenses || 0;
  const emergencyFundAmount = emergencyFunds.reduce((sum, fund) => sum + (fund.currentAmount || 0), 0);
  const monthlyExpenses = fixedExpensesTotal + spentSoFar;
  const monthsCovered = monthlyExpenses > 0 ? emergencyFundAmount / monthlyExpenses : emergencyFundAmount > 0 ? Infinity : 0;
  const emergencyFundStatus = monthsCovered >= 3 ? 'healthy' : monthsCovered >= 1 ? 'okay' : 'low';

  return {
    totalIncome, fixedExpensesTotal, savingsTotal,
    safeToSpend: Math.max(0, totalIncome - fixedExpensesTotal - savingsTotal),
    spentSoFar, emergencyFundStatus, emergencyFundAmount,
    debts: { owed: debts.owed, receivable: debts.receivable }
  };
}
