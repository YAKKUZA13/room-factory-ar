import './styles/global.css';
import './styles/hud.css';
import './styles/dialogs.css';
import { AppController } from './app/app-controller';
import { Screens, mountScreensTemplate } from './ui/screens';
import { campaignKey, multiplayerCampaign } from './campaign/client';
import { APP_BASE } from './config';
import type { CampaignAccess } from './campaign/access';
import type { CampaignView } from './campaign/model';

async function boot(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const defaultToCampaign = !params.has('mode') && !params.has('mockAR') && !params.has('debug');
  const mode = params.get('campaign') ?? (defaultToCampaign ? 'map' : null);
  let campaign: CampaignView | undefined;
  let campaignAccess: CampaignAccess | undefined;
  if (mode === 'map' || mode === 'factory' || mode === 'solo' || mode === 'solo-factory' || mode === 'training' || mode === 'training-factory') {
    campaignAccess = mode.startsWith('solo') ? (await import('./campaign/solo')).openSoloCampaign()
      : mode.startsWith('training') ? (await import('./campaign/training')).openTrainingCampaign() : multiplayerCampaign;
    let errorMessage: string | undefined;
    if (mode.endsWith('factory') && (mode !== 'factory' || campaignKey())) {
      try {
        campaign = await campaignAccess.read();
      } catch (error) {
        errorMessage = error instanceof Error ? error.message : 'Не удалось открыть завод кампании.';
      }
    }
    if (!campaign) {
      const root = document.createElement('main');
      document.getElementById('app')!.replaceChildren(root);
      const { mountDashboard } = await import('./campaign/dashboard');
      await mountDashboard(root, errorMessage, campaignAccess);
      return;
    }
  }
  const sceneCanvas = document.getElementById('scene-canvas');
  const canvasHost = document.getElementById('canvas-host');
  const uiRoot = document.getElementById('ui-root');
  if (!(sceneCanvas instanceof HTMLCanvasElement) || !canvasHost || !uiRoot) {
    throw new Error('Не найдены базовые элементы страницы (#scene-canvas, #canvas-host, #ui-root).');
  }

  // Fields in Screens query the mounted template, so mounting must happen first.
  mountScreensTemplate(uiRoot);
  const screens = new Screens(uiRoot);
  const app = new AppController({ sceneCanvas, canvasHost, screens, campaign, campaignAccess });
  window.addEventListener('pagehide', () => app.dispose(), { once: true });
  // A bfcache entry contains disposed GL resources and a stopped campaign reader.
  window.addEventListener('pageshow', event => { if (event.persisted) window.location.reload(); });
}

function showBootError(error: unknown): void {
  console.error(error);
  const fallback = document.createElement('div');
  fallback.className = 'fatal-error';
  fallback.innerHTML = `
    <h1>ROOM FACTORY AR</h1>
    <p>Приложение не смогло запуститься. Обновите страницу или откройте её в современном браузере.</p>
    <pre></pre>
  `;
  const pre = fallback.querySelector('pre');
  if (pre) pre.textContent = error instanceof Error ? error.stack ?? error.message : String(error);
  document.body.appendChild(fallback);
}

function start(): void {
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    void navigator.serviceWorker.register(APP_BASE + 'offline.js').catch(() => {
      // Private browsing or a restricted origin may disallow offline storage.
    });
  }
  void boot().catch(showBootError);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start, { once: true });
} else {
  start();
}
