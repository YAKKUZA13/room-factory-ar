export const campaignApiPath = '/api/campaign/';

export function httpsOrigin(value: string): string {
  const url = new URL(value.trim());
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Укажите HTTPS-адрес без пути, параметров и учётных данных.');
  }
  return url.origin;
}
