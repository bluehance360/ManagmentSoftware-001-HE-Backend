const Customer = require('../models/Customer');
const { FSR_TEMPLATE } = require('./fsrRules');
const { INTERNAL_CUSTOMER_NAME } = require('../utils/internalCustomer');

const DUPLICATE_KEY = 11000;
const RETRY_ATTEMPTS = 10;
const RETRY_FIRST_DELAY_MS = 5000;
const RETRY_MAX_DELAY_MS = 5 * 60 * 1000;

/**
 * Make sure Hosanna Electric's internal customer exists; runs when the server connects.
 * - Builds the "at most one internal customer" index first, even if autoIndex is off.
 * - Writes nothing when the customer already exists (so restarts don't touch it).
 * - Otherwise creates it; name and FSR form are set on insert only.
 */
async function ensureInternalCustomer(CustomerModel = Customer) {
  await CustomerModel.createIndexes();
  const existing = await CustomerModel.findOne({ isInternal: true });
  if (existing) return existing;
  try {
    return await CustomerModel.findOneAndUpdate(
      { isInternal: true },
      { $setOnInsert: { name: INTERNAL_CUSTOMER_NAME, fsrTemplate: FSR_TEMPLATE.STANDARD } },
      { upsert: true, new: true }
    );
  } catch (error) {
    // Another server instance created it at the same moment (unique index on isInternal).
    if (error && error.code === DUPLICATE_KEY) return CustomerModel.findOne({ isInternal: true });
    throw error;
  }
}

/**
 * ensureInternalCustomer, retried on failure: waits 5s, 10s, 20s… (at most 5 minutes) between
 * tries, up to 10 tries (about 25 minutes). Never throws, so it can't crash the server; returns
 * the customer, or null after logging an error when every try failed.
 */
async function ensureInternalCustomerWithRetry({
  ensure = () => ensureInternalCustomer(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = console,
} = {}) {
  let delay = RETRY_FIRST_DELAY_MS;
  for (let attempt = 1; attempt <= RETRY_ATTEMPTS; attempt += 1) {
    try {
      return await ensure();
    } catch (error) {
      if (attempt === RETRY_ATTEMPTS) {
        log.error(`Setting up the internal customer failed after ${RETRY_ATTEMPTS} tries: ${error.message}`);
        return null;
      }
      log.warn(`Setting up the internal customer failed (try ${attempt} of ${RETRY_ATTEMPTS}), retrying in ${delay / 1000}s: ${error.message}`);
      await sleep(delay);
      delay = Math.min(delay * 2, RETRY_MAX_DELAY_MS);
    }
  }
  return null;
}

module.exports = { ensureInternalCustomer, ensureInternalCustomerWithRetry };
