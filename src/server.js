require('./config/env');
const express = require('express');
const http = require('http');
const cors = require('cors');
const mongoose = require('mongoose');
const connectDB = require('./config/db');
const { ensureInternalCustomerWithRetry } = require('./services/InternalCustomerService');
const { initSocket } = require('./socket');
const notificationScheduler = require('./services/SchedulerService');
const authRoutes = require('./routes/auth');
const jobRoutes = require('./routes/jobs');
const receiptRoutes = require('./routes/receipts');
const userRoutes = require('./routes/users');
const notificationRoutes = require('./routes/notifications');
const invitationRoutes = require('./routes/invitations');
const customerRoutes = require('./routes/customers');
const techTimeoutRoutes = require('./routes/techTimeouts');
const fsrDocsRoutes = require('./routes/fsrDocs');
const fsrSignatureRequestRoutes = require('./routes/fsrSignatureRequests');
const { errorHandler, notFound } = require('./middleware/errorHandler');

const app = express();
const server = http.createServer(app);

// Connect to database
connectDB();

// Hosanna Electric's own customer, for internal jobs. Created on first start; read-only after.
// Retries on its own if the database hiccups; never crashes the server.
mongoose.connection.once('open', () => {
  ensureInternalCustomerWithRetry();
});

initSocket(server);

notificationScheduler.start();

// CORS Configuration
const corsOptions = {
  origin: process.env.CORS_ORIGIN.split(',') || 'http://localhost:5173',
  credentials: true,
  optionsSuccessStatus: 200,
};

// Middleware
app.use(cors(corsOptions));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/jobs/:id/receipts', receiptRoutes);
app.use('/api/jobs', jobRoutes);
app.use('/api/users', userRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/invitations', invitationRoutes);
app.use('/api/fsr-signature-requests', fsrSignatureRequestRoutes);
app.use('/api/customers', customerRoutes);
app.use('/api/tech-timeouts', techTimeoutRoutes);
app.use('/api/fsr-docs', fsrDocsRoutes);

// Error handling
app.use(notFound);
app.use(errorHandler);

const PORT = process.env.PORT || 5001;

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on port ${PORT}`);
});

module.exports = { app, server };
