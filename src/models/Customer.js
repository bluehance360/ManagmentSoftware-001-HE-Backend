const mongoose = require('mongoose');
const { FSR_TEMPLATE } = require('../services/fsrRules');

const customerSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Customer name is required'],
      trim: true,
    },
    phone: {
      type: String,
      trim: true,
      default: '',
    },
    email: {
      type: String,
      lowercase: true,
      trim: true,
      default: '',
    },
    address: {
      type: String,
      trim: true,
      default: '',
    },
    /** When true, assigning a tech requires "First page received" on the assignment checklist. */
    firstPageRequired: {
      type: Boolean,
      default: false,
    },
    /** FSR form used on this customer's programming jobs. */
    fsrTemplate: {
      type: String,
      enum: Object.values(FSR_TEMPLATE),
      default: FSR_TEMPLATE.STANDARD,
    },
    /** Jobs wait at Completed and are billed together on one invoice (e.g. every few months). */
    combinedInvoice: {
      type: Boolean,
      default: false,
    },
    /** Hosanna Electric itself, for jobs it does for its own business. Set only by the setup script. */
    isInternal: {
      type: Boolean,
      default: false,
    },
  },
  { timestamps: true }
);

// Text index for search / autocomplete
customerSchema.index({ name: 1 });
// At most one internal customer.
customerSchema.index({ isInternal: 1 }, { unique: true, partialFilterExpression: { isInternal: true } });

module.exports = mongoose.model('Customer', customerSchema);
