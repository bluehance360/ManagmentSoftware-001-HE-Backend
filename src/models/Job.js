const mongoose = require('mongoose');
const { JOB_STATUS } = require('../config/constants');
const { DATE_ONLY_RE } = require('../utils/dateOnly');

// Sub-schema for status history
const statusHistorySchema = new mongoose.Schema(
  {
    fromStatus: {
      type: String,
      enum: [...Object.values(JOB_STATUS), null],
    },
    toStatus: {
      type: String,
      enum: Object.values(JOB_STATUS),
      required: true,
    },
    changedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    changedAt: {
      type: Date,
      default: Date.now,
    },
    notes: {
      type: String,
      trim: true,
    },
    technician: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    assignmentChecklist: {
      firstPageReceived: { type: Boolean, default: false },
      printsDrawingsReceived: { type: Boolean, default: false },
      siteContactInfoReceived: { type: Boolean, default: false },
    },
  },
  { _id: true }
);

const documentSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      trim: true,
    },
    fileName: {
      type: String,
      required: true,
      trim: true,
    },
    contentType: {
      type: String,
      trim: true,
      default: 'application/octet-stream',
    },
    size: {
      type: Number,
      min: 0,
      default: 0,
    },
    note: {
      type: String,
      trim: true,
      default: '',
    },
    isSiteInfo: {
      type: Boolean,
      default: false,
    },
    /** Office only (e.g. a purchase order): never sent to technicians. */
    officeOnly: {
      type: Boolean,
      default: false,
    },
    /** Set when the file is attached to an FSR (e.g. the LMCS file): the job whose FSR it belongs to. */
    fsrJob: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Job',
      default: null,
    },
    uploadedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    uploadedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: true }
);

const assignmentDocumentRequirementSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, trim: true },
    label: { type: String, required: true, trim: true },
    checked: { type: Boolean, default: false },
    textValue: { type: String, trim: true, default: '' },
    document: {
      key: { type: String, trim: true },
      fileName: { type: String, trim: true },
      contentType: { type: String, trim: true, default: 'application/octet-stream' },
      size: { type: Number, min: 0, default: 0 },
      uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      uploadedAt: { type: Date },
    },
  },
  { _id: false }
);

const RETURN_WORKFLOW_REASONS = ['NONE', 'RETURN_VISIT', 'MANUFACTURER', 'OUR_ISSUE'];
const RMA_STATUSES = ['ORDERED', 'WAITING', 'RECEIVED'];
const OUR_ISSUE_REVIEW_STATUSES = ['NONE', 'PENDING', 'APPROVED', 'REJECTED'];
const JOB_VISIT_KINDS = ['STANDARD', 'RETURN'];

/** Technician submits → admin approves → admin schedules return child job. */
const incompleteReturnRequestSchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: ['NONE', 'PENDING', 'APPROVED', 'REJECTED'],
      default: 'NONE',
    },
    reasonType: {
      type: String,
      enum: ['MANUFACTURER', 'OUR_ISSUE'],
    },
    manufacturer: {
      partsNeeded: { type: String, trim: true, default: '' },
      rmaStatus: {
        type: String,
        enum: RMA_STATUSES,
        default: 'WAITING',
      },
    },
    describeReason: { type: String, trim: true, default: '' },
    /** UI-only for now (no server-side behavior). */
    needsManagerContactStatic: { type: Boolean, default: false },
    submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    submittedAt: { type: Date },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: { type: Date },
    adminReviewNotes: { type: String, trim: true, default: '' },
  },
  { _id: false }
);

const returnWorkflowSchema = new mongoose.Schema(
  {
    reason: {
      type: String,
      enum: RETURN_WORKFLOW_REASONS,
      default: 'NONE',
    },
    manufacturer: {
      partsNeeded: { type: String, trim: true, default: '' },
      rmaStatus: {
        type: String,
        enum: RMA_STATUSES,
        default: 'WAITING',
      },
    },
    ourIssue: {
      techRequestedAdminContact: { type: Boolean, default: false },
      reviewStatus: {
        type: String,
        enum: OUR_ISSUE_REVIEW_STATUSES,
        default: 'NONE',
      },
      reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      reviewedAt: { type: Date, default: null },
      reviewNotes: { type: String, trim: true, default: '' },
    },
    returnNotes: { type: String, trim: true, default: '' },
    paymentDiscussionNeeded: { type: Boolean, default: true },
  },
  { _id: false }
);

const jobSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: [true, 'Job title is required'],
      trim: true,
    },
    description: {
      type: String,
      trim: true,
    },
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Customer',
    },
    companyName: {
      type: String,
      trim: true,
    },
    customerName: {
      type: String,
      trim: true,
    },
    customerPhone: {
      type: String,
      trim: true,
    },
    customerEmail: {
      type: String,
      lowercase: true,
      trim: true,
    },
    address: {
      type: String,
      trim: true,
    },
    // ── Job-site info (shown to technicians in place of the customer address) ──
    // TEXT  → siteInfoText is shown.
    // PDF   → documents flagged isSiteInfo are shown.
    siteInfoMode: {
      type: String,
      enum: ['TEXT', 'PDF'],
      default: 'TEXT',
    },
    siteInfoText: {
      type: String,
      trim: true,
      default: '',
    },
    scheduledDate: {
      type: String,
      match: [DATE_ONLY_RE, 'scheduledDate must be in YYYY-MM-DD format'],
    },
    /** Optional last day of the work (YYYY-MM-DD, never before scheduledDate). Once it has passed, an unfinished job is Incomplete. */
    endDate: {
      type: String,
      match: [DATE_ONLY_RE, 'endDate must be in YYYY-MM-DD format'],
    },
    /**
     * When the job was recorded as Incomplete (its end date passed before it was completed).
     * Incomplete for good from then on: never started or completed; the office bills it instead.
     */
    incompleteAt: {
      type: Date,
      default: null,
    },
    status: {
      type: String,
      enum: Object.values(JOB_STATUS),
      default: JOB_STATUS.TENTATIVE,
    },
    assignedTechnician: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    secondaryAssignedTechnician: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    statusHistory: [statusHistorySchema],
    documents: [documentSchema],
    estimatedCost: {
      type: Number,
      min: 0,
    },
    jobType: {
      type: String,
      trim: true,
    },
    programmingSubtype: {
      type: String,
      enum: ['New Start-Up', 'Existing Start-Up'],
      trim: true,
    },
    assignmentChecklist: {
      firstPageReceived: { type: Boolean, default: false },
      printsDrawingsReceived: { type: Boolean, default: false },
      siteContactInfoReceived: { type: Boolean, default: false },
    },
    assignmentDocumentRequirements: {
      type: [assignmentDocumentRequirementSchema],
      default: [],
    },
    actualCost: {
      type: Number,
      min: 0,
    },
    completedAt: {
      type: Date,
    },
    /**
     * Past job recorded after the fact by Admin / Office Manager.
     * Created directly as COMPLETED; scheduledDate holds the completion date.
     */
    isPastJob: {
      type: Boolean,
      default: false,
    },
    billedAt: {
      type: Date,
    },
    /** The invoice this job was billed on (required on a customer's combined invoice). Cleared by Undo. */
    invoiceNumber: {
      type: String,
      trim: true,
      default: '',
    },
    /**
     * Set when a Completed job - or one locked Incomplete (never started/finished, its end date
     * passed) - is closed with no charge instead of being billed (e.g. a rework visit to fix our
     * own error). Skips BILLED/PAID entirely. Cleared by Undo.
     */
    noCharge: {
      type: Boolean,
      default: false,
    },
    /** Why this job won't be billed. Required when noCharge is set. */
    noChargeReason: {
      type: String,
      trim: true,
      default: '',
    },
    noChargeAt: {
      type: Date,
      default: null,
    },
    notes: {
      type: String,
      trim: true,
    },
    /** Parent job when this row is a return visit (child). */
    parentJob: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Job',
      default: null,
    },
    /** STANDARD job vs RETURN visit row (child linked to parentJob). */
    jobVisitKind: {
      type: String,
      enum: JOB_VISIT_KINDS,
      default: 'STANDARD',
    },
    /** Incomplete-job / return / manufacturer / our-issue context (stored on the root job, not the return child). */
    returnWorkflow: {
      type: returnWorkflowSchema,
      default: () => ({}),
    },
    incompleteReturnRequest: {
      type: incompleteReturnRequestSchema,
      default: undefined,
    },
    statusSeenBy: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
      default: [],
    },
    /** Set on a Title 24 job: the programming job it must follow (same tech, done right after). */
    followsJob: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Job',
      default: null,
    },
    /** When the programming job was done (completed, or FSR sent to sign); the Title 24 job can start from then on. */
    followReleasedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

/**
 * Centralized "unseen on status change" logic: any update that sets `status`
 * (status transitions, assignment, reassignment, revert, etc. all use
 * findOneAndUpdate with $set.status) also resets statusSeenBy so the job becomes
 * unseen again for admins/managers. Marking a job seen uses updateOne/$addToSet,
 * which does not trigger this hook.
 */
jobSchema.pre('findOneAndUpdate', function clearStatusSeenOnStatusChange() {
  const update = this.getUpdate();
  if (!update) return;
  const set = update.$set || update;
  const statusChanging = set && Object.prototype.hasOwnProperty.call(set, 'status');
  if (!statusChanging) return;
  if (update.$set) {
    update.$set.statusSeenBy = [];
    delete update.$addToSet?.statusSeenBy;
  } else {
    update.statusSeenBy = [];
  }
  this.setUpdate(update);
});

// Index for common queries
jobSchema.index({ status: 1, assignedTechnician: 1 });
jobSchema.index({ createdAt: -1 });
jobSchema.index({ scheduledDate: 1 });
jobSchema.index({ jobType: 1 });
jobSchema.index({ parentJob: 1 });
jobSchema.index({ jobVisitKind: 1 });
jobSchema.index({ followsJob: 1 });

module.exports = mongoose.model('Job', jobSchema);
