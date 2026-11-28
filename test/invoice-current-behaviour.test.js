const test = require('node:test');
const assert = require('node:assert/strict');

const invoice = require('../lib/invoice');
const pricing = require('../lib/pricing');
const reports = require('../lib/reports');

function riceOrder(coupon) {
  const items = [{
    id: 1,
    sku: 'RICE-001',
    name: 'Rice',
    hsn: '1006',
    price: 2000,
    qty: 1
  }];
  const totals = pricing.computeTotals(items, coupon || '');

  return {
    id: 1,
    date: '01/04/2026',
    customer: 'In-memory customer',
    paymentMode: 'cash',
    status: 'completed',
    items,
    coupon: coupon || '',
    subtotal: totals.subtotal,
    discount: totals.discount,
    tax: totals.tax,
    total: totals.total
  };
}

test('INVOICE: invoice uses the checkout HSN slab for stored order lines', function () {
  const order = riceOrder('');
  const checkout = pricing.computeTotals(order.items, order.coupon);
  const printedInvoice = invoice.computeInvoiceFigures(order);

  assert.deepEqual(
    {
      gstPercent: checkout.lines[0].gstPercent,
      tax: checkout.tax,
      cgst: checkout.cgst,
      sgst: checkout.sgst,
      total: checkout.total
    },
    { gstPercent: 5, tax: 100, cgst: 50, sgst: 50, total: 2100 }
  );

  assert.deepEqual(
    {
      gstPercent: printedInvoice.rows[0].gstPercent,
      tax: printedInvoice.tax,
      cgst: printedInvoice.cgst,
      sgst: printedInvoice.sgst,
      total: printedInvoice.total
    },
    { gstPercent: 5, tax: 100, cgst: 50, sgst: 50, total: 2100 }
  );
});

test('INVOICE: invoice applies the same capped coupon discount and tax as checkout', function () {
  const order = riceOrder('SAVE10');
  const checkout = pricing.computeTotals(order.items, order.coupon);
  const printedInvoice = invoice.computeInvoiceFigures(order);

  assert.deepEqual(
    { discount: checkout.discount, tax: checkout.tax, total: checkout.total },
    { discount: 150, tax: 92.5, total: 1942.5 }
  );
  assert.deepEqual(
    {
      discount: printedInvoice.discount,
      tax: printedInvoice.tax,
      cgst: printedInvoice.cgst,
      sgst: printedInvoice.sgst,
      total: printedInvoice.total
    },
    { discount: 150, tax: 92.5, cgst: 46.25, sgst: 46.25, total: 1942.5 }
  );
  assert.deepEqual(
    {
      lineDiscount: printedInvoice.rows[0].discount,
      taxable: printedInvoice.rows[0].taxable,
      lineTax: printedInvoice.rows[0].lineTax
    },
    { lineDiscount: 150, taxable: 1850, lineTax: 92.5 }
  );
  assert.match(invoice.render(order), /Taxable Value/);
  assert.match(invoice.render(order), /₹150\.00/);
  assert.match(invoice.render(order), /₹1850\.00/);
});

test('INVOICE: historical order uses its stored discount after its coupon is inactive', function () {
  const order = riceOrder('DIWALI20');
  order.discount = 250;
  order.tax = 87.5;
  order.total = 1837.5;
  const printedInvoice = invoice.computeInvoiceFigures(order);

  assert.deepEqual(
    {
      discount: printedInvoice.discount,
      tax: printedInvoice.tax,
      total: printedInvoice.total,
      lineDiscount: printedInvoice.rows[0].discount,
      taxable: printedInvoice.rows[0].taxable,
      lineTax: printedInvoice.rows[0].lineTax
    },
    {
      discount: 250,
      tax: 87.5,
      total: 1837.5,
      lineDiscount: 250,
      taxable: 1750,
      lineTax: 87.5
    }
  );
});

test('RECONCILIATION: invoice figures match the stored checkout totals', function () {
  const order = riceOrder('SAVE10');
  const result = reports.getGstReconciliation({ orders: [order] });

  assert.equal(result.totalChecked, 1);
  assert.equal(result.mismatchCount, 0);
  assert.equal(result.totalDelta, 0);
  assert.deepEqual(
    {
      ledgerTax: result.rows[0].ledgerTax,
      invoiceTax: result.rows[0].invoiceTax,
      ledgerTotal: result.rows[0].ledgerTotal,
      invoiceTotal: result.rows[0].invoiceTotal,
      delta: result.rows[0].delta,
      matched: result.rows[0].matched
    },
    {
      ledgerTax: 92.5,
      invoiceTax: 92.5,
      ledgerTotal: 1942.5,
      invoiceTotal: 1942.5,
      delta: 0,
      matched: true
    }
  );
});

test('INVOICE: prints the GST split when the two amounts differ by one paisa', function () {
  const order = riceOrder('');
  order.items[0].price = 20.2;
  Object.assign(order, { subtotal: 20.2, tax: 1.01, total: 21.21 });
  const html = invoice.render(order);

  assert.match(html, /<td>CGST<\/td><td class="r">₹0\.51<\/td>/);
  assert.match(html, /<td>SGST<\/td><td class="r">₹0\.50<\/td>/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹21\.21<\/td>/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('INVOICE: explains discount allocation rounding without changing what was billed', function () {
  const order = riceOrder('FLAT50');
  order.items = [
    { id: 1, name: 'Rice', hsn: '1006', price: 200, qty: 1 },
    { id: 2, name: 'Butter', hsn: '0405', price: 200, qty: 1 },
    { id: 3, name: 'Tea', hsn: '0902', price: 200, qty: 1 }
  ];
  Object.assign(order, { subtotal: 600, discount: 50, tax: 64.17, total: 614.17 });
  const figures = invoice.computeInvoiceFigures(order);
  const html = invoice.render(order);

  assert.deepEqual(figures.rows.map(row => row.discount), [16.67, 16.67, 16.67]);
  assert.deepEqual(figures.rows.map(row => row.lineTax), [9.17, 22, 33]);
  assert.match(html, /Taxable value rounding: \+₹0\.01/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹614\.17<\/td>/);
});

test('RECONCILIATION: flags a GST discrepancy even when the saved total matches', function () {
  const order = riceOrder('');
  order.tax = 101;
  const result = reports.getGstReconciliation({ orders: [order] });
  const html = invoice.render(order);

  assert.deepEqual(
    [result.mismatchCount, result.rows[0].ledgerTax, result.rows[0].invoiceTax, result.rows[0].delta],
    [1, 101, 100, 0]
  );
  assert.match(html, /Accountant Reconciliation Notice/);
  assert.match(html, /Calculated GST \(₹100\.00\).*recorded GST \(₹101\.00\)/);
  assert.match(html, /Total GST\)<\/td><td class="r">₹101\.00<\/td>/);
});

test('RECONCILIATION: flags a total discrepancy while keeping the billed amount on the invoice', function () {
  const order = riceOrder('');
  order.total = 2101;
  const result = reports.getGstReconciliation({ orders: [order] });
  const html = invoice.render(order);

  assert.deepEqual(
    [result.mismatchCount, result.totalDelta, result.rows[0].invoiceTotal, result.rows[0].delta],
    [1, 1, 2100, -1]
  );
  assert.match(html, /Calculated total \(₹2100\.00\).*recorded total \(₹2101\.00\)/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹2101\.00<\/td>/);
});

test('INVOICE: calculates missing legacy totals without reporting a zero ledger total', function () {
  const order = riceOrder('SAVE10');
  delete order.subtotal;
  delete order.discount;
  delete order.tax;
  delete order.total;
  const html = invoice.render(order);

  assert.match(html, /Invoice Total<\/td><td class="r">₹1942\.50<\/td>/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});
