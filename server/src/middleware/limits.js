import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { config } from '../config.js';

export const limit = (name, max, minutes) => rateLimit({
  windowMs: minutes * 60_000, limit: max, standardHeaders: 'draft-8', legacyHeaders: false, keyGenerator: (req) => req.user?.id ?? ipKeyGenerator(req.ip), // a signed-in person is counted wherever they connect from
  skip: () => !config.rateLimits,
  message: { error: `Too many tries. Please wait ${minutes} minutes and try again.` },
});
