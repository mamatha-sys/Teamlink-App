import { rateLimit } from 'express-rate-limit';
import { config } from '../config.js';

export const limit = (name, max, minutes) => rateLimit({
  windowMs: minutes * 60_000, limit: max, standardHeaders: 'draft-8', legacyHeaders: false, skip: () => !config.rateLimits,
  message: { error: `Too many tries. Please wait ${minutes} minutes and try again.` },
});
