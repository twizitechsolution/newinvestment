'use strict';

require('dotenv').config({ override: true });
const { trackPendingCheckout, trackOrderCompleted } = require('../src/lib/pulseClient');

async function main() {
  const testOrderId = `TEST_${Date.now()}`;
  const baseUrl = String(process.env.SITE_BASE_URL || 'https://godrej-frgdtuht.site').replace(/\/+$/, '');
  const phone = process.argv[2] || '+919876543210';
  const amount = Number(process.argv[3] || 900);

  console.log('Pulse config check:');
  console.log('  PULSE_ENABLED       :', process.env.PULSE_ENABLED);
  console.log('  PULSE_BASE_URL      :', process.env.PULSE_BASE_URL || '(missing)');
  console.log('  PULSE_API_KEY       :', process.env.PULSE_API_KEY ? '(set)' : '(missing)');
  console.log('  PULSE_WEBHOOK_SECRET:', process.env.PULSE_WEBHOOK_SECRET ? '(set)' : '(missing)');

  if (process.env.PULSE_ENABLED !== 'true' || !process.env.PULSE_BASE_URL || !process.env.PULSE_API_KEY || !process.env.PULSE_WEBHOOK_SECRET) {
    console.error('\nPlease set PULSE_ENABLED=true, PULSE_BASE_URL, PULSE_API_KEY, and PULSE_WEBHOOK_SECRET in .env first.');
    process.exit(1);
  }

  console.log(`\n1) Sending pending checkout (${testOrderId})...`);
  const cartRes = await trackPendingCheckout({
    orderId: testOrderId,
    customerName: 'Pulse Sandbox Test',
    phone,
    email: '',
    planName: 'Godrej Wallet Recharge (Test)',
    amount,
    currency: 'INR',
    recoveryUrl: `${baseUrl}/app/recharge`,
    whatsappConsent: true,
  });
  console.log('   Cart event status:', cartRes ? cartRes.status : 'skipped/failed');

  console.log(`\n2) Sending order-complete (${testOrderId})...`);
  const orderRes = await trackOrderCompleted({
    cartId: testOrderId,
    orderId: testOrderId,
    amount,
    currency: 'INR',
    phone,
  });
  console.log('   Order-complete event status:', orderRes ? orderRes.status : 'skipped/failed');
}

main().catch((err) => {
  console.error('Test script error:', err);
  process.exit(1);
});
