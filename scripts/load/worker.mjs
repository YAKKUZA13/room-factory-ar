// Built to a temporary directory. Only the parent can advance the virtual
// clock, over IPC. The HTTP listener exposes the normal campaign API.
import { createCampaignHttpServer } from '../../server/campaign-http.ts';

let now = Number(process.argv[3]);
Date.now = () => now;
const server = createCampaignHttpServer({
  file: process.argv[2], webOrigin: 'https://load.invalid', minuteMs: 1000,
});
function status() {
  const { rss, heapUsed } = process.memoryUsage();
  process.send({ port: server.address().port, rss, heapUsed, peakKB: process.resourceUsage().maxRSS });
}
server.listen(0, '127.0.0.1', status);
process.on('message', value => {
  now = value;
  status();
});
process.once('disconnect', () => server.close());
