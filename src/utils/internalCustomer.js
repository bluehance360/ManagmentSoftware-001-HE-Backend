// Pure rules for the internal customer: Hosanna Electric doing a job for itself.
// No DB, no Mongoose.

const INTERNAL_CUSTOMER_NAME = 'Hosanna Electric (Internal)';

/**
 * Mongo filter for the jobs list's `internal` query value.
 * 'true' → only internal jobs, 'false' → all other jobs, anything else → no filter.
 * With no internal customer yet, 'true' matches nothing (empty $in), never everything.
 */
function internalJobsFilter(value, internalIds) {
  if (value === 'true') return { customer: { $in: internalIds } };
  if (value === 'false') return { customer: { $nin: internalIds } };
  return {};
}

/**
 * Jobs shown on a customer's page. Ordinary customers also get old jobs saved before jobs were
 * linked to customers (only a typed customerName). The internal customer gets linked jobs only,
 * so a rename can never pull old unlinked jobs onto its page.
 */
function customerJobsQuery(customer) {
  if (customer.isInternal) return { customer: customer._id };
  return {
    $or: [
      { customer: customer._id },
      { customerName: customer.name, customer: { $exists: false } },
    ],
  };
}

/**
 * The jobs list filtered to one customer: the same jobs as that customer's page, ANDed with the
 * other filters (a technician's $or, the internal filter's `customer` key). No customer → no jobs.
 */
function withCustomerJobsFilter(filter, customer) {
  const clause = customer ? customerJobsQuery(customer) : { _id: { $exists: false } };
  return { ...filter, $and: [...(filter.$and || []), clause] };
}

module.exports = {
  INTERNAL_CUSTOMER_NAME,
  internalJobsFilter,
  customerJobsQuery,
  withCustomerJobsFilter,
};
