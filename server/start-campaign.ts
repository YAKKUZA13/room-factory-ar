import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { createCampaignHttpServer } from './campaign-http';

const credentials = process.env.CREDENTIALS_DIRECTORY;
const invite = (credentials ? readFileSync(join(credentials, 'campaign-invite'), 'utf8') : process.env.ROOM_FACTORY_INVITE)?.trim();
const file = process.env.ROOM_FACTORY_CAMPAIGN_FILE;
const origin = process.env.ROOM_FACTORY_WEB_ORIGIN;
const minuteMs = Number(process.env.ROOM_FACTORY_MINUTE_MS ?? 60_000);
const port = Number(process.env.ROOM_FACTORY_PORT ?? 4178);

if (!invite || invite.length < 24) throw new Error('Для публикации нужен случайный код приглашения длиной от 24 символов.');
if (!file || !isAbsolute(file)) throw new Error('Задайте абсолютный путь ROOM_FACTORY_CAMPAIGN_FILE.');
if (!origin) throw new Error('Задайте ROOM_FACTORY_WEB_ORIGIN для сайта игроков.');
if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('Неверный ROOM_FACTORY_PORT.');
if (!Number.isInteger(minuteMs) || minuteMs < 250 || minuteMs > 60_000) {
  throw new Error('ROOM_FACTORY_MINUTE_MS допускает 250–60000 мс.');
}

const server = createCampaignHttpServer({ file, invite, minuteMs, webOrigin: origin });
server.listen(port, '127.0.0.1', () => {
  console.log(`[campaign] API слушает 127.0.0.1:${port}`);
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => server.close());
}
