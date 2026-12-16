const express = require('express');
const { body, validationResult } = require('express-validator');
const Invitation = require('../models/Invitation');
const User = require('../models/User');
const { authenticate, authorize } = require('../middleware/auth');
const { ROLES } = require('../config/constants');
const { normalizeRoles, userRoles, rolesLabel } = require('../utils/roles');
const { sendInvitationEmail, sendInviteRevokedEmail } = require('../services/EmailService');
const { createNotification } = require('../services/NotificationService');
const { emitToUsers } = require('../socket');

const router = express.Router();

/**
 * Tell every open Team page (Admins / Office Managers) to reload its member + invitation list.
 * `excludeUserId` skips the user who made the change - their page already refreshes itself.
 */
function broadcastTeamUpdate(excludeUserId) {
  emitToUsers({
    event: 'team:updated',
    data: {},
    recipientRoles: [ROLES.ADMIN, ROLES.OFFICE_MANAGER],
    excludeUserId,
  });
}

// ── GET /api/invitations  (ADMIN only) ──────────────────────────────
// List all pending (not yet accepted, not expired) invitations
router.get(
  '/',
  authenticate,
  authorize(ROLES.ADMIN, ROLES.OFFICE_MANAGER),
  async (req, res) => {
    try {
      const invitations = await Invitation.find({
        accepted: false,
        expiresAt: { $gt: new Date() },
      })
        .populate('invitedBy', 'name')
        .sort({ createdAt: -1 });

      res.json({ success: true, data: invitations });
    } catch (error) {
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

// ── POST /api/invitations  (ADMIN only) ─────────────────────────────
// Send an invitation email to a new team member
router.post(
  '/',
  authenticate,
  authorize(ROLES.ADMIN),
  [
    body('email').isEmail().withMessage('Valid email is required'),
    // `roles` (one or more); a single `role` is still accepted.
    body('roles').optional().isArray().withMessage('roles must be an array'),
    body(['roles.*', 'role'])
      .optional()
      .isIn(Object.values(ROLES))
      .withMessage(`Role must be one of: ${Object.values(ROLES).join(', ')}`),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    try {
      const { email } = req.body;
      const roles = normalizeRoles(req.body.roles?.length ? req.body.roles : req.body.role);
      if (!roles.length) {
        return res.status(400).json({ success: false, error: 'Select at least one role' });
      }

      // Check if user already exists
      const existingUser = await User.findOne({ email });
      if (existingUser) {
        return res.status(400).json({
          success: false,
          error: 'A user with this email already exists',
        });
      }

      // Check for unexpired pending invitation
      const existingInvite = await Invitation.findOne({
        email,
        accepted: false,
        expiresAt: { $gt: new Date() },
      });
      if (existingInvite) {
        return res.status(400).json({
          success: false,
          error: 'An invitation has already been sent to this email',
        });
      }

      // Create invitation
      const token = Invitation.generateToken();
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

      const invitation = await Invitation.create({
        email,
        roles, // the model sets `role` to the highest of them
        token,
        invitedBy: req.user._id,
        expiresAt,
      });

      // Send email. If it fails, roll back the invitation so it doesn't show up as
      // "pending" in the team list or block a retry with "already sent".
      try {
        await sendInvitationEmail({
          to: email,
          role: rolesLabel(roles),
          token,
          invitedByName: req.user.name,
        });
      } catch (emailError) {
        console.error('Invitation email failed, removing invitation:', emailError);
        await Invitation.findByIdAndDelete(invitation._id).catch((cleanupError) =>
          console.error('Failed to remove unsent invitation:', cleanupError.message)
        );
        return res.status(502).json({
          success: false,
          error: 'Failed to send the invitation email. Please try again.',
        });
      }

      broadcastTeamUpdate(req.user._id);

      res.status(201).json({
        success: true,
        message: 'Invitation sent successfully',
        data: {
          email: invitation.email,
          role: invitation.role,
          roles: invitation.roles,
          expiresAt: invitation.expiresAt,
        },
      });
    } catch (error) {
      console.error('Invitation error:', error);
      res.status(500).json({ success: false, error: 'Failed to send invitation' });
    }
  }
);

// ── GET /api/invitations/verify/:token  (Public) ────────────────────
// Verify an invitation token and return the pre-filled email + role
router.get('/verify/:token', async (req, res) => {
  try {
    const invitation = await Invitation.findOne({
      token: req.params.token,
      accepted: false,
      expiresAt: { $gt: new Date() },
    });

    if (!invitation) {
      return res.status(400).json({
        success: false,
        error: 'Invalid or expired invitation link',
      });
    }

    res.json({
      success: true,
      data: {
        email: invitation.email,
        role: invitation.role,
        roles: userRoles(invitation),
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ── POST /api/invitations/accept  (Public) ──────────────────────────
// Accept an invitation - creates the user account
router.post(
  '/accept',
  [
    body('token').notEmpty().withMessage('Token is required'),
    body('name').notEmpty().withMessage('Name is required'),
    body('password')
      .isLength({ min: 6 })
      .withMessage('Password must be at least 6 characters'),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    try {
      const { token, name, password } = req.body;

      const invitation = await Invitation.findOne({
        token,
        accepted: false,
        expiresAt: { $gt: new Date() },
      });

      if (!invitation) {
        return res.status(400).json({
          success: false,
          error: 'Invalid or expired invitation link',
        });
      }

      // Double-check no user was created in the meantime
      const existingUser = await User.findOne({ email: invitation.email });
      if (existingUser) {
        await Invitation.findByIdAndDelete(invitation._id);
        return res.status(400).json({
          success: false,
          error: 'An account with this email already exists. Please sign in.',
        });
      }

      // Create the user
      const newUser = await User.create({
        email: invitation.email,
        password,
        name,
        roles: userRoles(invitation),
      });

      // Remove invitation from DB (no longer needed)
      await Invitation.findByIdAndDelete(invitation._id);

      // Notify all admins that a new member joined
      const roleLabel = rolesLabel(userRoles(newUser));

      createNotification({
        type: 'TEAM_MEMBER_JOINED',
        message: `New team member joined: ${newUser.name} has created their account as ${roleLabel}.`,
        recipientRoles: [ROLES.ADMIN],
      });

      // The "Invite Pending" row becomes a real member - refresh open Team pages live.
      broadcastTeamUpdate();

      res.json({
        success: true,
        message: 'Account created successfully. Please sign in.',
      });
    } catch (error) {
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

// ── DELETE /api/invitations/:id  (ADMIN only) ───────────────────────
// Revoke a pending invitation and notify the invitee
router.delete(
  '/:id',
  authenticate,
  authorize(ROLES.ADMIN),
  async (req, res) => {
    try {
      const invitation = await Invitation.findById(req.params.id);
      if (!invitation) {
        return res.status(404).json({ success: false, error: 'Invitation not found' });
      }
      if (invitation.accepted) {
        return res.status(400).json({ success: false, error: 'Invitation already accepted' });
      }

      const { email } = invitation;
      const role = rolesLabel(userRoles(invitation));
      await Invitation.findByIdAndDelete(req.params.id);
      broadcastTeamUpdate(req.user._id);

      // Notify the invitee - non-blocking
      sendInviteRevokedEmail({ to: email, role }).catch((err) =>
        console.error('Failed to send revoke email:', err.message)
      );

      res.json({ success: true, message: 'Invitation revoked' });
    } catch (error) {
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

module.exports = router;
