import { Queue } from 'bullmq';
import { config } from './env.js';

const defaultJobOptions = {
  attempts: 3,
  backoff: {
    type: 'exponential',
    delay: 2000
  },
  // Batasi riwayat job agar tidak menumpuk di Redis (hemat memori & request pembersihan).
  // Job sukses: simpan max 100 terakhir ATAU 1 jam. Job gagal: max 500 terakhir ATAU 24 jam.
  removeOnComplete: { count: 100, age: 3600 },
  removeOnFail: { count: 500, age: 86400 }
};

function createLazyQueue(name) {
  let instance = null;
  const getInstance = () => {
    if (!instance) {
      instance = new Queue(name, {
        connection: config.redis,
        defaultJobOptions
      });
    }
    return instance;
  };
  return new Proxy({}, {
    get(_target, prop) {
      if (prop === 'then') return undefined;
      const q = getInstance();
      const value = q[prop];
      return typeof value === 'function' ? value.bind(q) : value;
    }
  });
}

/**
 * BullMQ Queue: WhatsApp Channel (lazy-initialized)
 */
export const whatsappQueue = createLazyQueue('whatsapp-queue');

/**
 * BullMQ Queue: Email Channel (lazy-initialized)
 */
export const emailQueue = createLazyQueue('email-queue');
