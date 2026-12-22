import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { sql } from 'drizzle-orm';
import { getDb, getDbHandle } from '../config/db.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import * as auth from '../controllers/authController.js';
import * as usersCtl from '../controllers/userController.js';
import * as rates from '../controllers/goldRateController.js';
import * as dashboard from '../controllers/dashboardController.js';
import * as customersCtl from '../controllers/customerController.js';
import * as productsCtl from '../controllers/productController.js';
import * as stock from '../controllers/stockController.js';
import * as parties from '../controllers/partyController.js';
import * as distributions from '../controllers/distributionController.js';
import * as invoicesCtl from '../controllers/invoiceController.js';
import * as reports from '../controllers/reportController.js';
import * as settings from '../controllers/settingsController.js';
import * as silver from '../controllers/silverController.js';
import * as external from '../controllers/externalPurchaseController.js';
import * as scanCtl from '../controllers/scanController.js';
import * as purchases from '../controllers/purchaseController.js';

export function buildRouter({ loginRateLimit = true } = {}) {
  const r = Router();

  // ---- Public --------------------------------------------------------------
  r.get('/health', async (_req, res) => {
    let database = 'down';
    try {
      await getDb().execute(sql`SELECT 1`);
      database = 'up';
    } catch {
      /* reported below */
    }
    res.status(database === 'up' ? 200 : 503).json({ status: database === 'up' ? 'ok' : 'degraded', database, driver: getDbHandle().driver });
  });

  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'too_many_attempts', message: 'Too many login attempts. Try again in 15 minutes.' } },
  });
  r.post('/auth/login', ...(loginRateLimit ? [loginLimiter] : []), auth.login);
  r.post('/auth/otp/request', ...(loginRateLimit ? [loginLimiter] : []), auth.requestOtp);
  r.post('/auth/otp/verify', ...(loginRateLimit ? [loginLimiter] : []), auth.verifyOtp);

  // ---- Authenticated (admin + staff) -----------------------------------------
  r.use(requireAuth);

  r.get('/auth/me', auth.me);
  r.post('/auth/change-password', auth.changePassword);

  r.get('/dashboard', dashboard.summary);

  r.get('/gold-rates/current', rates.currentRate);
  r.get('/gold-rates/on', silver.rateOnDate);
  r.get('/gold-rates', rates.rateHistory);
  r.post('/gold-rates', requireAdmin, rates.createRate);

  // Shop details printed on bills
  r.get('/settings/store', settings.getStore);
  r.put('/settings/store', requireAdmin, settings.updateStore);

  r.get('/customers', customersCtl.listCustomers);
  r.get('/customers/lookup', customersCtl.lookupByMobile);
  r.get('/customers/:id', customersCtl.getCustomer);
  r.post('/customers', customersCtl.createCustomer);
  r.patch('/customers/:id', customersCtl.updateCustomer);

  r.get('/products', productsCtl.listProducts);
  r.get('/products/:id', productsCtl.getProduct);
  r.get('/products/:id/pieces', productsCtl.listPieces);
  r.post('/products', requireAdmin, productsCtl.createProduct);
  r.patch('/products/:id', requireAdmin, productsCtl.updateProduct);
  r.delete('/products/:id', requireAdmin, productsCtl.deleteProduct);

  // Barcode scan: one piece out of stock
  r.post('/scan', scanCtl.scan);

  r.get('/stock/summary', stock.stockSummary);
  r.get('/stock/movements', stock.listMovements);
  r.post('/stock/inward', requireAdmin, stock.stockInward);
  r.post('/stock/outward', requireAdmin, distributions.issueDistribution);

  r.get('/wholesale/parties', parties.listParties);
  r.get('/wholesale/parties/:id', parties.getParty);
  r.post('/wholesale/parties', requireAdmin, parties.createParty);
  r.patch('/wholesale/parties/:id', requireAdmin, parties.updateParty);
  // Pure-silver account, final settlement (Nil bill) and receipts
  r.get('/wholesale/parties/:id/silver', silver.getSilverAccount);
  r.post('/wholesale/parties/:id/silver', silver.addSilver);
  r.get('/wholesale/parties/:id/settlement', silver.getSettlementCheck);
  r.post('/wholesale/parties/:id/settlement', requireAdmin, silver.createSettlement);
  r.get('/wholesale/parties/:id/settlements', silver.listSettlements);
  r.get('/wholesale/settlements/:id', silver.getSettlement);
  // Silver bills: the original bill with its own ledger, payments / returns / adjustments and receipts
  r.get('/wholesale/parties/:id/bills', silver.listPartyBills);
  r.get('/wholesale/bills/:id', silver.getBillAccount);
  r.post('/wholesale/bills/:id/entries', silver.addBillEntry);
  r.post('/wholesale/bills/:id/children', invoicesCtl.createChild);
  r.get('/wholesale/receipts/:id', silver.getReceipt);

  r.get('/wholesale/distributions', distributions.listDistributions);
  r.get('/wholesale/distributions/:id', distributions.getDistribution);
  r.post('/wholesale/distributions', requireAdmin, distributions.issueDistribution);
  r.post('/wholesale/distributions/:id/settle', requireAdmin, distributions.settleDistribution);

  r.get('/invoices', invoicesCtl.listInvoices);
  r.get('/invoices/:id', invoicesCtl.getInvoice);
  r.post('/invoices/retail', invoicesCtl.createRetailInvoice);
  r.post('/invoices/wholesale', invoicesCtl.createWholesaleInvoice);
  r.post('/invoices/:id/payments', invoicesCtl.recordPayment);
  r.put('/invoices/:id', requireAdmin, invoicesCtl.editInvoice);

  // Purchase bills (silver bought from a supplier, settled in pure silver)
  r.get('/purchases', purchases.listPurchases);
  r.get('/purchases/summary', purchases.purchaseSummary);
  r.get('/purchases/:id', purchases.getPurchase);
  r.post('/purchases', purchases.createPurchase);

  // Products bought from other shops for retail customers (internal tracking)
  r.get('/external-purchases', external.listExternalPurchases);
  r.get('/external-purchases/:id', external.getExternalPurchase);
  r.patch('/external-purchases/:id', external.updateExternalPurchase);

  r.get('/reports/:report', reports.runReport);

  // ---- Admin only ---------------------------------------------------------------
  r.get('/users', requireAdmin, usersCtl.listUsers);
  r.post('/users', requireAdmin, usersCtl.createUser);
  r.patch('/users/:id', requireAdmin, usersCtl.updateUser);

  return r;
}
