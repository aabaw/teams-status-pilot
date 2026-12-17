import { installInterceptors } from './api/interceptor';
import { notifyHttpAuthFailure, startSessionGuard } from './api/sessionGuard';
import { parseWorkHoursPayload } from './api/workHoursSync';
import { getPilotStore } from './storage/store';

const APP_TAG = '[Teams Status Pilot]';

function bootstrap(): void {
  const host = window.location.hostname;
  const store = getPilotStore();

  startSessionGuard();

  if (host === 'login.microsoftonline.com') {
    console.info(`${APP_TAG} Session guard active on Entra sign-in host`);
    return;
  }

  installInterceptors({
    onAuthFailure: (url, status) => {
      notifyHttpAuthFailure(url, status);
    },
    onWorkHoursPayload: (url, payload) => {
      const parsed = parseWorkHoursPayload(payload, url);
      if (parsed) {
        store.saveSyncedWorkHours(parsed);
      }
    },
  });

  const { mode, fixedStatus } = store.getState();
  console.info(`${APP_TAG} Initialized on ${host} (mode: ${mode}, fixed: ${fixedStatus})`);
}

bootstrap();
