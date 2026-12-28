/**
 * `node dist/modules/billing/creem-check.cli.js [--names]`: checks that every Creem product id
 * in the settings sells what we sell (see product-check.ts); exit code 1 on any failure.
 * `--names` only prints the settings that hold the ids of the prices on sale, under any driver.
 * Boots no application: only the config, the provider and the database are built.
 */
import { getFeatures } from '@wp/config/features';
import { loadRootEnv } from '@wp/config/paths';
import { createDb } from '@wp/db';
import { loadConfig } from '../../config/env.js';
import { CreemPayments } from '../../providers/payments/creem.js';
import { checkProducts, soldProducts } from './product-check.js';

loadRootEnv();
const option = process.argv[2];
if (option !== undefined && option !== '--names')
  throw new Error('Usage: creem-check.cli [--names]');

async function check(): Promise<boolean> {
  const config = loadConfig();
  if (config.payments.driver !== 'creem') {
    console.log('FAIL PAYMENTS_DRIVER is not creem');
    return false;
  }
  const provider = new CreemPayments(config.payments);
  const products = soldProducts(config.features);
  const db = createDb({ url: config.databaseUrl, maxConnections: 1 });
  let amounts: Map<string, number>;
  try {
    const rows = await db.planPrice.findMany();
    amounts = new Map(
      rows.map((row) => [`${row.planKey}/${row.currency}/${row.interval}`, row.amountMinor]),
    );
  } catch {
    // The driver's message may quote the connection; it is not worth the risk.
    console.log('FAIL the database could not be read');
    return false;
  } finally {
    await db.$disconnect();
  }
  const { ok, lines } = await checkProducts({
    products,
    env: process.env,
    mode: provider.mode,
    getProduct: (productId) => provider.getProduct(productId),
    amountOf: (sold) =>
      amounts.get(`${sold.planKey}/${sold.currency}/${sold.interval}`) ?? sold.amountMinor,
  });
  for (const line of lines) console.log(line);
  return ok;
}

if (option === '--names') {
  for (const { name } of soldProducts(getFeatures())) console.log(name);
} else if (!(await check())) {
  process.exitCode = 1;
}
