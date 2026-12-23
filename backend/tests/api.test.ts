/**
 * End-to-end API tests. Runs the real Express app and the real SQL schema on an
 * embedded PostgreSQL engine (PGlite), so no Neon credentials are needed.
 *
 *   npm test
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'pglite:memory';
process.env.JWT_SECRET = 'test-secret-that-is-at-least-32-characters-long';
process.env.ADMIN_EMAIL = 'admin@smj.test';
process.env.ADMIN_PASSWORD = 'Admin12345';
process.env.ADMIN_NAME = 'Test Admin';
process.env.MOBILE_LOGIN_NUMBERS = '9876500011';

let base = '';
let server: Server;
let adminToken = '';
let staffToken = '';
let closeDb: () => Promise<void>;
let query: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function api(method: string, url: string, body?: unknown, token = adminToken): Promise<{ status: number; body: Json }> {
  const res = await fetch(base + url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : {} };
}

before(async () => {
  const silent = () => {};
  const db = await import('../src/config/db.js');
  const { migrate } = await import('../src/scripts/migrate.js');
  const { seed } = await import('../src/scripts/seed.js');
  const { createApp } = await import('../src/app.js');
  await migrate(silent);
  await migrate(silent); // idempotent
  await seed({ log: silent });
  closeDb = db.closeDb;
  query = db.getDbHandle().query;
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

after(async () => {
  server?.close();
  await closeDb?.();
});

describe('Database', () => {
  it('has exactly the 19 application tables in public schema', async () => {
    const rows = await query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    );
    assert.deepEqual(
      rows.map((r) => r.table_name),
      [
        'customers', 'external_purchases', 'gold_rates', 'invoice_items', 'invoices', 'payments', 'product_exchange_details', 'product_pieces', 'products', 'purchase_lines', 'purchases', 'silver_ledger',
        'stock_movements', 'store_settings', 'users', 'wholesale_distribution_items', 'wholesale_distributions', 'wholesale_parties',
        'wholesale_settlements',
      ],
    );
  });

  it('passes the verification script (foreign keys, constraints, write test)', async () => {
    const { verifyDb } = await import('../src/scripts/verifyDb.js');
    assert.equal(await verifyDb(() => {}), true);
  });

  it('migrations and database/schema.sql produce an identical schema', async () => {
    const root = path.resolve(import.meta.dirname, '../..');
    const { PGlite } = await import('@electric-sql/pglite');
    const fresh = new PGlite();
    await fresh.exec(fs.readFileSync(path.join(root, 'database/schema.sql'), 'utf8'));
    const shape = async (q: (sql: string) => Promise<unknown[]>) => ({
      columns: await q(`SELECT table_name || '.' || column_name || ' ' || data_type
                          || coalesce('(' || numeric_precision || ',' || numeric_scale || ')', '')
                          || ' null=' || is_nullable || ' default=' || coalesce(column_default, '') AS d
                        FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1`),
      constraints: await q(`SELECT conrelid::regclass || '.' || conname || ' ' || pg_get_constraintdef(oid) AS d
                            FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY 1`),
      indexes: await q(`SELECT indexdef AS d FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1`),
    });
    const fromMigrations = await shape((s) => query(s));
    const fromSchemaFile = await shape(async (s) => (await fresh.query(s)).rows);
    await fresh.close();
    assert.deepEqual(fromMigrations, fromSchemaFile);
  });
});

describe('Security', () => {
  it('stores bcrypt password hashes, never plain text', async () => {
    const [u] = await query<{ password_hash: string }>(`SELECT password_hash FROM users WHERE email = 'admin@smj.test'`);
    assert.match(u.password_hash, /^\$2[aby]\$12\$/);
  });

  it('rejects unauthenticated requests and bad tokens', async () => {
    assert.equal((await api('GET', '/customers', undefined, '')).status, 401);
    assert.equal((await api('GET', '/customers', undefined, 'not-a-token')).status, 401);
  });

  it('rejects wrong passwords', async () => {
    const r = await api('POST', '/auth/login', { email: 'admin@smj.test', password: 'wrong-password1' }, '');
    assert.equal(r.status, 401);
    assert.equal(r.body.error.code, 'invalid_credentials');
  });

  it('logs in the admin and returns a token without the password hash', async () => {
    const r = await api('POST', '/auth/login', { email: 'ADMIN@smj.test', password: 'Admin12345' }, '');
    assert.equal(r.status, 200);
    assert.equal(r.body.user.role, 'admin');
    assert.equal(r.body.user.passwordHash, undefined);
    adminToken = r.body.token;
  });

  it('admin creates a staff user; staff cannot use admin routes', async () => {
    const weak = await api('POST', '/users', { name: 'Weak', email: 'weak@smj.test', role: 'staff', password: 'short' });
    assert.equal(weak.status, 400);
    const c = await api('POST', '/users', { name: 'Kavya Staff', email: 'staff@smj.test', role: 'staff', password: 'Staff12345' });
    assert.equal(c.status, 201);
    const l = await api('POST', '/auth/login', { email: 'staff@smj.test', password: 'Staff12345' }, '');
    staffToken = l.body.token;
    assert.equal((await api('GET', '/users', undefined, staffToken)).status, 403);
    assert.equal((await api('POST', '/gold-rates', { gold_rate_per_gram: 1, silver_rate_per_gram: 1 }, staffToken)).status, 403);
    assert.equal((await api('POST', '/stock/inward', {}, staffToken)).status, 403);
    assert.equal((await api('POST', '/wholesale/parties', {}, staffToken)).status, 403);
    assert.equal((await api('GET', '/dashboard', undefined, staffToken)).status, 200);
  });

  it('admin edits the store details printed on bills; staff can read but not change them', async () => {
    assert.equal((await api('GET', '/settings/store')).body.data, null); // defaults until saved
    const bad = await api('PUT', '/settings/store', { name: 'SMJ', gstin: 'NOT-A-GSTIN' });
    assert.equal(bad.status, 400);
    const ok = await api('PUT', '/settings/store', { name: ' SMJ Jewellery ', address: 'Main Road', phone: '9876543210', gstin: '33abcde1234f1z5' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.name, 'SMJ Jewellery');
    assert.equal(ok.body.data.gstin, '33ABCDE1234F1Z5');
    // Saving again updates the same single row.
    await api('PUT', '/settings/store', { name: 'SMJ Jewellery', address: 'Bazaar Street' });
    const read = await api('GET', '/settings/store', undefined, staffToken);
    assert.equal(read.body.data.address, 'Bazaar Street');
    assert.equal(read.body.data.gstin, null);
    assert.equal((await api('PUT', '/settings/store', { name: 'X' }, staffToken)).status, 403);
  });

  it('signs in with an allowed admin mobile number + one-time code (no password)', async () => {
    const c = await api('POST', '/users', {
      name: 'Mobile Admin', email: 'mobile@smj.test', mobile_number: '9876500011', role: 'admin', password: 'Mobile12345',
    });
    assert.equal(c.status, 201);
    const unknown = await api('POST', '/auth/otp/request', { mobile: '9000000000' }, '');
    assert.equal(unknown.status, 401);
    assert.equal(unknown.body.error.code, 'mobile_not_allowed');
    // A real admin account, but a number that is not on the allowlist.
    await api('POST', '/users', { name: 'Other Admin', email: 'other@smj.test', mobile_number: '9876500022', role: 'admin', password: 'Other12345' });
    const other = await api('POST', '/auth/otp/request', { mobile: '9876500022' }, '');
    assert.equal(other.status, 401);
    assert.equal(other.body.error.code, 'mobile_not_allowed');

    const r = await api('POST', '/auth/otp/request', { mobile: '+91 98765 00011' }, '');
    assert.equal(r.status, 200);
    assert.match(r.body.otp, /^[0-9]{6}$/);
    const wrong = r.body.otp === '000000' ? '111111' : '000000';
    const w = await api('POST', '/auth/otp/verify', { mobile: '9876500011', otp: wrong }, '');
    assert.equal(w.body.error.code, 'invalid_otp');
    const ok = await api('POST', '/auth/otp/verify', { mobile: '9876500011', otp: r.body.otp }, '');
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.email, 'mobile@smj.test');
    assert.equal((await api('GET', '/auth/me', undefined, ok.body.token)).status, 200);
    // A code works only once.
    const again = await api('POST', '/auth/otp/verify', { mobile: '9876500011', otp: r.body.otp }, '');
    assert.equal(again.body.error.code, 'otp_expired');
  });

  it('validates input on the server', async () => {
    const r = await api('POST', '/customers', { name: '', mobile_number: '12ab' });
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, 'validation_error');
  });
});

describe('Retail sales workflow', () => {
  let customerId = 0;
  let chainId = 0;
  let rateId = 0;
  let invoiceId = 0;

  it('refuses to bill before a gold rate is set', async () => {
    const c = await api('POST', '/customers', { name: 'Temp', mobile_number: '9000000001' });
    const r = await api('POST', '/invoices/retail', {
      customer_id: c.body.data.id,
      items: [{ category: 'Ring', weight: '1', quantity: 1 }],
    });
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, 'no_gold_rate');
  });

  it("admin sets today's gold and silver rate", async () => {
    const r = await api('POST', '/gold-rates', { gold_rate_per_gram: '7000', silver_rate_per_gram: 90.5 });
    assert.equal(r.status, 201);
    const cur = await api('GET', '/gold-rates/current', undefined, staffToken);
    assert.equal(cur.body.data.goldRatePerGram, '7000.00');
    assert.equal(cur.body.data.silverRatePerGram, '90.50');
    rateId = cur.body.data.id;
  });

  it('step 1: unknown mobile number is reported as a new customer', async () => {
    const r = await api('GET', '/customers/lookup?mobile=9876543210', undefined, staffToken);
    assert.equal(r.status, 200);
    assert.equal(r.body.found, false);
  });

  it('registers a new customer and prevents duplicates by mobile number', async () => {
    const r = await api('POST', '/customers', { name: 'Lakshmi R', email: 'Lakshmi@Example.com', mobile_number: '+91 98765 43210' }, staffToken);
    assert.equal(r.status, 201);
    assert.equal(r.body.data.mobileNumber, '9876543210');
    assert.equal(r.body.data.email, 'lakshmi@example.com');
    customerId = r.body.data.id;
    const dup = await api('POST', '/customers', { name: 'Someone Else', mobile_number: '9876543210' }, staffToken);
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.code, 'duplicate_mobile');
  });

  it('admin records stock inward for a product', async () => {
    const r = await api('POST', '/stock/inward', {
      product_name: 'Rope Chain 22K',
      category: 'Chain',
      metal: 'gold',
      weight: '10',
      quantity: 5,
      purchase_price: '65000',
      supplier_details: 'Chennai Bullion Traders',
    });
    assert.equal(r.status, 201);
    chainId = r.body.data.product.id;
    assert.equal(r.body.data.product.quantity, 5);
    // Second inward for the same name+category adds to the same product.
    const again = await api('POST', '/stock/inward', { product_name: 'rope chain 22k', category: 'Chain', weight: '10', quantity: 1, purchase_price: '65000' });
    assert.equal(again.body.data.product.id, chainId);
    assert.equal(again.body.data.product.quantity, 6);
  });

  it('rejects a discount larger than the item subtotal', async () => {
    const r = await api('POST', '/invoices/retail', {
      customer_id: customerId,
      items: [{ category: 'Ring', product_name: 'Ring', weight: '1', quantity: 1, making_charges: '0', discount: '7001' }],
    }, staffToken);
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, 'discount_exceeds_amount');
  });

  it('rejects an overall discount that would make the total negative', async () => {
    const r = await api('POST', '/invoices/retail', {
      customer_id: customerId,
      items: [{ category: 'Ring', product_name: 'Ring', weight: '1', quantity: 1 }],
      overall_discount: '7000.01',
    }, staffToken);
    assert.equal(r.status, 400);
  });

  it('generates and saves an invoice with exact server-side calculations', async () => {
    const r = await api('POST', '/invoices/retail', {
      customer_id: customerId,
      gold_rate_id: rateId,
      items: [
        // manual item: 3.5 g x 7000 x 1 = 24500 + 500 - 100 = 24900
        { category: 'Ring', product_name: 'Stone Ring', description: 'Ruby stone', weight: '3.5', quantity: 1, making_charges: '500', discount: '100' },
        // inventory item: 10 g x 7000 x 2 = 140000 + 1000 = 141000
        { product_id: chainId, category: 'Chain', weight: '10', quantity: 2, making_charges: '1000', discount: '0' },
        // silver item uses the silver rate: 20 g x 90.50 x 1 = 1810
        { category: 'Anklet', metal: 'silver', product_name: 'Silver Kolusu', weight: '20', quantity: 1 },
      ],
      overall_discount: '200',
      payment: { amount: '10000', method: 'upi', reference: 'UPI123' },
    }, staffToken);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const inv = r.body.data;
    invoiceId = inv.id;
    assert.match(inv.invoiceNumber, /^SMJ-R-\d{4}-00001$/);
    assert.equal(inv.totalWeight, '43.500');
    assert.equal(inv.goldAmount, '166310.00');
    assert.equal(inv.makingCharges, '1500.00');
    assert.equal(inv.subtotal, '167810.00');
    assert.equal(inv.itemDiscount, '100.00');
    assert.equal(inv.overallDiscount, '200.00');
    assert.equal(inv.discount, '300.00');
    assert.equal(inv.grandTotal, '167510.00');
    assert.equal(inv.amountPaid, '10000.00');
    assert.equal(inv.paymentStatus, 'partial');
    assert.equal(inv.items.length, 3);
    assert.equal(inv.items[0].totalAmount, '24900.00');
    assert.equal(inv.items[1].goldRate, '7000.00');
    assert.equal(inv.items[2].goldRate, '90.50');
    assert.equal(inv.customer.name, 'Lakshmi R');
    assert.equal(inv.createdByName, 'Kavya Staff');
  });

  it('deducts inventory and logs a "sold" movement for inventory items', async () => {
    const p = await api('GET', `/products/${chainId}`);
    assert.equal(p.body.data.quantity, 4);
    const sold = p.body.data.movements.find((m: Json) => m.movementType === 'sold');
    assert.equal(sold.quantity, 2);
    assert.equal(sold.referenceId, invoiceId);
  });

  it('prevents selling more than available stock (and rolls back the whole invoice)', async () => {
    const before = await api('GET', '/invoices?type=retail');
    const r = await api('POST', '/invoices/retail', {
      customer_id: customerId,
      items: [{ product_id: chainId, category: 'Chain', weight: '10', quantity: 99 }],
    });
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, 'insufficient_stock');
    const afterList = await api('GET', '/invoices?type=retail');
    assert.equal(afterList.body.total, before.body.total);
  });

  it('existing customer lookup returns details, purchase history and purchased products', async () => {
    const r = await api('GET', '/customers/lookup?mobile=9876543210', undefined, staffToken);
    assert.equal(r.body.found, true);
    assert.equal(r.body.data.name, 'Lakshmi R');
    assert.equal(r.body.data.email, 'lakshmi@example.com');
    assert.equal(r.body.data.invoices.length, 1);
    assert.equal(r.body.data.purchasedProducts.length, 3);
  });

  it('new bills use an updated rate; old invoices keep their original rate', async () => {
    await api('POST', '/gold-rates', { gold_rate_per_gram: '7200', silver_rate_per_gram: '92' });
    const stale = await api('POST', '/invoices/retail', {
      customer_id: customerId,
      gold_rate_id: rateId,
      items: [{ category: 'Ring', product_name: 'Ring', weight: '1', quantity: 1 }],
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error.code, 'rate_changed');
    const fresh = await api('POST', '/invoices/retail', {
      customer_id: customerId,
      items: [{ category: 'Ring', product_name: 'Ring', weight: '1', quantity: 1 }],
    });
    assert.equal(fresh.status, 201);
    assert.equal(fresh.body.data.items[0].goldRate, '7200.00');
    assert.equal(fresh.body.data.paymentStatus, 'unpaid');
    const old = await api('GET', `/invoices/${invoiceId}`);
    assert.equal(old.body.data.goldRatePerGram, '7000.00');
    assert.equal(old.body.data.items[0].goldRate, '7000.00');
    assert.equal(old.body.data.grandTotal, '167510.00');
    const history = await api('GET', '/gold-rates');
    assert.equal(history.body.data.length, 2);
  });

  it('optional GST: 3% on the taxable value, rounded to the paisa', async () => {
    // 2 g x 7200 = 14400 + 600 making = 15000; item discount 1500 -> 13500; invoice discount 500 -> 13000
    // GST 3% of 13000 = 390.00 -> grand total 13390.00
    const r = await api('POST', '/invoices/retail', {
      customer_id: customerId,
      items: [{ category: 'Chain', product_name: 'GST Chain', weight: '2', quantity: 1, making_charges: '600', discount: '1500' }],
      overall_discount: '500',
      gst_rate: '3',
      payment: { amount: '13390', method: 'cash' },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.subtotal, '15000.00');
    assert.equal(r.body.data.discount, '2000.00');
    assert.equal(r.body.data.gstRate, '3.00');
    assert.equal(r.body.data.gstAmount, '390.00');
    assert.equal(r.body.data.grandTotal, '13390.00');
    assert.equal(r.body.data.paymentStatus, 'paid');
    // No GST when the box is not ticked
    const noGst = await api('POST', '/invoices/retail', {
      customer_id: customerId,
      items: [{ category: 'Ring', product_name: 'No GST Ring', weight: '1', quantity: 1 }],
    });
    assert.equal(noGst.body.data.gstAmount, '0.00');
    assert.equal(noGst.body.data.grandTotal, '7200.00');
    // A rate above 28% is rejected
    const bad = await api('POST', '/invoices/retail', {
      customer_id: customerId,
      items: [{ category: 'Ring', product_name: 'Bad', weight: '1', quantity: 1 }],
      gst_rate: '30',
    });
    assert.equal(bad.status, 400);
  });

  it('records payments and prevents over-payment', async () => {
    const over = await api('POST', `/invoices/${invoiceId}/payments`, { amount: '157510.01', method: 'cash' });
    assert.equal(over.status, 400);
    const ok = await api('POST', `/invoices/${invoiceId}/payments`, { amount: '157510', method: 'cash' }, staffToken);
    assert.equal(ok.status, 201);
    assert.equal(ok.body.data.paymentStatus, 'paid');
    assert.equal(ok.body.data.payments.length, 2);
  });

  it('admin edits a saved invoice: stock is put back and re-deducted, billed rate is kept', async () => {
    const original = [
      { category: 'Ring', product_name: 'Stone Ring', description: 'Ruby stone', weight: '3.5', quantity: 1, making_charges: '500', discount: '100' },
      { product_id: chainId, category: 'Chain', weight: '10', quantity: 2, making_charges: '1000', discount: '0' },
      { category: 'Anklet', metal: 'silver', product_name: 'Silver Kolusu', weight: '20', quantity: 1 },
    ];
    const edited = original.map((it) => (it.product_id ? { ...it, quantity: 1 } : it));
    const chainQty = async () => (await api('GET', `/products/${chainId}`)).body.data.quantity;
    assert.equal(await chainQty(), 4);

    // Staff cannot edit; deleting is still not possible.
    assert.equal((await api('PUT', `/invoices/${invoiceId}`, { items: edited }, staffToken)).status, 403);
    assert.equal((await api('DELETE', `/invoices/${invoiceId}`)).status, 404);

    // Already paid 167510 in full, so a smaller bill needs the payment updated too (and nothing changes).
    const tooMuchPaid = await api('PUT', `/invoices/${invoiceId}`, { items: edited, overall_discount: '200' });
    assert.equal(tooMuchPaid.status, 400);
    assert.equal(tooMuchPaid.body.error.code, 'payment_exceeds_total');
    assert.equal(await chainQty(), 4);

    // Chain 2 -> 1 piece; the rate stays at the billed 7000 even though today's rate is 7200.
    const r = await api('PUT', `/invoices/${invoiceId}`, {
      items: edited, overall_discount: '200', payment: { amount: '97510', method: 'cash' },
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.id, invoiceId);
    assert.match(r.body.data.invoiceNumber, /-00001$/);
    assert.equal(r.body.data.goldRatePerGram, '7000.00');
    assert.equal(r.body.data.grandTotal, '97510.00'); // 24900 + 71000 + 1810 - 200
    assert.equal(r.body.data.amountPaid, '97510.00');
    assert.equal(r.body.data.paymentStatus, 'paid');
    assert.equal(r.body.data.payments.length, 1);
    assert.equal(r.body.data.items.length, 3);
    assert.equal(await chainQty(), 5);
    const moves = (await api('GET', `/products/${chainId}`)).body.data.movements;
    assert.ok(moves.some((m: Json) => m.movementType === 'returned' && m.referenceId === invoiceId));

    // Edit back to the original bill.
    const back = await api('PUT', `/invoices/${invoiceId}`, {
      items: original, overall_discount: '200', payment: { amount: '167510', method: 'cash' },
    });
    assert.equal(back.body.data.grandTotal, '167510.00');
    assert.equal(back.body.data.paymentStatus, 'paid');
    assert.equal(await chainQty(), 4);
  });

  it('silver rate alone can be updated; the gold rate is carried forward', async () => {
    const r = await api('POST', '/gold-rates', { silver_rate_per_gram: '92' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.goldRatePerGram, '7200.00');
    assert.equal(r.body.data.silverRatePerGram, '92.00');
  });

  it('billing history supports search and filters', async () => {
    const all = await api('GET', '/invoices');
    assert.equal(all.body.total, 4);
    assert.equal((await api('GET', '/invoices?search=98765')).body.total, 4);
    assert.equal((await api('GET', '/invoices?invoice_number=00001')).body.total, 1);
    assert.equal((await api('GET', '/invoices?type=wholesale')).body.total, 0);
    assert.equal((await api('GET', '/invoices?payment_status=unpaid')).body.total, 2);
    assert.equal((await api('GET', `/invoices?from=${new Date(Date.now() + 86400000).toISOString()}`)).body.total, 0);
    assert.equal((await api('GET', `/invoices?customer_id=${customerId}`)).body.total, 4);
  });
});

describe('Wholesale workflow', () => {
  let partyId = 0;
  let shopkeeperId = 0;
  let lineMemberId = 0;
  let ringId = 0;
  let distributionId = 0;

  it('registers a party, a shopkeeper and a line member', async () => {
    const p = await api('POST', '/wholesale/parties', { name: 'Sri Murugan Traders', mobile_number: '9840011111', address: 'Madurai', party_type: 'party' });
    const s = await api('POST', '/wholesale/parties', { name: 'Ganesh Jewel Shop', mobile_number: '9840022222', party_type: 'shopkeeper' });
    const l = await api('POST', '/wholesale/parties', { name: 'Ravi Kumar', mobile_number: '9840033333', party_type: 'line_member' });
    assert.equal(p.status, 201);
    assert.equal(s.status, 201);
    assert.equal(l.status, 201);
    partyId = p.body.data.id;
    shopkeeperId = s.body.data.id;
    lineMemberId = l.body.data.id;
    const dup = await api('POST', '/wholesale/parties', { name: 'Dup', mobile_number: '9840033333', party_type: 'line_member' });
    assert.equal(dup.status, 409);
    const edit = await api('PATCH', `/wholesale/parties/${partyId}`, { address: 'Madurai Main Bazaar' });
    assert.equal(edit.body.data.address, 'Madurai Main Bazaar');
    const lms = await api('GET', '/wholesale/parties?type=line_member', undefined, staffToken);
    assert.equal(lms.body.data.length, 1);
  });

  it('issues 50 items to a line member (stock outward)', async () => {
    const inward = await api('POST', '/stock/inward', { product_name: 'Ladies Ring 22K', category: 'Ring', weight: '2.5', quantity: 60, purchase_price: '17000' });
    ringId = inward.body.data.product.id;
    const tooMany = await api('POST', '/stock/outward', { party_id: lineMemberId, items: [{ product_id: ringId, quantity: 61 }] });
    assert.equal(tooMany.status, 409);
    const r = await api('POST', '/stock/outward', {
      party_id: lineMemberId,
      items: [{ product_id: ringId, quantity: 50 }],
      purpose: 'Village line sales',
      received_by: 'Ravi Kumar',
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    distributionId = r.body.data.id;
    assert.equal(r.body.data.total_items_issued, 50);
    assert.equal(r.body.data.items[0].remaining, 50);
    assert.equal(r.body.data.items[0].weight, '125.000');
    const p = await api('GET', `/products/${ringId}`);
    assert.equal(p.body.data.quantity, 10);
  });

  it('records 20 sold, then 30 returned, leaving 0 remaining', async () => {
    const dist = await api('GET', `/wholesale/distributions/${distributionId}`);
    const itemId = dist.body.data.items[0].id;
    const sold = await api('POST', `/wholesale/distributions/${distributionId}/settle`, { items: [{ item_id: itemId, sold: 20 }] });
    assert.equal(sold.status, 200);
    assert.equal(sold.body.data.items[0].remaining, 30);
    assert.equal(sold.body.data.status, 'partially_settled');

    const over = await api('POST', `/wholesale/distributions/${distributionId}/settle`, { items: [{ item_id: itemId, sold: 1, returned: 30 }] });
    assert.equal(over.status, 400);
    assert.equal(over.body.error.code, 'exceeds_remaining');

    const ret = await api('POST', `/wholesale/distributions/${distributionId}/settle`, {
      items: [{ item_id: itemId, returned: 30 }],
      received_by: 'Store Manager',
    });
    assert.equal(ret.status, 200);
    const item = ret.body.data.items[0];
    assert.equal(item.quantityIssued, 50);
    assert.equal(item.quantitySold, 20);
    assert.equal(item.quantityReturned, 30);
    assert.equal(item.remaining, 0);
    assert.equal(ret.body.data.status, 'closed');
    assert.ok(ret.body.data.last_return_date);

    // Returned items are back in store stock.
    const p = await api('GET', `/products/${ringId}`);
    assert.equal(p.body.data.quantity, 40);
  });

  it('database CHECK constraint blocks sold + returned > issued even outside the API', async () => {
    await assert.rejects(
      query(`UPDATE wholesale_distribution_items SET quantity_sold = quantity_sold + 1 WHERE distribution_id = $1`, [distributionId]),
      /wdi_balance_chk/,
    );
  });

  it('keeps a complete stock movement history', async () => {
    const r = await api('GET', `/stock/movements?product_id=${ringId}`);
    const types = r.body.data.map((m: Json) => `${m.movement_type}:${m.quantity}`).sort();
    assert.deepEqual(types, ['inward:60', 'outward:50', 'returned:30', 'sold:20']);
    const dist = await api('GET', `/wholesale/distributions/${distributionId}`);
    assert.equal(dist.body.data.history.length, 3);
    const party = await api('GET', `/wholesale/parties/${lineMemberId}`);
    assert.equal(party.body.data.stats.stock_issued, 50);
    assert.equal(party.body.data.stats.stock_remaining, 0);
  });

  it('stock summary reconciles: in - out + returned - store sales = available', async () => {
    const r = await api('GET', '/stock/summary');
    const s = r.body.data;
    // Inward: chain 6 + rings 60 = 66. Outward 50. Returned 30. Retail sold from store: 2.
    assert.equal(Number(s.total_in), 66);
    assert.equal(Number(s.total_out), 50);
    assert.equal(Number(s.returned), 30);
    assert.equal(Number(s.sold), 22); // 2 retail + 20 by line member
    assert.equal(Number(s.available), 44); // 4 chains + 40 rings
    assert.equal(Number(s.with_parties), 0);
  });

  it('creates a wholesale invoice for a shopkeeper with outstanding balance', async () => {
    const r = await api('POST', '/invoices/wholesale', {
      party_id: shopkeeperId,
      items: [{ product_id: ringId, category: 'Ring', weight: '2.5', quantity: 10, making_charges: '2000' }],
      payment: { amount: '50000', method: 'bank_transfer' },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.match(r.body.data.invoiceNumber, /^SMJ-W-/);
    // 2.5 x 7200 x 10 = 180000 + 2000
    assert.equal(r.body.data.grandTotal, '182000.00');
    assert.equal(r.body.data.party.name, 'Ganesh Jewel Shop');
    // Gold items: an ordinary rupee bill (only all-silver bills are carried in pure silver).
    const shop = await api('GET', `/wholesale/parties/${shopkeeperId}`);
    assert.equal(shop.body.data.stats.outstanding, '132000.00');
    assert.equal(r.body.data.silverBill, null);
    const retailForParty = await api('POST', '/invoices/retail', { party_id: shopkeeperId, items: [] });
    assert.equal(retailForParty.status, 400);
  });

  it('second distribution via party + line member, partial settlement', async () => {
    const r = await api('POST', '/wholesale/distributions', {
      party_id: partyId,
      line_member_id: lineMemberId,
      items: [{ product_id: ringId, quantity: 5 }],
    });
    assert.equal(r.status, 201);
    const list = await api('GET', `/wholesale/distributions?party_id=${partyId}`, undefined, staffToken);
    assert.equal(list.body.data.length, 1);
    assert.equal(list.body.data[0].line_member_name, 'Ravi Kumar');
  });
});

describe('Dashboard and reports', () => {
  it('dashboard returns totals, current rate and recent transactions', async () => {
    const r = await api('GET', '/dashboard', undefined, staffToken);
    assert.equal(r.status, 200);
    const d = r.body.data;
    assert.equal(Number(d.total_customers), 2);
    assert.equal(Number(d.retail_count), 4);
    assert.equal(Number(d.wholesale_count), 1);
    assert.equal(d.currentRate.goldRatePerGram, '7200.00');
    assert.equal(d.recentTransactions.length, 5);
    assert.equal(d.monthlySales.length, 12);
    assert.match(d.monthlySales[0].month, /^\d{4}-\d{2}$/);
    // Every bill in the test run is dated now, so this month holds all of them.
    assert.equal(Number(d.monthlySales[0].invoices), 5);
    assert.equal(Number(d.monthlySales[0].total).toFixed(2), Number(d.today_sales).toFixed(2));
    assert.equal(d.monthlySales.slice(1).reduce((a: number, m: Json) => a + Number(m.invoices), 0), 0);
  });

  it('dashboard can be limited to retail or wholesale, with GST bill figures', async () => {
    for (const type of ['retail', 'wholesale'] as const) {
      const r = await api('GET', `/dashboard?type=${type}`, undefined, staffToken);
      assert.equal(r.status, 200);
      const d = r.body.data;
      assert.ok(d.recentTransactions.every((t: Json) => t.invoice_type === type));
      assert.equal(Number(d.monthlySales[0].invoices), type === 'retail' ? 4 : 1);
      // The GST box matches the bill list filtered to bills that charged GST.
      const list = await api('GET', `/invoices?type=${type}&gst=yes`, undefined, staffToken);
      assert.equal(list.status, 200);
      assert.equal(Number(d.gst_count), list.body.total);
      assert.equal(Number(d.gst_amount).toFixed(2), Number(list.body.sum_gst).toFixed(2));
      assert.ok(list.body.data.every((i: Json) => Number(i.gst_amount) > 0));
    }
    const retail = (await api('GET', '/dashboard?type=retail', undefined, staffToken)).body.data;
    assert.ok(Number(retail.gst_count) >= 1, 'the GST test bill is counted');
    const bad = await api('GET', '/dashboard?type=other', undefined, staffToken);
    assert.equal(bad.status, 400);
  });

  it("customer list counts each customer's own bills, with sort and filters", async () => {
    const r = await api('GET', '/customers?sort=bills', undefined, staffToken);
    assert.equal(r.status, 200);
    for (const c of r.body.data) {
      const bills = await api('GET', `/invoices?customer_id=${c.id}&limit=500`, undefined, staffToken);
      assert.equal(c.invoiceCount, bills.body.total, `bill count for ${c.name}`);
      assert.equal(Number(c.totalPurchases).toFixed(2), Number(bills.body.sum_grand_total).toFixed(2));
    }
    const counts = r.body.data.map((c: Json) => c.invoiceCount);
    assert.deepEqual(counts, [...counts].sort((a: number, b: number) => b - a), 'sorted by most bills');
    assert.ok(counts[0] > 1, 'a customer with several bills shows them all');
    const none = await api('GET', '/customers?has_bills=without', undefined, staffToken);
    assert.ok(none.body.data.every((c: Json) => c.invoiceCount === 0));
    const future = await api('GET', '/customers?from=2100-01-01', undefined, staffToken);
    assert.equal(future.body.total, 0);
  });

  it('retail stock view leaves out wholesale movements', async () => {
    const r = await api('GET', '/stock/summary?scope=retail', undefined, staffToken);
    assert.equal(r.status, 200);
    assert.equal(Number(r.body.data.total_out), 0);
    assert.equal(Number(r.body.data.returned), 0);
    const m = await api('GET', '/stock/movements?scope=retail&limit=1000', undefined, staffToken);
    assert.ok(m.body.data.length > 0);
    assert.ok(m.body.data.every((x: Json) => x.reference_type !== 'distribution' && !x.to_party_name && !x.from_party_name));
  });

  it('bill list filters: outstanding (partial or unpaid) and without GST', async () => {
    const out = await api('GET', '/invoices?payment_status=outstanding', undefined, staffToken);
    assert.equal(out.status, 200);
    assert.ok(out.body.data.every((i: Json) => i.payment_status === 'partial' || i.payment_status === 'unpaid'));
    const dash = (await api('GET', '/dashboard', undefined, staffToken)).body.data;
    const due = out.body.data.reduce((a: number, i: Json) => a + Number(i.grand_total) - Number(i.amount_paid), 0);
    assert.equal(due.toFixed(2), Number(dash.outstanding).toFixed(2));
    const noGst = await api('GET', '/invoices?gst=no', undefined, staffToken);
    assert.ok(noGst.body.data.every((i: Json) => Number(i.gst_amount) === 0));
  });

  for (const report of [
    'daily-sales', 'monthly-sales', 'retail-sales', 'wholesale-sales', 'customer-history',
    'product-sales', 'stock-inward', 'stock-outward', 'returned-items', 'outstanding-payments',
  ]) {
    it(`report: ${report}`, async () => {
      const r = await api('GET', `/reports/${report}?from=2020-01-01&to=2100-01-01`, undefined, staffToken);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.ok(Array.isArray(r.body.data));
      assert.ok(r.body.data.length > 0, `${report} returned no rows`);
    });
  }

  it('daily sales totals add up', async () => {
    // One row per customer / party for each day: the day's rows add up to every bill of the day.
    const r = await api('GET', '/reports/daily-sales');
    const day = r.body.data[0].period;
    const total = r.body.data.filter((x: Json) => x.period === day).reduce((a: number, x: Json) => a + Number(x.grand_total), 0);
    assert.equal(total, 167510 + 7200 + 13390 + 7200 + 182000);
  });

  it('unknown report is rejected', async () => {
    assert.equal((await api('GET', '/reports/drop-tables')).status, 400);
  });
});

describe('Products sold by weight', () => {
  let buyerId = 0;
  before(async () => {
    const c = await api('POST', '/customers', { name: 'Weight Buyer', mobile_number: '9123456780' }, staffToken);
    assert.equal(c.status, 201, JSON.stringify(c.body));
    buyerId = c.body.data.id;
  });

  it('sells a product by weight: stock is kept in grams and a 1 g sale takes 1 g off', async () => {
    const created = await api('POST', '/stock/inward', {
      product_name: 'Loose Silver Chain',
      category: 'Chain',
      metal: 'silver',
      stock_unit: 'gram',
      weight: '750',
      quantity: 1,
      purchase_price: '184',
    });
    assert.equal(created.status, 201);
    const looseId = created.body.data.product.id;
    assert.equal(created.body.data.product.stockUnit, 'gram');
    assert.equal(created.body.data.product.stockWeight, '750.000');
    assert.equal(created.body.data.product.quantity, 0);
    assert.equal(created.body.data.product.weight, '0.000');

    const bill = await api('POST', '/invoices/retail', {
      customer_id: buyerId,
      items: [{ product_id: looseId, category: 'Chain', metal: 'silver', weight: '1', quantity: 1, making_charges: '0', discount: '0' }],
    }, staffToken);
    assert.equal(bill.status, 201);
    let [p] = await query<{ stock_weight: string; quantity: number }>('SELECT stock_weight, quantity FROM products WHERE id = $1', [looseId]);
    assert.equal(p.stock_weight, '749.000');
    assert.equal(p.quantity, 0);

    // More grams than are left is refused and nothing changes.
    const tooMuch = await api('POST', '/invoices/retail', {
      customer_id: buyerId,
      items: [{ product_id: looseId, category: 'Chain', metal: 'silver', weight: '749.5', quantity: 1, making_charges: '0', discount: '0' }],
    }, staffToken);
    assert.equal(tooMuch.status, 409);
    assert.equal(tooMuch.body.error.code, 'insufficient_stock');
    [p] = await query('SELECT stock_weight, quantity FROM products WHERE id = $1', [looseId]);
    assert.equal(p.stock_weight, '749.000');

    // Editing the bill to 2 g puts the 1 g back and takes 2 g.
    const edit = await api('PUT', `/invoices/${bill.body.data.id}`, {
      items: [{ product_id: looseId, category: 'Chain', metal: 'silver', weight: '2', quantity: 1, making_charges: '0', discount: '0' }],
    });
    assert.equal(edit.status, 200, JSON.stringify(edit.body));
    [p] = await query('SELECT stock_weight, quantity FROM products WHERE id = $1', [looseId]);
    assert.equal(p.stock_weight, '748.000');

    // In-stock filter knows about grams; switching to pieces is refused while grams are in stock.
    const list = await api('GET', '/products?in_stock=true&category=Chain');
    assert.ok(list.body.data.some((x: { id: number }) => x.id === looseId));
    const lock = await api('PATCH', `/products/${looseId}`, { stock_unit: 'piece' });
    assert.equal(lock.status, 409);
  });
});

describe('Wholesale silver accounts (shopkeeper and line member)', () => {
  let shopId = 0;
  let lineId = 0;
  let kolusuId = 0;
  const pureOf = async (id: number) => (await api('GET', `/wholesale/parties/${id}/silver`)).body.data.summary;

  before(async () => {
    const s = await api('POST', '/wholesale/parties', { name: 'Gowtham Shop', mobile_number: '9345678901', party_type: 'shopkeeper' });
    assert.equal(s.status, 201, JSON.stringify(s.body));
    shopId = s.body.data.id;
    const l = await api('POST', '/wholesale/parties', { name: 'Ravi Line', mobile_number: '9345678902', party_type: 'line_member' });
    assert.equal(l.status, 201, JSON.stringify(l.body));
    lineId = l.body.data.id;
    const p = await api('POST', '/stock/inward', { product_name: 'Kolusu Test', category: 'Anklet', metal: 'silver', weight: '15', quantity: 60, purchase_price: '2700' });
    assert.equal(p.status, 201, JSON.stringify(p.body));
    kolusuId = p.body.data.product.id;
  });

  it('shopkeeper: 4 kg taken, Rs 50,000 at Rs 178.57/g and 2 kg at 85% touch leave 2.020 kg pure outstanding', async () => {
    const given = await api('POST', `/wholesale/parties/${shopId}/silver`, { type: 'purchase', gross_weight: '4000', touch: '100' });
    assert.equal(given.status, 201, JSON.stringify(given.body));
    assert.equal(given.body.data.summary.pure_outstanding, '4000.0000');

    const cash = await api('POST', `/wholesale/parties/${shopId}/silver`, { type: 'cash', amount: '50000', silver_rate: '178.57', client_ref: 'shop-cash-1' }, staffToken);
    assert.equal(cash.status, 201, JSON.stringify(cash.body));
    assert.equal(cash.body.data.entry.pureWeight, '280.0022');
    assert.equal(Number(cash.body.data.entry.silverRate), 178.57); // the rate used is kept
    assert.equal(cash.body.data.summary.pure_outstanding, '3719.9978');

    // The same request again (double click / retry) is not counted twice.
    const again = await api('POST', `/wholesale/parties/${shopId}/silver`, { type: 'cash', amount: '50000', silver_rate: '178.57', client_ref: 'shop-cash-1' }, staffToken);
    assert.equal(again.status, 200);
    assert.equal(again.body.data.duplicate, true);
    assert.equal(again.body.data.summary.pure_outstanding, '3719.9978');

    const ret = await api('POST', `/wholesale/parties/${shopId}/silver`, { type: 'return', gross_weight: '2000', touch: '85' }, staffToken);
    assert.equal(ret.status, 201);
    assert.equal(ret.body.data.entry.pureWeight, '1700.0000');
    assert.equal(ret.body.data.entry.grossWeight, '2000.000'); // physical and pure weight are kept apart
    const s = ret.body.data.summary;
    assert.equal(s.pure_outstanding, '2019.9978'); // 2.020 kg
    assert.equal(s.gross_given, '4000.000');
    assert.equal(s.gross_received, '2000.000');

    const ledger = (await api('GET', `/wholesale/parties/${shopId}/silver`)).body.data.entries;
    assert.equal(ledger.length, 3);
    assert.equal(ledger[2].working, '2000.000 g × 85% ÷ 100 = 1700.0000 g');
    assert.equal(ledger[2].balance_after, '2019.9978');
  });

  it('silver given is valued at the day rate, so cash paid against it never shows money owed to the party', async () => {
    const p = await api('POST', '/wholesale/parties', { name: 'Rupee Check Party', mobile_number: '9345678955', party_type: 'party' });
    assert.equal(p.status, 201, JSON.stringify(p.body));
    const rate = Number((await api('GET', '/gold-rates/on')).body.data.silverRatePerGram);
    assert.ok(rate > 0);
    const given = await api('POST', `/wholesale/parties/${p.body.data.id}/silver`, { type: 'purchase', gross_weight: '1000', touch: '100' });
    assert.equal(given.status, 201, JSON.stringify(given.body));
    assert.equal(Number(given.body.data.entry.amount), 1000 * rate);
    assert.equal(Number(given.body.data.summary.amount_outstanding), 1000 * rate);
    const cash = await api('POST', `/wholesale/parties/${p.body.data.id}/silver`, { type: 'cash', amount: String(100 * rate), silver_rate: String(rate) });
    assert.equal(cash.status, 201, JSON.stringify(cash.body));
    assert.equal(Number(cash.body.data.summary.amount_outstanding), 900 * rate);
    const party = (await api('GET', `/wholesale/parties/${p.body.data.id}`)).body.data;
    assert.equal(Number(party.stats.outstanding), 900 * rate);
  });

  it('refuses credits beyond the balance, bad touch or rate, and silver given by staff', async () => {
    const over = await api('POST', `/wholesale/parties/${shopId}/silver`, { type: 'return', gross_weight: '5000', touch: '85' });
    assert.equal(over.status, 400);
    assert.equal(over.body.error.code, 'exceeds_outstanding');
    assert.equal((await api('POST', `/wholesale/parties/${shopId}/silver`, { type: 'return', gross_weight: '10', touch: '101' })).status, 400);
    assert.equal((await api('POST', `/wholesale/parties/${shopId}/silver`, { type: 'cash', amount: '100', silver_rate: '0' })).status, 400);
    assert.equal((await api('POST', `/wholesale/parties/${shopId}/silver`, { type: 'purchase', gross_weight: '10', touch: '90' }, staffToken)).status, 403);
    assert.equal((await pureOf(shopId)).pure_outstanding, '2019.9978');
  });

  it('shopkeeper settles only when nothing is outstanding, and gets a Nil bill', async () => {
    let check = (await api('GET', `/wholesale/parties/${shopId}/settlement`)).body.data;
    assert.equal(check.canSettle, false);
    assert.equal(check.checks.find((c: Json) => c.key === 'silver').ok, false);
    assert.equal((await api('POST', `/wholesale/parties/${shopId}/settlement`, {})).status, 409);

    // Rs 2,01,999.78 at Rs 100/g = 2019.9978 g clears it exactly.
    const clear = await api('POST', `/wholesale/parties/${shopId}/silver`, { type: 'cash', amount: '201999.78', silver_rate: '100' });
    assert.equal(clear.status, 201, JSON.stringify(clear.body));
    assert.equal(clear.body.data.summary.pure_outstanding, '0.0000');

    check = (await api('GET', `/wholesale/parties/${shopId}/settlement`)).body.data;
    assert.equal(check.canSettle, true, JSON.stringify(check.checks));
    const receipt = await api('POST', `/wholesale/parties/${shopId}/settlement`, { notes: 'All clear' });
    assert.equal(receipt.status, 201, JSON.stringify(receipt.body));
    assert.match(receipt.body.data.receipt_number, /^SMJ-S-\d{4}-\d{5}$/);
    assert.equal(receipt.body.data.summary.silver.pure_outstanding, '0.0000');
    // Nothing new since the receipt: a second Nil bill is refused.
    assert.equal((await api('GET', `/wholesale/parties/${shopId}/settlement`)).body.data.canSettle, false);
  });

  it('line member: 50 Kolusu at 15 g and 85% touch, 30 sold, 20 returned to stock, then settled', async () => {
    const issued = await api('POST', '/stock/outward', { party_id: lineId, items: [{ product_id: kolusuId, quantity: 50, touch: '85' }] });
    assert.equal(issued.status, 201, JSON.stringify(issued.body));
    const item = issued.body.data.items[0];
    assert.equal(item.weight, '750.000'); // 50 x 15 g
    assert.equal(item.pureWeight, '637.5000'); // 750 x 85%
    assert.equal((await pureOf(lineId)).pure_outstanding, '637.5000');
    let [p] = await query<{ quantity: number }>('SELECT quantity FROM products WHERE id = $1', [kolusuId]);
    assert.equal(p.quantity, 10);

    const settle = await api('POST', `/wholesale/distributions/${issued.body.data.id}/settle`, { items: [{ item_id: item.id, sold: 30, returned: 20 }] });
    assert.equal(settle.status, 200, JSON.stringify(settle.body));
    assert.equal(settle.body.data.status, 'closed');
    [p] = await query('SELECT quantity FROM products WHERE id = $1', [kolusuId]);
    assert.equal(p.quantity, 30); // exactly the 20 returned pieces went back
    assert.equal((await pureOf(lineId)).pure_outstanding, '382.5000'); // 637.5 - 20 x 15 x 85%

    // Returning more than is left is refused; stock is not added twice.
    assert.equal((await api('POST', `/wholesale/distributions/${issued.body.data.id}/settle`, { items: [{ item_id: item.id, returned: 1 }] })).status, 400);
    [p] = await query('SELECT quantity FROM products WHERE id = $1', [kolusuId]);
    assert.equal(p.quantity, 30);

    let check = (await api('GET', `/wholesale/parties/${lineId}/settlement`)).body.data;
    assert.equal(check.canSettle, false);
    assert.equal(check.checks.find((c: Json) => c.key === 'pieces').ok, true);
    // 382.5 g x Rs 200 = Rs 76,500 for the 30 pieces sold.
    await api('POST', `/wholesale/parties/${lineId}/silver`, { type: 'cash', amount: '76500', silver_rate: '200' });
    check = (await api('GET', `/wholesale/parties/${lineId}/settlement`)).body.data;
    assert.equal(check.canSettle, true, JSON.stringify(check.checks));
    const receipt = await api('POST', `/wholesale/parties/${lineId}/settlement`, {});
    assert.equal(receipt.status, 201);
    const prod = receipt.body.data.summary.products[0];
    assert.deepEqual([prod.issued, prod.sold, prod.returned, prod.remaining], [50, 30, 20, 0]);
  });

  it('silver reports and dashboard totals', async () => {
    for (const report of ['silver-balance', 'silver-ledger', 'settlements']) {
      const r = await api('GET', `/reports/${report}?from=2020-01-01&to=2100-01-01`);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.ok(r.body.data.length > 0, report);
    }
    const d = await api('GET', '/dashboard?type=wholesale');
    // The dashboard total equals the sum of every account's pure outstanding.
    const bal = (await api('GET', '/reports/silver-balance?to=2100-01-01')).body.data as Json[];
    const sum = bal.reduce((a, r) => a + Number(r.pure_outstanding), 0);
    assert.ok(Math.abs(Number(d.body.data.silver_outstanding) - sum) < 0.0001);
  });
});

describe('Silver bills: original bill, payment receipts, silver returns and ledger', () => {
  let shopId = 0;
  let partyId = 0;
  let billId = 0;
  const kolusu = (weight: string, quantity: number, touch?: string) => ({
    category: 'Anklet', metal: 'silver', product_name: 'Kolusu', weight, quantity, making_charges: '0', discount: '0', ...(touch ? { touch } : {}),
  });
  // Day 1 = 3 days ago, day 2 = 2 days ago, day 3 = yesterday (bills can be dated up to 10 days back).
  const day = (n: 1 | 2 | 3) => new Date(Date.now() - (4 - n) * 86_400_000).toISOString();

  before(async () => {
    const s = await api('POST', '/wholesale/parties', { name: 'Ledger Shop', mobile_number: '9345678921', party_type: 'shopkeeper' });
    assert.equal(s.status, 201, JSON.stringify(s.body));
    shopId = s.body.data.id;
    const p = await api('POST', '/wholesale/parties', { name: 'Ledger Party', mobile_number: '9345678922', party_type: 'party' });
    partyId = p.body.data.id;
  });

  it('day 1: the original bill opens a 4,000 g pure balance and is saved as created', async () => {
    const r = await api('POST', '/invoices/wholesale', { party_id: shopId, items: [kolusu('1000', 4, '100')], payments: [], invoice_date: day(1) });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    billId = r.body.data.id;
    assert.equal(r.body.data.items[0].touch, '100.00');
    assert.equal(r.body.data.items[0].pureWeight, '4000.0000');
    assert.equal(r.body.data.silverBill.original_pure, '4000.0000');
    assert.equal(r.body.data.silverBill.pure_credit, '0.0000');
    assert.equal(r.body.data.silverBill.pure_outstanding, '4000.0000');
    // Rupees owed alongside: the bill total (4,000 g x the bill's silver rate).
    assert.equal(Number(r.body.data.silverBill.amount_outstanding), Number(r.body.data.grandTotal));
    // The rupees are carried on the pure balance, not counted again as rupees outstanding.
    assert.equal(r.body.data.paymentStatus, 'paid');
    // The customer's rupee outstanding is the silver bill's rupee balance (counted once).
    assert.equal((await api('GET', `/wholesale/parties/${shopId}`)).body.data.stats.outstanding, r.body.data.grandTotal);
  });

  it('nothing can be paid or returned on a bill before the day it was made', async () => {
    const early = await api('POST', `/wholesale/bills/${billId}/entries`, {
      type: 'cash', amount: '1000', silver_rate: '178.57', date: new Date(Date.now() - 5 * 86_400_000).toISOString(),
    }, staffToken);
    assert.deepEqual([early.status, early.body.error.code], [400, 'date_before_bill']);
    assert.equal((await api('GET', `/wholesale/bills/${billId}`)).body.data.entries.length, 1);
  });

  it('day 2: a later payment of Rs 50,000 at Rs 178.57/g gets its own receipt and takes 280 g off', async () => {
    const pay = await api('POST', `/wholesale/bills/${billId}/entries`, {
      type: 'cash', amount: '50000', silver_rate: '178.57', date: day(2), client_ref: 'bill-pay-1',
    }, staffToken);
    assert.equal(pay.status, 201, JSON.stringify(pay.body));
    assert.match(pay.body.data.entry.receiptNumber, /^SMJ-PR-\d{4}-\d{5}$/);
    assert.equal(pay.body.data.entry.invoiceId, billId); // linked to the original bill
    assert.equal(pay.body.data.summary.pure_outstanding, '3719.9978');
    // Repeating the same request does not pay twice.
    const again = await api('POST', `/wholesale/bills/${billId}/entries`, { type: 'cash', amount: '50000', silver_rate: '178.57', client_ref: 'bill-pay-1' }, staffToken);
    assert.equal(again.body.data.duplicate, true);
    assert.equal(again.body.data.summary.pure_outstanding, '3719.9978');

    const receipt = (await api('GET', `/wholesale/receipts/${pay.body.data.entry.id}`)).body.data;
    assert.equal(receipt.invoice_number, (await api('GET', `/invoices/${billId}`)).body.data.invoiceNumber);
    assert.equal(receipt.balance_before, '4000.0000');
    assert.equal(receipt.balance_after, '3719.9978');
  });

  it('day 3: 2,000 g returned at 85% touch gets a silver return receipt; 2,020 g is left', async () => {
    const ret = await api('POST', `/wholesale/bills/${billId}/entries`, { type: 'return', gross_weight: '2000', touch: '85', date: day(3) }, staffToken);
    assert.equal(ret.status, 201, JSON.stringify(ret.body));
    assert.match(ret.body.data.entry.receiptNumber, /^SMJ-SR-\d{4}-\d{5}$/);
    assert.equal(ret.body.data.entry.pureWeight, '1700.0000');
    assert.equal(ret.body.data.summary.pure_outstanding, '2019.9978'); // 2,020 g

    const account = (await api('GET', `/wholesale/bills/${billId}`)).body.data;
    assert.deepEqual(account.entries.map((e: Json) => [e.entry_type, e.balance_after]), [
      ['bill', '4000.0000'],
      ['cash', '3719.9978'],
      ['return', '2019.9978'],
    ]);
    assert.equal(account.summary.original_pure, '4000.0000');
    assert.equal(account.summary.return_gross, '2000.000');
  });

  it('the original bill is never edited; corrections are adjustments with a reason by an admin', async () => {
    const edit = await api('PUT', `/invoices/${billId}`, { items: [kolusu('900', 4, '100')], payments: [] });
    assert.equal(edit.status, 409);
    assert.equal(edit.body.error.code, 'bill_locked');
    assert.equal((await api('POST', `/invoices/${billId}/payments`, { amount: '10', method: 'cash' })).status, 409);
    // More than is outstanding on the bill is refused.
    const over = await api('POST', `/wholesale/bills/${billId}/entries`, { type: 'return', gross_weight: '3000', touch: '100' });
    assert.equal(over.body.error.code, 'exceeds_outstanding');

    assert.equal((await api('POST', `/wholesale/bills/${billId}/entries`, { type: 'adjust_less', pure_weight: '19.9978', notes: 'Rounding agreed' }, staffToken)).status, 403);
    assert.equal((await api('POST', `/wholesale/bills/${billId}/entries`, { type: 'adjust_less', pure_weight: '19.9978' })).status, 400);
    const adj = await api('POST', `/wholesale/bills/${billId}/entries`, { type: 'adjust_less', pure_weight: '19.9978', notes: 'Rounding agreed with owner' });
    assert.equal(adj.status, 201, JSON.stringify(adj.body));
    assert.match(adj.body.data.entry.receiptNumber, /^SMJ-ADJ-/);
    assert.equal(adj.body.data.summary.pure_outstanding, '2000.0000');
  });

  it('several bills per customer, each with its own balance, plus the total across them', async () => {
    const second = await api('POST', '/invoices/wholesale', {
      party_id: shopId,
      items: [kolusu('100', 1, '92.5')],
      // Pure silver handed over with the bill and part paid in cash, both credited to this bill.
      exchange_items: [{ kind: 'silver', item_name: 'Pure silver', weight: '20', less_weight: '0', touch: '85', rate: '100' }],
      payments: [{ amount: '1000', method: 'cash' }],
    });
    assert.equal(second.status, 201, JSON.stringify(second.body));
    const s2 = second.body.data;
    const rate = Number(s2.silverRatePerGram);
    // 92.5 g pure - 17 g returned - Rs 1,000 at the bill's rate
    const expected = 92.5 - 17 - Math.round((1000 / rate) * 10000) / 10000;
    assert.ok(Math.abs(Number(s2.silverBill.pure_outstanding) - expected) < 0.0002, `${s2.silverBill.pure_outstanding} vs ${expected}`);

    const bills = (await api('GET', `/wholesale/parties/${shopId}/bills`)).body.data as Json[];
    assert.equal(bills.length, 2);
    const total = bills.reduce((a, b) => a + Number(b.pure_outstanding), 0);
    const account = (await api('GET', `/wholesale/parties/${shopId}/silver`)).body.data.summary;
    assert.ok(Math.abs(Number(account.pure_outstanding) - total) < 0.0001);
    // The statement shows receipts and bill numbers on every entry.
    const statement = (await api('GET', `/wholesale/parties/${shopId}/silver`)).body.data.entries as Json[];
    assert.ok(statement.every((e) => e.invoice_number));
    assert.ok(statement.filter((e) => e.entry_type === 'cash').every((e) => e.receipt_number));
  });

  it('an ordinary party keeps an ordinary rupee bill', async () => {
    const r = await api('POST', '/invoices/wholesale', { party_id: partyId, items: [kolusu('10', 1)], payments: [] });
    assert.equal(r.status, 201);
    assert.equal(r.body.data.paymentStatus, 'unpaid');
    assert.equal(r.body.data.silverBill, null);
    assert.equal(r.body.data.items[0].touch, null);
  });
});

describe('Parent and child bills: two balances and stock in / out', () => {
  let gowthamId = 0;
  let barId = 0;
  let kolusuId = 0;
  let parentId = 0;
  let rate = 0;
  const stockOf = async (id: number) =>
    (await query<{ quantity: number; stock_weight: string }>('SELECT quantity, stock_weight FROM products WHERE id = $1', [id]))[0];

  before(async () => {
    const g = await api('POST', '/wholesale/parties', { name: 'Gowtham', mobile_number: '9345678931', party_type: 'shopkeeper' });
    assert.equal(g.status, 201, JSON.stringify(g.body));
    gowthamId = g.body.data.id;
    // Raw silver kept by weight, and a piece product.
    const bar = await api('POST', '/stock/inward', { product_name: 'Silver Bar', category: 'Bullion', metal: 'silver', stock_unit: 'gram', weight: '10000', quantity: 1, purchase_price: '170' });
    assert.equal(bar.status, 201, JSON.stringify(bar.body));
    barId = bar.body.data.product.id;
    const k = await api('POST', '/stock/inward', { product_name: 'Kolusu Pair', category: 'Anklet', metal: 'silver', weight: '15', quantity: 30, purchase_price: '2500' });
    kolusuId = k.body.data.product.id;
  });

  it('parent bill: 4 kg of silver to Gowtham; stock goes out as Stock Outward', async () => {
    const r = await api('POST', '/invoices/wholesale', {
      party_id: gowthamId,
      items: [{ product_id: barId, category: 'Bullion', metal: 'silver', weight: '4000', quantity: 1, touch: '100', making_charges: '0', discount: '0' }],
      payments: [],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    parentId = r.body.data.id;
    rate = Number(r.body.data.silverRatePerGram);
    assert.equal(r.body.data.silverBill.pure_outstanding, '4000.0000');
    assert.equal(Number(r.body.data.silverBill.amount_outstanding), 4000 * rate);
    assert.equal((await stockOf(barId)).stock_weight, '6000.000');
    const [mv] = await query<{ movement_type: string }>(`SELECT movement_type FROM stock_movements WHERE reference_type = 'invoice' AND reference_id = $1`, [parentId]);
    assert.equal(mv.movement_type, 'outward');
  });

  it('child bill 1: cash Rs 50,000 at Rs 178.57/g lowers both balances; no stock moves', async () => {
    const before = await query('SELECT count(*)::int AS n FROM stock_movements');
    const c = await api('POST', `/wholesale/bills/${parentId}/children`, { returns: [{ type: 'cash', amount: '50000', rate: '178.57' }] }, staffToken);
    assert.equal(c.status, 201, JSON.stringify(c.body));
    assert.match(c.body.data.invoiceNumber, /\/C1$/);
    assert.equal(c.body.data.parentInvoice.id, parentId);
    assert.equal(c.body.data.silverReturns[0].pure_weight, '280.0022');
    assert.match(c.body.data.silverReturns[0].receipt_number, /^SMJ-PR-/);
    assert.equal(c.body.data.silverBill.pure_outstanding, '3719.9978');
    assert.equal(Number(c.body.data.silverBill.amount_outstanding), 4000 * rate - 50000);
    const after = await query('SELECT count(*)::int AS n FROM stock_movements');
    assert.deepEqual(after, before);
  });

  it('child bill 2: takes 10 Kolusu (section A) and returns 2 kg at 85% plus 2 Kolusu (section B)', async () => {
    const rawBefore = Number((await query<{ stock_weight: string }>(`SELECT stock_weight FROM products WHERE product_name = 'Raw Silver' AND category = 'Bullion'`))[0]?.stock_weight ?? 0);
    const c = await api('POST', `/wholesale/bills/${parentId}/children`, {
      items: [{ product_id: kolusuId, category: 'Anklet', metal: 'silver', weight: '15', quantity: 10, touch: '85', making_charges: '0', discount: '0' }],
      returns: [
        { type: 'silver', gross_weight: '2000', touch: '85', rate: '178.57' },
        { type: 'product', product_id: kolusuId, quantity: 2, touch: '85', rate: '178.57' },
      ],
    });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    const child = c.body.data;
    assert.match(child.invoiceNumber, /\/C2$/);
    assert.equal(child.items[0].pureWeight, '127.5000'); // 10 x 15 g x 85%
    const silver = child.silverReturns.find((x: Json) => x.entry_type === 'return');
    assert.equal(silver.pure_weight, '1700.0000');
    assert.equal(silver.amount, '303569.00'); // 1,700 g x Rs 178.57
    // 4000 - 280.0022 + 127.5 - 1700 - 25.5
    assert.equal(child.silverBill.pure_outstanding, '2121.9978');

    // Stock: 10 Kolusu out, 2 back; 2,000 g of returned silver into Raw Silver.
    assert.equal((await stockOf(kolusuId)).quantity, 30 - 10 + 2);
    const [raw] = await query<{ stock_weight: string }>(`SELECT stock_weight FROM products WHERE product_name = 'Raw Silver' AND category = 'Bullion'`);
    assert.equal(Number(raw.stock_weight) - rawBefore, 2000);
  });

  it('the parent bill is never changed; the account shows both balances and every child bill', async () => {
    const acct = (await api('GET', `/wholesale/bills/${parentId}`)).body.data;
    assert.equal(acct.invoice.grandTotal, (4000 * rate).toFixed(2));
    assert.equal(acct.invoice.items.length, 1);
    assert.equal(acct.children.length, 2);
    assert.equal(acct.summary.original_pure, '4000.0000');
    assert.equal(acct.summary.taken_pure, '127.5000');
    assert.equal(acct.summary.pure_outstanding, '2121.9978');
    const kolusuValue = 10 * 15 * rate; // section A priced at the day's rate
    const expected = 4000 * rate + kolusuValue - 50000 - 303569 - Number(acct.summary.product_return_value);
    assert.ok(Math.abs(Number(acct.summary.amount_outstanding) - expected) < 0.01, `${acct.summary.amount_outstanding} vs ${expected}`);
    assert.equal(acct.entries[acct.entries.length - 1].balance_after, '2121.9978');

    // Child bills are locked too.
    assert.equal((await api('PUT', `/invoices/${acct.children[0].id}`, { items: [], payments: [] })).status, 400);
    // The customer's rupee outstanding includes the silver bill.
    const list = (await api('GET', '/wholesale/parties?type=shopkeeper')).body.data as Json[];
    const g = list.find((p) => p.id === gowthamId)!;
    assert.ok(Math.abs(Number(g.outstanding) - expected) < 0.01);
    assert.ok(Math.abs(Number(g.silver_outstanding) - 2121.9978) < 0.0001);
  });

  it('refuses an empty child bill, gold in section A, and returning more pure silver than is owed', async () => {
    assert.equal((await api('POST', `/wholesale/bills/${parentId}/children`, {})).body.error.code, 'empty_child_bill');
    const gold = await api('POST', `/wholesale/bills/${parentId}/children`, {
      items: [{ category: 'Ring', metal: 'gold', product_name: 'Ring', weight: '1', quantity: 1, making_charges: '0', discount: '0' }],
    });
    assert.equal(gold.body.error.code, 'silver_only');
    const over = await api('POST', `/wholesale/bills/${parentId}/children`, { returns: [{ type: 'silver', gross_weight: '5000', touch: '100', rate: '178.57' }] });
    assert.equal(over.body.error.code, 'exceeds_outstanding');
    // Nothing was saved by the refused requests.
    assert.equal((await api('GET', `/wholesale/bills/${parentId}`)).body.data.children.length, 2);
    // A child bill cannot have children of its own.
    const childId = (await api('GET', `/wholesale/bills/${parentId}`)).body.data.children[0].id;
    assert.equal((await api('POST', `/wholesale/bills/${childId}/children`, { returns: [{ type: 'cash', amount: '1', rate: '100' }] })).body.error.code, 'not_parent_bill');
  });

  it('product return: only pieces billed on this bill, valued exactly as billed, back into stock', async () => {
    const acct = (await api('GET', `/wholesale/bills/${parentId}`)).body.data;
    const k = acct.returnable.find((x: Json) => x.product_id === kolusuId);
    assert.deepEqual(
      { billed: k.billed_qty, returned: k.returned_qty, left: k.remaining_qty, w: k.weight_per_piece, touch: k.touch },
      { billed: 10, returned: 2, left: 8, w: '15.000', touch: '85.00' },
    );
    // Products sold by weight come back as a silver return instead.
    assert.equal(acct.returnable.some((x: Json) => x.product_id === barId), false);

    const child = (returns: Json[]) => api('POST', `/wholesale/bills/${parentId}/children`, { returns }, staffToken);
    // More pieces than are left (also split over two lines), or a product never billed here, is refused.
    assert.equal((await child([{ type: 'product', product_id: kolusuId, quantity: 9 }])).body.error.code, 'return_exceeds_billed');
    assert.equal(
      (await child([{ type: 'product', product_id: kolusuId, quantity: 5 }, { type: 'product', product_id: kolusuId, quantity: 4 }])).body.error.code,
      'return_exceeds_billed',
    );
    const toe = await api('POST', '/stock/inward', { product_name: 'Toe Ring', category: 'Ring', metal: 'silver', weight: '3', quantity: 5, purchase_price: '300' });
    assert.equal((await child([{ type: 'product', product_id: toe.body.data.product.id, quantity: 1 }])).body.error.code, 'not_on_bill');
    assert.equal((await api('GET', `/wholesale/bills/${parentId}`)).body.data.children.length, 2); // nothing saved

    // 4 of the 8 left: 4 x 15 g = 60 g at 85% = 51 g pure, at the amount they were billed at.
    const stockBefore = (await stockOf(kolusuId)).quantity;
    const c = await child([{ type: 'product', product_id: kolusuId, quantity: 4 }]);
    assert.equal(c.status, 201, JSON.stringify(c.body));
    const ret = c.body.data.silverReturns[0];
    assert.equal(ret.entry_type, 'product_return');
    assert.equal(ret.pieces, 4);
    assert.equal(ret.gross_weight, '60.000');
    assert.equal(ret.pure_weight, '51.0000');
    assert.ok(Math.abs(Number(ret.amount) - 60 * rate) < 0.02, `${ret.amount} vs ${60 * rate}`);
    assert.equal((await stockOf(kolusuId)).quantity, stockBefore + 4);
    const [mv] = await query<{ movement_type: string; quantity: number }>(
      `SELECT movement_type, quantity FROM stock_movements WHERE reference_type = 'invoice' AND reference_id = $1`,
      [c.body.data.id],
    );
    assert.deepEqual({ ...mv }, { movement_type: 'returned', quantity: 4 });

    // The last 4 clear what is left of the line exactly: 10 pieces billed, 10 back, nothing left over.
    const last = await child([{ type: 'product', product_id: kolusuId, quantity: 4 }]);
    assert.equal(last.status, 201, JSON.stringify(last.body));
    const after = (await api('GET', `/wholesale/bills/${parentId}`)).body.data;
    const k2 = after.returnable.find((x: Json) => x.product_id === kolusuId);
    assert.equal(k2.remaining_qty, 0);
    assert.equal(k2.remaining_pure, '0.0000');
    assert.equal(k2.remaining_amount, '0.00');
    assert.equal(after.summary.product_return_pure, '127.5000'); // all of 10 x 15 g x 85%
  });
});

describe('Silver return: value from weight, touch and rate; deducted from both balances', () => {
  it('Gowtham returns 2 kg at 85% at Rs 2,00,000/kg: Rs 3,40,000 and 1.7 kg come off; silver goes to Stock Inward', async () => {
    const g = await api('POST', '/wholesale/parties', { name: 'Gowtham R', mobile_number: '9345678941', party_type: 'shopkeeper' });
    const bill = await api('POST', '/invoices/wholesale', {
      party_id: g.body.data.id,
      items: [{ category: 'Bullion', metal: 'silver', product_name: 'Silver', weight: '4000', quantity: 1, touch: '100', making_charges: '0', discount: '0' }],
      payments: [],
    });
    assert.equal(bill.status, 201, JSON.stringify(bill.body));
    const before = (await api('GET', `/wholesale/bills/${bill.body.data.id}`)).body.data.summary;
    const [rawBefore] = await query<{ w: string }>(`SELECT COALESCE(sum(stock_weight), 0)::text AS w FROM products WHERE category = 'Bullion' AND product_name = 'Raw Silver'`);

    const ret = await api('POST', `/wholesale/bills/${bill.body.data.id}/entries`, {
      type: 'return', gross_weight: '2000', touch: '85', silver_rate: '200', date: new Date().toISOString(),
    });
    assert.equal(ret.status, 201, JSON.stringify(ret.body));
    assert.equal(ret.body.data.entry.pureWeight, '1700.0000');
    assert.equal(ret.body.data.entry.amount, '340000.00');
    const after = ret.body.data.summary;
    assert.equal((Number(before.amount_outstanding) - Number(after.amount_outstanding)).toFixed(2), '340000.00');
    assert.equal((Number(before.pure_outstanding) - Number(after.pure_outstanding)).toFixed(4), '1700.0000');
    const [rawAfter] = await query<{ w: string }>(`SELECT COALESCE(sum(stock_weight), 0)::text AS w FROM products WHERE category = 'Bullion' AND product_name = 'Raw Silver'`);
    assert.equal(Number(rawAfter.w) - Number(rawBefore.w), 2000);

    // Without a rate, the rate set for the return date is used (still never typed by hand as an amount).
    const auto = await api('POST', `/wholesale/bills/${bill.body.data.id}/entries`, { type: 'return', gross_weight: '100', touch: '90' });
    assert.equal(auto.status, 201, JSON.stringify(auto.body));
    const rate = Number((await api('GET', '/gold-rates/on')).body.data.silverRatePerGram);
    assert.equal(Number(auto.body.data.entry.amount), Math.round(90 * rate * 100) / 100);
  });
});

describe('Bill dates and purchase bills', () => {
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

  it('accepts today and up to 10 days back; refuses future dates and older dates', async () => {
    const c = await api('POST', '/customers', { name: 'Date Rule', mobile_number: '9000011122' });
    const bill = (date: string) =>
      api('POST', '/invoices/retail', {
        customer_id: c.body.data.id,
        items: [{ category: 'Ring', metal: 'silver', product_name: 'Ring', weight: '1', quantity: 1, making_charges: '0', discount: '0' }],
        invoice_date: date,
      });
    assert.equal((await bill(daysAgo(9))).status, 201);
    assert.equal((await bill(daysAgo(2))).body.error?.code, undefined);
    assert.equal((await bill(daysAgo(-2))).body.error.code, 'future_date');
    assert.equal((await bill(daysAgo(12))).body.error.code, 'date_too_old');
  });

  it('works out pure 1 - pure 2 and the balance amount at the silver rate', async () => {
    const r = await api('POST', '/purchases', {
      supplier_name: 'Badsha',
      silver_rate: '200',
      lines: [
        { type: 'item', item_name: 'Pat', weight: '1000', touch: '90' }, // 900 g pure
        { type: 'metal', weight: '500', touch: '100' }, // 500 g pure back
        { type: 'cash', amount: '20000' }, // 100 g pure at Rs 200/g
      ],
    }, staffToken);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const p = r.body.data;
    assert.match(p.purchase_number, /^SMJ-P-\d{4}-\d{5}$/);
    assert.equal(p.pure_in, '900.0000');
    assert.equal(p.pure_out, '600.0000');
    assert.equal(p.balance_pure, '300.0000');
    assert.equal(p.balance_amount, '60000.00');
    assert.equal(p.lines.length, 3);

    // More given back than bought: the supplier has to give (negative balance).
    const neg = await api('POST', '/purchases', {
      supplier_name: 'Badsha', silver_rate: '200',
      lines: [{ type: 'item', item_name: 'Pat', weight: '100', touch: '50' }, { type: 'metal', weight: '100', touch: '100' }],
    });
    assert.equal(neg.body.data.balance_pure, '-50.0000');
    assert.equal(neg.body.data.balance_amount, '-10000.00');

    // GST: 3% of the silver bought, in the balance amount only.
    const gstBill = {
      supplier_name: 'Gst Supplier', silver_rate: '200', gst_type: 'cgst_sgst', seller_gstin: '33abcde1234f1z5', supplier_gstin: '33ABCDE1234F1Z5',
      lines: [{ type: 'item', item_name: 'Pat', weight: '1000', touch: '90' }, { type: 'metal', weight: '900', touch: '100' }],
    };
    const g = await api('POST', '/purchases', gstBill);
    assert.equal(g.status, 201, JSON.stringify(g.body));
    assert.equal(g.body.data.gst_rate, '3.00');
    assert.equal(g.body.data.gst_amount, '5400.00');
    assert.equal(g.body.data.balance_pure, '0.0000');
    assert.equal(g.body.data.balance_amount, '5400.00');
    assert.equal(g.body.data.seller_gstin, '33ABCDE1234F1Z5');
    assert.equal((await api('POST', '/purchases', { ...gstBill, supplier_gstin: 'BAD' })).status, 400);
    assert.equal(p.gst_type, 'none');
    assert.equal(p.gst_amount, '0.00');

    const list = await api('GET', '/purchases?search=badsha');
    assert.equal(list.body.total, 2);
    assert.equal((await api('POST', '/purchases', { supplier_name: 'X', lines: [{ type: 'cash', amount: '5' }] })).body.error.code, 'no_items');
    assert.equal(
      (await api('POST', '/purchases', { supplier_name: 'X', purchase_date: daysAgo(-3), lines: [{ type: 'item', item_name: 'a', weight: '1', touch: '90' }] })).body.error.code,
      'future_date',
    );
  });
});

describe('Others: products bought from another shop for a retail customer', () => {
  let customerId = 0;
  let bill: Json;
  const peacock = (extra: Json = {}) => ({
    category: 'Others', metal: 'silver', product_name: 'Silver Peacock Design', weight: '250', quantity: 1,
    making_charges: '500', discount: '100', supplier_name: 'ABC Jewellery', purchase_date: new Date().toISOString(), ...extra,
  });
  const track = async (q = '') => (await api('GET', `/external-purchases?invoice_id=${bill.id}${q}`)).body;

  before(async () => {
    const c = await api('POST', '/customers', { name: 'Outside Buyer', mobile_number: '9345670001' });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    customerId = c.body.data.id;
  });

  it('needs a product name and a supplier, and is for retail bills only', async () => {
    const sell = (item: Json) => api('POST', '/invoices/retail', { customer_id: customerId, items: [item], payments: [] });
    assert.equal((await sell(peacock({ product_name: ' ' }))).body.error.code, 'product_name_required');
    assert.equal((await sell(peacock({ supplier_name: ' ' }))).body.error.code, 'supplier_required');
    assert.equal((await sell(peacock({ weight: '0' }))).status, 400);
    assert.equal((await sell(peacock({ purchase_date: new Date(Date.now() + 5 * 86_400_000).toISOString() }))).status, 400);
    const p = await api('POST', '/wholesale/parties', { name: 'Others Party', mobile_number: '9345670002', party_type: 'party' });
    const w = await api('POST', '/invoices/wholesale', { party_id: p.body.data.id, items: [peacock()], payments: [] });
    assert.equal(w.body.error.code, 'others_retail_only');
    // Nothing was kept from the refused bills.
    assert.equal((await query<{ n: number }>('SELECT count(*)::int AS n FROM external_purchases'))[0].n, 0);
  });

  it('bills it like any other product, without stock and without the supplier', async () => {
    const before = await query('SELECT count(*)::int AS n FROM stock_movements');
    const r = await api('POST', '/invoices/retail', { customer_id: customerId, items: [peacock()], payments: [] }, staffToken);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    bill = r.body.data;
    assert.equal(bill.items[0].productName, 'Silver Peacock Design');
    assert.equal(bill.items[0].weight, '250.000');
    assert.equal(Number(bill.grandTotal), 250 * Number(bill.silverRatePerGram) + 500 - 100);
    assert.deepEqual(await query('SELECT count(*)::int AS n FROM stock_movements'), before);
    // The supplier is nowhere in what the bill sends out.
    assert.ok(!JSON.stringify(r.body).includes('ABC Jewellery'));
    assert.ok(!JSON.stringify((await api('GET', `/invoices/${bill.id}`)).body).includes('ABC Jewellery'));
  });

  it('is tracked with its bill, customer and supplier', async () => {
    const { data, total, summary } = await track();
    assert.equal(total, 1);
    assert.match(data[0].purchase_number, /^SMJ-X-\d{4}-\d{5}$/);
    assert.equal(data[0].invoice_number, bill.invoiceNumber);
    assert.equal(data[0].customer_name, 'Outside Buyer');
    assert.equal(data[0].supplier_name, 'ABC Jewellery');
    assert.equal(data[0].status, 'purchased');
    assert.equal(data[0].id, bill.items[0].externalPurchaseId);
    assert.deepEqual([summary.products, Number(summary.weight), summary.pending, summary.completed], [1, 250, 0, 0]);
    for (const q of ['&supplier=abc', '&customer=outside', '&product=peacock', '&status=purchased', `&search=${bill.invoiceNumber}`]) {
      assert.equal((await track(q)).total, 1, q);
    }
    for (const q of ['&supplier=xyz', '&status=pending', '&from=2099-01-01', '&to=2001-01-01']) assert.equal((await track(q)).total, 0, q);
  });

  it('editing the bill updates the record instead of adding another', async () => {
    const recId = bill.items[0].externalPurchaseId;
    await api('PATCH', `/external-purchases/${recId}`, { status: 'completed', notes: 'Paid ABC' });
    const put = (items: Json[]) => api('PUT', `/invoices/${bill.id}`, { items, payments: [] });
    // The line only sends the record's id: the supplier, date and status stay.
    const same = { category: 'Others', metal: 'silver', product_name: 'Silver Peacock Design', weight: '240', quantity: 2, external_purchase_id: recId };
    assert.equal((await put([same])).status, 200);
    let { data } = await track();
    assert.equal(data.length, 1);
    assert.deepEqual(
      [data[0].id, data[0].supplier_name, data[0].status, data[0].quantity, data[0].total_weight, data[0].notes],
      [recId, 'ABC Jewellery', 'completed', 2, '480.000', 'Paid ABC'],
    );
    // A second line is a new purchase; a repeated id does not take over the first one.
    assert.equal((await put([same, { ...peacock({ product_name: 'Silver Lamp', purchase_date: null }), external_purchase_id: recId }])).status, 200);
    data = (await track()).data;
    assert.equal(data.length, 2);
    assert.equal(data.find((x: Json) => x.product_name === 'Silver Lamp').status, 'pending');
    assert.equal((await track()).summary.products, 2); // pending pieces are not bought yet
    // Taken off the bill: its record goes too.
    assert.equal((await put([same])).status, 200);
    assert.deepEqual((await track()).data.map((x: Json) => x.id), [recId]);
  });

  it('a pending purchase has no date; marking it purchased dates it', async () => {
    const id = bill.items[0].externalPurchaseId;
    const set = async (b: Json) => (await api('PATCH', `/external-purchases/${id}`, b)).body.data;
    assert.equal((await set({ status: 'pending' })).purchase_date, null);
    assert.ok((await set({ status: 'purchased' })).purchase_date);
    assert.equal((await api('PATCH', `/external-purchases/${id}`, { status: 'lost' })).status, 400);
    assert.equal((await api('PATCH', `/external-purchases/${id}`, { supplier_name: ' ' })).status, 400);
    assert.equal((await api('GET', '/external-purchases/999999')).status, 404);
    assert.equal((await api('GET', '/external-purchases', undefined, '')).status, 401);
  });
});

describe('Others: old items from another shop taken in exchange become products', () => {
  let customerId = 0;
  let bill: Json;
  let productId = 0;
  const bowl = (extra: Json = {}) => ({
    category: 'Others', metal: 'silver', item_name: 'Old Silver Bowl', weight: '100', less_weight: '4', touch: '80', rate: '100', quantity: 3, purity: '925', ...extra,
  });
  const line = { category: 'Others', metal: 'silver', product_name: 'Silver Plate', weight: '1000', quantity: 1, supplier_name: 'XYZ' };
  const others = async () => (await api('GET', '/products?category=Others')).body.data as Json[];
  const put = (exchange_items: Json[] | undefined) =>
    api('PUT', `/invoices/${bill.id}`, { items: [{ ...line, external_purchase_id: bill.items[0].externalPurchaseId }], payments: [], exchange_items });

  before(async () => {
    customerId = (await api('POST', '/customers', { name: 'Exchange Giver', mobile_number: '9345670003' })).body.data.id;
  });

  it('adds the item to Products under Others, with its weights, touch and value', async () => {
    const r = await api('POST', '/invoices/retail', { customer_id: customerId, items: [line], payments: [], exchange_items: [bowl()] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    bill = r.body.data;
    assert.equal(bill.exchangeAmount, '7680.00'); // (100 - 4) x 80% x 100, as before
    const list = await others();
    assert.equal(list.length, 1);
    const p = list[0];
    productId = p.id;
    assert.equal(bill.exchangeItems[0].product_id, productId);
    assert.deepEqual([p.productName, p.metal, p.quantity, p.weight, p.purchasePrice], ['Old Silver Bowl', 'silver', 3, '33.333', '2560.00']);
    const e = p.exchange;
    assert.deepEqual(
      [e.pieces, e.grossWeight, e.lessWeight, e.netWeight, e.touch, e.pureWeight, e.rate, e.value, e.purity, e.invoiceId, e.invoiceNumber],
      [3, '100.000', '4.000', '96.000', '80.00', '76.8000', '100.00', '7680.00', '925', bill.id, bill.invoiceNumber],
    );
    // Other categories are unchanged, and the full list still has everything.
    assert.ok((await api('GET', '/products?category=Chain')).body.data.every((x: Json) => x.category === 'Chain' && !x.exchange));
    assert.ok((await api('GET', '/products')).body.data.some((x: Json) => x.id === productId));
  });

  it('saving the bill again does not add it twice', async () => {
    assert.equal((await put(bill.exchangeItems)).status, 200);
    assert.equal((await put(undefined)).status, 200); // exchange items left as they are
    assert.equal((await put([bowl({ product_id: productId })])).status, 200);
    const list = await others();
    assert.equal(list.length, 1);
    assert.equal(list[0].quantity, 3);
    const mv = await query('SELECT id FROM stock_movements WHERE product_id = $1', [productId]);
    assert.equal(mv.length, 1);
  });

  it('a correction updates the same product; the same name is a separate item', async () => {
    const r = await put([bowl({ product_id: productId, quantity: 2, weight: '90' }), bowl({ quantity: 1 })]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const list = await others();
    assert.equal(list.length, 2);
    const p = list.find((x) => x.id === productId)!;
    assert.deepEqual([p.quantity, p.weight, p.exchange.netWeight, p.exchange.value], [2, '45.000', '86.000', '6880.00']);
    const [net] = await query<{ q: number; w: string }>(
      `SELECT sum(CASE WHEN movement_type = 'inward' THEN quantity ELSE -quantity END)::int AS q,
              sum(CASE WHEN movement_type = 'inward' THEN weight ELSE -weight END)::text AS w FROM stock_movements WHERE product_id = $1`,
      [productId],
    );
    assert.deepEqual({ ...net }, { q: 2, w: '90.000' });
  });

  it('can be sold from stock, and then cannot be taken off its bill', async () => {
    const sale = await api('POST', '/invoices/retail', {
      customer_id: customerId, items: [{ product_id: productId, category: 'Others', metal: 'silver', weight: '45', quantity: 1 }], payments: [],
    });
    assert.equal(sale.status, 201, JSON.stringify(sale.body));
    assert.equal((await api('GET', `/external-purchases?invoice_id=${sale.body.data.id}`)).body.total, 0); // own stock, not an outside purchase
    assert.equal((await put([])).body.error.code, 'exchange_item_sold');
    assert.equal((await others()).find((x) => x.id === productId)!.quantity, 1);
  });

  it('an unsold item removed from the bill leaves stock and the list', async () => {
    const extra = (await others()).find((x) => x.id !== productId)!;
    const r = await put([bowl({ product_id: productId, quantity: 2, weight: '90' })]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual((await others()).map((x) => x.id), [productId]);
    assert.ok(!(await api('GET', '/products')).body.data.some((x: Json) => x.id === extra.id));
    assert.equal((await query<{ quantity: number }>('SELECT quantity FROM products WHERE id = $1', [extra.id]))[0].quantity, 0);
  });

  it('the Others category is never given or removed by hand', async () => {
    assert.equal((await api('POST', '/products', { product_name: 'X', category: 'Others', weight: '1' })).status, 400);
    assert.equal((await api('PATCH', `/products/${productId}`, { category: 'Ring' })).body.error.code, 'others_category_locked');
    assert.equal((await api('PATCH', `/products/${productId}`, { category: 'Others', description: 'Polished' })).status, 200);
  });
});

describe('Barcodes: every product has one, and a scan takes one piece out of stock', () => {
  let ring: Json;
  const scan = (barcode: unknown, token = adminToken) => api('POST', '/scan', { barcode }, token);
  const stockOf = async (id: number) => (await api('GET', `/products/${id}`)).body.data.quantity as number;
  const scans = (id: number) =>
    query<Json>("SELECT barcode, movement_type, quantity, weight, created_by, movement_date FROM stock_movements WHERE product_id = $1 AND reference_type = 'scan' ORDER BY id", [id]);

  before(async () => {
    const r = await api('POST', '/stock/inward', {
      product_name: 'Barcode Ring', category: 'Ring', metal: 'silver', weight: '5', quantity: 3, purchase_price: '400',
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    ring = r.body.data.product;
  });

  it('is given when a product is created, is unique, and finds its product', async () => {
    const other = (await api('POST', '/products', { product_name: 'Barcode Chain', category: 'Chain', metal: 'silver', weight: '10' })).body.data;
    assert.match(ring.barcode, /^SMJ\d{8}$/);
    assert.match(other.barcode, /^SMJ\d{8}$/);
    assert.notEqual(ring.barcode, other.barcode);
    const [n] = await query<Json>('SELECT count(*)::int AS all, count(DISTINCT barcode)::int AS codes FROM products');
    assert.equal(n.all, n.codes);
    assert.deepEqual((await api('GET', `/products?barcode=${ring.barcode}`)).body.data.map((p: Json) => p.id), [ring.id]);
    assert.deepEqual((await api('GET', `/products?search=${ring.barcode.toLowerCase()}`)).body.data.map((p: Json) => p.id), [ring.id]);
  });

  it('the migration numbers products that already existed', async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    const dir = path.resolve(import.meta.dirname, '../migrations');
    const old = new PGlite();
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files.filter((x) => x < '0016')) await old.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
    await old.exec("INSERT INTO products (product_name, category) VALUES ('Old A', 'Ring'), ('Old B', 'Ring'), ('Old C', 'Chain')");
    await old.exec(fs.readFileSync(path.join(dir, files.find((x) => x.startsWith('0016'))!), 'utf8'));
    await old.exec("INSERT INTO products (product_name, category) VALUES ('New D', 'Ring')");
    const { rows } = await old.query<Json>('SELECT barcode FROM products ORDER BY id');
    await old.close();
    assert.deepEqual(rows.map((r) => r.barcode), ['SMJ00000001', 'SMJ00000002', 'SMJ00000003', 'SMJ00000004']);
  });

  it('takes one piece off and logs the code, product, quantity, time and user', async () => {
    const r = await scan(` ${ring.barcode.toLowerCase()} `, staffToken);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual([r.body.data.product.productName, r.body.data.product.quantity], ['Barcode Ring', 2]);
    const log = await scans(ring.id);
    const me = (await api('GET', '/auth/me', undefined, staffToken)).body;
    assert.equal(log.length, 1);
    assert.deepEqual([log[0].barcode, log[0].movement_type, log[0].quantity, log[0].weight], [ring.barcode, 'sold', 1, '5.000']);
    assert.equal(log[0].created_by, (me.data ?? me.user ?? me).id);
    assert.ok(log[0].movement_date);
  });

  it('a double scan takes two pieces; then it is out of stock and nothing more is logged', async () => {
    assert.equal((await scan(ring.barcode)).body.data.product.quantity, 1);
    assert.equal((await scan(ring.barcode)).body.data.product.quantity, 0);
    const r = await scan(ring.barcode);
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, 'out_of_stock');
    assert.equal(r.body.error.details.productName, 'Barcode Ring');
    assert.equal(await stockOf(ring.id), 0);
    assert.equal((await scans(ring.id)).length, 3);
  });

  it('scans at the same moment cannot both take the last piece', async () => {
    await api('POST', '/stock/inward', { product_id: ring.id, weight: '5', quantity: 1, purchase_price: '400' });
    const codes = (await Promise.all([1, 2, 3, 4].map(() => scan(ring.barcode)))).map((r) => r.status).sort();
    assert.deepEqual(codes, [201, 409, 409, 409]);
    assert.equal(await stockOf(ring.id), 0);
  });

  it('refuses an unknown code, a malformed one, a product sold by weight, and no login', async () => {
    const unknown = await scan('SMJ99999999');
    assert.deepEqual([unknown.status, unknown.body.error.code], [404, 'unknown_barcode']);
    for (const bad of ['', 'x', "SMJ' OR 1=1", undefined, 'A'.repeat(21)]) assert.equal((await scan(bad)).body.error.code, 'validation_error');
    const grams = (await api('POST', '/stock/inward', {
      product_name: 'Barcode Wire', category: 'Chain', metal: 'silver', weight: '50', quantity: 1, purchase_price: '90', stock_unit: 'gram',
    })).body.data.product;
    assert.equal((await scan(grams.barcode)).body.error.code, 'scan_sold_by_weight');
    assert.equal((await api('GET', `/products/${grams.id}`)).body.data.stockWeight, '50.000');
    assert.equal((await scan(ring.barcode, '')).status, 401);
  });
});

describe('Piece barcodes: every piece in stock has its own code', () => {
  let anklet: Json;
  let customerId = 0;
  const pieces = async (id: number, status = 'in_stock') =>
    (await api('GET', `/products/${id}/pieces?status=${status}`)).body.data as Json[];
  const codes = (rows: Json[]) => rows.map((r) => r.barcode as string);

  before(async () => {
    const r = await api('POST', '/stock/inward', {
      product_name: 'Piece Anklet', category: 'Anklet', metal: 'silver', weight: '20', quantity: 5, purchase_price: '4000',
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    anklet = r.body.data.product;
    customerId = (await api('POST', '/customers', { name: 'Piece Buyer', mobile_number: '9000000777' })).body.data.id;
  });

  it('stock inward gives each new piece a unique code; more stock adds more codes', async () => {
    const first = await pieces(anklet.id);
    assert.equal(first.length, 5);
    for (const c of codes(first)) assert.match(c, /^SMJP\d{8}$/);
    assert.equal(new Set(codes(first)).size, 5);
    await api('POST', '/stock/inward', { product_id: anklet.id, weight: '20', quantity: 3, purchase_price: '4000' });
    const after = await pieces(anklet.id);
    assert.equal(after.length, 8);
    assert.deepEqual(codes(after).slice(0, 5), codes(first)); // old labels stay valid
    const [n] = await query<Json>('SELECT count(*)::int AS all, count(DISTINCT barcode)::int AS codes FROM product_pieces');
    assert.equal(n.all, n.codes);
  });

  it('a piece label finds its product and says which piece it is', async () => {
    const [p] = await pieces(anklet.id);
    const r = await api('GET', `/products?barcode=${p.barcode}`);
    assert.deepEqual(r.body.data.map((x: Json) => x.id), [anklet.id]);
    assert.deepEqual(r.body.data[0].scannedPiece, { barcode: p.barcode, status: 'in_stock' });
    assert.deepEqual((await api('GET', `/products?search=${p.barcode.toLowerCase()}`)).body.data.map((x: Json) => x.id), [anklet.id]);
  });

  it('scanning a piece label takes out that exact piece, once', async () => {
    const [, second] = await pieces(anklet.id);
    const r = await api('POST', '/scan', { barcode: second.barcode });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.product.quantity, 7);
    const left = codes(await pieces(anklet.id));
    assert.equal(left.length, 7);
    assert.ok(!left.includes(second.barcode));
    const again = await api('POST', '/scan', { barcode: second.barcode });
    assert.deepEqual([again.status, again.body.error.code], [409, 'piece_not_in_stock']);
  });

  it('a bill takes the scanned pieces; editing the bill keeps the same pieces out', async () => {
    const before = await pieces(anklet.id);
    const picked = [before[0].barcode, before[3].barcode];
    const line = { product_id: anklet.id, category: 'Anklet', metal: 'silver', weight: '20', quantity: 2, piece_barcodes: picked };
    const bill = await api('POST', '/invoices/retail', { customer_id: customerId, items: [line] });
    assert.equal(bill.status, 201, JSON.stringify(bill.body));
    let left = codes(await pieces(anklet.id));
    assert.equal(left.length, 5);
    assert.ok(picked.every((c) => !left.includes(c)));

    // Edited without naming pieces: the same two pieces stay sold.
    const { piece_barcodes: _drop, ...plain } = line;
    const edit = await api('PUT', `/invoices/${bill.body.data.id}`, { items: [{ ...plain, making_charges: '10' }] });
    assert.equal(edit.status, 200, JSON.stringify(edit.body));
    left = codes(await pieces(anklet.id));
    assert.equal(left.length, 5);
    assert.ok(picked.every((c) => !left.includes(c)));

    // A sold piece can't be billed again, and nothing changes.
    const twice = await api('POST', '/invoices/retail', { customer_id: customerId, items: [{ ...line, quantity: 1, piece_barcodes: [picked[0]] }] });
    assert.deepEqual([twice.status, twice.body.error.code], [409, 'piece_not_in_stock']);
    const tooMany = await api('POST', '/invoices/retail', { customer_id: customerId, items: [{ ...line, quantity: 1, piece_barcodes: left.slice(0, 2) }] });
    assert.deepEqual([tooMany.status, tooMany.body.error.code], [400, 'too_many_pieces']);
    assert.equal(codes(await pieces(anklet.id)).length, 5);
  });

  it('pieces in stock always match the quantity', async () => {
    const [p] = await query<Json>('SELECT quantity FROM products WHERE id = $1', [anklet.id]);
    assert.equal((await pieces(anklet.id)).length, p.quantity);
    const [bad] = await query<Json>(`
      SELECT count(*)::int AS n FROM products p
       WHERE p.stock_unit = 'piece'
         AND p.quantity <> (SELECT count(*) FROM product_pieces pp WHERE pp.product_id = p.id AND pp.status = 'in_stock')`);
    assert.equal(bad.n, 0);
  });

  it('full cycle: add, stock in, scan out, new stock gets new codes, then a used product cannot be deleted', async () => {
    const created = await api('POST', '/products', { product_name: 'Cycle Chain', category: 'Chain', metal: 'silver', weight: '8' });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.data.id;
    assert.equal((await pieces(id)).length, 0); // no stock yet, no piece codes
    await api('POST', '/stock/inward', { product_id: id, weight: '8', quantity: 4, purchase_price: '1500' });
    const first = codes(await pieces(id));
    assert.equal(first.length, 4);

    // Each scan takes one exact piece out of stock in the database.
    for (const code of first.slice(0, 2)) assert.equal((await api('POST', '/scan', { barcode: code }, staffToken)).status, 201);
    const [row] = await query<Json>('SELECT quantity FROM products WHERE id = $1', [id]);
    assert.equal(row.quantity, 2);
    assert.deepEqual(codes(await pieces(id)), first.slice(2));
    assert.deepEqual(codes(await pieces(id, 'out')), first.slice(0, 2));

    // New stock: new codes, never a reused one.
    await api('POST', '/stock/inward', { product_id: id, weight: '8', quantity: 2, purchase_price: '1500' });
    const now = codes(await pieces(id));
    assert.equal(now.length, 4);
    assert.ok(now.slice(2).every((c) => !first.includes(c)));

    const del = await api('DELETE', `/products/${id}`);
    assert.deepEqual([del.status, del.body.error.code], [409, 'product_in_use']);
    assert.equal((await query('SELECT id FROM products WHERE id = $1', [id])).length, 1);
  });

  it('admin deletes a product added by mistake: it is gone from the database with its stock and codes', async () => {
    const p = (await api('POST', '/stock/inward', { product_name: 'Mistake Ring', category: 'Ring', metal: 'silver', weight: '3', quantity: 3, purchase_price: '300' })).body.data.product;
    assert.equal((await pieces(p.id)).length, 3);
    assert.equal((await api('DELETE', `/products/${p.id}`, undefined, staffToken)).status, 403);
    const del = await api('DELETE', `/products/${p.id}`);
    assert.equal(del.status, 200, JSON.stringify(del.body));
    assert.equal((await query('SELECT id FROM products WHERE id = $1', [p.id])).length, 0);
    assert.equal((await query('SELECT id FROM product_pieces WHERE product_id = $1', [p.id])).length, 0);
    assert.equal((await query('SELECT id FROM stock_movements WHERE product_id = $1', [p.id])).length, 0);
    assert.equal((await api('GET', `/products/${p.id}`)).status, 404);
    assert.equal((await api('DELETE', `/products/${p.id}`)).status, 404);
  });

  it('the migration numbers the pieces already in stock', async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    const dir = path.resolve(import.meta.dirname, '../migrations');
    const old = new PGlite();
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files.filter((x) => x < '0017')) await old.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
    await old.exec("INSERT INTO products (product_name, category, quantity) VALUES ('Old A', 'Ring', 2), ('Old B', 'Ring', 0), ('Old C', 'Chain', 1)");
    await old.exec(fs.readFileSync(path.join(dir, files.find((x) => x.startsWith('0017'))!), 'utf8'));
    await old.exec("UPDATE products SET quantity = 2 WHERE product_name = 'Old C'");
    const { rows } = await old.query<Json>('SELECT p.product_name, pp.barcode FROM product_pieces pp JOIN products p ON p.id = pp.product_id ORDER BY pp.id');
    await old.close();
    assert.deepEqual(
      rows.map((r) => `${r.product_name} ${r.barcode}`),
      ['Old A SMJP00000001', 'Old A SMJP00000002', 'Old C SMJP00000003', 'Old C SMJP00000004'],
    );
  });
});
