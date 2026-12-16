const mongoose = require('mongoose');
const dns = require('dns');

// Use Google DNS directly for SRV lookups required by mongodb+srv://.
// Some OS DNS resolvers (e.g. Windows stub resolver) silently drop SRV queries.
// Google DNS (8.8.8.8) is public infrastructure - safe on all machines and in production.
dns.setServers(['8.8.8.8', '8.8.4.4']);

/** Users and invitations saved before multiple roles existed get `roles` = [role]. Idempotent. */
async function backfillUserRoles() {
  try {
    // Required here (not at the top) so the models load after mongoose is set up.
    const { backfillRoles } = require('../utils/roles');
    const [users, invites] = await Promise.all([
      backfillRoles(require('../models/User')),
      backfillRoles(require('../models/Invitation')),
    ]);
    const changed = (users?.modifiedCount || 0) + (invites?.modifiedCount || 0);
    if (changed) console.log(`Roles backfilled on ${changed} record(s)`);
  } catch (error) {
    console.error('Roles backfill failed:', error.message);
  }
}

const connectDB = async () => {
  try {
    await mongoose.connect(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 10000,
    });
    console.log(`MongoDB Connected: ${mongoose.connection.host}`);
    await backfillUserRoles();
  } catch (error) {
    console.error(`MongoDB connection failed. Retrying in 5s...`, error.message);
    setTimeout(connectDB, 5001);
  }
};

module.exports = connectDB;
