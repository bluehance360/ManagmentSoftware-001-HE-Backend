const express = require('express');
const { body, param, validationResult } = require('express-validator');
const Customer = require('../models/Customer');
const Job = require('../models/Job');
const { customerJobsQuery } = require('../utils/internalCustomer');
const { authenticate, authorize } = require('../middleware/auth');
const { ROLES } = require('../config/constants');
const { isFsrTemplate, FSR_TEMPLATE } = require('../services/fsrRules');
const {
  findJobsForCustomer,
  syncFsrForJobs,
  previewFsrForCustomer,
} = require('../services/FsrService');

const fsrTemplateValidator = (value) => {
  if (!isFsrTemplate(value)) {
    throw new Error('Invalid fsrTemplate');
  }
  return true;
};

const router = express.Router();

router.use(authenticate);

// ── GET /api/customers ─ list all customers ─────────────────────────
router.get(
  '/',
  authorize(ROLES.ADMIN, ROLES.OFFICE_MANAGER),
  async (req, res) => {
    try {
      const customers = await Customer.find()
        .sort({ name: 1 })
        .select('name phone email address firstPageRequired combinedInvoice fsrTemplate isInternal');
      res.json({ success: true, data: customers });
    } catch (error) {
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

// ── GET /api/customers/:id ─ single customer + linked jobs ──────────
router.get(
  '/:id',
  authorize(ROLES.ADMIN, ROLES.OFFICE_MANAGER),
  async (req, res) => {
    try {
      const customer = await Customer.findById(req.params.id);
      if (!customer) {
        return res.status(404).json({ success: false, error: 'Customer not found' });
      }

      // Jobs linked to this customer (plus legacy customerName matches, except for the internal customer)
      const jobs = await Job.find(customerJobsQuery(customer))
        .populate('assignedTechnician', 'name email')
        .populate('createdBy', 'name email')
        .sort({ createdAt: -1 })
        .select('title status scheduledDate assignedTechnician createdBy companyName createdAt parentJob jobVisitKind');

      const rootIds = jobs.filter((job) => !job.parentJob).map((job) => job._id);
      const parentIds = rootIds.length > 0
        ? await Job.find({ parentJob: { $in: rootIds }, jobVisitKind: 'RETURN' }).distinct('parentJob')
        : [];
      const parentIdSet = new Set(parentIds.map((id) => String(id)));
      jobs.forEach((job) => {
        job.set('hasLinkedReturnVisit', !job.parentJob && parentIdSet.has(String(job._id)), { strict: false });
      });

      res.json({ success: true, data: { customer, jobs } });
    } catch (error) {
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

// ── POST /api/customers ─ create new customer ───────────────────────
router.post(
  '/',
  authorize(ROLES.ADMIN, ROLES.OFFICE_MANAGER),
  [
    body('name').notEmpty().withMessage('Customer name is required').trim(),
    body('phone').optional().trim(),
    body('email').optional({ checkFalsy: true }).isEmail().withMessage('Invalid email').normalizeEmail(),
    body('address').optional().trim(),
    body('fsrTemplate').optional().custom(fsrTemplateValidator),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    try {
      const customer = await Customer.create({
        fsrTemplate: req.body.fsrTemplate || FSR_TEMPLATE.STANDARD,
        name: req.body.name,
        phone: req.body.phone || '',
        email: req.body.email || '',
        address: req.body.address || '',
      });

      res.status(201).json({ success: true, data: customer });
    } catch (error) {
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

// ── PUT /api/customers/:id ─ update customer ────────────────────────
router.put(
  '/:id',
  authorize(ROLES.ADMIN, ROLES.OFFICE_MANAGER),
  [
    body('name').optional().notEmpty().withMessage('Name cannot be empty').trim(),
    body('phone').optional().trim(),
    body('email').optional({ checkFalsy: true }).isEmail().withMessage('Invalid email').normalizeEmail(),
    body('address').optional().trim(),
    body('firstPageRequired').optional().isBoolean().withMessage('firstPageRequired must be true or false'),
    body('combinedInvoice').optional().isBoolean().withMessage('combinedInvoice must be true or false'),
    body('fsrTemplate').optional().custom(fsrTemplateValidator),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    try {
      const update = {};
      for (const key of ['name', 'phone', 'email', 'address', 'firstPageRequired', 'combinedInvoice', 'fsrTemplate']) {
        if (req.body[key] !== undefined) update[key] = req.body[key];
      }

      const customer = await Customer.findByIdAndUpdate(
        req.params.id,
        update,
        { new: true, runValidators: true }
      );

      if (!customer) {
        return res.status(404).json({ success: false, error: 'Customer not found' });
      }

      if (req.body.fsrTemplate !== undefined) {
        try {
          await syncFsrForJobs(await findJobsForCustomer(customer._id));
        } catch (syncError) {
          console.error('FSR re-check after customer update failed:', syncError);
          return res.status(500).json({
            success: false,
            error: 'Saved, but updating FSRs failed. Save again to retry.',
          });
        }
      }

      res.json({ success: true, data: customer });
    } catch (error) {
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

// ── POST /api/customers/:id/fsr-template/preview ─ counts only ──────
router.post(
  '/:id/fsr-template/preview',
  authorize(ROLES.ADMIN, ROLES.OFFICE_MANAGER),
  [
    param('id').isMongoId().withMessage('Invalid customer ID'),
    body('fsrTemplate').custom(fsrTemplateValidator),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    try {
      const exists = await Customer.exists({ _id: req.params.id });
      if (!exists) {
        return res.status(404).json({ success: false, error: 'Customer not found' });
      }
      const summary = await previewFsrForCustomer(req.params.id, req.body.fsrTemplate);
      res.json({ success: true, data: { summary } });
    } catch (error) {
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

// ── DELETE /api/customers/:id ─ delete customer ─────────────────────
router.delete(
  '/:id',
  authorize(ROLES.ADMIN, ROLES.OFFICE_MANAGER),
  async (req, res) => {
    try {
      const customer = await Customer.findById(req.params.id);
      if (!customer) {
        return res.status(404).json({ success: false, error: 'Customer not found' });
      }

      if (customer.isInternal) {
        return res.status(400).json({
          success: false,
          error: "The internal Hosanna Electric customer can't be deleted.",
        });
      }

      // Check if customer has linked jobs
      const jobCount = await Job.countDocuments({ customer: customer._id });
      if (jobCount > 0) {
        return res.status(400).json({
          success: false,
          error: `Cannot delete customer with ${jobCount} linked job(s). Remove or reassign the jobs first.`,
        });
      }

      await Customer.findByIdAndDelete(req.params.id);
      res.json({ success: true, message: `Customer "${customer.name}" deleted` });
    } catch (error) {
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

module.exports = router;
