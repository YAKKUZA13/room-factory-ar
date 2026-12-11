import { createServer } from 'node:http';
import { campaignApiPath, httpsOrigin } from '../src/campaign/endpoint';
import { campaignCursorHeader, campaignSyncHeader } from '../src/campaign/sync';
import { openCampaign, respond, startCampaignClock } from './campaign-server';

const requestHeaders = ['authorization', 'content-type', campaignSyncHeader];
const methods = ['GET', 'POST'];

interface ApiOptions {
  file: string;
  invite: string;
  minuteMs: number;
  webOrigin: string;
}

export function createCampaignHttpServer(options: ApiOptions) {
  const allowedOrigin = httpsOrigin(options.webOrigin);
  const campaign = openCampaign(options.file, options.minuteMs, options.invite, true);
  const server = createServer({ headersTimeout: 10_000, requestTimeout: 15_000 }, (req, res) => {
    const path = req.url?.split('?', 1)[0] ?? '';
    if (!path.startsWith(campaignApiPath)) {
      respond(res, 404, { error: 'Запрос не найден.' });
      return;
    }

    res.setHeader('Vary', 'Origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const origin = req.headers.origin;
    if (origin && origin !== allowedOrigin) {
      respond(res, 403, { error: 'Этот сайт не подключён к кампании.' });
      return;
    }
    if (origin === allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
      res.setHeader('Access-Control-Expose-Headers', campaignCursorHeader);
    }
    if (req.method === 'OPTIONS') {
      const method = req.headers['access-control-request-method'];
      const requested = req.headers['access-control-request-headers'];
      const headers = typeof requested === 'string' ? requested.toLowerCase().split(',').map(header => header.trim()) : [];
      if (origin !== allowedOrigin || typeof method !== 'string' || !methods.includes(method)
        || headers.some(header => !requestHeaders.includes(header))) {
        respond(res, 403, { error: 'Этот запрос не разрешён для кампании.' });
        return;
      }
      res.writeHead(204, {
        'Access-Control-Allow-Methods': methods.join(', '),
        'Access-Control-Allow-Headers': requestHeaders.join(', '),
        'Access-Control-Max-Age': '600',
        Vary: 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers',
      });
      res.end();
      return;
    }
    void campaign.handle('/' + path.slice(campaignApiPath.length), req, res);
  });
  server.once('listening', () => server.once('close', startCampaignClock(campaign, options.minuteMs)));
  return server;
}
